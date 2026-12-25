import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  ArtifactRecord,
  KickstartSessionResult,
  ProjectMemberRecord,
  ProjectRecord,
  PublicShareView,
  ShareLinkRecord,
  ThreadEvent,
  ThreadRecord,
} from '@cake/shared';
import {
  fauxAssistantMessage,
  fauxText,
  fauxThinking,
  fauxToolCall,
} from '@earendil-works/pi-ai/providers/faux';
import { afterEach, describe, expect, it } from 'vitest';
import { MOCK_MODEL_ID, MOCK_PROVIDER_ID } from '../src/agent/pi-engine.js';
import { createHubServer, type HubServerInstance } from '../src/server.js';
import {
  escapeHtml,
  injectOpenGraphMeta,
  redactEventsForShare,
} from '../src/sharing/redactor.js';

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
  readonly aliceCookie: string;
  readonly aliceUserId: string;
  readonly bobCookie: string;
  readonly bobUserId: string;
}> {
  const bootRes = await hub.app.inject({
    method: 'POST',
    url: '/api/auth/bootstrap',
    payload: { username: 'alice', password: 'password-alice-123' },
  });
  expect(bootRes.statusCode).toBe(201);
  const bootJson = bootRes.json() as { user: { id: string } };
  const aliceCookie = extractCookie(bootRes.headers);

  const inviteRes = await hub.app.inject({
    method: 'POST',
    url: '/api/invites',
    headers: { cookie: aliceCookie },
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
  const bobCookie = extractCookie(regRes.headers);

  return {
    aliceCookie,
    aliceUserId: bootJson.user.id,
    bobCookie,
    bobUserId: regJson.user.id,
  };
}

async function waitForThreadSettled(
  hub: HubServerInstance,
  cookie: string,
  threadId: string,
  timeoutMs = 5000,
): Promise<{ thread: ThreadRecord; events: ThreadEvent[] }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${threadId}`,
      headers: { cookie },
    });
    const body = res.json() as { thread: ThreadRecord; events: ThreadEvent[] };
    if (body.thread.status !== 'running') {
      return body;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for thread ${threadId} to settle`);
}

async function readSseUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  predicate: (buffer: string) => boolean,
  timeoutMs = 5000,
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

describe('Slice 6: Artifacts, Public Share Security, Guest Collaboration, Shared Projects & Kickstart', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) {
        await fn().catch(() => undefined);
      }
    }
  });

  async function createTestHub(
    options: {
      enableMockModel?: boolean;
      shareMaxAttempts?: number;
      shareWindowMs?: number;
    } = {},
  ): Promise<{ hub: HubServerInstance; dataDir: string }> {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cake-s6-'));
    const hub = await createHubServer({
      sqlitePath: ':memory:',
      config: {
        dataDir,
        masterKey: crypto.randomBytes(32),
        secureCookies: false,
      },
      enableMockModel: options.enableMockModel ?? false,
      shareMaxAttempts: options.shareMaxAttempts,
      shareWindowMs: options.shareWindowMs,
    });
    cleanups.push(async () => {
      await hub.close();
      await fs.rm(dataDir, { recursive: true, force: true });
    });
    return { hub, dataDir };
  }

  it('creates v1 & v2 artifacts via cake_emit_artifact tool & REST API with SEP-1865 mcpAppUri and strict userId isolation', async () => {
    const { hub } = await createTestHub({ enableMockModel: true });
    const { aliceCookie, bobCookie } = await bootstrapAndInviteSecondUser(hub);

    const threadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: aliceCookie },
      payload: {
        title: 'UI Artifact Thread',
        model: `${MOCK_PROVIDER_ID}/${MOCK_MODEL_ID}`,
        mode: 'ask',
      },
    });
    expect(threadRes.statusCode).toBe(201);
    const threadId = (threadRes.json() as { thread: ThreadRecord }).thread.id;

    // 1. Emit v1 MCP-App artifact via Pi cake_emit_artifact tool (even in 'ask' mode!).
    hub.piEngine.setMockResponses([
      fauxAssistantMessage(
        [
          fauxToolCall('cake_emit_artifact', {
            artifactId: 'art_mcp_dashboard',
            title: 'Live Metrics App',
            kind: 'mcp-app',
            content: '<html><body><h1>v1 Dashboard</h1></body></html>',
            mimeType: 'text/html',
            sourceLabel: 'ghosthands-mcp',
            mcpAppUri: 'ui://ghosthands/dashboard',
          }),
        ],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('Emitted the v1 MCP App artifact.'),
    ]);

    const msg1Res = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/messages`,
      headers: { cookie: aliceCookie },
      payload: { text: 'Show me the live dashboard app.' },
    });
    expect(msg1Res.statusCode).toBe(200);

    const settled1 = await waitForThreadSettled(hub, aliceCookie, threadId);
    const emitted1 = settled1.events.filter((e) => e.type === 'artifact_emitted');
    expect(emitted1).toHaveLength(1);
    expect(emitted1[0]?.payload).toMatchObject({
      artifactId: 'art_mcp_dashboard',
      title: 'Live Metrics App',
      kind: 'mcp-app',
      sourceLabel: 'ghosthands-mcp',
      version: 1,
      mcpAppUri: 'ui://ghosthands/dashboard',
    });

    // 2. Emit v2 via REST API (POST /api/threads/:id/artifacts) incrementing version cleanly.
    const restV2Res = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/artifacts`,
      headers: { cookie: aliceCookie },
      payload: {
        artifactId: 'art_mcp_dashboard',
        title: 'Live Metrics App v2',
        kind: 'mcp-app',
        content: '<html><body><h1>v2 Dashboard</h1></body></html>',
        sourceLabel: 'ghosthands-mcp',
        mcpAppUri: 'ui://ghosthands/dashboard',
      },
    });
    expect(restV2Res.statusCode).toBe(201);
    const restArtifact = (restV2Res.json() as { artifact: ArtifactRecord }).artifact;
    expect(restArtifact.latestVersion).toBe(2);
    expect(restArtifact.versions).toHaveLength(2);
    expect(restArtifact.versions[0]?.content).toContain('v1 Dashboard');
    expect(restArtifact.versions[1]?.content).toContain('v2 Dashboard');
    expect(restArtifact.mcpAppUri).toBe('ui://ghosthands/dashboard');

    // GET /api/threads/:id/artifacts returns the persisted artifact history.
    const listRes = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${threadId}/artifacts`,
      headers: { cookie: aliceCookie },
    });
    expect(listRes.statusCode).toBe(200);
    const { artifacts } = listRes.json() as { artifacts: ArtifactRecord[] };
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]?.latestVersion).toBe(2);

    // Strict userId isolation: Bob gets 404 on Alice's thread artifacts and cannot overwrite her artifactId.
    const bobGetRes = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${threadId}/artifacts`,
      headers: { cookie: bobCookie },
    });
    expect(bobGetRes.statusCode).toBe(404);

    const bobThreadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: bobCookie },
      payload: { title: 'Bob Thread' },
    });
    const bobThreadId = (bobThreadRes.json() as { thread: ThreadRecord }).thread.id;

    const bobOverwriteRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${bobThreadId}/artifacts`,
      headers: { cookie: bobCookie },
      payload: {
        artifactId: 'art_mcp_dashboard',
        title: 'Hijacked',
        kind: 'html',
        content: '<p>pwn</p>',
      },
    });
    expect(bobOverwriteRes.statusCode).toBe(404);
  });

  it('enforces public share redaction, XSS-escaped OG tags, anti-enumeration 404s, security headers, and pre-lookup IP rate limiting', async () => {
    const { hub } = await createTestHub({
      enableMockModel: true,
      shareMaxAttempts: 60,
      shareWindowMs: 60_000,
    });
    const { aliceCookie, aliceUserId } = await bootstrapAndInviteSecondUser(hub);

    // XSS payload in thread title to verify escapeHtml + injectOpenGraphMeta.
    const xssTitle = `Project <script>alert("xss")</script> & 'quotes'`;
    const threadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: aliceCookie },
      payload: {
        title: xssTitle,
        model: `${MOCK_PROVIDER_ID}/${MOCK_MODEL_ID}`,
        mode: 'ask',
      },
    });
    const threadId = (threadRes.json() as { thread: ThreadRecord }).thread.id;

    // Emit sensitive and toggleable events onto the thread.
    await hub.eventHub.emitThreadEvent(aliceUserId, threadId, 'user_message', {
      messageId: 'm_u1',
      text: 'Please analyze <img src=x onerror=alert(1)> and keep secrets safe.',
      authorName: 'alice',
    });
    await hub.eventHub.emitThreadEvent(aliceUserId, threadId, 'thought', {
      runId: 'run_1',
      text: 'SECRET_CHAIN_OF_THOUGHT_INTERNAL_PROMPT',
    });
    await hub.eventHub.emitThreadEvent(aliceUserId, threadId, 'approval_requested', {
      approvalId: 'apr_1',
      runId: 'run_1',
      toolName: 'cake_run_shell',
      argsJson: '{"command":"cat ~/.ssh/id_rsa"}',
      callHash: 'hash_123',
      reason: 'Shell execution requires approval',
    });
    await hub.eventHub.emitThreadEvent(aliceUserId, threadId, 'approval_resolved', {
      approvalId: 'apr_1',
      runId: 'run_1',
      decision: 'denied',
      denyReason: 'nope',
    });
    await hub.eventHub.emitThreadEvent(aliceUserId, threadId, 'mode_changed', {
      previousMode: 'ask',
      mode: 'build',
      permissionMode: 'yolo',
    });
    await hub.eventHub.emitThreadEvent(aliceUserId, threadId, 'plan_proposed', {
      runId: 'run_1',
      planId: 'plan_1',
      summary: 'Secret internal plan',
      steps: [{ title: 'Step 1' }],
      targetFiles: ['secret.ts'],
      checks: [],
      openQuestions: [],
    });
    await hub.eventHub.emitThreadEvent(aliceUserId, threadId, 'plan_approved', {
      planId: 'plan_1',
      nextMode: 'build',
    });
    await hub.eventHub.emitThreadEvent(aliceUserId, threadId, 'run_started', {
      runId: 'run_1',
      agentEngine: 'pi',
      model: 'mock/1',
      mode: 'build',
    });
    await hub.eventHub.emitThreadEvent(aliceUserId, threadId, 'tool_call', {
      runId: 'run_1',
      callId: 'call_1',
      toolName: 'cake_read_file',
      argsJson: '{"path":"README.md"}',
    });
    await hub.eventHub.emitThreadEvent(aliceUserId, threadId, 'tool_result', {
      runId: 'run_1',
      callId: 'call_1',
      toolName: 'cake_read_file',
      output: 'README content',
      isError: false,
    });
    await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/artifacts`,
      headers: { cookie: aliceCookie },
      payload: {
        title: 'Sketch <b>Preview</b>',
        kind: 'html',
        content: '<div>Artifact Preview</div>',
      },
    });
    await hub.eventHub.emitThreadEvent(aliceUserId, threadId, 'assistant_message', {
      runId: 'run_1',
      messageId: 'm_a1',
      text: 'Here is the clean summary.',
    });
    await hub.eventHub.emitThreadEvent(aliceUserId, threadId, 'run_completed', {
      runId: 'run_1',
      outcome: 'pass',
      durationMs: 42,
      costUsd: 0.01,
    });

    // Unit-check hard redactor directly as well.
    const allEvents = await hub.store.listThreadEvents(aliceUserId, threadId);
    const strippedDefault = redactEventsForShare(allEvents, {
      artifacts: false,
      toolCalls: false,
      subagents: false,
    });
    expect(strippedDefault.map((e) => e.type)).toEqual(['user_message', 'assistant_message']);

    // Create default share link (view mode, all scope flags false).
    const createShareRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/share`,
      headers: { cookie: aliceCookie },
      payload: {},
    });
    expect(createShareRes.statusCode).toBe(201);
    const { share } = createShareRes.json() as { share: ShareLinkRecord };
    expect(share.mode).toBe('view');
    expect(share.scope).toEqual({ artifacts: false, toolCalls: false, subagents: false });

    // Create an already-expired share link to test anti-enumeration 404 parity.
    const expiredShareRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/share`,
      headers: { cookie: aliceCookie },
      payload: { expiresAt: new Date(Date.now() - 60_000).toISOString() },
    });
    expect(expiredShareRes.statusCode).toBe(201);
    const expiredToken = (expiredShareRes.json() as { share: ShareLinkRecord }).share.token;

    // 1. Public GET /api/public/s/:token returns redacted view + security headers.
    const pubJsonRes = await hub.app.inject({
      method: 'GET',
      url: `/api/public/s/${share.token}`,
    });
    expect(pubJsonRes.statusCode).toBe(200);
    expect(pubJsonRes.headers['x-robots-tag']).toBe('noindex, nofollow, noarchive');
    expect(pubJsonRes.headers['referrer-policy']).toBe('no-referrer');
    expect(pubJsonRes.headers['x-content-type-options']).toBe('nosniff');
    expect(String(pubJsonRes.headers['content-security-policy'])).toContain("default-src 'self'");

    const view1 = pubJsonRes.json() as PublicShareView;
    expect(view1.events.map((e) => e.type)).toEqual(['user_message', 'assistant_message']);
    expect(view1.artifacts).toEqual([]);
    expect(JSON.stringify(view1)).not.toContain('SECRET_CHAIN_OF_THOUGHT_INTERNAL_PROMPT');
    expect(JSON.stringify(view1)).not.toContain('id_rsa');

    // 2. Public GET /s/:token injects strictly escaped OG meta tags into <head>.
    const pubHtmlRes = await hub.app.inject({
      method: 'GET',
      url: `/s/${share.token}`,
    });
    expect(pubHtmlRes.statusCode).toBe(200);
    expect(pubHtmlRes.headers['x-robots-tag']).toBe('noindex, nofollow, noarchive');
    expect(pubHtmlRes.headers['referrer-policy']).toBe('no-referrer');
    expect(pubHtmlRes.headers['x-content-type-options']).toBe('nosniff');
    expect(pubHtmlRes.body).toContain(
      `<meta property="og:title" content="${escapeHtml(xssTitle)}" />`,
    );
    expect(pubHtmlRes.body).toContain('<meta name="twitter:card" content="summary" />');
    expect(pubHtmlRes.body).not.toContain('<script>alert("xss")</script>');
    expect(pubHtmlRes.body).not.toContain('SECRET_CHAIN_OF_THOUGHT_INTERNAL_PROMPT');

    // Verify direct injectOpenGraphMeta handles '$' safely without regex replacement corruption.
    const metaCheck = injectOpenGraphMeta('<html><head></head><body></body></html>', {
      ...view1,
      title: 'Cost $& <$1> "test"',
    });
    expect(metaCheck).toContain('content="Cost $&amp; &lt;$1&gt; &quot;test&quot;"');

    // 3. Toggle scope dynamically via PATCH /api/shares/:token -> tool_call & artifacts appear ONLY when toggled on!
    const patchRes = await hub.app.inject({
      method: 'PATCH',
      url: `/api/shares/${share.token}`,
      headers: { cookie: aliceCookie },
      payload: { scope: { toolCalls: true, artifacts: true } },
    });
    expect(patchRes.statusCode).toBe(200);

    const pubJsonAfterPatch = await hub.app.inject({
      method: 'GET',
      url: `/api/public/s/${share.token}`,
    });
    const view2 = pubJsonAfterPatch.json() as PublicShareView;
    expect(view2.events.map((e) => e.type)).toEqual([
      'user_message',
      'tool_call',
      'tool_result',
      'artifact_emitted',
      'assistant_message',
    ]);
    expect(view2.artifacts).toHaveLength(1);
    // Hard-stripped events remain stripped even when all scope flags are true!
    expect(view2.events.some((e) => e.type === 'thought' || e.type === 'approval_requested')).toBe(
      false,
    );

    // 4. Anti-enumeration: unknown, expired, and revoked tokens ALL return identical 404 body.
    const unknownRes = await hub.app.inject({
      method: 'GET',
      url: '/api/public/s/completely_unknown_token_12345',
    });
    const expiredRes = await hub.app.inject({
      method: 'GET',
      url: `/api/public/s/${expiredToken}`,
    });
    await hub.app.inject({
      method: 'DELETE',
      url: `/api/shares/${share.token}`,
      headers: { cookie: aliceCookie },
    });
    const revokedRes = await hub.app.inject({
      method: 'GET',
      url: `/api/public/s/${share.token}`,
    });

    expect(unknownRes.statusCode).toBe(404);
    expect(expiredRes.statusCode).toBe(404);
    expect(revokedRes.statusCode).toBe(404);
    expect(unknownRes.json()).toEqual({ error: 'Not found.' });
    expect(expiredRes.json()).toEqual({ error: 'Not found.' });
    expect(revokedRes.json()).toEqual({ error: 'Not found.' });

    // 5. Per-IP 60 req/min rate limiter fires BEFORE token lookup (429).
    // Already made 6 public requests from default inject IP ('127.0.0.1'); exhaust up to 60 and check 61st.
    for (let i = 6; i < 60; i++) {
      const r = await hub.app.inject({
        method: 'GET',
        url: '/api/public/s/nonexistent-rate-test',
      });
      expect(r.statusCode).toBe(404);
    }
    const rateLimitedRes = await hub.app.inject({
      method: 'GET',
      url: '/api/public/s/nonexistent-rate-test',
    });
    expect(rateLimitedRes.statusCode).toBe(429);
  });

  it('streams redacted live SSE to share guests, notifies owner participants_updated, immediately drops sockets on revoke, and enforces Owner-Sovereign Guest Collaboration', async () => {
    const { hub } = await createTestHub({ enableMockModel: true });
    const { aliceCookie, bobCookie } = await bootstrapAndInviteSecondUser(hub);

    const baseUrl = await hub.app.listen({ port: 0, host: '127.0.0.1' });

    // Owner thread is in 'build' + 'yolo' mode! Guest collaboration must NEVER mutate it or use tools!
    const threadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: aliceCookie },
      payload: {
        title: 'Collab Thread',
        model: `${MOCK_PROVIDER_ID}/${MOCK_MODEL_ID}`,
        mode: 'build',
        permissionMode: 'yolo',
      },
    });
    expect(threadRes.statusCode).toBe(201);
    const threadId = (threadRes.json() as { thread: ThreadRecord }).thread.id;

    // Create share in default 'view' mode first.
    const shareRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/share`,
      headers: { cookie: aliceCookie },
      payload: { mode: 'view', scope: { artifacts: false, toolCalls: false, subagents: false } },
    });
    const { share } = shareRes.json() as { share: ShareLinkRecord };

    // Guest message rejected 403 in 'view' mode.
    const blockedGuestMsg = await hub.app.inject({
      method: 'POST',
      url: `/api/public/s/${share.token}/messages`,
      payload: { displayName: 'Charlie', text: 'Let me run shell commands' },
    });
    expect(blockedGuestMsg.statusCode).toBe(403);

    // Owner connects to their authenticated SSE stream to observe participants_updated.
    const ownerAbort = new AbortController();
    cleanups.push(async () => ownerAbort.abort());
    const ownerSse = await fetch(`${baseUrl}/api/events/stream?afterSeq=0`, {
      headers: { cookie: aliceCookie },
      signal: ownerAbort.signal,
    });
    expect(ownerSse.status).toBe(200);
    const ownerReader = ownerSse.body!.getReader();

    // Guest connects to public SSE stream.
    const guestAbort = new AbortController();
    cleanups.push(async () => guestAbort.abort());
    const guestSse = await fetch(
      `${baseUrl}/api/public/s/${share.token}/stream?afterSeq=0&guestName=Charlie`,
      { signal: guestAbort.signal },
    );
    expect(guestSse.status).toBe(200);
    expect(guestSse.headers.get('x-robots-tag')).toBe('noindex, nofollow, noarchive');
    const guestReader = guestSse.body!.getReader();

    // Owner receives participants_updated with Charlie.
    const ownerChunk = await readSseUntil(
      ownerReader,
      (buf) => buf.includes('event: participants_updated') && buf.includes('Charlie'),
    );
    expect(ownerChunk).toContain('Charlie');

    // Switch share to 'collaborate' mode.
    const patchCollab = await hub.app.inject({
      method: 'PATCH',
      url: `/api/shares/${share.token}`,
      headers: { cookie: aliceCookie },
      payload: { mode: 'collaborate' },
    });
    expect(patchCollab.statusCode).toBe(200);

    // Guest CANNOT call owner endpoints (401 without session cookie).
    const unauthThreads = await hub.app.inject({ method: 'GET', url: '/api/threads' });
    const unauthWorkers = await hub.app.inject({ method: 'GET', url: '/api/workers' });
    const unauthApproval = await hub.app.inject({
      method: 'POST',
      url: '/api/approvals/apr_fake/resolve',
      payload: { decision: 'allow_once' },
    });
    expect(unauthThreads.statusCode).toBe(401);
    expect(unauthWorkers.statusCode).toBe(401);
    expect(unauthApproval.statusCode).toBe(401);

    // Guest submits a message in 'collaborate' mode.
    // Mock response includes thinking (which MUST be redacted from guest SSE!) + text.
    hub.piEngine.setMockResponses([
      fauxAssistantMessage([
        fauxThinking('HIDDEN_INTERNAL_REASONING_FOR_OWNER_ONLY'),
        fauxText('Hello Charlie, answered safely in Ask posture.'),
      ]),
    ]);

    const guestPostRes = await hub.app.inject({
      method: 'POST',
      url: `/api/public/s/${share.token}/messages`,
      payload: { displayName: 'Charlie', text: 'Summarize the repo status please.' },
    });
    expect(guestPostRes.statusCode).toBe(201);

    const settled = await waitForThreadSettled(hub, aliceCookie, threadId);
    // Owner thread stayed 'build' + 'yolo' (never downgraded or mutated by guest!).
    expect(settled.thread.mode).toBe('build');
    expect(settled.thread.permissionMode).toBe('yolo');
    expect(settled.events.some((e) => e.type === 'mode_changed')).toBe(false);

    const guestUserEvent = settled.events.find((e) => e.type === 'user_message');
    expect(guestUserEvent?.payload).toMatchObject({
      authorName: 'guest:Charlie',
      text: 'Summarize the repo status please.',
    });
    // Ensure owner DOES have the thought event, while guest SSE does NOT receive thought or run_started!
    expect(settled.events.some((e) => e.type === 'thought')).toBe(true);

    const guestLive = await readSseUntil(
      guestReader,
      (buf) => buf.includes('Hello Charlie, answered safely in Ask posture.'),
    );
    expect(guestLive).toContain('guest:Charlie');
    expect(guestLive).not.toContain('HIDDEN_INTERNAL_REASONING_FOR_OWNER_ONLY');
    expect(guestLive).not.toContain('"type":"thought"');
    expect(guestLive).not.toContain('"type":"run_started"');

    // Revoke share link -> guest SSE socket is IMMEDIATELY destroyed and public GET returns 404.
    const revokeRes = await hub.app.inject({
      method: 'DELETE',
      url: `/api/shares/${share.token}`,
      headers: { cookie: aliceCookie },
    });
    expect(revokeRes.statusCode).toBe(200);

    // Reading from guestReader should terminate promptly without hanging.
    const afterRevoke = await Promise.race([
      guestReader.read().then(
        (r) => (r.done ? 'closed' : 'data'),
        () => 'closed',
      ),
      new Promise<string>((resolve) => setTimeout(() => resolve('timeout'), 1500)),
    ]);
    expect(afterRevoke).toBe('closed');

    const postRevokePublic = await hub.app.inject({
      method: 'GET',
      url: `/api/public/s/${share.token}`,
    });
    expect(postRevokePublic.statusCode).toBe(404);
    expect(bobCookie).toBeTruthy();
  });

  it('supports shared projects (project_members) while keeping private workers and API keys strictly isolated', async () => {
    const { hub } = await createTestHub();
    const { aliceCookie, aliceUserId, bobCookie, bobUserId } =
      await bootstrapAndInviteSecondUser(hub);

    // Alice stores a private API key and registers a private PC worker.
    await hub.app.inject({
      method: 'POST',
      url: '/api/keys',
      headers: { cookie: aliceCookie },
      payload: { provider: 'openai', label: 'Alice OpenAI', apiKey: 'sk-alice-secret-key-9999' },
    });

    const aliceKeyPair = crypto.generateKeyPairSync('ed25519');
    const pubPem = aliceKeyPair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const aliceWorker = await hub.store.createWorker(aliceUserId, {
      id: 'wrk_alice_pc',
      name: 'Alice Gaming PC',
      kind: 'pc',
      platform: 'win32',
      rootPath: 'C:\\Users\\Alice\\repo',
      publicKeyPem: pubPem,
      fingerprint: 'fp_alice_pc',
      status: 'online',
      localPolicy: {
        allowedRoots: ['C:\\Users\\Alice\\repo'],
        allowRead: true,
        allowWrite: true,
        allowShell: true,
        allowBrowser: false,
        allowDesktop: false,
        allowNetwork: false,
        allowLocalMcpBridge: false,
        allowedAcpBinaries: [],
      },
      permissions: {
        read: 'allow',
        write: 'ask',
        shell: 'ask',
        browser: 'off',
        desktop: 'off',
        network: 'off',
        mcp: 'off',
      },
      acpAgents: [],
      mcpServers: [],
    });

    // Alice creates a project and shares it with Bob.
    const projRes = await hub.app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { cookie: aliceCookie },
      payload: { name: 'Family Meal Planner', goal: 'Shared weekend recipes' },
    });
    expect(projRes.statusCode).toBe(201);
    const project = (projRes.json() as { project: ProjectRecord }).project;

    // Before sharing, Bob does not see Alice's project or members.
    const bobListBefore = await hub.app.inject({
      method: 'GET',
      url: '/api/projects',
      headers: { cookie: bobCookie },
    });
    expect((bobListBefore.json() as { projects: ProjectRecord[] }).projects).toHaveLength(0);

    const bobMembersBefore = await hub.app.inject({
      method: 'GET',
      url: `/api/projects/${project.id}/members`,
      headers: { cookie: bobCookie },
    });
    expect(bobMembersBefore.statusCode).toBe(404);

    // Alice adds Bob as a project member.
    const addMemberRes = await hub.app.inject({
      method: 'POST',
      url: `/api/projects/${project.id}/members`,
      headers: { cookie: aliceCookie },
      payload: { username: 'bob' },
    });
    expect(addMemberRes.statusCode).toBe(201);
    const addedMember = (addMemberRes.json() as { member: ProjectMemberRecord }).member;
    expect(addedMember.userId).toBe(bobUserId);
    expect(addedMember.username).toBe('bob');

    // Bob now sees the shared project and member list!
    const bobListAfter = await hub.app.inject({
      method: 'GET',
      url: '/api/projects',
      headers: { cookie: bobCookie },
    });
    const bobProjects = (bobListAfter.json() as { projects: ProjectRecord[] }).projects;
    expect(bobProjects.map((p) => p.id)).toContain(project.id);

    const bobMembersAfter = await hub.app.inject({
      method: 'GET',
      url: `/api/projects/${project.id}/members`,
      headers: { cookie: bobCookie },
    });
    expect(bobMembersAfter.statusCode).toBe(200);
    expect((bobMembersAfter.json() as { members: ProjectMemberRecord[] }).members).toHaveLength(1);

    // Bob STILL cannot access Alice's private PC workers or Alice's API keys!
    const bobGetWorker = await hub.app.inject({
      method: 'GET',
      url: `/api/workers/${aliceWorker.id}`,
      headers: { cookie: bobCookie },
    });
    expect(bobGetWorker.statusCode).toBe(404);

    const bobListWorkers = await hub.app.inject({
      method: 'GET',
      url: '/api/workers',
      headers: { cookie: bobCookie },
    });
    expect((bobListWorkers.json() as { workers: unknown[] }).workers).toHaveLength(0);

    const bobKeys = await hub.app.inject({
      method: 'GET',
      url: '/api/keys',
      headers: { cookie: bobCookie },
    });
    expect((bobKeys.json() as { keys: unknown[] }).keys).toHaveLength(0);

    // Alice removes Bob from the project -> Bob loses access again.
    const removeRes = await hub.app.inject({
      method: 'DELETE',
      url: `/api/projects/${project.id}/members/${bobUserId}`,
      headers: { cookie: aliceCookie },
    });
    expect(removeRes.statusCode).toBe(200);

    const bobListFinal = await hub.app.inject({
      method: 'GET',
      url: '/api/projects',
      headers: { cookie: bobCookie },
    });
    expect((bobListFinal.json() as { projects: ProjectRecord[] }).projects).toHaveLength(0);
  });

  it('runs One-Click Project Kickstart Step 1 (scope.md + spec.md) and Step 2 (brand.md + UI sketch Artifact)', async () => {
    const { hub, dataDir } = await createTestHub({ enableMockModel: true });
    const { aliceCookie, aliceUserId } = await bootstrapAndInviteSecondUser(hub);

    // Configure 'systems-architecture' default route so Kickstart picks it up automatically.
    const routeRes = await hub.app.inject({
      method: 'PUT',
      url: '/api/learning/routing/systems-architecture',
      headers: { cookie: aliceCookie },
      payload: {
        agentEngine: 'pi',
        model: `${MOCK_PROVIDER_ID}/${MOCK_MODEL_ID}`,
      },
    });
    expect(routeRes.statusCode).toBe(200);

    hub.piEngine.setMockResponses([
      fauxAssistantMessage('Step 1 architecture & MVP boundaries drafted.'),
    ]);

    const kickRes = await hub.app.inject({
      method: 'POST',
      url: '/api/projects/kickstart',
      headers: { cookie: aliceCookie },
      payload: {
        name: 'Pocket Budget',
        idea: 'Offline-first personal expense tracker with instant receipt scan.',
        step2AgentEngine: 'pi',
        step2Model: `${MOCK_PROVIDER_ID}/${MOCK_MODEL_ID}`,
      },
    });
    expect(kickRes.statusCode).toBe(201);
    const step1 = kickRes.json() as KickstartSessionResult;
    expect(step1.step).toBe(1);
    expect(step1.project.slug).toBe('pocket-budget');
    expect(step1.thread.projectId).toBe(step1.project.id);
    expect(step1.thread.model).toBe(`${MOCK_PROVIDER_ID}/${MOCK_MODEL_ID}`);

    // Verify scope.md and spec.md were initialized in user's knowledge tree.
    const scopeMd = await fs.readFile(
      path.join(dataDir, 'knowledge', aliceUserId, 'project', 'pocket-budget', 'scope.md'),
      'utf8',
    );
    const specMd = await fs.readFile(
      path.join(dataDir, 'knowledge', aliceUserId, 'project', 'pocket-budget', 'spec.md'),
      'utf8',
    );
    expect(scopeMd).toContain('Pocket Budget');
    expect(specMd).toContain('Offline-first personal expense tracker');

    const settled1 = await waitForThreadSettled(hub, aliceCookie, step1.thread.id);
    expect(
      settled1.events.some(
        (e) =>
          e.type === 'assistant_message' &&
          e.payload.text.includes('Step 1 architecture & MVP boundaries drafted.'),
      ),
    ).toBe(true);

    // Step 2: brand.md + interactive UI sketch Artifact via cake_emit_artifact.
    hub.piEngine.setMockResponses([
      fauxAssistantMessage(
        [
          fauxToolCall('cake_emit_artifact', {
            title: 'Pocket Budget UI Sketch',
            kind: 'html',
            content: '<main><h1>Pocket Budget</h1><button>+ Expense</button></main>',
            sourceLabel: 'kickstart-step2',
          }),
        ],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('Step 2 brand guidelines and interactive UI sketch ready.'),
    ]);

    const step2Res = await hub.app.inject({
      method: 'POST',
      url: `/api/projects/${step1.project.id}/kickstart/step2`,
      headers: { cookie: aliceCookie },
      payload: {
        threadId: step1.thread.id,
        agentEngine: step1.step2AgentEngine,
        model: step1.step2Model,
      },
    });
    expect(step2Res.statusCode).toBe(200);
    const step2 = step2Res.json() as KickstartSessionResult;
    expect(step2.step).toBe(2);

    const settled2 = await waitForThreadSettled(hub, aliceCookie, step1.thread.id);
    expect(
      settled2.events.some(
        (e) =>
          e.type === 'artifact_emitted' &&
          e.payload.title === 'Pocket Budget UI Sketch',
      ),
    ).toBe(true);

    const brandMd = await fs.readFile(
      path.join(dataDir, 'knowledge', aliceUserId, 'project', 'pocket-budget', 'brand.md'),
      'utf8',
    );
    expect(brandMd).toContain('Brand & Visual Direction');

    const artifactsRes = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${step1.thread.id}/artifacts`,
      headers: { cookie: aliceCookie },
    });
    const { artifacts } = artifactsRes.json() as { artifacts: ArtifactRecord[] };
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]?.title).toBe('Pocket Budget UI Sketch');
  });
});
