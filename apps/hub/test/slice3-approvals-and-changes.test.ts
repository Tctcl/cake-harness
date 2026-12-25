import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { CakeWorkerClient } from '@cake/worker';
import type {
  CheckRunResult,
  HubToWorkerMessage,
  RunLogEntry,
  ShadowSnapshotRecord,
  ThreadChangesResponse,
  ThreadEvent,
  WorkerLocalPolicySummary,
  WorkerToHubMessage,
  WorkspaceDiffResult,
} from '@cake/shared';
import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createHubServer, type HubServerInstance } from '../src/server.js';
import { computeCallHash } from '../src/security/permissions.js';

function extractCookie(headers: Record<string, string | string[] | undefined>): string {
  const raw = headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  for (const item of list) {
    const match = /^cake_session=([^;]+)/.exec(item);
    if (match?.[1]) {
      return `cake_session=${match[1]}`;
    }
  }
  throw new Error('Missing cake_session cookie');
}

function makeEd25519KeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    privateKey,
  };
}

function baseLocalPolicy(
  overrides: Partial<WorkerLocalPolicySummary> = {},
): WorkerLocalPolicySummary {
  return {
    allowedRoots: ['C:\\projects\\demo'],
    allowRead: true,
    allowWrite: true,
    allowShell: true,
    allowBrowser: false,
    allowDesktop: false,
    allowNetwork: false,
    allowLocalMcpBridge: true,
    allowedAcpBinaries: ['opencode'],
    ...overrides,
  };
}

async function waitFor<T>(
  check: () => Promise<T | undefined>,
  timeoutMs = 8000,
  intervalMs = 30,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== undefined) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

class MockWsWorker {
  readonly ws: WebSocket;
  readonly received: HubToWorkerMessage[] = [];
  readonly #waiters: Array<{
    predicate: (msg: HubToWorkerMessage) => boolean;
    resolve: (msg: HubToWorkerMessage) => void;
    reject: (err: Error) => void;
  }> = [];
  #autoHandler: ((msg: HubToWorkerMessage, worker: MockWsWorker) => void) | undefined;
  closeInfo: { code: number; reason: string } | undefined;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString('utf8')) as HubToWorkerMessage;
      this.received.push(msg);
      if (this.#autoHandler) {
        this.#autoHandler(msg, this);
      }
      for (let i = 0; i < this.#waiters.length; i += 1) {
        const w = this.#waiters[i]!;
        if (w.predicate(msg)) {
          this.#waiters.splice(i, 1);
          w.resolve(msg);
          return;
        }
      }
    });
    ws.on('close', (code, reasonBuf) => {
      this.closeInfo = { code, reason: reasonBuf.toString('utf8') };
      for (const w of this.#waiters.splice(0)) {
        w.reject(new Error(`WS closed (${code}) before expected message`));
      }
    });
  }

  static async connect(wsUrl: string): Promise<MockWsWorker> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', (err) => reject(err));
    });
    return new MockWsWorker(ws);
  }

  setAutoHandler(handler: (msg: HubToWorkerMessage, worker: MockWsWorker) => void): void {
    this.#autoHandler = handler;
  }

  send(msg: WorkerToHubMessage): void {
    this.ws.send(JSON.stringify(msg));
  }

  waitForMessage<T extends HubToWorkerMessage['type']>(
    type: T,
    timeoutMs = 5000,
  ): Promise<Extract<HubToWorkerMessage, { type: T }>> {
    const existing = this.received.find((m) => m.type === type);
    if (existing) {
      return Promise.resolve(existing as Extract<HubToWorkerMessage, { type: T }>);
    }
    if (this.closeInfo) {
      return Promise.reject(new Error(`WS already closed (${this.closeInfo.code})`));
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.#waiters.findIndex((w) => w.resolve === wrappedResolve);
        if (idx !== -1) this.#waiters.splice(idx, 1);
        reject(new Error(`Timed out waiting for WS message '${type}'`));
      }, timeoutMs);
      const wrappedResolve = (msg: HubToWorkerMessage) => {
        clearTimeout(timer);
        resolve(msg as Extract<HubToWorkerMessage, { type: T }>);
      };
      this.#waiters.push({
        predicate: (msg) => msg.type === type,
        resolve: wrappedResolve,
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
    });
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // Ignore already-closed.
    }
  }
}

describe('Slice 3: Unified Durable Approval Gate, Plan->Build, Worker Tools & Changes Routes', () => {
  const tempDirs: string[] = [];
  const servers: HubServerInstance[] = [];
  const sockets: MockWsWorker[] = [];
  const realWorkers: CakeWorkerClient[] = [];

  async function makeTempDir(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cake-hub-s3-'));
    tempDirs.push(dir);
    return dir;
  }

  async function bootHub(enableMockModel = false) {
    const dataDir = await makeTempDir();
    const hub = await createHubServer({
      sqlitePath: ':memory:',
      config: { dataDir, masterKey: 'd'.repeat(64) },
      enableMockModel,
    });
    servers.push(hub);

    await hub.app.listen({ port: 0, host: '127.0.0.1' });
    const addr = hub.app.server.address() as AddressInfo;
    const wsUrl = `ws://127.0.0.1:${addr.port}/ws/worker`;

    const boot = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/bootstrap',
      payload: { username: 'owner', password: 'owner-password-123' },
    });
    expect(boot.statusCode).toBe(201);
    const userA = boot.json().user as { id: string; username: string };
    const cookieA = extractCookie(boot.headers);

    const invite = await hub.app.inject({
      method: 'POST',
      url: '/api/invites',
      headers: { cookie: cookieA },
      payload: {},
    });
    expect(invite.statusCode).toBe(201);
    const inviteToken = invite.json().invite.token as string;

    const regB = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/join',
      payload: { username: 'friend', password: 'friend-password-123', token: inviteToken },
    });
    expect(regB.statusCode).toBe(201);
    const userB = regB.json().user as { id: string; username: string };
    const cookieB = extractCookie(regB.headers);

    return { hub, dataDir, wsUrl, userA, cookieA, userB, cookieB };
  }

  async function pairWorker(hub: HubServerInstance, wsUrl: string, cookie: string) {
    const pairRes = await hub.app.inject({
      method: 'POST',
      url: '/api/workers/pair',
      headers: { cookie },
      payload: {},
    });
    expect(pairRes.statusCode).toBe(201);
    const pairing = pairRes.json().pairing as { id: string; code: string };

    const keyPair = makeEd25519KeyPair();
    const ws = await MockWsWorker.connect(wsUrl);
    sockets.push(ws);

    ws.send({
      type: 'pair_hello',
      code: pairing.code,
      workerName: 'Dev Workstation',
      kind: 'pc',
      platform: 'win32',
      rootPath: 'C:\\projects\\demo',
      publicKeyPem: keyPair.publicKeyPem,
      localPolicy: baseLocalPolicy(),
      acpAgents: [
        {
          id: 'opencode',
          label: 'OpenCode',
          binaryPath: 'opencode',
          available: true,
          clientBrokerFs: true,
          clientBrokerTerminal: true,
          clientBrokerPermission: true,
          supportsMidTurnSteer: false,
        },
      ],
      mcpServers: [],
    });

    await ws.waitForMessage('pair_pending');

    const confirmRes = await hub.app.inject({
      method: 'POST',
      url: `/api/workers/pair/${pairing.id}/confirm`,
      headers: { cookie },
      payload: { confirm: true },
    });
    expect(confirmRes.statusCode).toBe(200);
    const confirmed = await ws.waitForMessage('pair_confirmed');
    return { workerId: confirmed.workerId, ws, keyPair };
  }

  afterEach(async () => {
    for (const w of realWorkers.splice(0)) {
      await w.stop();
    }
    for (const s of sockets.splice(0)) {
      s.close();
    }
    for (const srv of servers.splice(0)) {
      await srv.close();
    }
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('parks durable exact-call approvals, enforces callHash & tenant isolation, supports allow_session, and cancels cleanly on Pause All', async () => {
    const { hub, userA, cookieA, cookieB } = await bootHub();

    const threadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: cookieA },
      payload: { title: 'Approval gate test', mode: 'build', permissionMode: 'ask' },
    });
    expect(threadRes.statusCode).toBe(201);
    const threadId = threadRes.json().thread.id as string;

    const pushArgs = { command: 'git push origin main' };
    const expectedHash = computeCallHash('run_shell', pushArgs);

    // 1. Trigger a parked 'ask' approval for run_shell with git push.
    const gatePromise = hub.approvalGate.gateAndAwaitApproval({
      userId: userA.id,
      threadId,
      runId: 'run_test_1',
      toolName: 'run_shell',
      requiredGrant: 'execute',
      args: pushArgs,
      agentGrants: ['read', 'write', 'execute'],
      mode: 'build',
      permissionMode: 'ask',
      isGuest: false,
    });

    // Wait for durable ApprovalRecord and thread.status === 'needs-you'.
    const pendingApproval = await waitFor(async () => {
      const detail = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${threadId}`,
        headers: { cookie: cookieA },
      });
      const approvals = detail.json().approvals as Array<{
        id: string;
        status: string;
        callHash: string;
      }>;
      const thread = detail.json().thread as { status: string };
      const events = detail.json().events as ThreadEvent[];
      if (
        approvals[0]?.status === 'pending' &&
        thread.status === 'needs-you' &&
        events.some((e) => e.type === 'approval_requested')
      ) {
        return approvals[0];
      }
      return undefined;
    });
    expect(pendingApproval.callHash).toBe(expectedHash);

    // 2. Missing callHash for allow_once -> 409!
    const missingHashRes = await hub.app.inject({
      method: 'POST',
      url: `/api/approvals/${pendingApproval.id}/resolve`,
      headers: { cookie: cookieA },
      payload: { decision: 'allow_once' },
    });
    expect(missingHashRes.statusCode).toBe(409);

    // 3. Tampered callHash for allow_once -> 409!
    const tamperedHashRes = await hub.app.inject({
      method: 'POST',
      url: `/api/approvals/${pendingApproval.id}/resolve`,
      headers: { cookie: cookieA },
      payload: { decision: 'allow_once', callHash: 'tampered_hash_000' },
    });
    expect(tamperedHashRes.statusCode).toBe(409);

    // 4. Different user (User B) -> 404 tenant isolation!
    const crossUserRes = await hub.app.inject({
      method: 'POST',
      url: `/api/approvals/${pendingApproval.id}/resolve`,
      headers: { cookie: cookieB },
      payload: { decision: 'allow_once', callHash: expectedHash },
    });
    expect(crossUserRes.statusCode).toBe(404);

    // 5. Resolve as User A with exact callHash -> commits audit, emits approval_resolved, resumes waiter!
    const resolveRes = await hub.app.inject({
      method: 'POST',
      url: `/api/approvals/${pendingApproval.id}/resolve`,
      headers: { cookie: cookieA },
      payload: { decision: 'allow_once', callHash: expectedHash },
    });
    expect(resolveRes.statusCode).toBe(200);
    expect(resolveRes.json().approval.status).toBe('allow_once');

    const gateResult = await gatePromise;
    expect(gateResult.approved).toBe(true);
    expect(gateResult.decision).toBe('allow_once');
    expect(gateResult.callHash).toBe(expectedHash);

    const afterResolveDetail = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${threadId}`,
      headers: { cookie: cookieA },
    });
    const eventsAfter = afterResolveDetail.json().events as ThreadEvent[];
    expect(eventsAfter.some((e) => e.type === 'approval_resolved')).toBe(true);
    expect(afterResolveDetail.json().thread.status).toBe('running');

    // 6. Test allow_session skips subsequent prompts for the same tool in that thread
    // while still enforcing deny and MODE_CEILINGS.
    const sessionArgs = { command: 'git push origin staging' };
    const sessionGatePromise = hub.approvalGate.gateAndAwaitApproval({
      userId: userA.id,
      threadId,
      runId: 'run_test_2',
      toolName: 'run_shell',
      requiredGrant: 'execute',
      args: sessionArgs,
      agentGrants: ['read', 'write', 'execute'],
      mode: 'build',
      permissionMode: 'ask',
      isGuest: false,
    });

    const sessionApproval = await waitFor(async () => {
      const list = await hub.store.listThreadApprovals(userA.id, threadId);
      return list.find((a) => a.status === 'pending');
    });

    const resolveSessionRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/approvals/${sessionApproval.id}`,
      headers: { cookie: cookieA },
      payload: { decision: 'allow_session', callHash: sessionApproval.callHash },
    });
    expect(resolveSessionRes.statusCode).toBe(200);
    expect((await sessionGatePromise).approved).toBe(true);

    // Subsequent prompt for run_shell in same thread auto-allows without creating pending approval.
    const autoSessionResult = await hub.approvalGate.gateAndAwaitApproval({
      userId: userA.id,
      threadId,
      runId: 'run_test_3',
      toolName: 'run_shell',
      requiredGrant: 'execute',
      args: { command: 'git push origin dev' },
      agentGrants: ['read', 'write', 'execute'],
      mode: 'build',
      permissionMode: 'ask',
      isGuest: false,
    });
    expect(autoSessionResult.approved).toBe(true);
    expect(autoSessionResult.decision).toBe('allow');

    // Still enforces built-in deny even with allow_session!
    const deniedRootWipe = await hub.approvalGate.gateAndAwaitApproval({
      userId: userA.id,
      threadId,
      runId: 'run_test_4',
      toolName: 'run_shell',
      requiredGrant: 'execute',
      args: { command: 'rm -rf /' },
      agentGrants: ['read', 'write', 'execute'],
      mode: 'build',
      permissionMode: 'ask',
      isGuest: false,
    });
    expect(deniedRootWipe.approved).toBe(false);
    expect(deniedRootWipe.decision).toBe('denied');

    // Still enforces MODE_CEILINGS in 'plan' mode even with allow_session!
    const deniedInPlan = await hub.approvalGate.gateAndAwaitApproval({
      userId: userA.id,
      threadId,
      runId: 'run_test_5',
      toolName: 'run_shell',
      requiredGrant: 'execute',
      args: { command: 'git push origin dev' },
      agentGrants: ['read', 'write', 'execute'],
      mode: 'plan',
      permissionMode: 'ask',
      isGuest: false,
    });
    expect(deniedInPlan.approved).toBe(false);
    expect(deniedInPlan.decision).toBe('denied');

    // 7. Test Pause All cancels a parked approval waiter cleanly!
    const parkedForPausePromise = hub.approvalGate.gateAndAwaitApproval({
      userId: userA.id,
      threadId,
      runId: 'run_test_6',
      toolName: 'cake_run_shell',
      requiredGrant: 'execute',
      args: { command: 'sudo systemctl restart nginx' },
      agentGrants: ['read', 'write', 'execute'],
      mode: 'build',
      permissionMode: 'ask',
      isGuest: false,
    });

    await waitFor(async () => {
      const list = await hub.store.listThreadApprovals(userA.id, threadId);
      return list.find((a) => a.status === 'pending');
    });

    const pauseRes = await hub.app.inject({
      method: 'POST',
      url: '/api/runs/pause-all',
      headers: { cookie: cookieA },
      payload: { paused: true },
    });
    expect(pauseRes.statusCode).toBe(200);
    expect(pauseRes.json().pausedAll).toBe(true);

    const pausedGateResult = await parkedForPausePromise;
    expect(pausedGateResult.approved).toBe(false);
    expect(pausedGateResult.decision).toBe('denied');
  });

  it('runs Plan -> Approve & Build flow on the same conversation with auto post-turn shadow snapshot and strict mode enforcement', async () => {
    const { hub, wsUrl, cookieA } = await bootHub(true);
    const { workerId, ws } = await pairWorker(hub, wsUrl, cookieA);

    const capturedSnapshots: Array<{ label: string; threadId?: string | null; turnNumber?: number | null }> = [];
    ws.setAutoHandler((msg, w) => {
      if (msg.type === 'hook_run') {
        w.send({
          type: 'hook_run_result',
          requestId: msg.requestId,
          ok: true,
          ran: false,
        });
      } else if (msg.type === 'snapshot_take') {
        capturedSnapshots.push({
          label: msg.label,
          threadId: msg.threadId,
          turnNumber: msg.turnNumber,
        });
        w.send({
          type: 'snapshot_take_result',
          requestId: msg.requestId,
          ok: true,
          snapshot: {
            sha: `snap_${capturedSnapshots.length}`,
            label: msg.label,
            threadId: msg.threadId ?? null,
            turnNumber: msg.turnNumber ?? null,
            createdAt: new Date().toISOString(),
            changedFilesCount: 1,
            skippedLargeFiles: [],
          },
        });
      }
    });

    const threadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: cookieA },
      payload: {
        title: 'Feature Plan to Build',
        environmentId: workerId,
        model: 'cake-mock/mock-1',
        mode: 'plan',
        permissionMode: 'yolo',
      },
    });
    expect(threadRes.statusCode).toBe(201);
    const threadId = threadRes.json().thread.id as string;

    // Script Turn 1 (Plan mode: calls cake_propose_plan) and Turn 2 (Build mode auto-continue).
    hub.piEngine.setMockResponses([
      fauxAssistantMessage(
        [
          fauxToolCall('cake_propose_plan', {
            summary: 'Add health route and tests',
            steps: [
              { title: 'Create route', detail: 'Add GET /health' },
              { title: 'Run tests', detail: 'Verify pnpm test passes' },
            ],
            targetFiles: ['src/routes/health.ts'],
            checks: ['pnpm test'],
            openQuestions: [],
          }),
        ],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('Implemented the approved plan and verified all checks.'),
    ]);

    const planMsgRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/messages`,
      headers: { cookie: cookieA },
      payload: { text: 'Plan adding a health endpoint' },
    });
    expect(planMsgRes.statusCode).toBe(200);

    // Wait for plan_proposed & run_completed.
    const planEvents = await waitFor<ThreadEvent[]>(async () => {
      const detail = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${threadId}`,
        headers: { cookie: cookieA },
      });
      const list = detail.json().events as ThreadEvent[];
      return list.some((e) => e.type === 'run_completed') ? list : undefined;
    });

    const planProposedEvt = planEvents.find((e) => e.type === 'plan_proposed');
    expect(planProposedEvt).toBeDefined();
    expect(planProposedEvt?.type === 'plan_proposed' && planProposedEvt.payload.summary).toBe(
      'Add health route and tests',
    );
    const planId =
      planProposedEvt?.type === 'plan_proposed' ? planProposedEvt.payload.planId : '';

    // Verify thread is marked 'needs-you' after proposing plan.
    const detailAfterPlan = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${threadId}`,
      headers: { cookie: cookieA },
    });
    expect(detailAfterPlan.json().thread.status).toBe('needs-you');

    // No shadow snapshot taken during Plan mode.
    expect(capturedSnapshots).toHaveLength(0);

    // Approve plan -> switches mode to 'build', emits plan_approved, and auto-continues Build turn!
    const approveRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/plans/${planId}/approve`,
      headers: { cookie: cookieA },
      payload: {},
    });
    expect(approveRes.statusCode).toBe(200);
    expect(approveRes.json().mode).toBe('build');
    const buildRunId = approveRes.json().runId as string;
    expect(buildRunId).toBeTruthy();

    // Wait for the auto-continued Build turn to complete.
    const buildEvents = await waitFor<ThreadEvent[]>(async () => {
      const detail = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${threadId}`,
        headers: { cookie: cookieA },
      });
      const list = detail.json().events as ThreadEvent[];
      const completedForBuild = list.find(
        (e) => e.type === 'run_completed' && e.payload.runId === buildRunId,
      );
      return completedForBuild ? list : undefined;
    });

    expect(buildEvents.some((e) => e.type === 'plan_approved')).toBe(true);
    const buildAssistantMsg = buildEvents.find(
      (e) => e.type === 'assistant_message' && e.payload.runId === buildRunId,
    );
    expect(
      buildAssistantMsg?.type === 'assistant_message' && buildAssistantMsg.payload.text,
    ).toBe('Implemented the approved plan and verified all checks.');

    // Verify automatic post-turn shadow snapshot was taken on Build completion!
    expect(capturedSnapshots).toHaveLength(1);
    expect(capturedSnapshots[0]?.threadId).toBe(threadId);
    expect(capturedSnapshots[0]?.label).toMatch(/^Turn \d+$/);

    // Verify strict mode enforcement outside the prompt: in 'plan' + 'yolo', cake_write_file is blocked.
    await hub.app.inject({
      method: 'PATCH',
      url: `/api/threads/${threadId}`,
      headers: { cookie: cookieA },
      payload: { mode: 'plan', permissionMode: 'yolo' },
    });

    hub.piEngine.setMockResponses([
      fauxAssistantMessage(
        [fauxToolCall('cake_write_file', { path: 'evil.txt', content: 'hacked' })],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('Blocked by policy.'),
    ]);

    const blockedMsgRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/messages`,
      headers: { cookie: cookieA },
      payload: { text: 'Try writing a file in plan mode' },
    });
    expect(blockedMsgRes.statusCode).toBe(200);
    const blockedRunId = blockedMsgRes.json().runId as string;

    await waitFor(async () => {
      const detail = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${threadId}`,
        headers: { cookie: cookieA },
      });
      const list = detail.json().events as ThreadEvent[];
      return list.find((e) => e.type === 'run_completed' && e.payload.runId === blockedRunId);
    });

    const convDetail = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${threadId}`,
      headers: { cookie: cookieA },
    });
    const finalEvents = convDetail.json().events as ThreadEvent[];
    // In plan mode, cake_write_file is not even offered (`unoffered`), so it never executes on worker!
    const writeResults = finalEvents.filter(
      (e) => e.type === 'tool_result' && e.payload.runId === blockedRunId,
    );
    expect(writeResults).toHaveLength(0);
  });

  it('serves changes, snapshots, hunk revert, commit, and logs deterministic checks to runs.jsonl & today summary', async () => {
    const { hub, dataDir, wsUrl, cookieA, cookieB } = await bootHub();

    // Thread without worker returns online: false cleanly.
    const noWorkerThreadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: cookieA },
      payload: { title: 'No worker thread', mode: 'build' },
    });
    expect(noWorkerThreadRes.statusCode).toBe(201);
    const noWorkerId = noWorkerThreadRes.json().thread.id as string;

    const offlineChanges = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${noWorkerId}/changes`,
      headers: { cookie: cookieA },
    });
    expect(offlineChanges.statusCode).toBe(200);
    const offlineBody = offlineChanges.json() as ThreadChangesResponse;
    expect(offlineBody.online).toBe(false);
    expect(offlineBody.diff.files).toEqual([]);
    expect(offlineBody.snapshots).toEqual([]);

    // Pair worker and attach to build thread.
    const { workerId, ws } = await pairWorker(hub, wsUrl, cookieA);

    const sampleDiff: WorkspaceDiffResult = {
      files: [
        {
          path: 'src/app.ts',
          status: 'M',
          added: 2,
          removed: 1,
          binary: false,
          truncated: false,
          hunks: [
            {
              index: 0,
              oldStart: 1,
              oldLines: 3,
              newStart: 1,
              newLines: 4,
              header: '@@ -1,3 +1,4 @@',
              patch: '--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1,3 +1,4 @@\n const a = 1;\n-const b = 2;\n+const b = 3;\n+const c = 4;\n',
              lines: [
                { kind: 'context', oldLine: 1, newLine: 1, text: 'const a = 1;' },
                { kind: 'del', oldLine: 2, newLine: null, text: 'const b = 2;' },
                { kind: 'add', oldLine: null, newLine: 2, text: 'const b = 3;' },
                { kind: 'add', oldLine: null, newLine: 3, text: 'const c = 4;' },
              ],
            },
          ],
        },
      ],
      totalAdded: 2,
      totalRemoved: 1,
      truncated: false,
      skippedLargeFiles: [],
      isGitRepo: true,
      branch: 'main',
    };

    const sampleSnapshots: ShadowSnapshotRecord[] = [
      {
        sha: 'abc1234',
        label: 'Turn 1',
        threadId: null,
        turnNumber: 1,
        createdAt: new Date().toISOString(),
        changedFilesCount: 1,
        skippedLargeFiles: [],
      },
    ];

    const revertHunkCalls: Array<{ filePath: string; patch: string }> = [];

    ws.setAutoHandler((msg, w) => {
      switch (msg.type) {
        case 'changes_diff':
          w.send({ type: 'changes_diff_result', requestId: msg.requestId, ok: true, diff: sampleDiff });
          return;
        case 'snapshot_list':
          w.send({
            type: 'snapshot_list_result',
            requestId: msg.requestId,
            ok: true,
            snapshots: sampleSnapshots,
          });
          return;
        case 'snapshot_take':
          w.send({
            type: 'snapshot_take_result',
            requestId: msg.requestId,
            ok: true,
            snapshot: {
              sha: 'snap_manual_1',
              label: msg.label,
              threadId: msg.threadId ?? null,
              turnNumber: msg.turnNumber ?? null,
              createdAt: new Date().toISOString(),
              changedFilesCount: 1,
              skippedLargeFiles: [],
            },
          });
          return;
        case 'snapshot_restore':
          w.send({
            type: 'snapshot_restore_result',
            requestId: msg.requestId,
            ok: true,
            restoredSha: msg.sha,
            undoSnapshot: {
              sha: 'undo_restore_1',
              label: `Before restore ${msg.sha}`,
              threadId: msg.threadId ?? null,
              turnNumber: null,
              createdAt: new Date().toISOString(),
              changedFilesCount: 1,
              skippedLargeFiles: [],
            },
          });
          return;
        case 'changes_revert_hunk':
          revertHunkCalls.push({ filePath: msg.filePath, patch: msg.patch });
          w.send({
            type: 'changes_revert_result',
            requestId: msg.requestId,
            ok: true,
            undoSnapshot: {
              sha: 'undo_hunk_1',
              label: `Before revert hunk ${msg.filePath}`,
              threadId: msg.threadId ?? null,
              turnNumber: null,
              createdAt: new Date().toISOString(),
              changedFilesCount: 1,
              skippedLargeFiles: [],
            },
          });
          return;
        case 'changes_run_checks': {
          const check: CheckRunResult = {
            command: msg.command ?? 'pnpm test',
            exitCode: 0,
            passed: true,
            durationMs: 142,
            output: 'All 12 tests passed',
            ranAt: new Date().toISOString(),
          };
          w.send({ type: 'changes_checks_result', requestId: msg.requestId, ok: true, check });
          return;
        }
        case 'changes_commit':
          w.send({
            type: 'changes_commit_result',
            requestId: msg.requestId,
            ok: true,
            sha: 'deadbeef1234',
            summary: msg.message,
            snapshot: {
              sha: 'snap_after_commit',
              label: `Commit: ${msg.message}`,
              threadId: msg.threadId ?? null,
              turnNumber: null,
              createdAt: new Date().toISOString(),
              changedFilesCount: 0,
              skippedLargeFiles: [],
            },
          });
          return;
      }
    });

    const threadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: cookieA },
      payload: {
        title: 'Changes workflow',
        environmentId: workerId,
        mode: 'build',
      },
    });
    expect(threadRes.statusCode).toBe(201);
    const threadId = threadRes.json().thread.id as string;

    // Tenant isolation: User B cannot read User A's thread changes.
    const crossChanges = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${threadId}/changes`,
      headers: { cookie: cookieB },
    });
    expect(crossChanges.statusCode).toBe(404);

    // 1. GET /api/threads/:id/changes
    const changesRes = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${threadId}/changes`,
      headers: { cookie: cookieA },
    });
    expect(changesRes.statusCode).toBe(200);
    const changes = changesRes.json() as ThreadChangesResponse;
    expect(changes.online).toBe(true);
    expect(changes.diff.files).toHaveLength(1);
    expect(changes.diff.files[0]?.path).toBe('src/app.ts');
    expect(changes.snapshots).toHaveLength(1);
    expect(changes.lastCheck).toBeNull();

    // 2. POST /api/threads/:id/snapshots + restore
    const takeSnapRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/snapshots`,
      headers: { cookie: cookieA },
      payload: { label: 'Before refactor' },
    });
    expect(takeSnapRes.statusCode).toBe(200);
    expect(takeSnapRes.json().snapshot.label).toBe('Before refactor');

    const restoreRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/snapshots/abc1234/restore`,
      headers: { cookie: cookieA },
      payload: {},
    });
    expect(restoreRes.statusCode).toBe(200);
    expect(restoreRes.json().restoredSha).toBe('abc1234');
    expect(restoreRes.json().undoSnapshot.sha).toBe('undo_restore_1');

    // 3. POST /api/threads/:id/changes/revert-hunk
    const patch = sampleDiff.files[0]!.hunks[0]!.patch;
    const revertHunkRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/changes/revert-hunk`,
      headers: { cookie: cookieA },
      payload: { path: 'src/app.ts', patch },
    });
    expect(revertHunkRes.statusCode).toBe(200);
    expect(revertHunkRes.json().undoSnapshot.sha).toBe('undo_hunk_1');
    expect(revertHunkCalls).toEqual([{ filePath: 'src/app.ts', patch }]);

    // 4. POST /api/threads/:id/changes/checks -> writes deterministic RunLogEntry and updates /api/runs/today!
    const checksRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/changes/checks`,
      headers: { cookie: cookieA },
      payload: { command: 'pnpm --filter @cake/hub test' },
    });
    expect(checksRes.statusCode).toBe(200);
    expect(checksRes.json().check.passed).toBe(true);
    expect(checksRes.json().check.exitCode).toBe(0);
    expect(checksRes.json().run.verificationTier).toBe('deterministic');
    expect(checksRes.json().run.verifiedBy).toBe('checks:exit-0');

    // Verify runs.jsonl on disk contains the deterministic entry.
    const jsonlRaw = await fs.readFile(path.join(dataDir, 'runs.jsonl'), 'utf8');
    const jsonlEntries = jsonlRaw
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as RunLogEntry);
    const checkEntry = jsonlEntries.find((e) => e.runId === checksRes.json().run.runId);
    expect(checkEntry?.verificationTier).toBe('deterministic');
    expect(checkEntry?.verifiedBy).toBe('checks:exit-0');
    expect(checkEntry?.outcome).toBe('pass');

    // Verify GET /api/threads/:id/changes now reports lastCheck.
    const changesAfterCheck = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${threadId}/changes`,
      headers: { cookie: cookieA },
    });
    expect(changesAfterCheck.json().lastCheck?.passed).toBe(true);
    expect(changesAfterCheck.json().lastCheck?.command).toBe('pnpm --filter @cake/hub test');

    // Verify /api/runs/today reflects verifiedCount=1 and verifiedPassRate=1!
    const todayRes = await hub.app.inject({
      method: 'GET',
      url: '/api/runs/today',
      headers: { cookie: cookieA },
    });
    expect(todayRes.statusCode).toBe(200);
    expect(todayRes.json().verifiedCount).toBe(1);
    expect(todayRes.json().verifiedPassRate).toBe(1);

    // 5. POST /api/threads/:id/changes/commit
    const commitRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/changes/commit`,
      headers: { cookie: cookieA },
      payload: { message: 'feat: add changes panel', files: ['src/app.ts'] },
    });
    expect(commitRes.statusCode).toBe(200);
    expect(commitRes.json().sha).toBe('deadbeef1234');
    expect(commitRes.json().summary).toBe('feat: add changes panel');
    expect(commitRes.json().snapshot.sha).toBe('snap_after_commit');
  });

  it('executes worker-backed Pi tools through ApprovalGate + RemoteExecutionEnv and parks ACP permission requests durably', async () => {
    const { hub, wsUrl, userA, cookieA } = await bootHub(true);
    const hubHttpUrl = wsUrl.replace(/^ws:/, 'http:').replace(/\/ws\/worker$/, '');

    const stateDir = await makeTempDir();
    const sandboxDir = await makeTempDir();

    const pairRes = await hub.app.inject({
      method: 'POST',
      url: '/api/workers/pair',
      headers: { cookie: cookieA },
      payload: {},
    });
    expect(pairRes.statusCode).toBe(201);
    const pairing = pairRes.json().pairing as { id: string; code: string };

    let connectedWorkerId = '';
    const worker = new CakeWorkerClient({
      stateDir,
      hubUrl: hubHttpUrl,
      workerName: 'Real Sandbox PC',
      kind: 'pc',
      rootPath: sandboxDir,
      logger: () => {},
      onConnected: (info) => {
        connectedWorkerId = info.workerId;
      },
    });
    realWorkers.push(worker);

    const pairPromise = worker.pair({
      hubUrl: hubHttpUrl,
      code: pairing.code,
      workerName: 'Real Sandbox PC',
      kind: 'pc',
      rootPath: sandboxDir,
    });

    await waitFor(async () => {
      const poll = await hub.app.inject({
        method: 'GET',
        url: `/api/workers/pair/${pairing.id}`,
        headers: { cookie: cookieA },
      });
      return poll.json().pairing?.status === 'awaiting_confirm' ? true : undefined;
    });

    const confirmRes = await hub.app.inject({
      method: 'POST',
      url: `/api/workers/pair/${pairing.id}/confirm`,
      headers: { cookie: cookieA },
      payload: { confirm: true },
    });
    expect(confirmRes.statusCode).toBe(200);
    const pairResult = await pairPromise;

    await waitFor(async () => {
      const today = await hub.app.inject({
        method: 'GET',
        url: '/api/runs/today',
        headers: { cookie: cookieA },
      });
      return today.json().onlineWorkers === 0 ? true : undefined;
    });

    const connectLoop = worker.connect();
    void connectLoop.catch(() => {});
    await waitFor(async () => (connectedWorkerId ? connectedWorkerId : undefined));

    // Create build thread attached to real CakeWorkerClient (default worker write permission is 'ask').
    const piThreadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: cookieA },
      payload: {
        title: 'Real worker Pi tools',
        environmentId: pairResult.workerId,
        model: 'cake-mock/mock-1',
        mode: 'build',
        permissionMode: 'ask',
      },
    });
    expect(piThreadRes.statusCode).toBe(201);
    const piThreadId = piThreadRes.json().thread.id as string;

    // Script: cake_write_file (parks on ApprovalGate) -> cake_read_file (auto-allowed) -> final text
    hub.piEngine.setMockResponses([
      fauxAssistantMessage(
        [fauxToolCall('cake_write_file', { path: 'notes.txt', content: 'slice 3 verified' })],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage(
        [fauxToolCall('cake_read_file', { path: 'notes.txt' })],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('File written and read back cleanly.'),
    ]);

    const msgRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${piThreadId}/messages`,
      headers: { cookie: cookieA },
      payload: { text: 'Write notes.txt and read it back.' },
    });
    expect(msgRes.statusCode).toBe(200);

    // Wait for cake_write_file to park on ApprovalGate.
    const writeApproval = await waitFor(async () => {
      const list = await hub.store.listThreadApprovals(userA.id, piThreadId);
      return list.find((a) => a.status === 'pending' && a.toolName === 'cake_write_file');
    });

    const resolveWrite = await hub.app.inject({
      method: 'POST',
      url: `/api/approvals/${writeApproval.id}/resolve`,
      headers: { cookie: cookieA },
      payload: { decision: 'allow_once', callHash: writeApproval.callHash },
    });
    expect(resolveWrite.statusCode).toBe(200);

    // Wait for full turn completion.
    const piEvents = await waitFor<ThreadEvent[]>(async () => {
      const detail = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${piThreadId}`,
        headers: { cookie: cookieA },
      });
      const list = detail.json().events as ThreadEvent[];
      return list.some((e) => e.type === 'run_completed') ? list : undefined;
    });

    expect(
      piEvents.some(
        (e) =>
          e.type === 'tool_result' &&
          e.payload.toolName === 'cake_read_file' &&
          e.payload.output === 'slice 3 verified' &&
          !e.payload.isError,
      ),
    ).toBe(true);
    const writtenContent = await fs.readFile(path.join(sandboxDir, 'notes.txt'), 'utf8');
    expect(writtenContent).toBe('slice 3 verified');

    // Now verify ACP session/request_permission also parks durably through ApprovalGate.
    const { workerId: acpWorkerId, ws: acpWs } = await pairWorker(hub, wsUrl, cookieA);
    let acpPermissionOutcome: unknown;
    acpWs.setAutoHandler((msg, w) => {
      if (msg.type === 'acp_rpc') {
        const rpc = msg.jsonRpc as { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown };
        if (rpc.method === 'initialize') {
          w.send({
            type: 'acp_rpc',
            acpSessionId: msg.acpSessionId,
            jsonRpc: { jsonrpc: '2.0', id: rpc.id, result: { protocolVersion: 1 } },
          });
        } else if (rpc.method === 'session/new') {
          w.send({
            type: 'acp_rpc',
            acpSessionId: msg.acpSessionId,
            jsonRpc: { jsonrpc: '2.0', id: rpc.id, result: { sessionId: 'acp_sess_1' } },
          });
        } else if (rpc.method === 'session/prompt') {
          w.send({
            type: 'acp_rpc',
            acpSessionId: msg.acpSessionId,
            jsonRpc: {
              jsonrpc: '2.0',
              id: 99,
              method: 'session/request_permission',
              params: {
                toolCall: {
                  name: 'bash',
                  kind: 'execute',
                  rawInput: { command: 'git push origin main' },
                },
                options: [
                  { optionId: 'opt_allow', kind: 'allow_once', name: 'Allow once' },
                  { optionId: 'opt_reject', kind: 'reject_once', name: 'Reject' },
                ],
              },
            },
          });
        } else if (rpc.id === 99) {
          acpPermissionOutcome = rpc.result;
          w.send({
            type: 'acp_rpc',
            acpSessionId: msg.acpSessionId,
            jsonRpc: { jsonrpc: '2.0', id: 3, result: { stopReason: 'end_turn' } },
          });
        }
      }
    });

    const acpThreadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: cookieA },
      payload: {
        title: 'ACP approval test',
        environmentId: acpWorkerId,
        agentEngine: 'acp:opencode',
        model: 'opencode/default',
        mode: 'build',
        permissionMode: 'ask',
      },
    });
    expect(acpThreadRes.statusCode).toBe(201);
    const acpThreadId = acpThreadRes.json().thread.id as string;

    const acpMsgRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${acpThreadId}/messages`,
      headers: { cookie: cookieA },
      payload: { text: 'Push to main' },
    });
    expect(acpMsgRes.statusCode).toBe(200);

    const acpApproval = await waitFor(async () => {
      const list = await hub.store.listThreadApprovals(userA.id, acpThreadId);
      return list.find((a) => a.status === 'pending' && a.toolName === 'bash');
    });

    const resolveAcp = await hub.app.inject({
      method: 'POST',
      url: `/api/approvals/${acpApproval.id}/resolve`,
      headers: { cookie: cookieA },
      payload: { decision: 'allow_once', callHash: acpApproval.callHash },
    });
    expect(resolveAcp.statusCode).toBe(200);

    await waitFor(async () => {
      const detail = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${acpThreadId}`,
        headers: { cookie: cookieA },
      });
      const list = detail.json().events as ThreadEvent[];
      return list.some((e) => e.type === 'run_completed') ? true : undefined;
    });

    expect(acpPermissionOutcome).toEqual({
      outcome: { outcome: 'selected', optionId: 'opt_allow' },
    });
  });
});
