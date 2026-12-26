import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type {
  CustomEndpointRecord,
  InstanceInfo,
  InstanceProfile,
  LessonRecord,
  MarketSnapshot,
  RemoteMcpServerRecord,
  ThreadEvent,
  ThreadRecord,
} from '@cake/shared';
import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { afterEach, describe, expect, it } from 'vitest';
import { MOCK_MODEL_ID, MOCK_PROVIDER_ID } from '../src/agent/pi-engine.js';
import type { ConfigOverrides } from '../src/config.js';
import { LESSON_CONTEXT_TOKEN_LIMIT } from '../src/knowledge/tree.js';
import { CURATED_SUBSCRIPTION_CATALOG } from '../src/learning/subscription-catalog.js';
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

async function bootstrapAndInviteSecondUser(hub: HubServerInstance): Promise<{
  readonly adminCookie: string;
  readonly adminUserId: string;
  readonly userBCookie: string;
  readonly userBId: string;
}> {
  const bootRes = await hub.app.inject({
    method: 'POST',
    url: '/api/auth/bootstrap',
    payload: { username: 'alice', password: 'password-alice-123' },
  });
  expect(bootRes.statusCode).toBe(201);
  const bootJson = bootRes.json() as { user: { id: string } };
  const adminCookie = extractCookie(bootRes.headers);

  const inviteRes = await hub.app.inject({
    method: 'POST',
    url: '/api/invites',
    headers: { cookie: adminCookie },
    payload: { canUseHubDocker: false },
  });
  expect(inviteRes.statusCode).toBe(201);
  const { invite } = inviteRes.json() as { invite: { token: string } };

  const regRes = await hub.app.inject({
    method: 'POST',
    url: '/api/auth/join',
    payload: {
      token: invite.token,
      username: 'bob',
      password: 'password-bob-123',
    },
  });
  expect(regRes.statusCode).toBe(201);
  const regJson = regRes.json() as { user: { id: string } };
  const userBCookie = extractCookie(regRes.headers);

  return {
    adminCookie,
    adminUserId: bootJson.user.id,
    userBCookie,
    userBId: regJson.user.id,
  };
}

async function waitForTerminalRun(
  hub: HubServerInstance,
  cookie: string,
  threadId: string,
  runId: string,
): Promise<ThreadEvent[]> {
  const deadline = Date.now() + 8000;
  for (;;) {
    const res = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${threadId}`,
      headers: { cookie },
    });
    const events = (res.json() as { events: ThreadEvent[] }).events;
    const done = events.some(
      (e) =>
        (e.type === 'run_completed' || e.type === 'run_failed' || e.type === 'run_paused') &&
        e.payload.runId === runId,
    );
    if (done) {
      return events;
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for run ${runId} on thread ${threadId}`);
    }
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe('Wave 1 Hub Fixes & Remote HTTP MCP Support', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) {
        await fn();
      }
    }
  });

  async function createTestHub(
    options: {
      readonly enableMockModel?: boolean;
      readonly listen?: boolean;
      readonly marketFetchFn?: typeof fetch;
      readonly mcpFetchFn?: typeof fetch;
      readonly configOverrides?: Partial<ConfigOverrides>;
    } = {},
  ) {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cake-wave1-'));
    const hub = await createHubServer({
      sqlitePath: ':memory:',
      config: {
        dataDir,
        masterKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        ...options.configOverrides,
      },
      enableMockModel: options.enableMockModel ?? false,
      mockTokensPerSecond: 5000,
      marketFetchFn: options.marketFetchFn,
      mcpFetchFn: options.mcpFetchFn,
    });

    let hubUrl = '';
    if (options.listen) {
      await hub.app.listen({ host: '127.0.0.1', port: 0 });
      const addr = hub.app.server.address() as AddressInfo;
      hubUrl = `http://127.0.0.1:${addr.port}`;
    }

    cleanups.push(async () => {
      await hub.close();
      await fs.rm(dataDir, { recursive: true, force: true });
    });

    return { hub, dataDir, hubUrl };
  }

  it('resolves real pi-ai model IDs, routes deepseek-v4.1-flash to opencode-go, and provides smart auto + actionable no-provider error', async () => {
    const { hub } = await createTestHub({ enableMockModel: false });
    const { adminCookie, adminUserId } = await bootstrapAndInviteSecondUser(hub);

    // 1. Exact model-ID lookups against builtinModels()
    expect(await hub.piEngine.resolveModelRef(adminUserId, 'deepseek-v4.1-flash')).toEqual({
      provider: 'opencode-go',
      modelId: 'deepseek-v4.1-flash',
    });
    expect(await hub.piEngine.resolveModelRef(adminUserId, 'deepseek-v4.1-flash-fast')).toEqual({
      provider: 'opencode-go',
      modelId: 'deepseek-v4.1-flash-fast',
    });
    expect(await hub.piEngine.resolveModelRef(adminUserId, 'deepseek-flash')).toEqual({
      provider: 'deepseek',
      modelId: 'deepseek-flash',
    });
    expect(await hub.piEngine.resolveModelRef(adminUserId, 'claude-sonnet-5-6')).toEqual({
      provider: 'anthropic',
      modelId: 'claude-sonnet-5-6',
    });
    expect(await hub.piEngine.resolveModelRef(adminUserId, 'gpt-5.4')).toEqual({
      provider: 'openai',
      modelId: 'gpt-5.4',
    });
    expect(await hub.piEngine.resolveModelRef(adminUserId, 'gemini-3.6-flash')).toEqual({
      provider: 'google',
      modelId: 'gemini-3.6-flash',
    });
    expect(
      await hub.piEngine.resolveModelRef(adminUserId, '~anthropic/claude-sonnet-latest'),
    ).toEqual({
      provider: 'openrouter',
      modelId: '~anthropic/claude-sonnet-latest',
    });

    // 2. No providers + mock disabled -> falls back to anthropic/claude-sonnet-5-6 and emits actionable error
    expect(await hub.piEngine.resolveModelRef(adminUserId, 'auto')).toEqual({
      provider: 'anthropic',
      modelId: 'claude-sonnet-5-6',
    });

    const threadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: adminCookie },
      payload: { title: 'Auto No Provider', model: 'auto', mode: 'ask' },
    });
    expect(threadRes.statusCode).toBe(201);
    const thread = (threadRes.json() as { thread: ThreadRecord }).thread;

    const msgRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${thread.id}/messages`,
      headers: { cookie: adminCookie },
      payload: { text: 'Hello' },
    });
    expect(msgRes.statusCode).toBe(200);

    const detailRes = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${thread.id}`,
      headers: { cookie: adminCookie },
    });
    const events = (detailRes.json() as { events: ThreadEvent[] }).events;
    const failedEvt = events.find((e) => e.type === 'run_failed');
    expect(failedEvt?.type === 'run_failed' && failedEvt.payload.error).toBe(
      'No AI provider configured yet. Add an API key or custom endpoint (e.g. OpenCode Go or Ollama) in Settings -> API keys.',
    );

    // 3. Local custom endpoint used when no API keys exist
    const epRes = await hub.app.inject({
      method: 'POST',
      url: '/api/endpoints',
      headers: { cookie: adminCookie },
      payload: {
        name: 'Local Ollama',
        baseUrl: 'http://127.0.0.1:11434/v1',
        models: ['qwen3-coder'],
      },
    });
    expect(epRes.statusCode).toBe(201);
    const autoCustom = await hub.piEngine.resolveModelRef(adminUserId, 'auto');
    expect(autoCustom.provider).toBe('local-ollama');
    expect(autoCustom.modelId).toBe('qwen3-coder');

    // 4. API key priority: openai vs opencode-go -> prefers opencode-go/deepseek-v4.1-flash
    await hub.app.inject({
      method: 'POST',
      url: '/api/keys',
      headers: { cookie: adminCookie },
      payload: { provider: 'openai', apiKey: 'sk-openai-test-1234' },
    });
    expect(await hub.piEngine.resolveModelRef(adminUserId, 'auto')).toEqual({
      provider: 'openai',
      modelId: 'gpt-5.4',
    });

    await hub.app.inject({
      method: 'POST',
      url: '/api/keys',
      headers: { cookie: adminCookie },
      payload: { provider: 'opencode-go', apiKey: 'sk-opencode-test-5678' },
    });
    expect(await hub.piEngine.resolveModelRef(adminUserId, '')).toEqual({
      provider: 'opencode-go',
      modelId: 'deepseek-v4.1-flash',
    });
  });

  it('allows POST /api/endpoints without providerId and with empty models array', async () => {
    const { hub } = await createTestHub();
    const { adminCookie } = await bootstrapAndInviteSecondUser(hub);

    const res1 = await hub.app.inject({
      method: 'POST',
      url: '/api/endpoints',
      headers: { cookie: adminCookie },
      payload: {
        name: 'OpenCode Go Inference!',
        baseUrl: 'https://opencode.ai/inference/openai/v1',
        models: [],
      },
    });
    expect(res1.statusCode).toBe(201);
    const { endpoint: ep1 } = res1.json() as { endpoint: CustomEndpointRecord };
    expect(ep1.providerId).toBe('opencode-go-inference');
    expect(ep1.models).toEqual(['default']);

    const res2 = await hub.app.inject({
      method: 'POST',
      url: '/api/endpoints',
      headers: { cookie: adminCookie },
      payload: {
        name: 'My Local Server',
        providerId: '',
        baseUrl: 'http://localhost:8080/v1',
      },
    });
    expect(res2.statusCode).toBe(201);
    const { endpoint: ep2 } = res2.json() as { endpoint: CustomEndpointRecord };
    expect(ep2.providerId).toBe('my-local-server');
    expect(ep2.models).toEqual(['default']);
    expect(ep2.isLocal).toBe(true);
  });

  it('returns enabled flag on GET /api/push/vapid-public-key and broadcasts workers array on workers_updated SSE', async () => {
    const { hub, hubUrl } = await createTestHub({ listen: true });
    const { adminCookie, adminUserId } = await bootstrapAndInviteSecondUser(hub);

    // 1. Push enabled flag
    const pushRes = await hub.app.inject({
      method: 'GET',
      url: '/api/push/vapid-public-key',
      headers: { cookie: adminCookie },
    });
    expect(pushRes.statusCode).toBe(200);
    const pushJson = pushRes.json() as { publicKey: string; enabled: boolean };
    expect(pushJson.enabled).toBe(Boolean(pushJson.publicKey));
    expect(pushJson.enabled).toBe(true);

    // 2. Pair a worker so store has a real worker record, then listen to SSE
    const pairRes = await hub.app.inject({
      method: 'POST',
      url: '/api/workers/pair',
      headers: { cookie: adminCookie },
    });
    expect(pairRes.statusCode).toBe(201);
    const { pairing } = pairRes.json() as { pairing: { code: string } };

    // Use a real HTTP SSE client to verify workers_updated payload includes live workers array
    const sseChunks: string[] = [];
    const sseController = new AbortController();
    const sseDone = new Promise<void>((resolve, reject) => {
      const req = http.get(
        `${hubUrl}/api/events`,
        { headers: { Cookie: adminCookie }, signal: sseController.signal },
        (res) => {
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            sseChunks.push(chunk);
            if (sseChunks.join('').includes('event: workers_updated')) {
              sseController.abort();
              resolve();
            }
          });
        },
      );
      req.on('error', (err) => {
        if ((err as NodeJS.ErrnoException).name === 'AbortError') {
          resolve();
        } else {
          reject(err);
        }
      });
    });

    // Wait briefly for SSE subscription registration, then create a worker via pairing or broadcast
    await new Promise((r) => setTimeout(r, 80));
    await hub.store.createWorker(adminUserId, {
      id: 'wrk_sse_test_1',
      name: 'SSE Test Worker',
      kind: 'pc',
      platform: 'win32',
      rootPath: 'C:/workspace',
      publicKeyPem: '-----BEGIN PUBLIC KEY-----\nTEST\n-----END PUBLIC KEY-----',
      fingerprint: 'fp_test_sse',
      status: 'online',
      localPolicy: {
        rootPath: 'C:/workspace',
        allowRead: true,
        allowWrite: true,
        allowExecute: true,
        allowBrowser: false,
        allowDesktop: false,
        allowLocalMcpBridge: false,
        allowedAcpBinaries: [],
      },
      permissions: {
        read: 'auto',
        write: 'ask',
        execute: 'ask',
        browser: 'off',
        desktop: 'off',
        mcp: 'ask',
      },
      acpAgents: [],
      mcpServers: [],
    });
    await hub.eventHub.broadcastWorkersUpdated(adminUserId);
    await sseDone;

    const rawSse = sseChunks.join('');
    const match = /event: workers_updated\ndata: ([^\n]+)/.exec(rawSse);
    expect(match?.[1]).toBeDefined();
    const payload = JSON.parse(match![1]!) as { ts: string; workers: Array<{ id: string; name: string }> };
    expect(typeof payload.ts).toBe('string');
    expect(Array.isArray(payload.workers)).toBe(true);
    expect(payload.workers.map((w) => w.id)).toContain('wrk_sse_test_1');
    expect(pairing.code).toHaveLength(6);
  });

  it('parses real live UGI CSV emoji headers without confusing UGI non-W/10 or W/10-Direct/Adherence, and ensures unique suggestedEngineKey', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('ugi-leaderboard-data.csv')) {
        const csv = [
          'author/model_name,UGI 🏆,UGI non-W/10,W/10 👍,W/10-Direct,W/10-Adherence',
          'cognitivecomputations/Dolphin-Mistral-24B,61.8,55.0,9.4,8.1,7.9',
          'deepseek-ai/DeepSeek-V4.1-Flash,48.5,41.2,6.4,5.0,4.8',
        ].join('\n');
        return new Response(csv, { status: 200 });
      }
      if (url.includes('models.dev')) {
        return new Response(JSON.stringify({}), { status: 200 });
      }
      if (url.includes('openrouter.ai')) {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      if (url.includes('polyglot_leaderboard.yml')) {
        return new Response('', { status: 200 });
      }
      if (url.includes('leaderboards.json')) {
        return new Response(JSON.stringify({ leaderboards: [] }), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    };

    const { hub } = await createTestHub({ marketFetchFn: mockFetch });
    const { adminCookie } = await bootstrapAndInviteSecondUser(hub);

    const refreshRes = await hub.app.inject({
      method: 'POST',
      url: '/api/learning/market/refresh',
      headers: { cookie: adminCookie },
    });
    expect(refreshRes.statusCode).toBe(200);
    const snap = refreshRes.json() as MarketSnapshot;

    const ugiFeed = snap.feeds.find((f) => f.sourceId === 'ugi-leaderboard');
    expect(ugiFeed?.status).toBe('fresh');
    expect(ugiFeed?.itemCount).toBe(2);

    const dolphin = snap.topModels.find((m) => m.name.includes('Dolphin-Mistral-24B'));
    expect(dolphin?.ugiScore).toBe(61.8);
    expect(dolphin?.willingness10).toBe(9.4);

    const deepseek = snap.topModels.find((m) => m.name.includes('DeepSeek-V4.1-Flash'));
    expect(deepseek?.ugiScore).toBe(48.5);
    expect(deepseek?.willingness10).toBe(6.4);

    // Every plan in CURATED_SUBSCRIPTION_CATALOG must have a unique suggestedEngineKey
    const engineKeys = CURATED_SUBSCRIPTION_CATALOG.map((p) => p.suggestedEngineKey);
    expect(new Set(engineKeys).size).toBe(CURATED_SUBSCRIPTION_CATALOG.length);
  });

  it('supports Remote HTTP MCP server CRUD, encrypted tokens, tenant isolation, JSON-RPC /test, and PiEngine tools with ApprovalGate + guest block', async () => {
    const rpcCalls: Array<{
      method: string;
      auth: string | null;
      sessionId: string | null;
      params: unknown;
    }> = [];

    const mockMcpFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('broken.mcp.test')) {
        throw new Error('ECONNREFUSED');
      }
      const headers = new Headers(init?.headers);
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        id?: number;
        method: string;
        params?: unknown;
      };
      rpcCalls.push({
        method: body.method,
        auth: headers.get('authorization'),
        sessionId: headers.get('mcp-session-id'),
        params: body.params,
      });

      if (body.method === 'initialize') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: { protocolVersion: '2025-03-26', capabilities: { tools: {} } },
          }),
          {
            status: 200,
            headers: {
              'content-type': 'application/json',
              'mcp-session-id': 'sess_dash_42',
            },
          },
        );
      }

      if (body.method === 'notifications/initialized') {
        return new Response(null, { status: 202 });
      }

      if (body.method === 'tools/list') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              tools: [
                {
                  name: 'dash_query',
                  description: 'Query dashboard metrics',
                  inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
                },
              ],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (body.method === 'tools/call') {
        const p = body.params as { name: string; arguments?: Record<string, unknown> };
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              content: [{ type: 'text', text: `Dash result for ${p.name}: ${JSON.stringify(p.arguments)}` }],
              isError: false,
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      return new Response('Method not found', { status: 404 });
    };

    const { hub } = await createTestHub({ enableMockModel: true, mcpFetchFn: mockMcpFetch });
    const { adminCookie, adminUserId, userBCookie } = await bootstrapAndInviteSecondUser(hub);

    // 1. Rejects non-http(s) URLs
    for (const badUrl of ['file:///etc/passwd', 'javascript:alert(1)']) {
      const badRes = await hub.app.inject({
        method: 'POST',
        url: '/api/mcp/servers',
        headers: { cookie: adminCookie },
        payload: { name: 'Bad MCP', url: badUrl },
      });
      expect(badRes.statusCode).toBe(400);
    }

    // 2. Creates server with encrypted bearer token (never leaked)
    const secretToken = 'dash-secret-token-9876';
    const createRes = await hub.app.inject({
      method: 'POST',
      url: '/api/mcp/servers',
      headers: { cookie: adminCookie },
      payload: {
        name: 'Tctcl Dash',
        url: 'https://dash.example.com/mcp',
        authToken: secretToken,
      },
    });
    expect(createRes.statusCode).toBe(201);
    expect(createRes.body).not.toContain(secretToken);
    expect(createRes.body).not.toContain('encryptedAuthToken');
    const { server } = createRes.json() as { server: RemoteMcpServerRecord };
    expect(server.hasAuthToken).toBe(true);
    expect(server.last4).toBe('9876');
    expect(server.enabled).toBe(true);

    const stored = await hub.store.getRemoteMcpServerWithToken(adminUserId, server.id);
    expect(stored?.encryptedAuthToken).toBeDefined();
    expect(stored?.encryptedAuthToken).not.toContain(secretToken);

    // 3. Tenant isolation: User B cannot see, patch, test, or delete User A's server
    const bobList = await hub.app.inject({
      method: 'GET',
      url: '/api/mcp/servers',
      headers: { cookie: userBCookie },
    });
    expect((bobList.json() as { servers: RemoteMcpServerRecord[] }).servers).toEqual([]);

    expect(
      (
        await hub.app.inject({
          method: 'PATCH',
          url: `/api/mcp/servers/${server.id}`,
          headers: { cookie: userBCookie },
          payload: { name: 'Hijacked' },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await hub.app.inject({
          method: 'POST',
          url: `/api/mcp/servers/${server.id}/test`,
          headers: { cookie: userBCookie },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await hub.app.inject({
          method: 'DELETE',
          url: `/api/mcp/servers/${server.id}`,
          headers: { cookie: userBCookie },
        })
      ).statusCode,
    ).toBe(404);

    // 4. POST /api/mcp/servers/:id/test initializes + lists tools with Bearer token
    const testRes = await hub.app.inject({
      method: 'POST',
      url: `/api/mcp/servers/${server.id}/test`,
      headers: { cookie: adminCookie },
    });
    expect(testRes.statusCode).toBe(200);
    const testJson = testRes.json() as {
      server: RemoteMcpServerRecord;
      tools: Array<{ name: string }>;
    };
    expect(testJson.server.lastStatus).toBe('online');
    expect(testJson.server.lastError).toBeNull();
    expect(testJson.server.toolCount).toBe(1);
    expect(testJson.tools.map((t) => t.name)).toEqual(['dash_query']);
    expect(rpcCalls.some((c) => c.method === 'tools/list' && c.auth === `Bearer ${secretToken}` && c.sessionId === 'sess_dash_42')).toBe(true);

    // 5. Broken server test records lastStatus: 'error'
    const brokenCreate = await hub.app.inject({
      method: 'POST',
      url: '/api/mcp/servers',
      headers: { cookie: adminCookie },
      payload: { name: 'Broken MCP', url: 'https://broken.mcp.test/mcp', enabled: false },
    });
    const brokenServer = (brokenCreate.json() as { server: RemoteMcpServerRecord }).server;
    const brokenTest = await hub.app.inject({
      method: 'POST',
      url: `/api/mcp/servers/${brokenServer.id}/test`,
      headers: { cookie: adminCookie },
    });
    expect(brokenTest.statusCode).toBe(200);
    const brokenJson = brokenTest.json() as { server: RemoteMcpServerRecord; tools: unknown[] };
    expect(brokenJson.server.lastStatus).toBe('error');
    expect(brokenJson.server.lastError).toContain('ECONNREFUSED');
    expect(brokenJson.tools).toEqual([]);

    // 6. PiEngine without any worker attached: list + ApprovalGate-gated call + guest block
    const thrRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: adminCookie },
      payload: {
        title: 'Remote MCP Thread',
        mode: 'build',
        permissionMode: 'ask',
        model: 'mock-1',
      },
    });
    expect(thrRes.statusCode).toBe(201);
    const thread = (thrRes.json() as { thread: ThreadRecord }).thread;

    hub.piEngine.setMockResponses([
      fauxAssistantMessage([fauxToolCall('cake_mcp_list_tools', {})], { stopReason: 'toolUse' }),
      fauxAssistantMessage(
        [
          fauxToolCall('cake_mcp_call_tool', {
            serverId: server.id,
            toolName: 'dash_query',
            args: { q: 'uptime' },
          }),
        ],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('Remote MCP query completed.'),
    ]);

    const turn = await hub.piEngine.startTurn({
      userId: adminUserId,
      threadId: thread.id,
      text: 'List remote MCP tools and call dash_query',
      mode: 'build',
      model: 'mock-1',
    });

    // Wait for ApprovalGate to park on cake_mcp_call_tool
    let approvalEvt: Extract<ThreadEvent, { type: 'approval_requested' }> | undefined;
    const approvalDeadline = Date.now() + 5000;
    while (!approvalEvt && Date.now() < approvalDeadline) {
      const detail = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${thread.id}`,
        headers: { cookie: adminCookie },
      });
      const evts = (detail.json() as { events: ThreadEvent[] }).events;
      approvalEvt = evts.find(
        (e): e is Extract<ThreadEvent, { type: 'approval_requested' }> =>
          e.type === 'approval_requested' &&
          e.payload.toolName === `mcp.${server.id}.dash_query`,
      );
      if (!approvalEvt) {
        await new Promise((r) => setTimeout(r, 20));
      }
    }
    expect(approvalEvt).toBeDefined();

    // Approve with exact callHash
    const approveRes = await hub.app.inject({
      method: 'POST',
      url: `/api/approvals/${approvalEvt!.payload.approvalId}/resolve`,
      headers: { cookie: adminCookie },
      payload: {
        decision: 'allow_once',
        callHash: approvalEvt!.payload.callHash,
      },
    });
    expect(approveRes.statusCode).toBe(200);

    const events = await waitForTerminalRun(hub, adminCookie, thread.id, turn.runId);
    const results = events.filter((e) => e.type === 'tool_result');
    const listRes = results.find((e) => e.payload.toolName === 'cake_mcp_list_tools');
    expect(listRes?.payload.isError).toBe(false);
    expect(listRes?.payload.output).toContain('dash_query');

    const callRes = results.find((e) => e.payload.toolName === 'cake_mcp_call_tool');
    expect(callRes?.payload.isError).toBe(false);
    expect(callRes?.payload.output).toContain('Dash result for dash_query');
    expect(callRes?.payload.output).toContain('uptime');

    // Guest turn cannot invoke remote MCP tools (blocked by mode/guest isolation)
    hub.piEngine.setMockResponses([
      fauxAssistantMessage(
        [
          fauxToolCall('cake_mcp_call_tool', {
            serverId: server.id,
            toolName: 'dash_query',
            args: { q: 'secret' },
          }),
        ],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('Guest blocked.'),
    ]);
    const guestTurn = await hub.piEngine.startTurn({
      userId: adminUserId,
      threadId: thread.id,
      text: 'Try remote MCP as guest',
      isGuest: true,
      authorName: 'GuestUser',
    });
    const guestEvents = await waitForTerminalRun(hub, adminCookie, thread.id, guestTurn.runId);
    const guestOnlyEvents = guestEvents.filter(
      (e) => 'runId' in e.payload && e.payload.runId === guestTurn.runId,
    );
    const guestCallRes = guestOnlyEvents.find(
      (e) => e.type === 'tool_result' && e.payload.toolName === 'cake_mcp_call_tool',
    );
    expect(guestCallRes).toBeUndefined();
    expect(rpcCalls.filter((c) => c.method === 'tools/call')).toHaveLength(1);
    expect(JSON.stringify(guestOnlyEvents)).not.toContain('Dash result for dash_query');

    // PATCH + DELETE lifecycle
    const patchRes = await hub.app.inject({
      method: 'PATCH',
      url: `/api/mcp/servers/${server.id}`,
      headers: { cookie: adminCookie },
      payload: { name: 'Dash Updated', enabled: false, authToken: null },
    });
    expect(patchRes.statusCode).toBe(200);
    const patched = (patchRes.json() as { server: RemoteMcpServerRecord }).server;
    expect(patched.name).toBe('Dash Updated');
    expect(patched.enabled).toBe(false);
    expect(patched.hasAuthToken).toBe(false);
    expect(patched.last4).toBeNull();

    const delRes = await hub.app.inject({
      method: 'DELETE',
      url: `/api/mcp/servers/${server.id}`,
      headers: { cookie: adminCookie },
    });
    expect(delRes.statusCode).toBe(200);
  });

  it('supports DELETE /api/threads/:id, lesson activeTokens/tokenBudget, and DTO consistency fields', async () => {
    const { hub } = await createTestHub({ enableMockModel: true });
    const { adminCookie, adminUserId, userBCookie } = await bootstrapAndInviteSecondUser(hub);

    // 1. Lesson token budget on GET /api/learning/lessons
    const p1 = await hub.knowledgeTree.proposeLesson(adminUserId, {
      scope: 'global',
      title: 'Lesson Testing',
      rule: 'Always check strict TS types before finishing.',
    });
    const p2 = await hub.knowledgeTree.proposeLesson(adminUserId, {
      scope: 'global',
      title: 'Lesson Proposed Only',
      rule: 'Do not count proposed lessons in activeTokens.',
    });
    await hub.knowledgeTree.mutateLesson(adminUserId, p1.id, { action: 'test' });

    const lessonsRes = await hub.app.inject({
      method: 'GET',
      url: '/api/learning/lessons',
      headers: { cookie: adminCookie },
    });
    expect(lessonsRes.statusCode).toBe(200);
    const lessonsJson = lessonsRes.json() as {
      lessons: LessonRecord[];
      activeTokens: number;
      tokenBudget: number;
    };
    expect(lessonsJson.tokenBudget).toBe(LESSON_CONTEXT_TOKEN_LIMIT);
    expect(lessonsJson.activeTokens).toBe(p1.tokenCost);
    expect(lessonsJson.lessons.some((l) => l.id === p2.id)).toBe(true);

    // 2. Routing apply-measured DTO includes updatedCount alongside appliedCount
    const applyRes = await hub.app.inject({
      method: 'POST',
      url: '/api/learning/routing/apply-measured',
      headers: { cookie: adminCookie },
    });
    expect(applyRes.statusCode).toBe(200);
    const applyJson = applyRes.json() as { appliedCount: number; updatedCount: number };
    expect(applyJson.updatedCount).toBe(applyJson.appliedCount);

    // 3. DELETE /api/threads/:id enforces ownership and cascades events/drafts/approvals/artifacts/shares
    const thrRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: adminCookie },
      payload: { title: 'Delete Me', mode: 'ask', model: 'mock-1' },
    });
    const thread = (thrRes.json() as { thread: ThreadRecord }).thread;

    await hub.app.inject({
      method: 'PUT',
      url: `/api/threads/${thread.id}/draft`,
      headers: { cookie: adminCookie },
      payload: { text: 'unsent draft', lastReadSeq: 0 },
    });
    await hub.store.createApproval(adminUserId, {
      threadId: thread.id,
      toolName: 'bash',
      argsJson: '{}',
      callHash: 'hash_1',
      reason: 'test',
    });
    await hub.store.upsertArtifact(adminUserId, thread.id, {
      title: 'Sketch',
      kind: 'html',
      sourceLabel: 'pi',
      content: '<p>hi</p>',
    });
    await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${thread.id}/share`,
      headers: { cookie: adminCookie },
      payload: { targetType: 'thread', mode: 'view' },
    });

    // Cross-user delete rejected
    const crossDel = await hub.app.inject({
      method: 'DELETE',
      url: `/api/threads/${thread.id}`,
      headers: { cookie: userBCookie },
    });
    expect(crossDel.statusCode).toBe(404);

    // Owner delete succeeds and wipes associated records
    const delRes = await hub.app.inject({
      method: 'DELETE',
      url: `/api/threads/${thread.id}`,
      headers: { cookie: adminCookie },
    });
    expect(delRes.statusCode).toBe(200);
    expect(
      (
        await hub.app.inject({
          method: 'GET',
          url: `/api/threads/${thread.id}`,
          headers: { cookie: adminCookie },
        })
      ).statusCode,
    ).toBe(404);
    expect(await hub.store.listThreadEvents(adminUserId, thread.id)).toEqual([]);
    expect(await hub.store.listThreadApprovals(adminUserId, thread.id)).toEqual([]);
    expect(await hub.store.listThreadArtifacts(adminUserId, thread.id)).toEqual([]);
    expect(await hub.store.getThreadShareLink(adminUserId, thread.id)).toBeUndefined();
  });

  it('exposes instance profile via GET /api/auth/status, prioritizes ZDR recommendations in business mode, and loads the 4 opinionated excellence skills via cake_read_skill', async () => {
    // 1. Default personal mode check
    const { hub: personalHub } = await createTestHub();
    const personalStatusRes = await personalHub.app.inject({
      method: 'GET',
      url: '/api/auth/status',
    });
    expect(personalStatusRes.statusCode).toBe(200);
    const personalStatus = personalStatusRes.json() as { instance: InstanceInfo };
    expect(personalStatus.instance).toEqual({
      name: 'Cake',
      profile: 'personal' satisfies InstanceProfile,
      requireZdrAdvisory: false,
      defaultDashMcpName: null,
      defaultDashMcpUrl: null,
    });

    // 2. Business mode instance config, ZDR market recommendations, and 4 built-in excellence skills
    const { hub: bizHub } = await createTestHub({
      enableMockModel: true,
      configOverrides: {
        instanceName: 'Cake Acme GmbH',
        instanceProfile: 'business',
        defaultDashMcpName: 'Acme Dash',
        defaultDashMcpUrl: 'https://dash.acme.example/mcp',
      },
    });
    const { adminCookie, adminUserId } = await bootstrapAndInviteSecondUser(bizHub);

    const bizStatusRes = await bizHub.app.inject({
      method: 'GET',
      url: '/api/auth/status',
      headers: { cookie: adminCookie },
    });
    expect(bizStatusRes.statusCode).toBe(200);
    const bizStatus = bizStatusRes.json() as { instance: InstanceInfo };
    expect(bizStatus.instance).toEqual({
      name: 'Cake Acme GmbH',
      profile: 'business',
      requireZdrAdvisory: true,
      defaultDashMcpName: 'Acme Dash',
      defaultDashMcpUrl: 'https://dash.acme.example/mcp',
    });

    // Business mode GET /api/learning/market prioritizes ZDR / EU / enterprise-safe plans and avoids non-ZDR defaults
    const marketRes = await bizHub.app.inject({
      method: 'GET',
      url: '/api/learning/market',
      headers: { cookie: adminCookie },
    });
    expect(marketRes.statusCode).toBe(200);
    const market = marketRes.json() as MarketSnapshot;
    const recIds = market.recommendations.map((r) => r.planId);
    expect(recIds.length).toBeGreaterThanOrEqual(4);
    expect(recIds).toEqual(
      expect.arrayContaining(['chutes-plus', 'nanogpt-pro', 'copilot-pro-plus', 'mistral-vibe-pro']),
    );
    expect(recIds).not.toContain('kimi-code-plus');
    expect(recIds).not.toContain('opencode-go');

    // Also verify high-spend business mode picks claude-max and deepinfra-zdr when copilot is already configured
    await bizHub.store.replaceSubscriptions(adminUserId, [
      { engineKey: 'acp:copilot', label: 'Copilot Pro+', monthlyCostUsd: 39 },
    ]);
    await bizHub.runsLogger.recordRun({
      runId: 'run_biz_spend_1',
      userId: adminUserId,
      threadId: 'thr_biz_1',
      parentRunId: null,
      depth: 0,
      timestamp: new Date().toISOString(),
      projectId: null,
      taskType: 'security-audit',
      model: 'anthropic/claude-sonnet-4-5',
      agent: 'pi',
      environment: 'hub',
      mode: 'build',
      durationMs: 1200,
      tokensIn: 5000,
      tokensCacheRead: 0,
      tokensOut: 1200,
      costUsd: 130,
      outcome: 'pass',
      verificationTier: 'deterministic',
      verifiedBy: null,
      lessonsApplied: [],
    });
    const highSpendMarketRes = await bizHub.app.inject({
      method: 'GET',
      url: '/api/learning/market',
      headers: { cookie: adminCookie },
    });
    expect(highSpendMarketRes.statusCode).toBe(200);
    const highSpendMarket = highSpendMarketRes.json() as MarketSnapshot;
    const highSpendRecIds = highSpendMarket.recommendations.map((r) => r.planId);
    expect(highSpendRecIds).toContain('nanogpt-pro');
    expect(highSpendRecIds).toContain('chutes-plus');
    expect(highSpendRecIds).toContain('claude-max');
    expect(highSpendRecIds).not.toContain('kimi-code-plus');
    expect(highSpendRecIds).not.toContain('opencode-go');

    // 3. cake_read_skill loads all 4 new opinionated excellence skills in a PiEngine turn
    bizHub.piEngine.setMockResponses([
      fauxAssistantMessage(
        [
          fauxToolCall('cake_read_skill', { name: 'cake-golden-defaults' }),
          fauxToolCall('cake_read_skill', { name: 'cake-qa-verify' }),
          fauxToolCall('cake_read_skill', { name: 'cake-standardize' }),
          fauxToolCall('cake_read_skill', { name: 'cake-refresh-radar' }),
        ],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('Loaded all 4 excellence pack guides.'),
    ]);

    const thrRes = await bizHub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: adminCookie },
      payload: {
        title: 'Excellence Skills Check',
        mode: 'ask',
        model: `${MOCK_PROVIDER_ID}/${MOCK_MODEL_ID}`,
      },
    });
    expect(thrRes.statusCode).toBe(201);
    const thread = (thrRes.json() as { thread: ThreadRecord }).thread;

    const turn = await bizHub.piEngine.startTurn({
      userId: adminUserId,
      threadId: thread.id,
      text: 'Load the 4 excellence pack skills.',
      mode: 'ask',
      model: `${MOCK_PROVIDER_ID}/${MOCK_MODEL_ID}`,
    });
    const events = await waitForTerminalRun(bizHub, adminCookie, thread.id, turn.runId);
    expect(events.some((e) => e.type === 'run_completed')).toBe(true);

    const skillOutputs = events
      .filter((e) => e.type === 'tool_result' && e.payload.toolName === 'cake_read_skill')
      .map((e) => {
        expect(e.payload.isError).toBe(false);
        return String(e.payload.output ?? '');
      });
    expect(skillOutputs).toHaveLength(4);
    expect(skillOutputs[0]).toContain('Disposable Code, Durable Invariants');
    expect(skillOutputs[1]).toContain('Dad Test');
    expect(skillOutputs[2]).toContain('100-Point Golden Scorecard');
    expect(skillOutputs[3]).toContain('Safe Anti-Injection Tech Radar');
  });
});
