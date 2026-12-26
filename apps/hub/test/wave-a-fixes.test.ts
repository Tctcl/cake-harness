import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type {
  HubToWorkerMessage,
  KickstartSessionResult,
  LessonRecord,
  PublicShareView,
  ThreadEvent,
  ThreadRecord,
  WorkerToHubMessage,
} from '@cake/shared';
import { CakeWorkerClient, loadOrCreatePolicy, savePolicy } from '@cake/worker';
import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import type { PushSender } from '../src/push/web-push.js';
import { createHubServer, type HubServerInstance } from '../src/server.js';

function extractCookie(headers: Record<string, string | string[] | number | undefined>): string {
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

async function readSseUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  predicate: (buffer: string) => boolean,
  timeoutMs = 8_000,
): Promise<string> {
  const decoder = new TextDecoder();
  let buf = '';
  const deadline = Date.now() + timeoutMs;
  while (!predicate(buf)) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new Error(`Timed out waiting for SSE chunk. Received:\n${buf}`);
    }
    const chunk = await Promise.race([
      reader.read(),
      new Promise<{ done: true; value: undefined }>((resolve) =>
        setTimeout(() => resolve({ done: true, value: undefined }), remaining),
      ),
    ]);
    if (chunk.done || !chunk.value) {
      break;
    }
    buf += decoder.decode(chunk.value, { stream: true });
  }
  return buf;
}

class MockWsWorker {
  readonly ws: WebSocket;
  readonly received: HubToWorkerMessage[] = [];
  #handlers: Array<(msg: HubToWorkerMessage) => void> = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString('utf8')) as HubToWorkerMessage;
      this.received.push(msg);
      for (const h of [...this.#handlers]) {
        h(msg);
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

  onMessage(handler: (msg: HubToWorkerMessage) => void): void {
    this.#handlers.push(handler);
  }

  close(): void {
    if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
      this.ws.close();
    }
  }
}

describe('Wave A3 Hub Fixes', () => {
  const tempDirs: string[] = [];
  const servers: HubServerInstance[] = [];
  const workers: CakeWorkerClient[] = [];
  const sockets: MockWsWorker[] = [];

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  async function bootHub(options: {
    readonly enableMockModel?: boolean;
    readonly listen?: boolean;
    readonly pushSender?: PushSender;
  } = {}) {
    const dataDir = await makeTempDir('cake-wa3-');
    const hub = await createHubServer({
      sqlitePath: ':memory:',
      config: {
        dataDir,
        masterKey: crypto.randomBytes(32),
        secureCookies: false,
        host: '127.0.0.1',
        port: 0,
      },
      enableMockModel: options.enableMockModel ?? true,
      ...(options.pushSender ? { pushSender: options.pushSender } : {}),
    });
    servers.push(hub);

    let hubUrl = '';
    let wsUrl = '';
    if (options.listen) {
      await hub.app.listen({ host: '127.0.0.1', port: 0 });
      const addr = hub.app.server.address() as AddressInfo;
      hubUrl = `http://127.0.0.1:${addr.port}`;
      wsUrl = `ws://127.0.0.1:${addr.port}/ws/worker`;
    }

    const bootRes = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/bootstrap',
      payload: { username: 'alice', password: 'alice-password-123' },
    });
    expect(bootRes.statusCode).toBe(201);
    const aliceCookie = extractCookie(bootRes.headers);
    const aliceUserId = (bootRes.json() as { user: { id: string } }).user.id;

    const inviteRes = await hub.app.inject({
      method: 'POST',
      url: '/api/invites',
      headers: { cookie: aliceCookie },
      payload: { canUseHubDocker: false },
    });
    expect(inviteRes.statusCode).toBe(201);
    const inviteToken = (inviteRes.json() as { invite: { token: string } }).invite.token;

    const joinRes = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/join',
      payload: { token: inviteToken, username: 'bob', password: 'bob-password-123' },
    });
    expect(joinRes.statusCode).toBe(201);
    const bobCookie = extractCookie(joinRes.headers);
    const bobUserId = (joinRes.json() as { user: { id: string } }).user.id;

    return {
      hub,
      dataDir,
      hubUrl,
      wsUrl,
      aliceCookie,
      aliceUserId,
      bobCookie,
      bobUserId,
    };
  }

  async function pairRealWorker(options: {
    hub: HubServerInstance;
    hubUrl: string;
    cookie: string;
    rootDir: string;
  }) {
    const stateDir = await makeTempDir('cake-wa3-wkr-');
    const pairRes = await options.hub.app.inject({
      method: 'POST',
      url: '/api/workers/pair',
      headers: { cookie: options.cookie },
      payload: {},
    });
    expect(pairRes.statusCode).toBe(201);
    const pairing = pairRes.json().pairing as { id: string; code: string };

    let connectedResolve!: () => void;
    const connectedPromise = new Promise<void>((resolve) => {
      connectedResolve = resolve;
    });

    const worker = new CakeWorkerClient({
      stateDir,
      hubUrl: options.hubUrl,
      workerName: 'Real QA Worker',
      kind: 'pc',
      rootPath: options.rootDir,
      logger: () => {},
      onConnected: () => connectedResolve(),
    });
    workers.push(worker);

    const pairPromise = worker.pair({
      hubUrl: options.hubUrl,
      code: pairing.code,
      workerName: 'Real QA Worker',
      kind: 'pc',
      rootPath: options.rootDir,
    });

    await waitFor(async () => {
      const poll = await options.hub.app.inject({
        method: 'GET',
        url: `/api/workers/pair/${pairing.id}`,
        headers: { cookie: options.cookie },
      });
      return poll.json().pairing.status === 'awaiting_confirm' ? true : undefined;
    });

    const confirmRes = await options.hub.app.inject({
      method: 'POST',
      url: `/api/workers/pair/${pairing.id}/confirm`,
      headers: { cookie: options.cookie },
      payload: { confirm: true },
    });
    expect(confirmRes.statusCode).toBe(200);
    const pairResult = await pairPromise;

    const policy = loadOrCreatePolicy(stateDir, options.rootDir);
    policy.allowWrite = true;
    policy.allowShell = true;
    savePolicy(stateDir, policy);

    void worker.connect().catch(() => {});
    await connectedPromise;
    await worker.sendPolicyUpdate();

    await waitFor(async () => {
      const res = await options.hub.app.inject({
        method: 'GET',
        url: '/api/workers',
        headers: { cookie: options.cookie },
      });
      const list = res.json().workers as Array<{
        id: string;
        localPolicy: { allowWrite: boolean; allowShell: boolean };
      }>;
      const found = list.find((w) => w.id === pairResult.workerId);
      return found?.localPolicy.allowWrite && found.localPolicy.allowShell ? found : undefined;
    });

    const permRes = await options.hub.app.inject({
      method: 'PATCH',
      url: `/api/workers/${pairResult.workerId}/permissions`,
      headers: { cookie: options.cookie },
      payload: { read: 'allow', write: 'allow', shell: 'allow' },
    });
    expect(permRes.statusCode).toBe(200);
    return { workerId: pairResult.workerId, worker };
  }

  async function pairMockWsWorker(
    hub: HubServerInstance,
    wsUrl: string,
    cookie: string,
  ) {
    const { publicKey, privateKey: _priv } = crypto.generateKeyPairSync('ed25519');
    const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

    const pairRes = await hub.app.inject({
      method: 'POST',
      url: '/api/workers/pair',
      headers: { cookie },
      payload: {},
    });
    expect(pairRes.statusCode).toBe(201);
    const pairing = pairRes.json().pairing as { id: string; code: string };

    const ws = await MockWsWorker.connect(wsUrl);
    sockets.push(ws);

    const pendingPromise = new Promise<void>((resolve) => {
      ws.onMessage((msg) => {
        if (msg.type === 'pair_pending') {
          resolve();
        }
      });
    });
    const confirmedPromise = new Promise<string>((resolve) => {
      ws.onMessage((msg) => {
        if (msg.type === 'pair_confirmed') {
          resolve(msg.workerId);
        }
      });
    });

    ws.send({
      type: 'pair_hello',
      code: pairing.code,
      workerName: 'Mock QA Worker',
      kind: 'pc',
      platform: 'linux',
      rootPath: '/workspace',
      publicKeyPem,
      localPolicy: {
        allowedRoots: ['/workspace'],
        allowRead: true,
        allowWrite: true,
        allowShell: true,
        allowBrowser: true,
        allowDesktop: true,
        allowNetwork: false,
        allowLocalMcpBridge: true,
        allowedAcpBinaries: [],
      },
      acpAgents: [],
      mcpServers: [{ id: 'playwright', name: 'Playwright', toolCount: 2 }],
    });

    await pendingPromise;

    const confirmRes = await hub.app.inject({
      method: 'POST',
      url: `/api/workers/pair/${pairing.id}/confirm`,
      headers: { cookie },
      payload: { confirm: true },
    });
    expect(confirmRes.statusCode).toBe(200);
    const workerId = await confirmedPromise;

    const permRes = await hub.app.inject({
      method: 'PATCH',
      url: `/api/workers/${workerId}/permissions`,
      headers: { cookie },
      payload: {
        read: 'allow',
        write: 'allow',
        shell: 'allow',
        browser: 'allow',
        desktop: 'allow',
        mcp: 'allow',
      },
    });
    expect(permRes.statusCode).toBe(200);
    return { workerId, ws };
  }

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const w of workers.splice(0)) {
      await w.stop().catch(() => undefined);
    }
    for (const s of sockets.splice(0)) {
      s.close();
    }
    for (const hub of servers.splice(0)) {
      await hub.close().catch(() => undefined);
    }
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('1. Fixes /verify tool starvation in plan mode (grants verify tools gated by ApprovalGate, withholds write/edit)', async () => {
    const { hub, hubUrl, wsUrl, aliceCookie } = await bootHub({
      listen: true,
      enableMockModel: true,
    });
    const rootDir = await makeTempDir('cake-wa3-verify-root-');
    const { workerId: realWorkerId } = await pairRealWorker({
      hub,
      hubUrl,
      cookie: aliceCookie,
      rootDir,
    });
    const { workerId: mockWorkerId, ws } = await pairMockWsWorker(hub, wsUrl, aliceCookie);

    const observedOps: string[] = [];
    ws.onMessage((msg) => {
      if (msg.type === 'noca_observe') {
        observedOps.push(`noca_observe:${msg.lane}`);
        ws.send({
          type: 'noca_observe_result',
          requestId: msg.requestId,
          ok: true,
          observation: {
            lane: msg.lane,
            stateId: 'st_verify_1',
            capturedAt: new Date().toISOString(),
            elements: [],
          },
        });
      } else if (msg.type === 'noca_action') {
        observedOps.push(`noca_action:${msg.action.action}`);
        ws.send({
          type: 'noca_action_result',
          requestId: msg.requestId,
          result: {
            ok: true,
            lane: msg.action.lane,
            stateId: msg.action.stateId,
            newStateId: 'st_verify_2',
            summary: 'Clicked',
          },
        });
      } else if (msg.type === 'mcp_list_tools') {
        observedOps.push('mcp_list_tools');
        ws.send({
          type: 'mcp_tools_result',
          requestId: msg.requestId,
          ok: true,
          tools: [
            {
              serverId: 'playwright',
              serverName: 'Playwright',
              name: 'snapshot',
              description: 'DOM snapshot',
            },
          ],
        });
      } else if (msg.type === 'mcp_call_tool') {
        observedOps.push(`mcp_call:${msg.toolName}`);
        ws.send({
          type: 'mcp_call_result',
          requestId: msg.requestId,
          ok: true,
          output: 'snapshot-ok',
          isError: false,
        });
      }
    });

    // 1a. NOCA observe/action + MCP list/call succeed in /verify plan mode on mock worker
    const nocaThreadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: aliceCookie },
      payload: {
        title: 'Verify NOCA/MCP Thread',
        environmentId: mockWorkerId,
        model: 'cake-mock/mock-1',
        mode: 'plan',
        permissionMode: 'yolo',
      },
    });
    const nocaThreadId = nocaThreadRes.json().thread.id as string;

    hub.piEngine.setMockResponses([
      fauxAssistantMessage(
        [
          fauxToolCall('cake_noca_observe', { lane: 'browser', url: 'http://127.0.0.1:3000' }),
          fauxToolCall('cake_noca_action', {
            lane: 'browser',
            stateId: 'st_verify_1',
            action: 'click',
            targetIndex: 0,
          }),
          fauxToolCall('cake_mcp_list_tools', {}),
          fauxToolCall('cake_mcp_call_tool', {
            serverId: 'playwright',
            toolName: 'snapshot',
            args: {},
          }),
        ],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('Browser & MCP tiers verified.'),
    ]);

    const sendNocaRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${nocaThreadId}/messages`,
      headers: { cookie: aliceCookie },
      payload: { text: '/verify check browser and mcp', mode: 'plan' },
    });
    expect(sendNocaRes.statusCode).toBe(200);

    const nocaSettled = await waitFor(async () => {
      const r = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${nocaThreadId}`,
        headers: { cookie: aliceCookie },
      });
      const body = r.json() as { thread: ThreadRecord; events: ThreadEvent[] };
      return body.thread.status !== 'running' ? body : undefined;
    });
    expect(nocaSettled.thread.status).toBe('finished');
    expect(observedOps).toContain('noca_observe:browser');
    expect(observedOps).toContain('noca_action:click');
    expect(observedOps).toContain('mcp_list_tools');
    expect(observedOps).toContain('mcp_call:snapshot');

    // 1b. cake_run_shell executes on real worker in /verify plan mode while cake_write_file stays withheld!
    const shellThreadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: aliceCookie },
      payload: {
        title: 'Verify Shell Thread',
        environmentId: realWorkerId,
        model: 'cake-mock/mock-1',
        mode: 'plan',
        permissionMode: 'yolo',
      },
    });
    const shellThreadId = shellThreadRes.json().thread.id as string;

    hub.piEngine.setMockResponses([
      fauxAssistantMessage(
        [
          fauxToolCall('cake_run_shell', { command: 'node -e "console.log(12345)"' }),
          fauxToolCall('cake_write_file', { path: 'evil.txt', content: 'mutated' }),
        ],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('Shell tier verified without mutating files.'),
    ]);

    await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${shellThreadId}/messages`,
      headers: { cookie: aliceCookie },
      payload: { text: '/verify check shell', mode: 'plan' },
    });

    const shellSettled = await waitFor(async () => {
      const r = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${shellThreadId}`,
        headers: { cookie: aliceCookie },
      });
      const body = r.json() as { thread: ThreadRecord; events: ThreadEvent[] };
      return body.thread.status !== 'running' ? body : undefined;
    });
    expect(shellSettled.thread.status).toBe('finished');
    const shellToolResults = shellSettled.events.filter((e) => e.type === 'tool_result');
    const shellRes = shellToolResults.find((e) => e.payload.toolName === 'cake_run_shell');
    expect(shellRes?.payload.isError).toBe(false);
    expect(shellRes?.payload.output).toContain('12345');
    expect(shellToolResults.find((e) => e.payload.toolName === 'cake_write_file')).toBeUndefined();

    // 1c. Sacred Zone #3: destructive shell command in /verify under 'ask' permissionMode STILL parks for ApprovalGate!
    await hub.app.inject({
      method: 'PATCH',
      url: `/api/threads/${shellThreadId}`,
      headers: { cookie: aliceCookie },
      payload: { permissionMode: 'ask' },
    });
    hub.piEngine.setMockResponses([
      fauxAssistantMessage(
        [fauxToolCall('cake_run_shell', { command: 'git push origin main' })],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('Done after approval.'),
    ]);
    await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${shellThreadId}/messages`,
      headers: { cookie: aliceCookie },
      payload: { text: '/cake-qa-verify check approval gate', mode: 'plan' },
    });

    const approvalEvt = await waitFor(async () => {
      const r = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${shellThreadId}`,
        headers: { cookie: aliceCookie },
      });
      const events = (r.json() as { events: ThreadEvent[] }).events;
      return events.find((e) => e.type === 'approval_requested');
    });
    expect(approvalEvt.type).toBe('approval_requested');
    expect(approvalEvt.payload.toolName).toBe('cake_run_shell');

    await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${shellThreadId}/approvals/${approvalEvt.payload.approvalId}`,
      headers: { cookie: aliceCookie },
      payload: { decision: 'allow_once', callHash: approvalEvt.payload.callHash },
    });
    await waitFor(async () => {
      const r = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${shellThreadId}`,
        headers: { cookie: aliceCookie },
      });
      return r.json().thread.status === 'finished' ? true : undefined;
    });
  });

  it('2. Automatically fails over once on 429/overloaded errors via AUTO_PROVIDER_PRIORITY and emits a thought event', async () => {
    const { hub, aliceCookie } = await bootHub({ enableMockModel: true });

    // Configure fallback provider key ('deepseek')
    const keyRes = await hub.app.inject({
      method: 'POST',
      url: '/api/keys',
      headers: { cookie: aliceCookie },
      payload: {
        provider: 'deepseek',
        label: 'DeepSeek Fallback',
        apiKey: 'sk-deepseek-test-1234',
      },
    });
    expect(keyRes.statusCode).toBe(201);

    const origFetch = globalThis.fetch;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('api.deepseek.com')) {
        const sse = [
          `data: ${JSON.stringify({
            id: 'chatcmpl-failover',
            object: 'chat.completion.chunk',
            created: 1700000000,
            model: 'deepseek-flash',
            choices: [
              {
                index: 0,
                delta: { role: 'assistant', content: 'Recovered on deepseek fallback!' },
                finish_reason: null,
              },
            ],
          })}`,
          `data: ${JSON.stringify({
            id: 'chatcmpl-failover',
            object: 'chat.completion.chunk',
            created: 1700000000,
            model: 'deepseek-flash',
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 10, completion_tokens: 6, total_tokens: 16 },
          })}`,
          'data: [DONE]',
          '',
        ].join('\n\n');
        return new Response(sse, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      return origFetch(input, init);
    });

    const threadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: aliceCookie },
      payload: { title: 'Failover Thread', model: 'cake-mock/mock-1', mode: 'ask' },
    });
    const threadId = threadRes.json().thread.id as string;

    hub.piEngine.setMockResponses([
      fauxAssistantMessage([], {
        stopReason: 'error',
        errorMessage: '429 Too Many Requests: rate limit exceeded',
      }),
    ]);

    const msgRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/messages`,
      headers: { cookie: aliceCookie },
      payload: { text: 'Hello with failover' },
    });
    expect(msgRes.statusCode).toBe(200);

    const settled = await waitFor(async () => {
      const r = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${threadId}`,
        headers: { cookie: aliceCookie },
      });
      const body = r.json() as { thread: ThreadRecord; events: ThreadEvent[] };
      const completed = body.events.find((e) => e.type === 'run_completed');
      return completed ? body : undefined;
    });

    expect(fetchSpy).toHaveBeenCalled();
    expect(settled.thread.status).toBe('finished');
    const thoughtEvt = settled.events.find(
      (e) => e.type === 'thought' && e.payload.text.includes('Rate limited on cake-mock'),
    );
    expect(thoughtEvt).toBeDefined();
    expect(thoughtEvt?.type === 'thought' ? thoughtEvt.payload.text : '').toContain(
      'falling back to deepseek/deepseek-flash',
    );
    const assistantMsg = settled.events.find((e) => e.type === 'assistant_message');
    expect(assistantMsg?.type === 'assistant_message' ? assistantMsg.payload.text : '').toContain(
      'Recovered on deepseek fallback!',
    );
    // Should NOT emit duplicate user_message events
    expect(settled.events.filter((e) => e.type === 'user_message')).toHaveLength(1);
  });

  it('3. Streams throttled ephemeral tool_output_delta events from cake_run_shell over SSE', async () => {
    const { hub, hubUrl, aliceCookie } = await bootHub({
      listen: true,
      enableMockModel: true,
    });
    const rootDir = await makeTempDir('cake-wa3-stream-root-');
    const { workerId } = await pairRealWorker({
      hub,
      hubUrl,
      cookie: aliceCookie,
      rootDir,
    });

    const sseRes = await fetch(`${hubUrl}/api/events/stream?afterSeq=0`, {
      headers: { cookie: aliceCookie },
    });
    expect(sseRes.ok).toBe(true);
    const reader = sseRes.body!.getReader();

    const threadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: aliceCookie },
      payload: {
        title: 'Stream Shell Output',
        environmentId: workerId,
        model: 'cake-mock/mock-1',
        mode: 'build',
        permissionMode: 'yolo',
      },
    });
    const threadId = threadRes.json().thread.id as string;

    const streamScript = [
      'console.log("line-1");',
      'setTimeout(() => {',
      '  console.log("X".repeat(600));',
      '  console.log("line-final");',
      '}, 180);',
    ].join(' ');

    hub.piEngine.setMockResponses([
      fauxAssistantMessage(
        [fauxToolCall('cake_run_shell', { command: `node -e ${JSON.stringify(streamScript)}` })],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('Streaming finished.'),
    ]);

    await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/messages`,
      headers: { cookie: aliceCookie },
      payload: { text: 'Run streaming shell' },
    });

    const sseBuf = await readSseUntil(
      reader,
      (buf) => buf.includes('"type":"run_completed"') && buf.includes('"type":"tool_output_delta"'),
    );
    await reader.cancel().catch(() => undefined);

    const deltaLines = sseBuf
      .split('\n')
      .filter((l) => l.startsWith('data: ') && l.includes('"type":"tool_output_delta"'))
      .map((l) => JSON.parse(l.slice(6)) as ThreadEvent);

    expect(deltaLines.length).toBeGreaterThanOrEqual(2);
    expect(deltaLines[0]!.seq).toBe(0);
    const combinedChunks = deltaLines
      .map((e) => (e.type === 'tool_output_delta' ? e.payload.chunk : ''))
      .join('');
    expect(combinedChunks).toContain('line-1');
    expect(combinedChunks).toContain('X'.repeat(600));
    expect(combinedChunks).toContain('line-final');
  });

  it('4. Registers cake_propose_lesson in PiEngine and persists lessons while blocking guests', async () => {
    const { hub, aliceCookie, aliceUserId } = await bootHub({ enableMockModel: true });

    const threadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: aliceCookie },
      payload: { title: 'Lesson Tool Thread', model: 'cake-mock/mock-1', mode: 'plan' },
    });
    const threadId = threadRes.json().thread.id as string;

    hub.piEngine.setMockResponses([
      fauxAssistantMessage(
        [
          fauxToolCall('cake_propose_lesson', {
            scope: 'me',
            slug: 'strict-null-checks',
            title: 'Enable strict TS checks',
            rule: 'Always verify exactOptionalPropertyTypes before returning.',
            rationale: 'Prevents undefined property assignment bugs.',
          }),
        ],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('Lesson proposed.'),
    ]);

    await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/messages`,
      headers: { cookie: aliceCookie },
      payload: { text: 'Propose a lesson' },
    });

    const settled = await waitFor(async () => {
      const r = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${threadId}`,
        headers: { cookie: aliceCookie },
      });
      return r.json().thread.status === 'finished' ? (r.json() as { events: ThreadEvent[] }) : undefined;
    });

    const toolRes = settled.events.find(
      (e) => e.type === 'tool_result' && e.payload.toolName === 'cake_propose_lesson',
    );
    expect(toolRes?.type === 'tool_result' ? toolRes.payload.isError : true).toBe(false);

    const lessons = await hub.knowledgeTree.listLessons(aliceUserId, { scope: 'me' });
    expect(lessons).toHaveLength(1);
    expect(lessons[0]!.slug).toBe('strict-null-checks');
    expect(lessons[0]!.scopeKind).toBe('me');
    expect(lessons[0]!.createdFromRun).toMatch(/^run_/);

    // Guest collaborators cannot invoke cake_propose_lesson
    const shareRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/share`,
      headers: { cookie: aliceCookie },
      payload: { mode: 'collaborate' },
    });
    const token = shareRes.json().share.token as string;
    hub.piEngine.setMockResponses([
      fauxAssistantMessage(
        [
          fauxToolCall('cake_propose_lesson', {
            scope: 'global',
            title: 'Guest Injection',
            rule: 'Should never persist.',
          }),
        ],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('Guest done.'),
    ]);
    await hub.app.inject({
      method: 'POST',
      url: `/api/public/s/${token}/messages`,
      payload: { displayName: 'Mallory', text: 'Try proposing a lesson' },
    });
    await waitFor(async () => {
      const r = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${threadId}`,
        headers: { cookie: aliceCookie },
      });
      return r.json().thread.status === 'finished' ? true : undefined;
    });
    const allLessons = await hub.knowledgeTree.listLessons(aliceUserId);
    expect(allLessons.find((l) => l.title === 'Guest Injection')).toBeUndefined();
  });

  it('5. Uses /?screen=chat&thread=<id> deep-link URL in Web Push notifications', async () => {
    const deliveredUrls: string[] = [];
    const sender: PushSender = async (_sub, payload) => {
      const parsed = JSON.parse(typeof payload === 'string' ? payload : String(payload)) as {
        url: string;
      };
      deliveredUrls.push(parsed.url);
      return { statusCode: 201 };
    };

    const { hub, aliceCookie, aliceUserId } = await bootHub({ pushSender: sender });
    await hub.app.inject({
      method: 'POST',
      url: '/api/push/subscribe',
      headers: { cookie: aliceCookie },
      payload: {
        endpoint: 'https://push.example.test/sub-url-test',
        keys: { p256dh: 'BOr7_valid_p256dh_key', auth: 'valid_auth_secret' },
      },
    });

    await hub.webPush.notify(aliceUserId, 'run_completed', {
      threadId: 'thr_deep_link_1',
      title: 'Done',
      body: 'Check chat',
    });

    expect(deliveredUrls).toEqual(['/?screen=chat&thread=thr_deep_link_1']);
  });

  it('6. Accepts "me" lesson scope and supports DELETE /api/learning/files and DELETE /api/learning/skills/:slug with path traversal protection', async () => {
    const { hub, aliceCookie, aliceUserId, bobCookie } = await bootHub();

    // 6a. 'me' lesson scope works end-to-end (no HTTP 400!)
    const lessonRes = await hub.app.inject({
      method: 'POST',
      url: '/api/learning/lessons',
      headers: { cookie: aliceCookie },
      payload: {
        scope: 'me',
        slug: 'concise-replies',
        title: 'Keep replies concise',
        rule: 'Prefer short bullet summaries.',
      },
    });
    expect(lessonRes.statusCode).toBe(201);
    const createdLesson = lessonRes.json().lesson as LessonRecord;
    expect(createdLesson.scope).toBe('me');
    expect(createdLesson.scopeKind).toBe('me');
    expect(createdLesson.relativePath).toBe('me/lessons/concise-replies.md');

    await hub.knowledgeTree.mutateLesson(aliceUserId, createdLesson.id, {
      action: 'promote',
      force: true,
    });
    const composed = await hub.knowledgeTree.composeKnowledgeContext(aliceUserId, {
      taskType: 'general',
    });
    expect(composed.lessonsApplied).toContain(createdLesson.id);
    expect(composed.promptBlock).toContain('[me] Keep replies concise');

    // 6b. DELETE /api/learning/files?path=... + traversal protection + tenant isolation
    await hub.app.inject({
      method: 'PUT',
      url: '/api/learning/files',
      headers: { cookie: aliceCookie },
      payload: { relativePath: 'domain/testing/notes.md', content: '# Testing Notes\n' },
    });

    // Traversal rejected with 400
    const traversalDel = await hub.app.inject({
      method: 'DELETE',
      url: '/api/learning/files?path=../../secret.md',
      headers: { cookie: aliceCookie },
    });
    expect(traversalDel.statusCode).toBe(400);

    // Bob cannot delete Alice's file
    const bobDel = await hub.app.inject({
      method: 'DELETE',
      url: '/api/learning/files?path=domain/testing/notes.md',
      headers: { cookie: bobCookie },
    });
    expect(bobDel.statusCode).toBe(404);

    // Alice deletes her file cleanly
    const aliceDelFile = await hub.app.inject({
      method: 'DELETE',
      url: '/api/learning/files?path=domain/testing/notes.md',
      headers: { cookie: aliceCookie },
    });
    expect(aliceDelFile.statusCode).toBe(200);
    expect(await hub.knowledgeTree.readFile(aliceUserId, 'domain/testing/notes.md')).toBeUndefined();

    // 6c. DELETE /api/learning/skills/:slug
    await hub.app.inject({
      method: 'POST',
      url: '/api/learning/skills',
      headers: { cookie: aliceCookie },
      payload: {
        name: 'custom-qa',
        description: 'Custom QA checklist',
        content: '# Checklist\n- Check all',
      },
    });
    const badSkillDel = await hub.app.inject({
      method: 'DELETE',
      url: '/api/learning/skills/..%2Fevil',
      headers: { cookie: aliceCookie },
    });
    expect(badSkillDel.statusCode).toBe(400);

    const skillDel = await hub.app.inject({
      method: 'DELETE',
      url: '/api/learning/skills/custom-qa',
      headers: { cookie: aliceCookie },
    });
    expect(skillDel.statusCode).toBe(200);
    const listSkills = await hub.app.inject({
      method: 'GET',
      url: '/api/learning/skills',
      headers: { cookie: aliceCookie },
    });
    expect(listSkills.json().skills).toEqual([]);
  });

  it('7. Supports owner-only DELETE /api/projects/:id (detaching threads) and persists Kickstart Step 1 -> Step 2 across reloads', async () => {
    const { hub, aliceCookie, bobCookie } = await bootHub({ enableMockModel: true });

    // 7a. Kickstart Step 1 persists kickstartStep: 1, kickstartStep2Engine, kickstartStep2Model
    hub.piEngine.setMockResponses([fauxAssistantMessage('Step 1 spec ready.')]);
    const kickRes = await hub.app.inject({
      method: 'POST',
      url: '/api/projects/kickstart',
      headers: { cookie: aliceCookie },
      payload: {
        name: 'Persisted Kickstart App',
        idea: 'Build a personal recipe tracker',
        step1Model: 'cake-mock/mock-1',
        step2AgentEngine: 'pi',
        step2Model: 'cake-mock/mock-1',
      },
    });
    expect(kickRes.statusCode).toBe(201);
    const step1 = kickRes.json() as KickstartSessionResult;
    expect(step1.thread.kickstartStep).toBe(1);
    expect(step1.thread.kickstartStep2Engine).toBe('pi');
    expect(step1.thread.kickstartStep2Model).toBe('cake-mock/mock-1');

    // Simulate reload via GET /api/threads/:id
    const reloaded1 = await waitFor(async () => {
      const r = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${step1.thread.id}`,
        headers: { cookie: aliceCookie },
      });
      return r.json().thread.status === 'finished' ? (r.json().thread as ThreadRecord) : undefined;
    });
    expect(reloaded1.kickstartStep).toBe(1);
    expect(reloaded1.kickstartStep2Engine).toBe('pi');
    expect(reloaded1.kickstartStep2Model).toBe('cake-mock/mock-1');

    // Kickstart Step 2 persists kickstartStep: 2
    hub.piEngine.setMockResponses([fauxAssistantMessage('Step 2 UI sketch ready.')]);
    const step2Res = await hub.app.inject({
      method: 'POST',
      url: `/api/projects/${step1.project.id}/kickstart/step2`,
      headers: { cookie: aliceCookie },
      payload: { threadId: step1.thread.id },
    });
    expect(step2Res.statusCode).toBe(200);
    const step2 = step2Res.json() as KickstartSessionResult;
    expect(step2.thread.kickstartStep).toBe(2);

    const reloaded2 = await waitFor(async () => {
      const r = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${step1.thread.id}`,
        headers: { cookie: aliceCookie },
      });
      return r.json().thread.status === 'finished' ? (r.json().thread as ThreadRecord) : undefined;
    });
    expect(reloaded2.kickstartStep).toBe(2);

    // 7b. Add Bob as member; Bob gets 403 on DELETE /api/projects/:id
    const addMemberRes = await hub.app.inject({
      method: 'POST',
      url: `/api/projects/${step1.project.id}/members`,
      headers: { cookie: aliceCookie },
      payload: { username: 'bob' },
    });
    expect(addMemberRes.statusCode).toBe(201);

    const bobDeleteRes = await hub.app.inject({
      method: 'DELETE',
      url: `/api/projects/${step1.project.id}`,
      headers: { cookie: bobCookie },
    });
    expect(bobDeleteRes.statusCode).toBe(403);

    // Owner deletes project -> succeeds, members removed, thread preserved with projectId: null
    const ownerDeleteRes = await hub.app.inject({
      method: 'DELETE',
      url: `/api/projects/${step1.project.id}`,
      headers: { cookie: aliceCookie },
    });
    expect(ownerDeleteRes.statusCode).toBe(200);

    const projectsAfter = await hub.app.inject({
      method: 'GET',
      url: '/api/projects',
      headers: { cookie: aliceCookie },
    });
    expect(
      (projectsAfter.json().projects as Array<{ id: string }>).find(
        (p) => p.id === step1.project.id,
      ),
    ).toBeUndefined();

    const threadAfter = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${step1.thread.id}`,
      headers: { cookie: aliceCookie },
    });
    expect(threadAfter.statusCode).toBe(200);
    expect(threadAfter.json().thread.projectId).toBeNull();
  });

  it('8. Emits safe redacted guest_notice when a guest posts to a collaborate share with no owner AI provider configured', async () => {
    const { hub, hubUrl, aliceCookie } = await bootHub({
      listen: true,
      enableMockModel: false,
    });

    const threadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: aliceCookie },
      payload: { title: 'No Key Share', model: 'auto', mode: 'ask' },
    });
    const threadId = threadRes.json().thread.id as string;

    const shareRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/share`,
      headers: { cookie: aliceCookie },
      payload: { mode: 'collaborate' },
    });
    const token = shareRes.json().share.token as string;

    const streamRes = await fetch(`${hubUrl}/api/public/s/${token}/stream?afterSeq=0&guestName=Sam`);
    expect(streamRes.ok).toBe(true);
    const reader = streamRes.body!.getReader();

    const postRes = await hub.app.inject({
      method: 'POST',
      url: `/api/public/s/${token}/messages`,
      payload: { displayName: 'Sam', text: 'Hello owner AI?' },
    });
    expect(postRes.statusCode).toBe(201);

    const sseBuf = await readSseUntil(reader, (buf) => buf.includes('"type":"guest_notice"'));
    await reader.cancel().catch(() => undefined);

    expect(sseBuf).toContain('"type":"guest_notice"');
    expect(sseBuf).toContain(
      'This shared chat cannot reply right now (no Hub AI provider configured by the owner).',
    );
    expect(sseBuf).not.toContain('"type":"run_failed"');

    const publicViewRes = await hub.app.inject({
      method: 'GET',
      url: `/api/public/s/${token}`,
    });
    expect(publicViewRes.statusCode).toBe(200);
    const view = publicViewRes.json() as PublicShareView;
    const notice = view.events.find((e) => e.type === 'guest_notice');
    expect(notice).toBeDefined();
    expect(notice?.type === 'guest_notice' ? notice.payload.level : undefined).toBe('error');
    expect(view.events.find((e) => e.type === 'run_failed')).toBeUndefined();
  });
});
