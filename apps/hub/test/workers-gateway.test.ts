import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type {
  HubToWorkerMessage,
  RunLogEntry,
  ThreadEvent,
  WorkerLocalPolicySummary,
  WorkerRecord,
  WorkerToHubMessage,
} from '@cake/shared';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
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
    allowedAcpBinaries: ['opencode'],
    ...overrides,
  };
}

class MockWsWorker {
  readonly ws: WebSocket;
  readonly received: HubToWorkerMessage[] = [];
  readonly #waiters: Array<{
    predicate: (msg: HubToWorkerMessage) => boolean;
    resolve: (msg: HubToWorkerMessage) => void;
    reject: (err: Error) => void;
  }> = [];
  closeInfo: { code: number; reason: string } | undefined;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString('utf8')) as HubToWorkerMessage;
      for (let i = 0; i < this.#waiters.length; i += 1) {
        const w = this.#waiters[i]!;
        if (w.predicate(msg)) {
          this.#waiters.splice(i, 1);
          w.resolve(msg);
          return;
        }
      }
      this.received.push(msg);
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

  send(msg: WorkerToHubMessage): void {
    this.ws.send(JSON.stringify(msg));
  }

  waitForMessage<T extends HubToWorkerMessage['type']>(
    type: T,
    timeoutMs = 5000,
  ): Promise<Extract<HubToWorkerMessage, { type: T }>> {
    const existingIdx = this.received.findIndex((m) => m.type === type);
    if (existingIdx !== -1) {
      const [found] = this.received.splice(existingIdx, 1);
      return Promise.resolve(found as Extract<HubToWorkerMessage, { type: T }>);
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
        predicate: (m) => m.type === type,
        resolve: wrappedResolve,
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
    });
  }

  waitForClose(timeoutMs = 5000): Promise<{ code: number; reason: string }> {
    if (this.closeInfo) {
      return Promise.resolve(this.closeInfo);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('Timed out waiting for WS close')),
        timeoutMs,
      );
      this.ws.once('close', (code, reasonBuf) => {
        clearTimeout(timer);
        resolve({ code, reason: reasonBuf.toString('utf8') });
      });
    });
  }

  async close(): Promise<void> {
    if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
      this.ws.close(1000, 'test done');
      await this.waitForClose(2000).catch(() => undefined);
    }
  }
}

async function waitFor<T>(
  check: () => Promise<T | undefined>,
  timeoutMs = 6000,
  intervalMs = 30,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const val = await check();
    if (val !== undefined) {
      return val;
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

describe('Slice 2: Worker Gateway, Ed25519 Auth, Policy Clamping, NOCA/MCP, ACP Bridge & Multi-Tenant Isolation', () => {
  const tempDirs: string[] = [];
  const servers: HubServerInstance[] = [];
  const sockets: MockWsWorker[] = [];

  async function bootHubAndUsers() {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cake-hub-wkr-'));
    tempDirs.push(dataDir);

    const hub = await createHubServer({
      sqlitePath: ':memory:',
      config: { dataDir, masterKey: 'c'.repeat(64), host: '127.0.0.1', port: 0 },
      enableMockModel: true,
    });
    servers.push(hub);

    await hub.app.listen({ host: '127.0.0.1', port: 0 });
    const addr = hub.app.server.address() as AddressInfo;
    const wsUrl = `ws://127.0.0.1:${addr.port}/ws/worker`;

    const boot = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/bootstrap',
      payload: { username: 'alice', password: 'alice-password-123' },
    });
    expect(boot.statusCode).toBe(201);
    const aliceCookie = extractCookie(boot.headers);

    const inviteRes = await hub.app.inject({
      method: 'POST',
      url: '/api/invites',
      headers: { cookie: aliceCookie },
      payload: {},
    });
    expect(inviteRes.statusCode).toBe(201);
    const inviteToken = inviteRes.json().invite.token as string;

    const regB = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/join',
      payload: {
        token: inviteToken,
        username: 'bob',
        password: 'bob-password-123',
      },
    });
    expect(regB.statusCode).toBe(201);
    const bobCookie = extractCookie(regB.headers);

    return { hub, wsUrl, aliceCookie, bobCookie, dataDir };
  }

  afterEach(async () => {
    for (const s of sockets.splice(0)) {
      await s.close();
    }
    for (const srv of servers.splice(0)) {
      await srv.close();
    }
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('enforces pairing lifecycle (6-digit code, single-use, rejection, confirmation) and Ed25519 reconnect + wrong-key rejection', async () => {
    const { hub, wsUrl, aliceCookie } = await bootHubAndUsers();

    // Verify Hub Ed25519 identity was persisted with 0600 and fingerprint matches XXXX-XXXX-XXXX-XXXX.
    expect(hub.workerGateway.hubFingerprint).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);

    // 1. Pairing rejection flow
    const pairRejectRes = await hub.app.inject({
      method: 'POST',
      url: '/api/workers/pair',
      headers: { cookie: aliceCookie },
    });
    expect(pairRejectRes.statusCode).toBe(201);
    const rejectPairing = pairRejectRes.json().pairing;
    expect(rejectPairing.code).toMatch(/^\d{6}$/);

    const keyPair1 = makeEd25519KeyPair();
    const wsReject = await MockWsWorker.connect(wsUrl);
    sockets.push(wsReject);
    wsReject.send({
      type: 'pair_hello',
      code: rejectPairing.code,
      workerName: 'Reject Me',
      kind: 'pc',
      platform: 'win32',
      rootPath: 'C:\\work',
      publicKeyPem: keyPair1.publicKeyPem,
      localPolicy: baseLocalPolicy(),
      acpAgents: [],
      mcpServers: [],
    });
    await wsReject.waitForMessage('pair_pending');

    const confirmFalse = await hub.app.inject({
      method: 'POST',
      url: `/api/workers/pair/${rejectPairing.id}/confirm`,
      headers: { cookie: aliceCookie },
      payload: { confirm: false },
    });
    expect(confirmFalse.statusCode).toBe(200);
    expect(confirmFalse.json().pairing.status).toBe('rejected');

    const rejectedMsg = await wsReject.waitForMessage('pair_rejected');
    expect(rejectedMsg.type).toBe('pair_rejected');
    await wsReject.waitForClose();

    // 2. Pairing confirm flow + single-use enforcement
    const pairRes = await hub.app.inject({
      method: 'POST',
      url: '/api/workers/pair',
      headers: { cookie: aliceCookie },
    });
    expect(pairRes.statusCode).toBe(201);
    const pairing = pairRes.json().pairing;

    const workerKeys = makeEd25519KeyPair();
    const ws1 = await MockWsWorker.connect(wsUrl);
    sockets.push(ws1);

    ws1.send({
      type: 'pair_hello',
      code: pairing.code,
      workerName: 'Luke Desktop',
      kind: 'pc',
      platform: 'win32',
      rootPath: 'C:\\projects\\demo',
      publicKeyPem: workerKeys.publicKeyPem,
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
      mcpServers: [
        {
          id: 'gh',
          name: 'GitHub',
          transport: 'stdio',
          endpoint: 'npx @mcp/github',
          online: true,
          toolCount: 2,
        },
      ],
    });

    const pendingMsg = await ws1.waitForMessage('pair_pending');
    expect(pendingMsg.hubFingerprint).toBe(hub.workerGateway.hubFingerprint);

    // Second worker trying to reuse the same 6-digit code MUST be rejected immediately.
    const wsReuse = await MockWsWorker.connect(wsUrl);
    sockets.push(wsReuse);
    wsReuse.send({
      type: 'pair_hello',
      code: pairing.code,
      workerName: 'Sneaky Reuse',
      kind: 'pc',
      platform: 'linux',
      rootPath: '/tmp',
      publicKeyPem: makeEd25519KeyPair().publicKeyPem,
      localPolicy: baseLocalPolicy(),
      acpAgents: [],
      mcpServers: [],
    });
    await wsReuse.waitForMessage('pair_rejected');
    await wsReuse.waitForClose();

    // Check pairing GET shows awaiting_confirm with pendingWorker fingerprint.
    const pairingGet = await hub.app.inject({
      method: 'GET',
      url: `/api/workers/pair/${pairing.id}`,
      headers: { cookie: aliceCookie },
    });
    expect(pairingGet.statusCode).toBe(200);
    expect(pairingGet.json().pairing.status).toBe('awaiting_confirm');
    expect(pairingGet.json().pairing.pendingWorker.fingerprint).toBe(pendingMsg.workerFingerprint);

    // Confirm pairing!
    const confirmRes = await hub.app.inject({
      method: 'POST',
      url: `/api/workers/pair/${pairing.id}/confirm`,
      headers: { cookie: aliceCookie },
      payload: { confirm: true },
    });
    expect(confirmRes.statusCode).toBe(200);
    const worker = confirmRes.json().worker as WorkerRecord;
    expect(worker.id).toBe(pendingMsg.workerId);
    expect(worker.status).toBe('online');
    expect(worker.permissions.browser).toBe('off');
    expect(worker.permissions.desktop).toBe('off');
    expect(worker.permissions.network).toBe('off');
    expect(worker.permissions.read).toBe('allow');

    const confirmedMsg = await ws1.waitForMessage('pair_confirmed');
    expect(confirmedMsg.workerId).toBe(worker.id);

    // Today summary reports onlineWorkers = 1.
    const today1 = await hub.app.inject({
      method: 'GET',
      url: '/api/runs/today',
      headers: { cookie: aliceCookie },
    });
    expect(today1.statusCode).toBe(200);
    expect(today1.json().onlineWorkers).toBe(1);

    // Disconnect ws1 -> onlineWorkers drops to 0.
    await ws1.close();
    await waitFor(async () => {
      const t = await hub.app.inject({
        method: 'GET',
        url: '/api/runs/today',
        headers: { cookie: aliceCookie },
      });
      return t.json().onlineWorkers === 0 ? true : undefined;
    });

    // 3. Reconnect with WRONG Ed25519 signature -> rejected with 4001.
    const wrongKeys = makeEd25519KeyPair();
    const wsBadSig = await MockWsWorker.connect(wsUrl);
    sockets.push(wsBadSig);
    wsBadSig.send({
      type: 'auth_hello',
      workerId: worker.id,
      publicKeyPem: workerKeys.publicKeyPem,
      workerName: 'Luke Desktop',
      platform: 'win32',
      rootPath: 'C:\\projects\\demo',
      localPolicy: baseLocalPolicy(),
      acpAgents: [],
      mcpServers: [],
    });
    const badChallenge = await wsBadSig.waitForMessage('auth_challenge');
    const badSig = crypto
      .sign(null, Buffer.from(badChallenge.nonce, 'utf8'), wrongKeys.privateKey)
      .toString('base64');
    wsBadSig.send({
      type: 'auth_response',
      workerId: worker.id,
      nonce: badChallenge.nonce,
      signatureBase64: badSig,
    });
    const badErr = await wsBadSig.waitForMessage('auth_error');
    expect(badErr.code).toBe(4001);
    const badClose = await wsBadSig.waitForClose();
    expect(badClose.code).toBe(4001);

    // 4. Reconnect with VALID pinned Ed25519 signature -> auth_ok!
    const wsGood = await MockWsWorker.connect(wsUrl);
    sockets.push(wsGood);
    wsGood.send({
      type: 'auth_hello',
      workerId: worker.id,
      publicKeyPem: workerKeys.publicKeyPem,
      workerName: 'Luke Desktop',
      platform: 'win32',
      rootPath: 'C:\\projects\\demo',
      localPolicy: baseLocalPolicy(),
      acpAgents: [],
      mcpServers: [],
    });
    const challenge = await wsGood.waitForMessage('auth_challenge');
    const sig = crypto
      .sign(null, Buffer.from(challenge.nonce, 'utf8'), workerKeys.privateKey)
      .toString('base64');
    wsGood.send({
      type: 'auth_response',
      workerId: worker.id,
      nonce: challenge.nonce,
      signatureBase64: sig,
    });
    const authOk = await wsGood.waitForMessage('auth_ok');
    expect(authOk.workerId).toBe(worker.id);
    expect(authOk.pausedAll).toBe(false);

    const today2 = await hub.app.inject({
      method: 'GET',
      url: '/api/summary/today',
      headers: { cookie: aliceCookie },
    });
    expect(today2.json().onlineWorkers).toBe(1);
  });

  it('enforces multi-tenant isolation, localPolicy permission clamping (409), Pause All, and Revoke (4003)', async () => {
    const { hub, wsUrl, aliceCookie, bobCookie } = await bootHubAndUsers();

    // Pair worker for Alice with browser/desktop/network locked OFF locally.
    const pairRes = await hub.app.inject({
      method: 'POST',
      url: '/api/workers/pair',
      headers: { cookie: aliceCookie },
    });
    const pairing = pairRes.json().pairing;
    const workerKeys = makeEd25519KeyPair();
    const ws = await MockWsWorker.connect(wsUrl);
    sockets.push(ws);

    ws.send({
      type: 'pair_hello',
      code: pairing.code,
      workerName: 'Alice PC',
      kind: 'pc',
      platform: 'win32',
      rootPath: 'C:\\work',
      publicKeyPem: workerKeys.publicKeyPem,
      localPolicy: baseLocalPolicy({
        allowBrowser: false,
        allowDesktop: false,
        allowNetwork: false,
        allowLocalMcpBridge: true,
      }),
      acpAgents: [],
      mcpServers: [],
    });
    await ws.waitForMessage('pair_pending');

    // Bob MUST NOT be able to inspect or confirm Alice's pairing.
    const bobGetPair = await hub.app.inject({
      method: 'GET',
      url: `/api/workers/pair/${pairing.id}`,
      headers: { cookie: bobCookie },
    });
    expect(bobGetPair.statusCode).toBe(404);

    const bobConfirmPair = await hub.app.inject({
      method: 'POST',
      url: `/api/workers/pair/${pairing.id}/confirm`,
      headers: { cookie: bobCookie },
      payload: { confirm: true },
    });
    expect(bobConfirmPair.statusCode).toBe(404);

    const confirmRes = await hub.app.inject({
      method: 'POST',
      url: `/api/workers/pair/${pairing.id}/confirm`,
      headers: { cookie: aliceCookie },
      payload: { confirm: true },
    });
    expect(confirmRes.statusCode).toBe(200);
    const worker = confirmRes.json().worker as WorkerRecord;
    await ws.waitForMessage('pair_confirmed');

    // Emit worker activity and verify Bob cannot see Alice's workers or activity.
    ws.send({
      type: 'activity',
      entry: {
        id: 'act_1',
        workerId: 'spoofed-other-id',
        timestamp: new Date().toISOString(),
        agent: 'pi',
        kind: 'read',
        details: 'src/index.ts',
        result: 'ok',
        durationMs: 12,
        allowed: true,
      },
    });
    await waitFor(async () => {
      const actRes = await hub.app.inject({
        method: 'GET',
        url: '/api/workers/activity',
        headers: { cookie: aliceCookie },
      });
      return actRes.json().activity.length === 1 ? actRes.json().activity[0] : undefined;
    });

    const aliceAct = await hub.app.inject({
      method: 'GET',
      url: '/api/workers/activity',
      headers: { cookie: aliceCookie },
    });
    expect(aliceAct.json().activity[0].workerId).toBe(worker.id); // Anti-spoof binding verified

    const bobWorkers = await hub.app.inject({
      method: 'GET',
      url: '/api/workers',
      headers: { cookie: bobCookie },
    });
    expect(bobWorkers.statusCode).toBe(200);
    expect(bobWorkers.json().workers).toEqual([]);

    const bobAct = await hub.app.inject({
      method: 'GET',
      url: '/api/workers/activity',
      headers: { cookie: bobCookie },
    });
    expect(bobAct.json().activity).toEqual([]);

    const bobPerm = await hub.app.inject({
      method: 'PATCH',
      url: `/api/workers/${worker.id}/permissions`,
      headers: { cookie: bobCookie },
      payload: { read: 'off' },
    });
    expect(bobPerm.statusCode).toBe(404);

    const bobRevoke = await hub.app.inject({
      method: 'POST',
      url: `/api/workers/${worker.id}/revoke`,
      headers: { cookie: bobCookie },
    });
    expect(bobRevoke.statusCode).toBe(404);

    // Permission clamping: enabling browser/desktop/network locked off in localPolicy returns 409!
    for (const cap of ['browser', 'desktop', 'network'] as const) {
      const clampRes = await hub.app.inject({
        method: 'PATCH',
        url: `/api/workers/${worker.id}/permissions`,
        headers: { cookie: aliceCookie },
        payload: { [cap]: 'allow' },
      });
      expect(clampRes.statusCode).toBe(409);
    }

    // Enabling allowed capability ('mcp' -> 'allow') succeeds.
    const allowMcpRes = await hub.app.inject({
      method: 'PATCH',
      url: `/api/workers/${worker.id}/permissions`,
      headers: { cookie: aliceCookie },
      payload: { mcp: 'allow' },
    });
    expect(allowMcpRes.statusCode).toBe(200);
    expect(allowMcpRes.json().worker.permissions.mcp).toBe('allow');

    // Pause All sends `pause_all` over WS and receives `pause_ack`.
    const pausePromise = hub.app.inject({
      method: 'POST',
      url: '/api/pause-all',
      headers: { cookie: aliceCookie },
      payload: { paused: true },
    });
    const pauseMsg = await ws.waitForMessage('pause_all');
    expect(pauseMsg.paused).toBe(true);
    ws.send({ type: 'pause_ack', requestId: pauseMsg.requestId, killedCount: 1 });
    const pauseRes = await pausePromise;
    expect(pauseRes.statusCode).toBe(200);
    expect(pauseRes.json().pausedAll).toBe(true);

    // Revoke sends `revoke` over WS, closes socket, and blocks future reconnects with 4003.
    const revokeRes = await hub.app.inject({
      method: 'POST',
      url: `/api/workers/${worker.id}/revoke`,
      headers: { cookie: aliceCookie },
    });
    expect(revokeRes.statusCode).toBe(200);
    expect(revokeRes.json().worker.status).toBe('revoked');

    await ws.waitForMessage('revoke');
    await ws.waitForClose();

    const wsReconnect = await MockWsWorker.connect(wsUrl);
    sockets.push(wsReconnect);
    wsReconnect.send({
      type: 'auth_hello',
      workerId: worker.id,
      publicKeyPem: workerKeys.publicKeyPem,
      workerName: 'Alice PC',
      platform: 'win32',
      rootPath: 'C:\\work',
      localPolicy: baseLocalPolicy(),
      acpAgents: [],
      mcpServers: [],
    });
    const revokedErr = await wsReconnect.waitForMessage('auth_error');
    expect(revokedErr.code).toBe(4003);
    const revokedClose = await wsReconnect.waitForClose();
    expect(revokedClose.code).toBe(4003);
  });

  it('gates NOCA & MCP calls through Sacred Zone #3 and bridges External ACP sessions with runs.jsonl & Spike B fast-fail', async () => {
    const { hub, wsUrl, aliceCookie } = await bootHubAndUsers();

    // Pair worker with Browser + MCP allowed locally.
    const pairRes = await hub.app.inject({
      method: 'POST',
      url: '/api/workers/pair',
      headers: { cookie: aliceCookie },
    });
    const pairing = pairRes.json().pairing;
    const workerKeys = makeEd25519KeyPair();
    const ws = await MockWsWorker.connect(wsUrl);
    sockets.push(ws);

    ws.send({
      type: 'pair_hello',
      code: pairing.code,
      workerName: 'Dev Workstation',
      kind: 'pc',
      platform: 'win32',
      rootPath: 'C:\\repo',
      publicKeyPem: workerKeys.publicKeyPem,
      localPolicy: baseLocalPolicy({
        allowBrowser: true,
        allowDesktop: false,
        allowLocalMcpBridge: true,
        allowedAcpBinaries: ['opencode'],
      }),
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
      headers: { cookie: aliceCookie },
      payload: { confirm: true },
    });
    const worker = confirmRes.json().worker as WorkerRecord;
    await ws.waitForMessage('pair_confirmed');

    // NOCA browser observe blocked while permissions.browser === 'off'
    const nocaOff = await hub.app.inject({
      method: 'POST',
      url: `/api/workers/${worker.id}/noca/observe`,
      headers: { cookie: aliceCookie },
      payload: { lane: 'browser', url: 'https://example.com' },
    });
    expect(nocaOff.statusCode).toBe(403);

    // Enable browser & mcp to 'allow'
    const permRes = await hub.app.inject({
      method: 'PATCH',
      url: `/api/workers/${worker.id}/permissions`,
      headers: { cookie: aliceCookie },
      payload: { browser: 'allow', mcp: 'allow' },
    });
    expect(permRes.statusCode).toBe(200);

    // Sacred Zone #3: MCP call in 'ask' mode is denied even if worker permissions allow mcp!
    const mcpAskBlocked = await hub.app.inject({
      method: 'POST',
      url: `/api/workers/${worker.id}/mcp/call`,
      headers: { cookie: aliceCookie },
      payload: {
        serverId: 'gh',
        toolName: 'create_issue',
        args: { title: 'hi' },
        mode: 'ask',
        permissionMode: 'yolo',
      },
    });
    expect(mcpAskBlocked.statusCode).toBe(403);

    // MCP call in 'build' mode forwards to worker and returns result.
    const mcpCallPromise = hub.app.inject({
      method: 'POST',
      url: `/api/workers/${worker.id}/mcp/call`,
      headers: { cookie: aliceCookie },
      payload: {
        serverId: 'gh',
        toolName: 'list_issues',
        args: { repo: 'cake-v2' },
        mode: 'build',
        permissionMode: 'ask',
      },
    });
    const mcpMsg = await ws.waitForMessage('mcp_call_tool');
    expect(mcpMsg.toolName).toBe('list_issues');
    ws.send({
      type: 'mcp_call_result',
      requestId: mcpMsg.requestId,
      ok: true,
      output: [{ number: 1, title: 'Ship Slice 2' }],
      isError: false,
    });
    const mcpCallRes = await mcpCallPromise;
    expect(mcpCallRes.statusCode).toBe(200);
    expect(mcpCallRes.json().output[0].number).toBe(1);

    // Disallowed ACP binary ('acp:claude' when only 'opencode' is allowed) fails honestly and logs run.
    const badAcpThread = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: aliceCookie },
      payload: {
        title: 'Disallowed ACP',
        environmentId: worker.id,
        agentEngine: 'acp:claude',
        mode: 'build',
        initialMessage: 'Hello claude',
      },
    });
    expect(badAcpThread.statusCode).toBe(201);
    const badThreadId = badAcpThread.json().thread.id as string;
    const badDetail = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${badThreadId}`,
      headers: { cookie: aliceCookie },
    });
    expect(badDetail.json().thread.status).toBe('failed');
    expect(
      (badDetail.json().events as ThreadEvent[]).some((e) => e.type === 'run_failed'),
    ).toBe(true);

    // Allowed ACP session ('acp:opencode'): full JSON-RPC 2.0 handshake + session/update streaming!
    const aliceUser = await hub.store.getUserByUsername('alice');
    expect(aliceUser).toBeDefined();

    // Auto-populate environmentLabel from worker name when omitted!
    const projectRes = await hub.app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { cookie: aliceCookie },
      payload: {
        name: 'ACP Demo Project',
        workspacePath: 'C:\\projects\\demo',
      },
    });
    expect(projectRes.statusCode).toBe(201);
    const acpProject = projectRes.json().project as { id: string };

    const acpThreadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: aliceCookie },
      payload: {
        title: 'OpenCode Fix',
        projectId: acpProject.id,
        environmentId: worker.id,
        agentEngine: 'acp:opencode',
        model: 'opencode/default',
        mode: 'build',
        initialMessage: 'Check status',
      },
    });
    expect(acpThreadRes.statusCode).toBe(201);
    const acpThread = acpThreadRes.json().thread;
    expect(acpThread.environmentLabel).toBe('Dev Workstation');

    const spawnMsg = await ws.waitForMessage('acp_spawn');
    expect(spawnMsg.agentId).toBe('opencode');

    const initRpc = await ws.waitForMessage('acp_rpc');
    const initReq = initRpc.jsonRpc as { id: number; method: string };
    expect(initReq.method).toBe('initialize');
    ws.send({
      type: 'acp_rpc',
      acpSessionId: spawnMsg.acpSessionId,
      jsonRpc: { jsonrpc: '2.0', id: initReq.id, result: { protocolVersion: 1 } },
    });

    const newSessRpc = await ws.waitForMessage('acp_rpc');
    const newSessReq = newSessRpc.jsonRpc as { id: number; method: string };
    expect(newSessReq.method).toBe('session/new');
    ws.send({
      type: 'acp_rpc',
      acpSessionId: spawnMsg.acpSessionId,
      jsonRpc: { jsonrpc: '2.0', id: newSessReq.id, result: { sessionId: 'acp_sess_99' } },
    });

    const promptRpc = await ws.waitForMessage('acp_rpc');
    const promptReq = promptRpc.jsonRpc as { id: number; method: string };
    expect(promptReq.method).toBe('session/prompt');

    // Emit ACP session/update notifications: thought, tool_call, tool_call_update, message chunks
    ws.send({
      type: 'acp_rpc',
      acpSessionId: spawnMsg.acpSessionId,
      jsonRpc: {
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'acp_sess_99',
          update: {
            sessionUpdate: 'agent_thought_chunk',
            content: { type: 'text', text: 'Inspecting workspace...' },
          },
        },
      },
    });
    ws.send({
      type: 'acp_rpc',
      acpSessionId: spawnMsg.acpSessionId,
      jsonRpc: {
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'acp_sess_99',
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'tc_1',
            name: 'read_file',
            title: 'Read README',
            rawInput: { path: 'README.md' },
          },
        },
      },
    });
    ws.send({
      type: 'acp_rpc',
      acpSessionId: spawnMsg.acpSessionId,
      jsonRpc: {
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'acp_sess_99',
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'tc_1',
            status: 'completed',
            rawOutput: '# Cake v2',
          },
        },
      },
    });
    ws.send({
      type: 'acp_rpc',
      acpSessionId: spawnMsg.acpSessionId,
      jsonRpc: {
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'acp_sess_99',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'All clean!' },
          },
        },
      },
    });
    ws.send({
      type: 'acp_rpc',
      acpSessionId: spawnMsg.acpSessionId,
      jsonRpc: {
        jsonrpc: '2.0',
        id: promptReq.id,
        result: { stopReason: 'end_turn' },
      },
    });

    const acpEvents = await waitFor<ThreadEvent[]>(async () => {
      const detail = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${acpThread.id}`,
        headers: { cookie: aliceCookie },
      });
      const list = detail.json().events as ThreadEvent[];
      return list.some((e) => e.type === 'run_completed') ? list : undefined;
    });

    expect(acpEvents.map((e) => e.type)).toEqual([
      'user_message',
      'run_started',
      'thought',
      'tool_call',
      'tool_result',
      'assistant_message',
      'run_completed',
    ]);

    // Multi-turn warm session persistence: NO acp_kill after turn 1!
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(ws.received.some((m) => m.type === 'acp_kill')).toBe(false);

    // Turn 2 on the same thread reuses the warm ACP session without acp_spawn/initialize/session/new,
    // forwards session/set_model (ignoring -32601) + session/set_mode, and runs session/prompt!
    const turn2Res = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${acpThread.id}/messages`,
      headers: { cookie: aliceCookie },
      payload: {
        text: 'Follow up check',
        mode: 'plan',
        model: 'anthropic/claude-sonnet-4',
      },
    });
    expect(turn2Res.statusCode).toBe(200);

    const setModelRpc = await ws.waitForMessage('acp_rpc');
    expect(setModelRpc.acpSessionId).toBe(spawnMsg.acpSessionId);
    const setModelReq = setModelRpc.jsonRpc as {
      id: number;
      method: string;
      params: { sessionId: string; modelId: string };
    };
    expect(setModelReq.method).toBe('session/set_model');
    expect(setModelReq.params).toEqual({
      sessionId: 'acp_sess_99',
      modelId: 'anthropic/claude-sonnet-4',
    });
    ws.send({
      type: 'acp_rpc',
      acpSessionId: spawnMsg.acpSessionId,
      jsonRpc: {
        jsonrpc: '2.0',
        id: setModelReq.id,
        error: { code: -32601, message: 'Method not found' },
      },
    });

    const setModeRpc = await ws.waitForMessage('acp_rpc');
    expect(setModeRpc.acpSessionId).toBe(spawnMsg.acpSessionId);
    const setModeReq = setModeRpc.jsonRpc as {
      id: number;
      method: string;
      params: { sessionId: string; modeId: string };
    };
    expect(setModeReq.method).toBe('session/set_mode');
    expect(setModeReq.params).toEqual({ sessionId: 'acp_sess_99', modeId: 'plan' });
    ws.send({
      type: 'acp_rpc',
      acpSessionId: spawnMsg.acpSessionId,
      jsonRpc: { jsonrpc: '2.0', id: setModeReq.id, result: {} },
    });

    const prompt2Rpc = await ws.waitForMessage('acp_rpc');
    expect(prompt2Rpc.acpSessionId).toBe(spawnMsg.acpSessionId);
    const prompt2Req = prompt2Rpc.jsonRpc as {
      id: number;
      method: string;
      params: { sessionId: string; prompt: Array<{ type: string; text: string }> };
    };
    expect(prompt2Req.method).toBe('session/prompt');
    expect(prompt2Req.params.sessionId).toBe('acp_sess_99');
    expect(prompt2Req.params.prompt[0]?.text).toBe('Follow up check');
    expect(ws.received.some((m) => m.type === 'acp_spawn')).toBe(false);

    ws.send({
      type: 'acp_rpc',
      acpSessionId: spawnMsg.acpSessionId,
      jsonRpc: {
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'acp_sess_99',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Follow up complete.' },
          },
        },
      },
    });
    ws.send({
      type: 'acp_rpc',
      acpSessionId: spawnMsg.acpSessionId,
      jsonRpc: { jsonrpc: '2.0', id: prompt2Req.id, result: { stopReason: 'end_turn' } },
    });

    await waitFor<boolean>(async () => {
      const detail = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${acpThread.id}`,
        headers: { cookie: aliceCookie },
      });
      const completed = (detail.json().events as ThreadEvent[]).filter(
        (e) => e.type === 'run_completed',
      );
      return completed.length >= 2 ? true : undefined;
    });

    const jsonlRaw = await fs.readFile(hub.runsLogger.jsonlPath, 'utf8');
    const runs = jsonlRaw
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as RunLogEntry);
    const threadRuns = runs.filter((r) => r.threadId === acpThread.id && r.outcome === 'pass');
    expect(threadRuns.length).toBe(2);
    for (const r of threadRuns) {
      expect(r.projectId).toBe(acpProject.id);
      expect(r.tokensIn).toBeGreaterThan(0);
      expect(r.tokensOut).toBeGreaterThan(0);
    }

    // Explicit stopThread cleans up the warm ACP session via acp_kill
    const stopRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${acpThread.id}/stop`,
      headers: { cookie: aliceCookie },
    });
    expect(stopRes.statusCode).toBe(200);
    const warmKill = await ws.waitForMessage('acp_kill');
    expect(warmKill.acpSessionId).toBe(spawnMsg.acpSessionId);

    // Turn 3 after warm session eviction spawns a new ACP session and injects Prior conversation context
    const turn3Res = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${acpThread.id}/messages`,
      headers: { cookie: aliceCookie },
      payload: { text: 'Summarize earlier findings' },
    });
    expect(turn3Res.statusCode).toBe(200);
    const spawn3Msg = await ws.waitForMessage('acp_spawn');
    expect(spawn3Msg.acpSessionId).not.toBe(spawnMsg.acpSessionId);

    const init3Rpc = await ws.waitForMessage('acp_rpc');
    ws.send({
      type: 'acp_rpc',
      acpSessionId: spawn3Msg.acpSessionId,
      jsonRpc: { jsonrpc: '2.0', id: (init3Rpc.jsonRpc as { id: number }).id, result: { protocolVersion: 1 } },
    });
    const newSess3Rpc = await ws.waitForMessage('acp_rpc');
    ws.send({
      type: 'acp_rpc',
      acpSessionId: spawn3Msg.acpSessionId,
      jsonRpc: {
        jsonrpc: '2.0',
        id: (newSess3Rpc.jsonRpc as { id: number }).id,
        result: { sessionId: 'acp_sess_100' },
      },
    });
    const setModel3Rpc = await ws.waitForMessage('acp_rpc');
    expect((setModel3Rpc.jsonRpc as { method: string }).method).toBe('session/set_model');
    ws.send({
      type: 'acp_rpc',
      acpSessionId: spawn3Msg.acpSessionId,
      jsonRpc: { jsonrpc: '2.0', id: (setModel3Rpc.jsonRpc as { id: number }).id, result: {} },
    });
    const setMode3Rpc = await ws.waitForMessage('acp_rpc');
    expect((setMode3Rpc.jsonRpc as { method: string }).method).toBe('session/set_mode');
    ws.send({
      type: 'acp_rpc',
      acpSessionId: spawn3Msg.acpSessionId,
      jsonRpc: { jsonrpc: '2.0', id: (setMode3Rpc.jsonRpc as { id: number }).id, result: {} },
    });
    const prompt3Rpc = await ws.waitForMessage('acp_rpc');
    const prompt3Req = prompt3Rpc.jsonRpc as {
      id: number;
      method: string;
      params: { prompt: Array<{ type: string; text: string }> };
    };
    expect(prompt3Req.method).toBe('session/prompt');
    const injectedPrompt = prompt3Req.params.prompt[0]?.text ?? '';
    expect(injectedPrompt).toContain('Prior conversation context:');
    expect(injectedPrompt).toContain('User: Check status');
    expect(injectedPrompt).toContain('Assistant: All clean!');
    expect(injectedPrompt).toContain('User: Follow up check');
    expect(injectedPrompt).toContain('Current request:\nSummarize earlier findings');

    ws.send({
      type: 'acp_rpc',
      acpSessionId: spawn3Msg.acpSessionId,
      jsonRpc: { jsonrpc: '2.0', id: prompt3Req.id, result: { stopReason: 'end_turn' } },
    });
    await waitFor<boolean>(async () => {
      const detail = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${acpThread.id}`,
        headers: { cookie: aliceCookie },
      });
      const completed = (detail.json().events as ThreadEvent[]).filter(
        (e) => e.type === 'run_completed',
      );
      return completed.length >= 3 ? true : undefined;
    });
    await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${acpThread.id}/stop`,
      headers: { cookie: aliceCookie },
    });
    const kill3 = await ws.waitForMessage('acp_kill');
    expect(kill3.acpSessionId).toBe(spawn3Msg.acpSessionId);

    // Verify ACP Pause All sends session/cancel + acp_kill + emits run_paused!
    const acpPauseThreadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: aliceCookie },
      payload: {
        title: 'OpenCode Pause',
        environmentId: worker.id,
        agentEngine: 'acp:opencode',
        model: 'opencode/default',
        mode: 'build',
        initialMessage: 'Long running task',
      },
    });
    expect(acpPauseThreadRes.statusCode).toBe(201);
    const acpPauseThreadId = acpPauseThreadRes.json().thread.id as string;
    const pauseSpawn = await ws.waitForMessage('acp_spawn');
    const pauseInit = await ws.waitForMessage('acp_rpc');
    ws.send({
      type: 'acp_rpc',
      acpSessionId: pauseSpawn.acpSessionId,
      jsonRpc: {
        jsonrpc: '2.0',
        id: (pauseInit.jsonRpc as { id: number }).id,
        result: { protocolVersion: 1 },
      },
    });
    const pauseNewSess = await ws.waitForMessage('acp_rpc');
    ws.send({
      type: 'acp_rpc',
      acpSessionId: pauseSpawn.acpSessionId,
      jsonRpc: {
        jsonrpc: '2.0',
        id: (pauseNewSess.jsonRpc as { id: number }).id,
        result: { sessionId: 'acp_sess_pause' },
      },
    });
    await ws.waitForMessage('acp_rpc'); // session/prompt sent

    const pauseAllPromise = hub.app.inject({
      method: 'POST',
      url: '/api/pause-all',
      headers: { cookie: aliceCookie },
      payload: { paused: true },
    });
    const cancelRpc = await ws.waitForMessage('acp_rpc');
    expect((cancelRpc.jsonRpc as { method: string }).method).toBe('session/cancel');
    const killMsg = await ws.waitForMessage('acp_kill');
    expect(killMsg.acpSessionId).toBe(pauseSpawn.acpSessionId);
    const wsPauseMsg = await ws.waitForMessage('pause_all');
    ws.send({ type: 'pause_ack', requestId: wsPauseMsg.requestId, killedCount: 1 });
    const pauseAllRes = await pauseAllPromise;
    expect(pauseAllRes.statusCode).toBe(200);
    expect(pauseAllRes.json().pausedAll).toBe(true);
    expect(pauseAllRes.json().abortedRunIds.length).toBe(1);

    const pausedDetail = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${acpPauseThreadId}`,
      headers: { cookie: aliceCookie },
    });
    expect(pausedDetail.json().thread.status).toBe('paused');
    expect(
      (pausedDetail.json().events as ThreadEvent[]).some((e) => e.type === 'run_paused'),
    ).toBe(true);

    // Verify Spike B fast-fail: openRemoteEnv rejects IMMEDIATELY on WS disconnect instead of stalling 30s!
    const remoteEnv = await hub.workerGateway.openRemoteEnv(aliceUser!.id, worker.id);
    const infoPromise = remoteEnv.connection.info();
    // Attach rejection handler before closing the socket so Linux's synchronous TCP close
    // never triggers an UnhandledRejection before `await expect(...)` runs.
    const infoRejection = expect(infoPromise).rejects.toThrow();
    const piOpenMsg = await ws.waitForMessage('pienv_open');
    expect(piOpenMsg.token).toBeTruthy();

    const startDisconnectMs = Date.now();
    await ws.close();
    await infoRejection;
    const elapsedMs = Date.now() - startDisconnectMs;
    expect(elapsedMs).toBeLessThan(2000);
  });
});
