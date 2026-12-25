import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type {
  HubToWorkerMessage,
  PushEventKind,
  RunLogEntry,
  ThreadEvent,
  WorkerLocalPolicySummary,
  WorkerToHubMessage,
} from '@cake/shared';
import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  checkIrreducibleFloor,
  DoomLoopBreaker,
  pruneStaleToolResults,
} from '../src/agent/context-guard.js';
import type { PushSender } from '../src/push/web-push.js';
import { createHubServer, type HubServerInstance } from '../src/server.js';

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
    allowedAcpBinaries: ['opencode', 'claude'],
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
    ws.on('close', (code) => {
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

  setAutoHandler(fn: (msg: HubToWorkerMessage, worker: MockWsWorker) => void): void {
    this.#autoHandler = fn;
  }

  send(msg: WorkerToHubMessage): void {
    this.ws.send(JSON.stringify(msg));
  }

  nextMessage(
    predicate: (msg: HubToWorkerMessage) => boolean,
    timeoutMs = 5000,
  ): Promise<HubToWorkerMessage> {
    const existingIdx = this.received.findIndex(predicate);
    if (existingIdx >= 0) {
      const [found] = this.received.splice(existingIdx, 1);
      if (found) {
        return Promise.resolve(found);
      }
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for WS message after ${timeoutMs}ms`));
      }, timeoutMs);
      this.#waiters.push({
        predicate,
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
    });
  }

  close(): void {
    this.ws.close();
  }
}

describe('Slice 4: Move Chat, Worktrees, Hooks, Context Guard, Paired Rollback, Draft Sync, VAPID Push & Docker Gate', () => {
  const tempDirs: string[] = [];
  const servers: HubServerInstance[] = [];
  const sockets: MockWsWorker[] = [];

  async function makeTempDir(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cake-hub-slice4-'));
    tempDirs.push(dir);
    return dir;
  }

  async function pairWorker(
    hub: HubServerInstance,
    wsUrl: string,
    cookie: string,
    opts: {
      name: string;
      kind?: 'pc' | 'remote';
      rootPath: string;
    },
  ): Promise<{ workerId: string; ws: MockWsWorker }> {
    const pairRes = await hub.app.inject({
      method: 'POST',
      url: '/api/workers/pair',
      headers: { cookie },
    });
    expect(pairRes.statusCode).toBe(201);
    const pairing = pairRes.json().pairing as { id: string; code: string };

    const keys = makeEd25519KeyPair();
    const ws = await MockWsWorker.connect(wsUrl);
    sockets.push(ws);

    ws.send({
      type: 'pair_hello',
      code: pairing.code,
      workerName: opts.name,
      kind: opts.kind ?? 'pc',
      platform: 'win32',
      rootPath: opts.rootPath,
      publicKeyPem: keys.publicKeyPem,
      localPolicy: baseLocalPolicy({ allowedRoots: [opts.rootPath] }),
      acpAgents: [
        {
          id: 'claude',
          label: 'Claude Code',
          binaryPath: 'claude',
          available: true,
          clientBrokerFs: true,
          clientBrokerTerminal: true,
          clientBrokerPermission: true,
          supportsMidTurnSteer: false,
        },
      ],
      mcpServers: [],
    });

    const pending = await ws.nextMessage((m) => m.type === 'pair_pending');
    expect(pending.type).toBe('pair_pending');

    const confirmRes = await hub.app.inject({
      method: 'POST',
      url: `/api/workers/pair/${pairing.id}/confirm`,
      headers: { cookie },
      payload: { confirm: true },
    });
    expect(confirmRes.statusCode).toBe(200);
    const workerId = confirmRes.json().worker.id as string;

    const confirmed = await ws.nextMessage((m) => m.type === 'pair_confirmed');
    expect(confirmed.type).toBe('pair_confirmed');

    return { workerId, ws };
  }

  async function bootHub(pushSender?: PushSender) {
    const dataDir = await makeTempDir();
    const hub = await createHubServer({
      sqlitePath: ':memory:',
      config: { dataDir, masterKey: '4'.repeat(64) },
      enableMockModel: true,
      mockTokensPerSecond: 5000,
      pushSender,
    });
    servers.push(hub);

    await hub.app.listen({ port: 0, host: '127.0.0.1' });
    const port = (hub.app.server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;
    const wsUrl = `ws://127.0.0.1:${port}/ws/worker`;

    const bootA = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/bootstrap',
      payload: { username: 'luke', password: 'luke-password-123' },
    });
    expect(bootA.statusCode).toBe(201);
    const cookieA = extractCookie(bootA.headers);
    const userIdA = bootA.json().user.id as string;

    const inviteRes = await hub.app.inject({
      method: 'POST',
      url: '/api/invites',
      headers: { cookie: cookieA },
      payload: { canUseHubDocker: false },
    });
    expect(inviteRes.statusCode).toBe(201);
    const inviteToken = inviteRes.json().invite.token as string;

    const regB = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/join',
      payload: {
        token: inviteToken,
        username: 'friend',
        password: 'friend-password-123',
      },
    });
    expect(regB.statusCode).toBe(201);
    const cookieB = extractCookie(regB.headers);
    const userIdB = regB.json().user.id as string;

    return { hub, dataDir, baseUrl, wsUrl, cookieA, userIdA, cookieB, userIdB };
  }

  afterEach(async () => {
    delete process.env.CAKE_ENABLE_HUB_DOCKER;
    for (const s of sockets.splice(0)) {
      try {
        s.close();
      } catch {
        // Ignore close errors.
      }
    }
    for (const hub of servers.splice(0)) {
      await hub.close();
    }
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('enforces DoomLoopBreaker, pruneStaleToolResults, and checkIrreducibleFloor', () => {
    // 1. DoomLoopBreaker: 3 identical consecutive failures trip; different args or success resets.
    const breaker = new DoomLoopBreaker(3);
    const argsA = { command: 'pnpm test' };
    const argsB = { command: 'pnpm lint' };

    expect(
      breaker.record('cake_run_shell', argsA, { isError: true, output: 'Exit code 1 at 2026-12-25T06:00:00Z' }),
    ).toMatchObject({ tripped: false, count: 1 });
    expect(
      breaker.record('cake_run_shell', argsA, { isError: true, output: 'Exit code 1 at 2026-12-25T06:01:00Z' }),
    ).toMatchObject({ tripped: false, count: 2 });

    // Different args resets count back to 1.
    expect(
      breaker.record('cake_run_shell', argsB, { isError: true, output: 'Lint failed' }),
    ).toMatchObject({ tripped: false, count: 1 });

    // Success resets completely.
    expect(
      breaker.record('cake_run_shell', argsB, { isError: false, output: 'ok' }),
    ).toMatchObject({ tripped: false, count: 0 });

    // 3 identical consecutive failures trip the circuit breaker.
    expect(
      breaker.record('cake_run_shell', argsA, { isError: true, output: 'Exit code 1' }),
    ).toMatchObject({ tripped: false, count: 1 });
    expect(
      breaker.record('cake_run_shell', argsA, { isError: true, output: 'Exit code 1' }),
    ).toMatchObject({ tripped: false, count: 2 });
    const third = breaker.record('cake_run_shell', argsA, {
      isError: true,
      output: 'Exit code 1',
    });
    expect(third.tripped).toBe(true);
    expect(third.count).toBe(3);
    expect(third.guidance).toContain('Same tool call failed 3 times consecutively');

    // 2. pruneStaleToolResults: collapses >maxChars older than keepRecentTurns, keeps recent & small.
    const bigPayload = `FAIL src/app.test.ts\n${'detail line\n'.repeat(300)}`;
    const entries = [
      { role: 'user', content: 'Turn 1' },
      { role: 'toolResult', toolName: 'cake_run_shell', output: bigPayload, isError: true, exitCode: 1 },
      { role: 'user', content: 'Turn 2' },
      { role: 'toolResult', toolName: 'cake_read_file', output: 'short content', isError: false },
      { role: 'user', content: 'Turn 3' },
      { role: 'toolResult', toolName: 'cake_run_shell', output: bigPayload, isError: false, exitCode: 0 },
      { role: 'user', content: 'Turn 4' },
      { role: 'user', content: 'Turn 5' },
      { role: 'user', content: 'Turn 6' },
      { role: 'toolResult', toolName: 'cake_run_shell', output: bigPayload, isError: false, exitCode: 0 },
    ];

    const pruned = pruneStaleToolResults(entries, { maxChars: 2000, keepRecentTurns: 4 });
    // Turns 3..6 are within keepRecentTurns=4 (maxTurn=6, cutoff=2), so Turn 1 big payload is pruned!
    expect(pruned.prunedCount).toBe(1);
    expect(pruned.savedChars).toBeGreaterThan(2000);
    expect(pruned.entries[1]?.output).toContain('[pruned tool_result: cake_run_shell (exit=1');
    expect(pruned.entries[1]?.output).toContain('FAIL src/app.test.ts');
    // Turn 2 small payload untouched, Turn 3 & 6 recent payloads untouched.
    expect(pruned.entries[3]?.output).toBe('short content');
    expect(pruned.entries[5]?.output).toBe(bigPayload);
    expect(pruned.entries[9]?.output).toBe(bigPayload);

    // 3. checkIrreducibleFloor: enforces (system + pinned + schemas) < 0.65 * contextWindow.
    const okFloor = checkIrreducibleFloor({
      systemTokens: 10_000,
      pinnedTokens: 15_000,
      schemaTokens: 5_000,
      contextWindow: 100_000,
    });
    expect(okFloor.ok).toBe(true);
    expect(okFloor.ratio).toBeCloseTo(0.3);
    expect(okFloor.budgetRemaining).toBe(35_000);

    const overflowFloor = checkIrreducibleFloor({
      systemTokens: 40_000,
      pinnedTokens: 20_000,
      schemaTokens: 10_000,
      contextWindow: 100_000,
    });
    expect(overflowFloor.ok).toBe(false);
    expect(overflowFloor.ratio).toBeCloseTo(0.7);
    expect(overflowFloor.budgetRemaining).toBe(0);
  });

  it('moves chat across workers via git bundle transfer + worktree + agent fallback, and moves to null', async () => {
    const { hub, wsUrl, cookieA } = await bootHub();
    const { workerId: pcId, ws: pcWs } = await pairWorker(hub, wsUrl, cookieA, {
      name: 'Luke PC',
      kind: 'pc',
      rootPath: 'C:\\projects\\app',
    });
    const { workerId: vpsId, ws: vpsWs } = await pairWorker(hub, wsUrl, cookieA, {
      name: 'Remote VPS',
      kind: 'remote',
      rootPath: '/srv/app',
    });

    const exportedFromPaths: Array<string | undefined> = [];
    const importedPayloads: Array<{
      baseSha: string;
      bundleBase64: string;
      workspacePath?: string;
    }> = [];
    const createdWorktrees: Array<{ worktreeId: string }> = [];
    const changesWorkspacePaths: Array<string | undefined> = [];

    pcWs.setAutoHandler((msg, w) => {
      if (msg.type === 'worktree_create') {
        createdWorktrees.push({ worktreeId: msg.worktreeId });
        w.send({
          type: 'worktree_create_result',
          requestId: msg.requestId,
          ok: true,
          worktree: {
            id: msg.worktreeId,
            path: `C:\\projects\\app\\.cake-worktrees\\${msg.worktreeId}`,
            branch: `cake/${msg.worktreeId}`,
            headSha: 'abc111',
            isMain: false,
          },
        });
      } else if (msg.type === 'worktree_list') {
        w.send({
          type: 'worktree_list_result',
          requestId: msg.requestId,
          ok: true,
          worktrees: [
            {
              id: 'main',
              path: 'C:\\projects\\app',
              branch: 'main',
              headSha: 'abc111',
              isMain: true,
            },
          ],
        });
      } else if (msg.type === 'worktree_remove') {
        w.send({
          type: 'worktree_remove_result',
          requestId: msg.requestId,
          ok: true,
        });
      } else if (msg.type === 'changes_diff') {
        changesWorkspacePaths.push(msg.workspacePath);
        w.send({
          type: 'changes_diff_result',
          requestId: msg.requestId,
          ok: true,
          diff: {
            files: [],
            totalAdded: 0,
            totalRemoved: 0,
            truncated: false,
            skippedLargeFiles: [],
            isGitRepo: true,
            branch: 'cake/wt-1',
          },
        });
      } else if (msg.type === 'snapshot_list') {
        changesWorkspacePaths.push(msg.workspacePath);
        w.send({
          type: 'snapshot_list_result',
          requestId: msg.requestId,
          ok: true,
          snapshots: [],
        });
      } else if (msg.type === 'git_bundle_export') {
        exportedFromPaths.push(msg.workspacePath);
        w.send({
          type: 'git_bundle_export_result',
          requestId: msg.requestId,
          ok: true,
          bundle: {
            baseSha: 'base_sha_123',
            branch: 'cake/wt-1',
            bundleBase64: Buffer.from('MOCK_GIT_BUNDLE_BYTES', 'utf8').toString('base64'),
            sizeBytes: 21,
            hasChanges: true,
            skippedLargeFiles: [],
          },
        });
      }
    });

    vpsWs.setAutoHandler((msg, w) => {
      if (msg.type === 'worktree_create') {
        w.send({
          type: 'worktree_create_result',
          requestId: msg.requestId,
          ok: true,
          worktree: {
            id: msg.worktreeId,
            path: `/srv/app/.cake-worktrees/${msg.worktreeId}`,
            branch: `cake/${msg.worktreeId}`,
            headSha: 'base_sha_123',
            isMain: false,
          },
        });
      } else if (msg.type === 'git_bundle_import') {
        importedPayloads.push({
          baseSha: msg.baseSha,
          bundleBase64: msg.bundleBase64,
          workspacePath: msg.workspacePath,
        });
        w.send({
          type: 'git_bundle_import_result',
          requestId: msg.requestId,
          ok: true,
          appliedFilesCount: 3,
        });
      }
    });

    // Create thread on PC with isolated git worktree + ACP Claude engine.
    const createRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: cookieA },
      payload: {
        title: 'Parallel Feature',
        environmentId: pcId,
        useWorktree: true,
        agentEngine: 'acp:claude',
        model: 'claude-sonnet-4-5',
        mode: 'build',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const createdThread = createRes.json().thread as {
      id: string;
      worktreePath: string;
      agentEngine: string;
    };
    expect(createdThread.worktreePath).toContain('.cake-worktrees');
    expect(createdWorktrees).toHaveLength(1);

    // Worktrees list & delete routes work.
    const listWt = await hub.app.inject({
      method: 'GET',
      url: `/api/workers/${pcId}/worktrees`,
      headers: { cookie: cookieA },
    });
    expect(listWt.statusCode).toBe(200);
    expect(listWt.json().worktrees).toHaveLength(1);

    const delWt = await hub.app.inject({
      method: 'DELETE',
      url: `/api/workers/${pcId}/worktrees/wt-old`,
      headers: { cookie: cookieA },
    });
    expect(delWt.statusCode).toBe(200);

    // /api/threads/:id/changes passes thread.worktreePath as workspacePath.
    const changesRes = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${createdThread.id}/changes`,
      headers: { cookie: cookieA },
    });
    expect(changesRes.statusCode).toBe(200);
    expect(changesWorkspacePaths).toEqual([
      createdThread.worktreePath,
      createdThread.worktreePath,
    ]);

    // Move thread from PC (acp:claude) -> Remote VPS (pi) with git bundle transfer + target worktree.
    const moveRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${createdThread.id}/move`,
      headers: { cookie: cookieA },
      payload: {
        targetEnvironmentId: vpsId,
        transferChanges: true,
        useWorktree: true,
        nextAgentEngine: 'pi',
        nextModel: 'cake-mock/mock-1',
      },
    });
    expect(moveRes.statusCode).toBe(200);
    const moveBody = moveRes.json();
    expect(moveBody.transferredChanges).toBe(true);
    expect(moveBody.thread.environmentId).toBe(vpsId);
    expect(moveBody.thread.environmentLabel).toBe('Remote VPS');
    expect(moveBody.thread.agentEngine).toBe('pi');
    expect(moveBody.thread.model).toBe('cake-mock/mock-1');
    expect(moveBody.worktreePath).toContain('/srv/app/.cake-worktrees/');

    expect(exportedFromPaths).toEqual([createdThread.worktreePath]);
    expect(importedPayloads).toHaveLength(1);
    expect(importedPayloads[0]).toMatchObject({
      baseSha: 'base_sha_123',
      bundleBase64: Buffer.from('MOCK_GIT_BUNDLE_BYTES', 'utf8').toString('base64'),
      workspacePath: moveBody.worktreePath,
    });

    // Move to `null` (No Environment) clears environmentId & worktreePath cleanly.
    const moveNullRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${createdThread.id}/move`,
      headers: { cookie: cookieA },
      payload: {
        targetEnvironmentId: null,
        transferChanges: true,
      },
    });
    expect(moveNullRes.statusCode).toBe(200);
    expect(moveNullRes.json().transferredChanges).toBe(false);
    expect(moveNullRes.json().transferWarning).toContain('No Environment');
    expect(moveNullRes.json().thread.environmentId).toBeNull();
    expect(moveNullRes.json().thread.environmentLabel).toBe('No Environment');
    expect(moveNullRes.json().thread.worktreePath).toBeNull();
  });

  it('supports paired Snapshot + Chat Rollback (rewindToSeq), thread_rewound SSE, and deterministic hooks', async () => {
    const { hub, baseUrl, wsUrl, cookieA } = await bootHub();
    const { workerId, ws } = await pairWorker(hub, wsUrl, cookieA, {
      name: 'Hook PC',
      rootPath: 'C:\\projects\\hooks',
    });

    const recordedSnapshots: Array<{ eventSeq?: number | null; sha: string }> = [];
    const hookCalls: Array<{ hook: string; changedPath?: string }> = [];
    let stopCheckPassed = true;

    ws.setAutoHandler((msg, w) => {
      if (msg.type === 'hook_run') {
        hookCalls.push({ hook: msg.hook, changedPath: msg.changedPath });
        w.send({
          type: 'hook_run_result',
          requestId: msg.requestId,
          ok: true,
          ran: true,
          result: {
            hook: msg.hook,
            command: msg.hook === 'postEdit' ? 'prettier --check' : 'pnpm test',
            exitCode: msg.hook === 'stopCheck' && !stopCheckPassed ? 1 : 0,
            passed: msg.hook === 'stopCheck' ? stopCheckPassed : true,
            durationMs: 12,
            output:
              msg.hook === 'stopCheck' && !stopCheckPassed
                ? '1 test failed'
                : `${msg.hook} ok`,
          },
        });
      } else if (msg.type === 'snapshot_take') {
        const sha = `snap_${recordedSnapshots.length + 1}`;
        recordedSnapshots.push({ eventSeq: msg.eventSeq, sha });
        w.send({
          type: 'snapshot_take_result',
          requestId: msg.requestId,
          ok: true,
          snapshot: {
            sha,
            label: msg.label,
            threadId: msg.threadId ?? null,
            turnNumber: msg.turnNumber ?? null,
            eventSeq: msg.eventSeq ?? null,
            createdAt: new Date().toISOString(),
            changedFilesCount: 1,
            skippedLargeFiles: [],
          },
        });
      } else if (msg.type === 'snapshot_restore') {
        w.send({
          type: 'snapshot_restore_result',
          requestId: msg.requestId,
          ok: true,
          restoredSha: msg.sha,
          undoSnapshot: {
            sha: 'undo_before_rewind',
            label: 'Undo before restore',
            threadId: msg.threadId ?? null,
            turnNumber: null,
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
        title: 'Rollback & Hooks',
        environmentId: workerId,
        model: 'cake-mock/mock-1',
        mode: 'build',
        permissionMode: 'yolo',
      },
    });
    const threadId = threadRes.json().thread.id as string;

    // Connect SSE to observe `thread_rewound`.
    const abortSse = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/events/stream?afterSeq=0`, {
      headers: { cookie: cookieA },
      signal: abortSse.signal,
    });
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let sseBuf = '';
    const readUntil = async (needle: string) => {
      const deadline = Date.now() + 8000;
      while (!sseBuf.includes(needle)) {
        if (Date.now() > deadline) {
          throw new Error(`SSE missing "${needle}": ${sseBuf}`);
        }
        const { value, done } = await reader.read();
        if (done) break;
        sseBuf += decoder.decode(value, { stream: true });
      }
    };

    // Turn 1 passes stopCheck -> records deterministic verificationTier & snapshot with eventSeq.
    hub.piEngine.setMockResponses([fauxAssistantMessage('Turn 1 complete.')]);
    const turn1Res = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/messages`,
      headers: { cookie: cookieA },
      payload: { text: 'Do turn 1' },
    });
    expect(turn1Res.statusCode).toBe(200);
    const run1Id = turn1Res.json().runId as string;

    await waitFor(async () => {
      const detail = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${threadId}`,
        headers: { cookie: cookieA },
      });
      const events = detail.json().events as ThreadEvent[];
      return events.find((e) => e.type === 'run_completed' && e.payload.runId === run1Id);
    });

    expect(recordedSnapshots).toHaveLength(1);
    const turn1Seq = recordedSnapshots[0]!.eventSeq!;
    expect(turn1Seq).toBeGreaterThan(0);
    expect(hookCalls.some((h) => h.hook === 'stopCheck')).toBe(true);

    // Check runs.jsonl recorded deterministic stopCheck verification.
    const runsRaw = await fs.readFile(hub.runsLogger.jsonlPath, 'utf8');
    const run1Log = JSON.parse(runsRaw.trim().split('\n')[0]!) as RunLogEntry;
    expect(run1Log.verificationTier).toBe('deterministic');
    expect(run1Log.verifiedBy).toBe('hook:stopCheck:exit-0');
    expect(run1Log.outcome).toBe('pass');

    // Turn 2: fail stopCheck -> run marks outcome 'fail' deterministically.
    stopCheckPassed = false;
    hub.piEngine.setMockResponses([fauxAssistantMessage('Turn 2 edits.')]);
    const turn2Res = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/messages`,
      headers: { cookie: cookieA },
      payload: { text: 'Do turn 2' },
    });
    const run2Id = turn2Res.json().runId as string;

    const eventsAfterTurn2 = await waitFor(async () => {
      const detail = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${threadId}`,
        headers: { cookie: cookieA },
      });
      const events = detail.json().events as ThreadEvent[];
      return events.some((e) => e.type === 'run_failed' && e.payload.runId === run2Id)
        ? events
        : undefined;
    });
    expect(eventsAfterTurn2.some((e) => e.seq > turn1Seq)).toBe(true);

    // Restore snapshot 1 WITH rewindToSeq -> deletes all events after turn1Seq and emits thread_rewound!
    const restoreRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/snapshots/${recordedSnapshots[0]!.sha}/restore`,
      headers: { cookie: cookieA },
      payload: { rewindToSeq: turn1Seq },
    });
    expect(restoreRes.statusCode).toBe(200);
    expect(restoreRes.json().restoredSha).toBe(recordedSnapshots[0]!.sha);
    expect(restoreRes.json().rewindToSeq).toBe(turn1Seq);
    expect(restoreRes.json().deletedEventsCount).toBeGreaterThan(0);

    await readUntil('event: thread_rewound');
    expect(sseBuf).toContain(`"rewindToSeq":${turn1Seq}`);

    const afterRewind = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${threadId}`,
      headers: { cookie: cookieA },
    });
    const remainingEvents = afterRewind.json().events as ThreadEvent[];
    expect(remainingEvents.every((e) => e.seq <= turn1Seq)).toBe(true);
    expect(remainingEvents.some((e) => e.type === 'run_failed')).toBe(false);

    abortSse.abort();
    await reader.cancel().catch(() => undefined);
  });

  it('syncs composer drafts across devices via PUT/GET + draft_updated SSE with strict userId isolation', async () => {
    const { hub, baseUrl, cookieA, cookieB } = await bootHub();

    const threadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: cookieA },
      payload: { title: 'Draft Sync Thread' },
    });
    const threadId = threadRes.json().thread.id as string;

    // Initial GET returns empty draft.
    const emptyDraft = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${threadId}/draft`,
      headers: { cookie: cookieA },
    });
    expect(emptyDraft.statusCode).toBe(200);
    expect(emptyDraft.json().draft.text).toBe('');

    // Connect SSE for user A and user B.
    const abortA = new AbortController();
    const abortB = new AbortController();
    const sseA = await fetch(`${baseUrl}/api/events/stream?afterSeq=0`, {
      headers: { cookie: cookieA },
      signal: abortA.signal,
    });
    const sseB = await fetch(`${baseUrl}/api/events/stream?afterSeq=0`, {
      headers: { cookie: cookieB },
      signal: abortB.signal,
    });
    const readerA = sseA.body!.getReader();
    const readerB = sseB.body!.getReader();
    const decoder = new TextDecoder();
    let bufA = '';
    let bufB = '';

    // User B cannot read or write User A's draft (404).
    const forbiddenGet = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${threadId}/draft`,
      headers: { cookie: cookieB },
    });
    expect(forbiddenGet.statusCode).toBe(404);

    const forbiddenPut = await hub.app.inject({
      method: 'PUT',
      url: `/api/threads/${threadId}/draft`,
      headers: { cookie: cookieB },
      payload: { text: 'stolen draft' },
    });
    expect(forbiddenPut.statusCode).toBe(404);

    // User A saves a draft -> persisted + broadcast via SSE `draft_updated`.
    const putRes = await hub.app.inject({
      method: 'PUT',
      url: `/api/threads/${threadId}/draft`,
      headers: { cookie: cookieA },
      payload: { text: 'WIP message from phone', lastReadSeq: 4 },
    });
    expect(putRes.statusCode).toBe(200);
    expect(putRes.json().draft).toMatchObject({
      threadId,
      text: 'WIP message from phone',
      lastReadSeq: 4,
    });

    const deadline = Date.now() + 5000;
    while (!bufA.includes('event: draft_updated')) {
      if (Date.now() > deadline) {
        throw new Error(`Did not receive draft_updated SSE: ${bufA}`);
      }
      const { value, done } = await readerA.read();
      if (done) break;
      bufA += decoder.decode(value, { stream: true });
    }
    expect(bufA).toContain('WIP message from phone');

    // Read any initial frames on User B's SSE and verify User A's draft did NOT leak.
    const { value: valB } = await readerB.read();
    if (valB) {
      bufB += decoder.decode(valB, { stream: true });
    }
    expect(bufB).not.toContain('WIP message from phone');

    // Reload via GET returns saved draft.
    const getRes = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${threadId}/draft`,
      headers: { cookie: cookieA },
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json().draft.text).toBe('WIP message from phone');
    expect(getRes.json().draft.lastReadSeq).toBe(4);

    abortA.abort();
    abortB.abort();
    await readerA.cancel().catch(() => undefined);
    await readerB.cancel().catch(() => undefined);
  });

  it('delivers VAPID Web Push strictly on high-signal events (<4 KB) and auto-prunes 410 Gone subscriptions', async () => {
    const delivered: Array<{
      endpoint: string;
      payload: string;
      payloadBytes: number;
    }> = [];

    const mockSender: PushSender = async (sub, payload) => {
      if (sub.endpoint.includes('expired')) {
        const err = Object.assign(new Error('Gone'), { statusCode: 410 });
        throw err;
      }
      const payloadStr = typeof payload === 'string' ? payload : String(payload ?? '');
      delivered.push({
        endpoint: sub.endpoint,
        payload: payloadStr,
        payloadBytes: Buffer.byteLength(payloadStr, 'utf8'),
      });
      return { statusCode: 201, body: '', headers: {} };
    };

    const { hub, cookieA, userIdA, cookieB } = await bootHub(mockSender);

    // 1. Fetch VAPID public key.
    const keyRes = await hub.app.inject({
      method: 'GET',
      url: '/api/push/vapid-public-key',
      headers: { cookie: cookieA },
    });
    expect(keyRes.statusCode).toBe(200);
    expect(typeof keyRes.json().publicKey).toBe('string');
    expect((keyRes.json().publicKey as string).length).toBeGreaterThan(20);

    // 2. Subscribe valid endpoint + expired endpoint for User A.
    const subValid = await hub.app.inject({
      method: 'POST',
      url: '/api/push/subscribe',
      headers: { cookie: cookieA },
      payload: {
        endpoint: 'https://push.example.test/sub-active',
        keys: { p256dh: 'BOr7_valid_p256dh_key', auth: 'valid_auth_secret' },
      },
    });
    expect(subValid.statusCode).toBe(201);

    const subExpired = await hub.app.inject({
      method: 'POST',
      url: '/api/push/subscribe',
      headers: { cookie: cookieA },
      payload: {
        endpoint: 'https://push.example.test/sub-expired',
        keys: { p256dh: 'BOr7_expired_p256dh', auth: 'expired_auth' },
      },
    });
    expect(subExpired.statusCode).toBe(201);

    // User B cannot see User A's subscriptions.
    const listB = await hub.app.inject({
      method: 'GET',
      url: '/api/push/subscriptions',
      headers: { cookie: cookieB },
    });
    expect(listB.statusCode).toBe(200);
    expect(listB.json().subscriptions).toHaveLength(0);

    // 3. Fire a high-signal notification with >4 KB body -> truncated <4 KB & expired 410 pruned!
    const hugeBody = 'Z'.repeat(8000);
    const notifyRes = await hub.webPush.notify(userIdA, 'run_completed', {
      threadId: 'thr_123',
      title: 'Run finished',
      body: hugeBody,
    });
    expect(notifyRes.sent).toBe(1);
    expect(notifyRes.pruned).toBe(1);
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.payloadBytes).toBeLessThan(4096);
    expect(JSON.parse(delivered[0]!.payload).kind).toBe('run_completed');

    // Confirm expired endpoint was auto-pruned from DB!
    const listA = await hub.app.inject({
      method: 'GET',
      url: '/api/push/subscriptions',
      headers: { cookie: cookieA },
    });
    expect(listA.json().subscriptions).toHaveLength(1);
    expect(listA.json().subscriptions[0].endpoint).toBe(
      'https://push.example.test/sub-active',
    );

    // 4. Non-high-signal event kinds are strictly rejected/skipped.
    const skipped = await hub.webPush.notify(
      userIdA,
      'assistant_delta' as unknown as PushEventKind,
      {
        threadId: 'thr_123',
        title: 'Delta',
        body: 'Should never push',
      },
    );
    expect(skipped.skipped).toBe(true);
    expect(delivered).toHaveLength(1);

    // 5. Real PiEngine run_completed + plan_ready triggers webPush automatically.
    const threadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: cookieA },
      payload: {
        title: 'Push Trigger Thread',
        model: 'cake-mock/mock-1',
        mode: 'plan',
      },
    });
    const threadId = threadRes.json().thread.id as string;
    hub.piEngine.setMockResponses([
      fauxAssistantMessage(
        [
          fauxToolCall('cake_propose_plan', {
            summary: 'Implement push alerts',
            steps: [{ title: 'Step 1' }],
          }),
        ],
        { stopReason: 'toolUse' },
      ),
    ]);

    await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/messages`,
      headers: { cookie: cookieA },
      payload: { text: 'Plan it' },
    });

    await waitFor(async () => {
      return delivered.find((d) => JSON.parse(d.payload).kind === 'plan_ready');
    });

    // Unsubscribe works cleanly.
    const delRes = await hub.app.inject({
      method: 'DELETE',
      url: '/api/push/subscribe',
      headers: { cookie: cookieA },
      payload: { endpoint: 'https://push.example.test/sub-active' },
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json().deleted).toBe(true);
  });

  it('gates Optional Hub Docker Sandbox with canUseHubDocker (403) and CAKE_ENABLE_HUB_DOCKER (503)', async () => {
    const { hub, cookieA, cookieB } = await bootHub();

    // Non-docker friend gets canUseHubDocker: false and 403 on POST /api/workers/docker.
    const statusB = await hub.app.inject({
      method: 'GET',
      url: '/api/workers/docker/status',
      headers: { cookie: cookieB },
    });
    expect(statusB.statusCode).toBe(200);
    expect(statusB.json()).toEqual({
      enabled: false,
      dockerAvailable: false,
      canUseHubDocker: false,
    });

    const postB = await hub.app.inject({
      method: 'POST',
      url: '/api/workers/docker',
      headers: { cookie: cookieB },
    });
    expect(postB.statusCode).toBe(403);

    // Admin has canUseHubDocker: true, but CAKE_ENABLE_HUB_DOCKER is off -> honest 503.
    const statusA = await hub.app.inject({
      method: 'GET',
      url: '/api/workers/docker/status',
      headers: { cookie: cookieA },
    });
    expect(statusA.statusCode).toBe(200);
    expect(statusA.json()).toEqual({
      enabled: false,
      dockerAvailable: false,
      canUseHubDocker: true,
    });

    const postA = await hub.app.inject({
      method: 'POST',
      url: '/api/workers/docker',
      headers: { cookie: cookieA },
    });
    expect(postA.statusCode).toBe(503);
    expect(postA.json().code).toBe('DOCKER_DISABLED');
  });
});
