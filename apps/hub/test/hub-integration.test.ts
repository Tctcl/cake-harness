import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ServerResponse } from 'node:http';
import { fauxAssistantMessage, fauxText, fauxThinking } from '@earendil-works/pi-ai/providers/faux';
import { afterEach, describe, expect, it } from 'vitest';
import type { RunLogEntry, ThreadEvent } from '@cake/shared';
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

async function waitFor<T>(
  check: () => Promise<T | undefined>,
  timeoutMs = 8000,
  intervalMs = 40,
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

describe('Hub Integration: ChordStore + pi-durable + runs.jsonl + Pause All + SSE', () => {
  const tempDirs: string[] = [];
  const servers: HubServerInstance[] = [];

  async function makeTempDir(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cake-hub-int-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    for (const srv of servers.splice(0)) {
      await srv.close();
    }
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('streams a mock pi-durable turn, persists monotonic ThreadEvents, writes runs.jsonl, and computes today summary', async () => {
    const dataDir = await makeTempDir();
    const hub = await createHubServer({
      sqlitePath: ':memory:',
      config: { dataDir, masterKey: 'b'.repeat(64) },
      enableMockModel: true,
    });
    servers.push(hub);

    hub.piEngine.setMockResponses([
      fauxAssistantMessage([
        fauxThinking('Reasoning about 2+2.'),
        fauxText('The answer is 4.'),
      ]),
    ]);

    const boot = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/bootstrap',
      payload: { username: 'luke', password: 'luke-password-123' },
    });
    expect(boot.statusCode).toBe(201);
    const cookie = extractCookie(boot.headers);

    const threadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie },
      payload: {
        title: 'Math check',
        model: 'cake-mock/mock-1',
        mode: 'ask',
      },
    });
    expect(threadRes.statusCode).toBe(201);
    const threadId = threadRes.json().thread.id as string;

    const msgRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/messages`,
      headers: { cookie },
      payload: { text: 'What is 2+2?', clientMutationId: 'mut-1' },
    });
    expect(msgRes.statusCode).toBe(200);
    expect(msgRes.json().ok).toBe(true);

    // Idempotent duplicate send with same clientMutationId returns cached response without a second turn.
    const dupRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/messages`,
      headers: { cookie },
      payload: { text: 'What is 2+2?', clientMutationId: 'mut-1' },
    });
    expect(dupRes.statusCode).toBe(200);
    expect(dupRes.json().runId).toBe(msgRes.json().runId);

    // Wait for run_completed event to be persisted.
    const events = await waitFor<ThreadEvent[]>(async () => {
      const detail = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${threadId}`,
        headers: { cookie },
      });
      const list = detail.json().events as ThreadEvent[];
      return list.some((e) => e.type === 'run_completed') ? list : undefined;
    });

    // Verify event types and strictly monotonic seq.
    expect(events.map((e) => e.type)).toEqual([
      'user_message',
      'run_started',
      'thought',
      'assistant_message',
      'run_completed',
    ]);
    for (let i = 1; i < events.length; i += 1) {
      expect(events[i]!.seq).toBeGreaterThan(events[i - 1]!.seq);
    }
    const assistantEvt = events.find((e) => e.type === 'assistant_message');
    expect(assistantEvt?.type === 'assistant_message' && assistantEvt.payload.text).toBe(
      'The answer is 4.',
    );

    // Verify runs.jsonl written on disk.
    const jsonlRaw = await fs.readFile(hub.runsLogger.jsonlPath, 'utf8');
    const lines = jsonlRaw.trim().split('\n');
    expect(lines.length).toBe(1);
    const runRecord = JSON.parse(lines[0]!) as RunLogEntry;
    expect(runRecord.threadId).toBe(threadId);
    expect(runRecord.outcome).toBe('pass');
    expect(runRecord.model).toBe('cake-mock/mock-1');
    expect(runRecord.verificationTier).toBe('unverified');

    // Verify /api/summary/today has 1 run, null verifiedPassRate (0 verified).
    const summaryRes = await hub.app.inject({
      method: 'GET',
      url: '/api/summary/today',
      headers: { cookie },
    });
    expect(summaryRes.statusCode).toBe(200);
    expect(summaryRes.json()).toMatchObject({
      runsToday: 1,
      verifiedPassRate: null,
      verifiedCount: 0,
      onlineWorkers: 0,
      pausedAll: false,
    });

    // Verify deterministic & human verified pass rate computation (excluding llm-judge/unverified).
    const userId = boot.json().user.id as string;
    await hub.runsLogger.recordRun({
      ...runRecord,
      runId: 'run_det_pass',
      verificationTier: 'deterministic',
      outcome: 'pass',
      verifiedBy: 'vitest:exit-0',
      costUsd: 0.02,
    });
    await hub.runsLogger.recordRun({
      ...runRecord,
      runId: 'run_human_fail',
      verificationTier: 'human',
      outcome: 'fail',
      verifiedBy: 'user:luke',
      costUsd: 0.03,
    });
    await hub.runsLogger.recordRun({
      ...runRecord,
      runId: 'run_llm_judge_ignored',
      verificationTier: 'llm-judge',
      outcome: 'pass',
      verifiedBy: 'judge',
      costUsd: 0.01,
    });

    const summary2 = await hub.app.inject({
      method: 'GET',
      url: '/api/summary/today',
      headers: { cookie },
    });
    expect(summary2.json()).toMatchObject({
      runsToday: 4,
      verifiedCount: 2,
      verifiedPassRate: 0.5,
      spendUsd: 0.06,
    });
    expect(userId).toBeTruthy();
  });

  it('aborts an active run via POST /api/pause-all, blocks new runs while paused, and resumes cleanly', async () => {
    const dataDir = await makeTempDir();
    const hub = await createHubServer({
      sqlitePath: ':memory:',
      config: { dataDir, masterKey: 'c'.repeat(64) },
      enableMockModel: true,
      mockTokensPerSecond: 10,
    });
    servers.push(hub);

    let abortObserved = false;
    hub.piEngine.setMockResponses([
      async (_ctx, options) => {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 4000);
          options?.signal?.addEventListener(
            'abort',
            () => {
              abortObserved = true;
              clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        });
        return fauxAssistantMessage('Interrupted response', {
          stopReason: abortObserved ? 'aborted' : 'stop',
        });
      },
    ]);

    const boot = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/bootstrap',
      payload: { username: 'luke', password: 'luke-password-123' },
    });
    const cookie = extractCookie(boot.headers);

    const threadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie },
      payload: { title: 'Slow stream', model: 'cake-mock/mock-1', mode: 'build' },
    });
    const threadId = threadRes.json().thread.id as string;

    const startRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/messages`,
      headers: { cookie },
      payload: { text: 'Stream slowly please' },
    });
    expect(startRes.statusCode).toBe(200);

    // Wait until run is registered active.
    await waitFor(async () => {
      const active = await hub.app.inject({
        method: 'GET',
        url: '/api/runs/active',
        headers: { cookie },
      });
      const runs = active.json().runs as unknown[];
      return runs.length > 0 ? true : undefined;
    });

    // Hit Pause All.
    const pauseRes = await hub.app.inject({
      method: 'POST',
      url: '/api/pause-all',
      headers: { cookie },
      payload: { paused: true },
    });
    expect(pauseRes.statusCode).toBe(200);
    expect(pauseRes.json().pausedAll).toBe(true);
    expect(pauseRes.json().abortedRunIds.length).toBe(1);

    // Summary shows pausedAll: true and active runs empty.
    const summaryRes = await hub.app.inject({
      method: 'GET',
      url: '/api/summary/today',
      headers: { cookie },
    });
    expect(summaryRes.json().pausedAll).toBe(true);

    const activeAfter = await hub.app.inject({
      method: 'GET',
      url: '/api/runs/active',
      headers: { cookie },
    });
    expect(activeAfter.json()).toEqual({ runs: [], pausedAll: true });

    // Verify run_paused event persisted and runs.jsonl recorded 'paused'.
    const detail = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${threadId}`,
      headers: { cookie },
    });
    const events = detail.json().events as ThreadEvent[];
    expect(events.some((e) => e.type === 'run_paused')).toBe(true);

    const jsonlRaw = await fs.readFile(hub.runsLogger.jsonlPath, 'utf8');
    const lastRun = JSON.parse(jsonlRaw.trim().split('\n').at(-1)!) as RunLogEntry;
    expect(lastRun.outcome).toBe('paused');

    // Sending while paused returns 409.
    const blockedRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/messages`,
      headers: { cookie },
      payload: { text: 'Should be blocked while paused' },
    });
    expect(blockedRes.statusCode).toBe(409);

    // Unpause works.
    const resumeRes = await hub.app.inject({
      method: 'POST',
      url: '/api/pause-all',
      headers: { cookie },
      payload: { paused: false },
    });
    expect(resumeRes.statusCode).toBe(200);
    expect(resumeRes.json().pausedAll).toBe(false);
  });

  it('never leaks API key plaintext, reports honest missing-key failure, and validates approval callHash', async () => {
    const dataDir = await makeTempDir();
    const hub = await createHubServer({
      sqlitePath: ':memory:',
      config: { dataDir, masterKey: 'd'.repeat(64) },
      enableMockModel: false,
    });
    servers.push(hub);

    const boot = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/bootstrap',
      payload: { username: 'luke', password: 'luke-password-123' },
    });
    const cookie = extractCookie(boot.headers);
    const userId = boot.json().user.id as string;

    // 1. Add API key and verify response/list only ever expose last4.
    const secretKey = 'sk-ant-secret-key-token-9876';
    const addKeyRes = await hub.app.inject({
      method: 'POST',
      url: '/api/keys',
      headers: { cookie },
      payload: { provider: 'openai', label: 'My OpenAI', apiKey: secretKey },
    });
    expect(addKeyRes.statusCode).toBe(201);
    expect(addKeyRes.body).not.toContain(secretKey);
    expect(addKeyRes.body).not.toContain('encryptedKey');
    expect(addKeyRes.json().key.last4).toBe('9876');

    const listKeysRes = await hub.app.inject({
      method: 'GET',
      url: '/api/keys',
      headers: { cookie },
    });
    expect(listKeysRes.body).not.toContain(secretKey);
    expect(listKeysRes.body).not.toContain('encryptedKey');
    expect(listKeysRes.json().keys[0].last4).toBe('9876');

    // 2. Sending a message to a provider with no key emits run_failed honestly (never fakes reply).
    const threadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie },
      payload: { title: 'No Anthropic Key', model: 'anthropic/claude-sonnet-4-5', mode: 'ask' },
    });
    const threadId = threadRes.json().thread.id as string;

    const msgRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/messages`,
      headers: { cookie },
      payload: { text: 'Hello Claude' },
    });
    expect(msgRes.statusCode).toBe(200);

    const detail = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${threadId}`,
      headers: { cookie },
    });
    const events = detail.json().events as ThreadEvent[];
    const failedEvt = events.find((e) => e.type === 'run_failed');
    expect(failedEvt).toBeDefined();
    expect(failedEvt?.type === 'run_failed' && failedEvt.payload.error).toContain(
      'No API key configured for anthropic',
    );
    expect(events.some((e) => e.type === 'assistant_message')).toBe(false);

    // 3. Approval callHash mismatch returns 409; valid callHash succeeds idempotently.
    const args = { command: 'git push origin main' };
    const callHash = computeCallHash('bash', args);
    const approval = await hub.store.createApproval(userId, {
      threadId,
      toolName: 'bash',
      argsJson: JSON.stringify(args),
      callHash,
      reason: 'Remote git push requires approval',
    });

    const badResolve = await hub.app.inject({
      method: 'POST',
      url: `/api/approvals/${approval.id}/resolve`,
      headers: { cookie },
      payload: { decision: 'allow_once', callHash: 'tampered-hash' },
    });
    expect(badResolve.statusCode).toBe(409);

    const goodResolve = await hub.app.inject({
      method: 'POST',
      url: `/api/approvals/${approval.id}/resolve`,
      headers: { cookie },
      payload: {
        decision: 'allow_once',
        callHash,
        clientMutationId: 'apr-mut-1',
      },
    });
    expect(goodResolve.statusCode).toBe(200);
    expect(goodResolve.json().approval.status).toBe('allow_once');
  });

  it('replays missed SSE events afterSeq and drops slow viewers exceeding 4 MiB backpressure', async () => {
    const dataDir = await makeTempDir();
    const hub = await createHubServer({
      sqlitePath: ':memory:',
      config: { dataDir, masterKey: 'e'.repeat(64) },
    });
    servers.push(hub);

    const boot = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/bootstrap',
      payload: { username: 'luke', password: 'luke-password-123' },
    });
    const userId = boot.json().user.id as string;
    const thread = await hub.store.createThread(userId, { title: 'SSE Test' });

    const evt1 = await hub.eventHub.emitThreadEvent(userId, thread.id, 'user_message', {
      messageId: 'm1',
      text: 'first',
    });
    const evt2 = await hub.eventHub.emitThreadEvent(userId, thread.id, 'user_message', {
      messageId: 'm2',
      text: 'second',
    });

    // Simulate a slow ServerResponse that reports writableLength > 4 MiB.
    const written: string[] = [];
    let destroyed = false;
    const listeners = new Map<string, Array<() => void>>();
    const slowRes = {
      writableEnded: false,
      destroyed: false,
      writableLength: 0,
      writeHead: () => slowRes,
      write: (chunk: string) => {
        written.push(chunk);
        return false; // Simulate backpressure.
      },
      on: (ev: string, fn: () => void) => {
        const arr = listeners.get(ev) ?? [];
        arr.push(fn);
        listeners.set(ev, arr);
        return slowRes;
      },
      destroy: () => {
        destroyed = true;
        slowRes.destroyed = true;
      },
      end: () => {
        slowRes.writableEnded = true;
      },
    } as unknown as ServerResponse;

    await hub.eventHub.subscribe(userId, thread.id, evt1.seq, slowRes);

    // Should have replayed evt2 (seq > evt1.seq) and NOT evt1.
    const joined = written.join('');
    expect(joined).toContain(evt2.payload.messageId);
    expect(joined).not.toContain(evt1.payload.messageId);

    // Push a >4 MiB payload -> viewer must be dropped cleanly without throwing on producer.
    const hugeText = 'x'.repeat(4 * 1024 * 1024 + 1024);
    await expect(
      hub.eventHub.emitThreadEvent(userId, thread.id, 'user_message', {
        messageId: 'm3',
        text: hugeText,
      }),
    ).resolves.toBeDefined();
    expect(destroyed).toBe(true);
  });

  it('streams live SSE frames over real HTTP and handles PATCH mode_changed + thread stop', async () => {
    const dataDir = await makeTempDir();
    const hub = await createHubServer({
      sqlitePath: ':memory:',
      config: { dataDir, masterKey: 'f'.repeat(64) },
      enableMockModel: true,
      mockTokensPerSecond: 30,
    });
    servers.push(hub);

    hub.piEngine.setMockResponses([
      fauxAssistantMessage(
        'Streaming live deltas over SSE works smoothly and deterministically across devices!',
      ),
      async (_ctx, options) => {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 4000);
          options?.signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        });
        return fauxAssistantMessage('Stopped', { stopReason: 'aborted' });
      },
    ]);

    const address = await hub.app.listen({ port: 0, host: '127.0.0.1' });

    const bootRes = await fetch(`${address}/api/auth/bootstrap`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'luke', password: 'luke-password-123' }),
    });
    expect(bootRes.status).toBe(201);
    const setCookie = bootRes.headers.get('set-cookie') ?? '';
    const cookie = setCookie.split(';')[0]!;

    // Connect live SSE stream over real HTTP.
    const abortSse = new AbortController();
    const sseRes = await fetch(`${address}/api/events/stream?afterSeq=0`, {
      headers: { cookie },
      signal: abortSse.signal,
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');

    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = '';
    const readUntil = async (needle: string): Promise<string> => {
      const deadline = Date.now() + 8000;
      while (!sseBuffer.includes(needle)) {
        if (Date.now() > deadline) {
          throw new Error(`SSE buffer did not receive "${needle}". Got:\n${sseBuffer}`);
        }
        const { value, done } = await reader.read();
        if (done) break;
        sseBuffer += decoder.decode(value, { stream: true });
      }
      return sseBuffer;
    };

    // Create thread with initialMessage + mode change.
    const createRes = await fetch(`${address}/api/threads`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        model: 'cake-mock/mock-1',
        mode: 'ask',
        initialMessage: 'Say hello over SSE',
      }),
    });
    expect(createRes.status).toBe(201);
    const { thread } = (await createRes.json()) as { thread: { id: string } };

    await readUntil('"type":"run_completed"');
    expect(sseBuffer).toContain('event: pause_all');
    expect(sseBuffer).toContain('event: thread_event');
    expect(sseBuffer).toContain('"type":"assistant_delta"');
    expect(sseBuffer).toContain('"type":"assistant_message"');

    // PATCH thread mode emits mode_changed.
    const patchRes = await fetch(`${address}/api/threads/${thread.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ mode: 'build', permissionMode: 'ask' }),
    });
    expect(patchRes.status).toBe(200);
    await readUntil('"type":"mode_changed"');

    // Start second slow turn and stop it via POST /api/threads/:id/stop.
    await fetch(`${address}/api/threads/${thread.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ text: 'Run slowly so I can stop you' }),
    });
    await readUntil('event: runs_updated');

    const stopRes = await fetch(`${address}/api/threads/${thread.id}/stop`, {
      method: 'POST',
      headers: { cookie },
    });
    expect(stopRes.status).toBe(200);
    await readUntil('"outcome":"cancelled"');

    abortSse.abort();
    await reader.cancel().catch(() => undefined);
  });
});
