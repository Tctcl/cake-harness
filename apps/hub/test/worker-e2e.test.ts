import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import {
  CakeWorkerClient,
  loadOrCreatePolicy,
  savePolicy,
  saveWorkerIdentity,
} from '@cake/worker';
import { afterEach, describe, expect, it } from 'vitest';
import { createHubServer, type HubServerInstance } from '../src/server.js';

function extractCookie(headers: Record<string, string | string[] | number | undefined>): string {
  const raw = headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  for (const item of list) {
    const match = /^cake_session=([^;]+)/.exec(item);
    if (match?.[1]) {
      return `cake_session=${match[1]}`;
    }
  }
  throw new Error('Missing cake_session cookie');
}

async function waitFor<T>(
  check: () => Promise<T | undefined>,
  timeoutMs = 8_000,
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

describe('Cross-Package E2E: @cake/worker CakeWorkerClient <-> @cake/hub WorkerGateway', () => {
  const tempDirs: string[] = [];
  const servers: HubServerInstance[] = [];
  const workers: CakeWorkerClient[] = [];

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  async function bootHub() {
    const dataDir = await makeTempDir('cake-e2e-hub-');
    const hub = await createHubServer({
      sqlitePath: ':memory:',
      config: { dataDir, masterKey: 'e'.repeat(64), host: '127.0.0.1', port: 0 },
      enableMockModel: true,
    });
    servers.push(hub);

    await hub.app.listen({ host: '127.0.0.1', port: 0 });
    const addr = hub.app.server.address() as AddressInfo;
    const hubUrl = `http://127.0.0.1:${addr.port}`;

    const boot = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/bootstrap',
      payload: { username: 'alice', password: 'alice-password-123' },
    });
    expect(boot.statusCode).toBe(201);
    const cookie = extractCookie(boot.headers);
    const userId = boot.json().user.id as string;

    return { hub, hubUrl, cookie, userId, dataDir };
  }

  async function pairAndConnectWorker(options: {
    hub: HubServerInstance;
    hubUrl: string;
    cookie: string;
    workerName?: string;
  }) {
    const stateDir = await makeTempDir('cake-e2e-wkr-state-');
    const sandboxDir = await makeTempDir('cake-e2e-sandbox-');

    const pairCreateRes = await options.hub.app.inject({
      method: 'POST',
      url: '/api/workers/pair',
      headers: { cookie: options.cookie },
      payload: {},
    });
    expect(pairCreateRes.statusCode).toBe(201);
    const pairing = pairCreateRes.json().pairing as {
      id: string;
      code: string;
      hubFingerprint: string;
    };

    let connectedResolve!: (info: { workerId: string; pausedAll: boolean }) => void;
    const connectedPromise = new Promise<{ workerId: string; pausedAll: boolean }>((resolve) => {
      connectedResolve = resolve;
    });

    const worker = new CakeWorkerClient({
      stateDir,
      hubUrl: options.hubUrl,
      workerName: options.workerName ?? 'Test PC',
      kind: 'pc',
      rootPath: sandboxDir,
      logger: () => {},
      onConnected: (info) => connectedResolve(info),
    });
    workers.push(worker);

    const pairPromise = worker.pair({
      hubUrl: options.hubUrl,
      code: pairing.code,
      workerName: options.workerName ?? 'Test PC',
      kind: 'pc',
      rootPath: sandboxDir,
    });

    await waitFor(async () => {
      const poll = await options.hub.app.inject({
        method: 'GET',
        url: `/api/workers/pair/${pairing.id}`,
        headers: { cookie: options.cookie },
      });
      if (poll.statusCode !== 200) {
        return undefined;
      }
      const p = poll.json().pairing as { status: string };
      return p.status === 'awaiting_confirm' ? p : undefined;
    });

    const confirmRes = await options.hub.app.inject({
      method: 'POST',
      url: `/api/workers/pair/${pairing.id}/confirm`,
      headers: { cookie: options.cookie },
      payload: { confirm: true },
    });
    expect(confirmRes.statusCode).toBe(200);

    const pairResult = await pairPromise;

    const connectLoop = worker.connect();
    void connectLoop.catch(() => {});
    const connectedInfo = await connectedPromise;

    return {
      worker,
      stateDir,
      sandboxDir,
      pairing,
      pairResult,
      connectedInfo,
      connectLoop,
    };
  }

  afterEach(async () => {
    for (const w of workers.splice(0)) {
      await w.stop();
    }
    for (const srv of servers.splice(0)) {
      await srv.close();
    }
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
    }
  });

  it('completes real pairing, mutual Ed25519 pinning, signed reconnect, and reports onlineWorkers', async () => {
    const { hub, hubUrl, cookie } = await bootHub();
    const stateDir = await makeTempDir('cake-e2e-wkr-state-');
    const sandboxDir = await makeTempDir('cake-e2e-sandbox-');

    const pairRes = await hub.app.inject({
      method: 'POST',
      url: '/api/workers/pair',
      headers: { cookie },
      payload: {},
    });
    expect(pairRes.statusCode).toBe(201);
    const pairing = pairRes.json().pairing as {
      id: string;
      code: string;
      hubFingerprint: string;
    };

    let connectedInfo: { workerId: string; pausedAll: boolean } | undefined;
    const worker = new CakeWorkerClient({
      stateDir,
      hubUrl,
      workerName: 'Test PC',
      kind: 'pc',
      rootPath: sandboxDir,
      logger: () => {},
      onConnected: (info) => {
        connectedInfo = info;
      },
    });
    workers.push(worker);

    // Pair concurrently while polling Hub pairing status & confirming.
    const pairPromise = worker.pair({
      hubUrl,
      code: pairing.code,
      workerName: 'Test PC',
      kind: 'pc',
      rootPath: sandboxDir,
    });

    const awaiting = await waitFor(async () => {
      const poll = await hub.app.inject({
        method: 'GET',
        url: `/api/workers/pair/${pairing.id}`,
        headers: { cookie },
      });
      expect(poll.statusCode).toBe(200);
      const session = poll.json().pairing as { status: string; pendingWorker?: { name: string } };
      return session.status === 'awaiting_confirm' ? session : undefined;
    });
    expect(awaiting.pendingWorker?.name).toBe('Test PC');

    const confirmRes = await hub.app.inject({
      method: 'POST',
      url: `/api/workers/pair/${pairing.id}/confirm`,
      headers: { cookie },
      payload: { confirm: true },
    });
    expect(confirmRes.statusCode).toBe(200);

    const pairResult = await pairPromise;
    expect(pairResult.workerId).toBeTruthy();
    expect(pairResult.hubFingerprint).toBe(hub.workerGateway.hubFingerprint);
    expect(pairResult.hubFingerprint).toBe(pairing.hubFingerprint);

    // Pairing socket closes asynchronously after confirmation; wait for it to drop offline before connect().
    await waitFor(async () => {
      const beforeConnectToday = await hub.app.inject({
        method: 'GET',
        url: '/api/runs/today',
        headers: { cookie },
      });
      expect(beforeConnectToday.statusCode).toBe(200);
      return beforeConnectToday.json().onlineWorkers === 0 ? true : undefined;
    });

    // Reconnect using Ed25519 signed challenge-response.
    const connectLoop = worker.connect();
    void connectLoop.catch(() => {});

    await waitFor(async () => connectedInfo);
    expect(connectedInfo?.workerId).toBe(pairResult.workerId);
    expect(connectedInfo?.pausedAll).toBe(false);

    const todayRes = await hub.app.inject({
      method: 'GET',
      url: '/api/runs/today',
      headers: { cookie },
    });
    expect(todayRes.statusCode).toBe(200);
    expect(todayRes.json().onlineWorkers).toBe(1);

    const workersRes = await hub.app.inject({
      method: 'GET',
      url: '/api/workers',
      headers: { cookie },
    });
    expect(workersRes.statusCode).toBe(200);
    const list = workersRes.json().workers as Array<{ id: string; status: string; name: string }>;
    expect(list).toHaveLength(1);
    expect(list[0]?.id).toBe(pairResult.workerId);
    expect(list[0]?.name).toBe('Test PC');
    expect(list[0]?.status).toBe('online');
  });

  it('executes real pi-env RemoteExecutionEnv ops inside sandbox and rejects outside reads with activity log', async () => {
    const { hub, hubUrl, cookie, userId } = await bootHub();
    const { sandboxDir, pairResult } = await pairAndConnectWorker({ hub, hubUrl, cookie });

    const outsideDir = await makeTempDir('cake-e2e-outside-');
    const helloPath = path.join(sandboxDir, 'hello.txt');
    const secretPath = path.join(outsideDir, 'secret.txt');
    const secretContent = 'TOP_SECRET_OUTSIDE_SANDBOX';

    await fs.writeFile(helloPath, 'hello from cake sandbox', 'utf8');
    await fs.writeFile(secretPath, secretContent, 'utf8');

    const remoteEnv = await hub.workerGateway.openRemoteEnv(
      userId,
      pairResult.workerId,
      sandboxDir,
    );

    try {
      const readInside = await remoteEnv.readTextFile(helloPath, BACKGROUND_CONTEXT);
      expect(readInside.ok).toBe(true);
      if (readInside.ok) {
        expect(readInside.value).toBe('hello from cake sandbox');
      }

      const listed = await remoteEnv.listFiles(sandboxDir, undefined, BACKGROUND_CONTEXT);
      expect(listed.ok).toBe(true);
      if (listed.ok) {
        expect(listed.value.entries.some((e) => e.path === 'hello.txt')).toBe(true);
      }

      const readOutside = await remoteEnv.readTextFile(secretPath, BACKGROUND_CONTEXT);
      expect(readOutside.ok).toBe(false);
      expect(JSON.stringify(readOutside)).not.toContain(secretContent);

      const deniedEntry = await waitFor(async () => {
        const actRes = await hub.app.inject({
          method: 'GET',
          url: `/api/workers/activity?workerId=${encodeURIComponent(pairResult.workerId)}`,
          headers: { cookie },
        });
        expect(actRes.statusCode).toBe(200);
        const entries = actRes.json().activity as Array<{
          agent: string;
          kind: string;
          details: string;
          result: string;
          allowed: boolean;
        }>;
        return entries.find(
          (e) =>
            e.agent === 'pi-env' &&
            e.kind === 'policy' &&
            e.allowed === false &&
            e.details.includes('secret.txt'),
        );
      });
      expect(deniedEntry.result).toContain('outside allowedRoots');
    } finally {
      await remoteEnv.cleanup(BACKGROUND_CONTEXT);
    }
  });

  it('bridges local MCP tools over allowLocalMcpBridge and enforces Sacred Zone #3 permissions', async () => {
    const { hub, hubUrl, cookie } = await bootHub();
    const { worker, stateDir, sandboxDir, pairResult } = await pairAndConnectWorker({
      hub,
      hubUrl,
      cookie,
    });

    // Enable allowLocalMcpBridge + configure loopback ghosthands server in worker policy.json.
    const policy = loadOrCreatePolicy(stateDir, sandboxDir);
    policy.allowLocalMcpBridge = true;
    policy.mcpServers = [
      {
        id: 'ghosthands',
        name: 'Ghosthands',
        transport: 'http',
        endpoint: 'http://127.0.0.1:0/mcp',
      },
    ];
    savePolicy(stateDir, policy);

    worker.getMcpBridge().registerInProcessAdapter('ghosthands', {
      listTools: async () => [
        {
          name: 'phone_status',
          description: 'Returns connected Android phone status',
          inputSchema: {
            type: 'object',
            properties: { device: { type: 'string' } },
          },
        },
      ],
      callTool: async (toolName, args) => {
        if (toolName === 'phone_status') {
          const device = typeof args.device === 'string' ? args.device : 'default';
          return {
            content: [{ type: 'text', text: `${device}:online:84%` }],
            isError: false,
          };
        }
        return { content: 'unknown tool', isError: true };
      },
    });

    await worker.sendPolicyUpdate();

    await waitFor(async () => {
      const res = await hub.app.inject({
        method: 'GET',
        url: '/api/workers',
        headers: { cookie },
      });
      const list = res.json().workers as Array<{
        id: string;
        localPolicy: { allowLocalMcpBridge: boolean };
        mcpServers: Array<{ id: string }>;
      }>;
      const found = list.find((w) => w.id === pairResult.workerId);
      return found?.localPolicy.allowLocalMcpBridge &&
        found.mcpServers.some((s) => s.id === 'ghosthands')
        ? found
        : undefined;
    });

    // Unblock Hub permission from clamped 'off' to 'ask' first to verify Sacred Zone #3 approval gate.
    const askPermRes = await hub.app.inject({
      method: 'PATCH',
      url: `/api/workers/${pairResult.workerId}/permissions`,
      headers: { cookie },
      payload: { mcp: 'ask' },
    });
    expect(askPermRes.statusCode).toBe(200);

    const toolsRes = await hub.app.inject({
      method: 'GET',
      url: `/api/workers/${pairResult.workerId}/mcp/tools`,
      headers: { cookie },
    });
    expect(toolsRes.statusCode).toBe(200);
    const tools = toolsRes.json().tools as Array<{ serverId: string; name: string }>;
    expect(tools).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ serverId: 'ghosthands', name: 'phone_status' }),
      ]),
    );

    const gatedCallRes = await hub.app.inject({
      method: 'POST',
      url: `/api/workers/${pairResult.workerId}/mcp/call`,
      headers: { cookie },
      payload: {
        serverId: 'ghosthands',
        toolName: 'phone_status',
        args: { device: 'pixel-9' },
      },
    });
    expect(gatedCallRes.statusCode).toBe(403);
    expect(gatedCallRes.json().code).toBe('APPROVAL_REQUIRED');

    // Grant mcp: 'allow' on Hub worker permissions and verify execution succeeds.
    const allowPermRes = await hub.app.inject({
      method: 'PATCH',
      url: `/api/workers/${pairResult.workerId}/permissions`,
      headers: { cookie },
      payload: { mcp: 'allow' },
    });
    expect(allowPermRes.statusCode).toBe(200);

    const callRes = await hub.app.inject({
      method: 'POST',
      url: `/api/workers/${pairResult.workerId}/mcp/call`,
      headers: { cookie },
      payload: {
        serverId: 'ghosthands',
        toolName: 'phone_status',
        args: { device: 'pixel-9' },
      },
    });
    expect(callRes.statusCode).toBe(200);
    expect(callRes.json()).toEqual({
      output: [{ type: 'text', text: 'pixel-9:online:84%' }],
      isError: false,
    });
  });

  it('handles Global Pause All, instant Revoke without 30s stall, and blocks reconnect', async () => {
    const { hub, hubUrl, cookie, userId } = await bootHub();
    const { worker, stateDir, sandboxDir, pairResult, connectLoop } = await pairAndConnectWorker({
      hub,
      hubUrl,
      cookie,
    });

    // Save a pre-revoke snapshot of worker identity in another stateDir to verify Hub-side 4003 block too.
    const staleStateDir = await makeTempDir('cake-e2e-stale-state-');
    saveWorkerIdentity(staleStateDir, worker.getIdentity());
    const policy = loadOrCreatePolicy(stateDir, sandboxDir);
    savePolicy(staleStateDir, policy);

    // Start a live pi-env RemoteExecutionEnv session so pause_all kills a real child process.
    const remoteEnv1 = await hub.workerGateway.openRemoteEnv(
      userId,
      pairResult.workerId,
      sandboxDir,
    );
    const info1 = await remoteEnv1.connection.info();
    expect(info1.pid).toBeGreaterThan(0);

    const pauseRes = await hub.app.inject({
      method: 'POST',
      url: '/api/pause-all',
      headers: { cookie },
      payload: { paused: true },
    });
    expect(pauseRes.statusCode).toBe(200);
    expect(pauseRes.json().pausedAll).toBe(true);
    expect(pauseRes.json().workerAcks).toEqual([
      { workerId: pairResult.workerId, ok: true, killedCount: 1 },
    ]);
    expect(worker.isPausedAll()).toBe(true);

    const resumeRes = await hub.app.inject({
      method: 'POST',
      url: '/api/pause-all',
      headers: { cookie },
      payload: { paused: false },
    });
    expect(resumeRes.statusCode).toBe(200);
    expect(resumeRes.json().pausedAll).toBe(false);
    expect(worker.isPausedAll()).toBe(false);
    await remoteEnv1.cleanup(BACKGROUND_CONTEXT);

    // Open a second live pi-env session and start a 30s command, then revoke immediately.
    const remoteEnv2 = await hub.workerGateway.openRemoteEnv(
      userId,
      pairResult.workerId,
      sandboxDir,
    );
    await remoteEnv2.connection.session();
    const longExecPromise = remoteEnv2.exec(
      [process.execPath, '-e', 'setTimeout(() => {}, 30000)'],
      undefined,
      BACKGROUND_CONTEXT,
    );

    // Give the exec frame a brief moment to enter pi-env before revoking.
    await new Promise((resolve) => setTimeout(resolve, 100));

    let revokedReason: string | undefined;
    const revokeStartMs = Date.now();
    const revokeRes = await hub.app.inject({
      method: 'POST',
      url: `/api/workers/${pairResult.workerId}/revoke`,
      headers: { cookie },
    });
    const revokeElapsedMs = Date.now() - revokeStartMs;

    expect(revokeRes.statusCode).toBe(200);
    expect(revokeRes.json().worker.status).toBe('revoked');
    expect(revokeElapsedMs).toBeLessThan(3_000);

    // Verify transportEvents.end tore down the in-flight pi-env exec immediately (<3s, no 30s stall).
    const execOutcome = await longExecPromise.then(
      (res) => ({ settled: 'resolved' as const, res }),
      (err: unknown) => ({ settled: 'rejected' as const, err }),
    );
    const execElapsedMs = Date.now() - revokeStartMs;
    expect(execElapsedMs).toBeLessThan(3_000);
    if (execOutcome.settled === 'resolved') {
      expect(execOutcome.res.ok).toBe(false);
    }

    const todayAfterRevoke = await hub.app.inject({
      method: 'GET',
      url: '/api/runs/today',
      headers: { cookie },
    });
    expect(todayAfterRevoke.statusCode).toBe(200);
    expect(todayAfterRevoke.json().onlineWorkers).toBe(0);

    const listRevokedRes = await hub.app.inject({
      method: 'GET',
      url: '/api/workers?includeRevoked=true',
      headers: { cookie },
    });
    expect(listRevokedRes.statusCode).toBe(200);
    const allWorkers = listRevokedRes.json().workers as Array<{ id: string; status: string }>;
    expect(allWorkers.find((w) => w.id === pairResult.workerId)?.status).toBe('revoked');

    // Wait for the original connect loop to exit cleanly after revoke, then verify reconnect fails.
    await connectLoop;
    expect(worker.isRevoked()).toBe(true);
    await expect(worker.connect()).rejects.toThrow(/not paired/i);

    // Hub-side: a stale worker presenting the revoked workerId & Ed25519 key is rejected with 4003.
    const staleWorker = new CakeWorkerClient({
      stateDir: staleStateDir,
      hubUrl,
      workerName: 'Test PC',
      kind: 'pc',
      rootPath: sandboxDir,
      logger: () => {},
      onRevoked: (reason) => {
        revokedReason = reason;
      },
    });
    workers.push(staleWorker);

    await staleWorker.connect();
    expect(staleWorker.isRevoked()).toBe(true);
    expect(revokedReason).toBeTruthy();

    const todayAfterReconnectAttempt = await hub.app.inject({
      method: 'GET',
      url: '/api/runs/today',
      headers: { cookie },
    });
    expect(todayAfterReconnectAttempt.json().onlineWorkers).toBe(0);
  });
});
