import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type {
  LessonRecord,
  ProjectCostRollup,
  RunLogEntry,
  SubscriptionPlanRecord,
  TaskRouteRule,
  ThreadEvent,
  ThreadRecord,
} from '@cake/shared';
import { fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux';
import { afterEach, describe, expect, it } from 'vitest';
import {
  classifyTaskType,
  computeProjectCostRollup,
  computeSubscriptions,
  normalizeEngineKeyForSubscription,
} from '../src/learning/analytics.js';
import { CURATED_SUBSCRIPTION_CATALOG } from '../src/learning/subscription-catalog.js';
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
  intervalMs = 25,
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
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

describe('Wave B3: Smart Routing, Lesson A/B Trials, ACP Subscription ROI & Delete, Cost Window', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) {
        await fn().catch(() => undefined);
      }
    }
  });

  async function bootTestHub(options: { enableMockModel?: boolean } = {}) {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cake-wb3-'));
    const hub = await createHubServer({
      sqlitePath: ':memory:',
      config: {
        dataDir,
        masterKey: crypto.randomBytes(32),
        secureCookies: false,
      },
      enableMockModel: options.enableMockModel ?? true,
    });
    cleanups.push(async () => {
      await hub.close();
      await fs.rm(dataDir, { recursive: true, force: true });
    });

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
    const token = (inviteRes.json() as { invite: { token: string } }).invite.token;

    const joinRes = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/join',
      payload: { token, username: 'bob', password: 'bob-password-123' },
    });
    expect(joinRes.statusCode).toBe(201);
    const bobCookie = extractCookie(joinRes.headers);
    const bobUserId = (joinRes.json() as { user: { id: string } }).user.id;

    return { hub, dataDir, aliceCookie, aliceUserId, bobCookie, bobUserId };
  }

  it('classifies prompts deterministically and routes Pi Auto via saved TaskRouteRule (with clean fallback)', async () => {
    expect(classifyTaskType('Run an OWASP security check for SQL injection', 'ask')).toBe(
      'security-audit',
    );
    expect(classifyTaskType('Build a responsive Tailwind CSS landing layout', 'build')).toBe(
      'ui-design',
    );
    expect(classifyTaskType('Write a design doc for distributed database schema', 'plan')).toBe(
      'systems-architecture',
    );
    expect(classifyTaskType('Find where the worker gateway is initialized in codebase', 'ask')).toBe(
      'repo-search',
    );
    expect(classifyTaskType('Fix typo in README', 'ask')).toBe('small-edit');
    expect(classifyTaskType('Update footer year', 'build')).toBe('small-edit');
    expect(classifyTaskType('Tap login button on Android via Ghosthands screenshot', 'build')).toBe(
      'phone-action',
    );
    expect(classifyTaskType('How does HTTP/2 multiplexing work?', 'ask')).toBe('general-qa');

    // Spin up local OpenAI-compatible mock server to verify Pi Auto actually calls routed custom endpoint
    const hitModels: string[] = [];
    const mockOpenAi = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(chunk as Buffer);
      }
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model?: string };
      if (parsed.model) {
        hitModels.push(parsed.model);
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(
        `data: ${JSON.stringify({
          id: 'chatcmpl-route-1',
          object: 'chat.completion.chunk',
          created: 1700000000,
          model: parsed.model ?? 'qwen3-coder',
          choices: [
            {
              index: 0,
              delta: { role: 'assistant', content: 'Routed UI design OK' },
              finish_reason: null,
            },
          ],
        })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({
          id: 'chatcmpl-route-1',
          object: 'chat.completion.chunk',
          created: 1700000000,
          model: parsed.model ?? 'qwen3-coder',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 15, completion_tokens: 4, total_tokens: 19 },
        })}\n\n`,
      );
      res.write('data: [DONE]\n\n');
      res.end();
    });
    await new Promise<void>((resolve) => mockOpenAi.listen(0, '127.0.0.1', () => resolve()));
    cleanups.push(() => new Promise<void>((resolve) => mockOpenAi.close(() => resolve())));
    const port = (mockOpenAi.address() as AddressInfo).port;

    const { hub, aliceCookie, aliceUserId } = await bootTestHub({ enableMockModel: true });

    // Configure an Anthropic key (higher in AUTO_PROVIDER_PRIORITY than local endpoints) AND a local custom endpoint
    await hub.app.inject({
      method: 'POST',
      url: '/api/keys',
      headers: { cookie: aliceCookie },
      payload: { provider: 'anthropic', label: 'Anthropic Key', apiKey: 'sk-ant-test-1234' },
    });

    await hub.app.inject({
      method: 'POST',
      url: '/api/endpoints',
      headers: { cookie: aliceCookie },
      payload: {
        name: 'Local UI Endpoint',
        providerId: 'local-ui',
        baseUrl: `http://127.0.0.1:${port}/v1`,
        models: ['qwen3-coder'],
        isLocal: true,
      },
    });

    // Save TaskRouteRule for 'ui-design' -> local-ui/qwen3-coder, and for 'security-audit' -> missing provider key (should fall back!)
    const routeUiRes = await hub.app.inject({
      method: 'PUT',
      url: '/api/learning/routing/ui-design',
      headers: { cookie: aliceCookie },
      payload: { agentEngine: 'pi', model: 'local-ui/qwen3-coder' },
    });
    expect(routeUiRes.statusCode).toBe(200);

    const routeSecRes = await hub.app.inject({
      method: 'PUT',
      url: '/api/learning/routing/security-audit',
      headers: { cookie: aliceCookie },
      payload: { agentEngine: 'pi', model: 'openai/gpt-5.4' }, // Alice has NO openai key -> fallback!
    });
    expect(routeSecRes.statusCode).toBe(200);

    // Without taskType, resolveModelRef('auto') uses AUTO_PROVIDER_PRIORITY -> anthropic
    const defaultAuto = await hub.piEngine.resolveModelRef(aliceUserId, 'auto');
    expect(defaultAuto.provider).toBe('anthropic');

    // With unavailable saved route ('security-audit' -> openai without key), resolveModelRef falls back to anthropic
    const fallbackAuto = await hub.piEngine.resolveModelRef(aliceUserId, 'auto', 'security-audit');
    expect(fallbackAuto.provider).toBe('anthropic');

    // Start a real Pi · Auto thread turn with a UI design prompt -> routes to local-ui/qwen3-coder!
    const threadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: aliceCookie },
      payload: {
        title: 'Smart Routed Chat',
        agentEngine: 'pi',
        model: 'auto',
        mode: 'build',
        initialMessage: 'Redesign the landing page layout with Tailwind CSS theme',
      },
    });
    expect(threadRes.statusCode).toBe(201);
    const { thread } = threadRes.json() as { thread: ThreadRecord };

    const settled = await waitFor(async () => {
      const r = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${thread.id}`,
        headers: { cookie: aliceCookie },
      });
      const body = r.json() as { thread: ThreadRecord; events: ThreadEvent[] };
      return body.thread.status !== 'running' ? body : undefined;
    });

    expect(settled.thread.status).toBe('finished');
    expect(hitModels).toEqual(['qwen3-coder']);
    expect(settled.events.some((e) => e.type === 'thought' && e.payload.text.includes('ui-design'))).toBe(
      true,
    );
    expect(
      settled.events.some(
        (e) => e.type === 'assistant_message' && e.payload.text === 'Routed UI design OK',
      ),
    ).toBe(true);

    const runs = await hub.store.listRuns(aliceUserId, 10);
    expect(runs[0]?.taskType).toBe('ui-design');
    expect(runs[0]?.model).toBe('local-ui/qwen3-coder');
  });

  it('automatically records with_lesson A/B trials in #finalizeRun for active testing lessons and auto-promotes at 5', async () => {
    const { hub, aliceCookie, aliceUserId } = await bootTestHub({ enableMockModel: true });

    // Create a lesson and move it to 'testing'
    const proposeRes = await hub.app.inject({
      method: 'POST',
      url: '/api/learning/lessons',
      headers: { cookie: aliceCookie },
      payload: {
        scope: 'global',
        slug: 'auto-trial-lesson',
        title: 'Verify outputs concisely',
        rule: 'Always state exact verified command results.',
      },
    });
    expect(proposeRes.statusCode).toBe(201);
    const { lesson: created } = proposeRes.json() as { lesson: LessonRecord };

    await hub.app.inject({
      method: 'POST',
      url: `/api/learning/lessons/${created.id}/action`,
      headers: { cookie: aliceCookie },
      payload: { action: 'test' },
    });

    // Seed 4 baseline runs + 4 with-lesson runs (baseline 3/4 = 0.75, with-lesson 4/4 = 1.0)
    // so the next real Pi turn (run #5) advances withLessonRuns to 5 and auto-promotes!
    for (let i = 0; i < 4; i += 1) {
      await hub.knowledgeTree.mutateLesson(aliceUserId, created.id, {
        action: 'test',
        trial: {
          baselinePassed: i < 3,
          withLessonPassed: true,
        },
      });
    }
    // Add 5th baseline run (fail -> baseline 3/5 = 0.6) while withLessonRuns is still 4
    await hub.knowledgeTree.mutateLesson(aliceUserId, created.id, {
      action: 'test',
      trial: {
        arm: 'baseline',
        passed: false,
      },
    });

    const beforeTurn = await hub.knowledgeTree.getLesson(aliceUserId, created.id);
    expect(beforeTurn?.status).toBe('testing');
    expect(beforeTurn?.metrics.baselineRuns).toBe(5);
    expect(beforeTurn?.metrics.withLessonRuns).toBe(4);

    // Run a real mock Pi turn -> should automatically record the 5th with_lesson pass & promote to 'proven'!
    const thrRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: aliceCookie },
      payload: {
        title: 'Lesson Trial Turn',
        model: 'cake-mock/mock-1',
        mode: 'ask',
      },
    });
    const thrId = (thrRes.json() as { thread: ThreadRecord }).thread.id;

    hub.piEngine.setMockResponses([fauxAssistantMessage('Verified concise output.')]);
    const sendRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${thrId}/messages`,
      headers: { cookie: aliceCookie },
      payload: { text: 'Summarize the build status' },
    });
    expect(sendRes.statusCode).toBe(200);

    const settled = await waitFor(async () => {
      const r = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${thrId}`,
        headers: { cookie: aliceCookie },
      });
      const body = r.json() as { thread: ThreadRecord };
      return body.thread.status !== 'running' ? body : undefined;
    });
    expect(settled.thread.status).toBe('finished');

    const afterTurn = await hub.knowledgeTree.getLesson(aliceUserId, created.id);
    expect(afterTurn?.metrics.withLessonRuns).toBe(5);
    expect(afterTurn?.metrics.withLessonPassRate).toBe(1);
    expect(afterTurn?.status).toBe('proven');

    // Also test that a second 'testing' lesson starting at 0 advances 0 -> 1 -> 2 on pass & fail
    const secondRes = await hub.app.inject({
      method: 'POST',
      url: '/api/learning/lessons',
      headers: { cookie: aliceCookie },
      payload: {
        scope: 'global',
        slug: 'second-testing-lesson',
        title: 'Check edge cases',
        rule: 'Check null and empty inputs.',
      },
    });
    const secondId = (secondRes.json() as { lesson: LessonRecord }).lesson.id;
    await hub.app.inject({
      method: 'POST',
      url: `/api/learning/lessons/${secondId}/action`,
      headers: { cookie: aliceCookie },
      payload: { action: 'test' },
    });

    hub.piEngine.setMockResponses([fauxAssistantMessage('Pass turn')]);
    await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${thrId}/messages`,
      headers: { cookie: aliceCookie },
      payload: { text: 'Turn 1' },
    });
    await waitFor(async () => {
      const l = await hub.knowledgeTree.getLesson(aliceUserId, secondId);
      return l?.metrics.withLessonRuns === 1 ? l : undefined;
    });

    hub.piEngine.setMockResponses([
      fauxAssistantMessage([], { stopReason: 'error', errorMessage: 'Synthetic failure' }),
    ]);
    await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${thrId}/messages`,
      headers: { cookie: aliceCookie },
      payload: { text: 'Turn 2' },
    });
    const afterFail = await waitFor(async () => {
      const l = await hub.knowledgeTree.getLesson(aliceUserId, secondId);
      return l?.metrics.withLessonRuns === 2 ? l : undefined;
    });
    expect(afterFail.metrics.withLessonPassRate).toBeCloseTo(0.5, 4);
    expect(afterFail.status).toBe('testing');
  });

  it('normalizes ACP & OpenCode subscription keys to compute non-zero ROI and preserves catalog order', async () => {
    expect(CURATED_SUBSCRIPTION_CATALOG[0]?.id).toBe('opencode-go');

    expect(normalizeEngineKeyForSubscription('acp:claude-max', 'acp:claude', 'claude-sonnet')).toBe(
      true,
    );
    expect(normalizeEngineKeyForSubscription('acp:claude-pro', 'acp:claude', 'claude-opus')).toBe(
      true,
    );
    expect(normalizeEngineKeyForSubscription('acp:claude-ultra', 'acp:claude', 'claude-opus')).toBe(
      true,
    );
    expect(normalizeEngineKeyForSubscription('acp:codex-plus', 'acp:codex', 'gpt-5-codex')).toBe(
      true,
    );
    expect(normalizeEngineKeyForSubscription('acp:codex-pro', 'acp:codex', 'gpt-5-codex')).toBe(
      true,
    );
    expect(normalizeEngineKeyForSubscription('acp:google-ai-pro', 'acp:agy', 'gemini-pro')).toBe(
      true,
    );
    expect(normalizeEngineKeyForSubscription('acp:google-ai-ultra', 'acp:gemini', 'gemini-pro')).toBe(
      true,
    );
    expect(normalizeEngineKeyForSubscription('acp:agy', 'acp:gemini', 'gemini-pro')).toBe(true);
    expect(normalizeEngineKeyForSubscription('acp:gemini', 'acp:agy', 'gemini-pro')).toBe(true);
    expect(normalizeEngineKeyForSubscription('opencode-go', 'acp:opencode', 'deepseek-v4.1')).toBe(
      true,
    );
    expect(
      normalizeEngineKeyForSubscription('opencode-go-plus', 'pi', 'opencode-go/deepseek-v4.1-flash'),
    ).toBe(true);
    expect(normalizeEngineKeyForSubscription('acp:claude-max', 'acp:codex', 'gpt-5-codex')).toBe(
      false,
    );

    const now = new Date('2026-12-15T12:00:00.000Z');
    const runs: RunLogEntry[] = [
      {
        runId: 'r1',
        timestamp: '2026-12-10T10:00:00.000Z',
        threadId: 't1',
        userId: 'u1',
        taskType: 'systems-architecture',
        agent: 'acp:claude',
        model: 'claude-opus-4-5',
        environment: 'pc',
        mode: 'build',
        durationMs: 2500,
        tokensIn: 1_000_000,
        tokensCacheRead: 0,
        tokensOut: 500_000,
        costUsd: 0,
        outcome: 'pass',
        verificationTier: 'deterministic',
        verifiedBy: 'tests',
        lessonsApplied: [],
      },
      {
        runId: 'r2',
        timestamp: '2026-12-11T10:00:00.000Z',
        threadId: 't2',
        userId: 'u1',
        taskType: 'small-edit',
        agent: 'pi',
        model: 'opencode-go/deepseek-v4.1-flash',
        environment: 'hub',
        mode: 'build',
        durationMs: 900,
        tokensIn: 1_000_000,
        tokensCacheRead: 0,
        tokensOut: 500_000,
        costUsd: 0,
        outcome: 'pass',
        verificationTier: 'deterministic',
        verifiedBy: 'tests',
        lessonsApplied: [],
      },
    ];

    const subs = computeSubscriptions(
      [
        {
          id: 'u1:acp:claude-max',
          userId: 'u1',
          engineKey: 'acp:claude-max',
          label: 'Claude Max',
          monthlyCostUsd: 100,
          updatedAt: now.toISOString(),
        },
        {
          id: 'u1:opencode-go',
          userId: 'u1',
          engineKey: 'opencode-go',
          label: 'OpenCode Go',
          monthlyCostUsd: 10,
          updatedAt: now.toISOString(),
        },
      ],
      runs,
      now,
    );

    const claudeMax = subs.find((s) => s.engineKey === 'acp:claude-max')!;
    expect(claudeMax.runsThisMonth).toBe(1);
    expect(claudeMax.apiEquivalentUsd).toBeGreaterThan(0);
    expect(claudeMax.valueMultiplier).toBeGreaterThan(0);

    const opencodeGo = subs.find((s) => s.engineKey === 'opencode-go')!;
    expect(opencodeGo.runsThisMonth).toBe(1);
    expect(opencodeGo.apiEquivalentUsd).toBeGreaterThan(0);
  });

  it('supports DELETE /api/learning/subscriptions/:id with strict tenant isolation', async () => {
    const { hub, aliceCookie, bobCookie } = await bootTestHub();

    const saveAlice = await hub.app.inject({
      method: 'PUT',
      url: '/api/learning/subscriptions',
      headers: { cookie: aliceCookie },
      payload: {
        subscriptions: [
          { engineKey: 'acp:claude-max', label: 'Claude Max', monthlyCostUsd: 100 },
          { engineKey: 'opencode-go', label: 'OpenCode Go', monthlyCostUsd: 10 },
        ],
      },
    });
    expect(saveAlice.statusCode).toBe(200);
    const aliceSubs = (saveAlice.json() as { subscriptions: SubscriptionPlanRecord[] })
      .subscriptions;
    expect(aliceSubs).toHaveLength(2);
    const claudeSubId = aliceSubs.find((s) => s.engineKey === 'acp:claude-max')!.id;

    // Bob saves a subscription with the same engineKey
    const saveBob = await hub.app.inject({
      method: 'PUT',
      url: '/api/learning/subscriptions',
      headers: { cookie: bobCookie },
      payload: { engineKey: 'acp:claude-max', label: 'Bob Claude Max', monthlyCostUsd: 100 },
    });
    expect(saveBob.statusCode).toBe(200);

    // Bob CANNOT delete Alice's subscription id -> 404
    const crossDelete = await hub.app.inject({
      method: 'DELETE',
      url: `/api/learning/subscriptions/${encodeURIComponent(claudeSubId)}`,
      headers: { cookie: bobCookie },
    });
    expect(crossDelete.statusCode).toBe(404);

    // Alice deletes her Claude Max subscription -> 200 { ok: true }
    const delRes = await hub.app.inject({
      method: 'DELETE',
      url: `/api/learning/subscriptions/${encodeURIComponent(claudeSubId)}`,
      headers: { cookie: aliceCookie },
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json()).toEqual({ ok: true });

    // Deleting again returns 404
    const delAgain = await hub.app.inject({
      method: 'DELETE',
      url: `/api/learning/subscriptions/${encodeURIComponent(claudeSubId)}`,
      headers: { cookie: aliceCookie },
    });
    expect(delAgain.statusCode).toBe(404);

    // Verify Alice only has opencode-go left, while Bob still has his Claude Max
    const aliceRouting = await hub.app.inject({
      method: 'GET',
      url: '/api/learning/routing',
      headers: { cookie: aliceCookie },
    });
    expect(
      (aliceRouting.json() as { subscriptions: SubscriptionPlanRecord[] }).subscriptions.map(
        (s) => s.engineKey,
      ),
    ).toEqual(['opencode-go']);

    const bobRouting = await hub.app.inject({
      method: 'GET',
      url: '/api/learning/routing',
      headers: { cookie: bobCookie },
    });
    expect(
      (bobRouting.json() as { subscriptions: SubscriptionPlanRecord[] }).subscriptions.map(
        (s) => s.engineKey,
      ),
    ).toEqual(['acp:claude-max']);
  });

  it('filters project cost rollups by window (month | 30d | all) in computeProjectCostRollup and GET /api/learning/analytics', async () => {
    const { hub, aliceCookie, aliceUserId } = await bootTestHub();

    const projRes = await hub.app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { cookie: aliceCookie },
      payload: { name: 'Window Project', slug: 'window-proj' },
    });
    expect(projRes.statusCode).toBe(201);
    const project = projRes.json().project as { id: string };

    const now = new Date();
    const thisMonthIso = now.toISOString();
    // 20 days ago (may be previous calendar month if early in month, or same month; test pure helper with fixed 'now' too)
    const old60dIso = new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000).toISOString();

    await hub.runsLogger.recordRun({
      runId: 'run_win_now',
      timestamp: thisMonthIso,
      threadId: 'thr_win_1',
      userId: aliceUserId,
      projectId: project.id,
      taskType: 'small-edit',
      agent: 'pi',
      model: 'openai/gpt-5',
      environment: 'hub',
      mode: 'build',
      durationMs: 1000,
      tokensIn: 1000,
      tokensCacheRead: 0,
      tokensOut: 200,
      costUsd: 2.5,
      outcome: 'pass',
      verificationTier: 'deterministic',
      verifiedBy: 'tests',
      lessonsApplied: [],
    });
    await hub.runsLogger.recordRun({
      runId: 'run_win_60d',
      timestamp: old60dIso,
      threadId: 'thr_win_1',
      userId: aliceUserId,
      projectId: project.id,
      taskType: 'small-edit',
      agent: 'pi',
      model: 'openai/gpt-5',
      environment: 'hub',
      mode: 'build',
      durationMs: 1000,
      tokensIn: 1000,
      tokensCacheRead: 0,
      tokensOut: 200,
      costUsd: 5.0,
      outcome: 'pass',
      verificationTier: 'deterministic',
      verifiedBy: 'tests',
      lessonsApplied: [],
    });

    // Pure unit test with deterministic anchor date spanning month boundary (Dec 5)
    const anchor = new Date('2026-12-05T12:00:00.000Z');
    const unitRuns: RunLogEntry[] = [
      {
        runId: 'u_dec',
        timestamp: '2026-12-04T12:00:00.000Z',
        threadId: 't1',
        userId: 'u1',
        projectId: 'p1',
        taskType: 'small-edit',
        agent: 'acp:claude',
        model: 'claude-sonnet',
        environment: 'pc',
        mode: 'build',
        durationMs: 100,
        tokensIn: 100,
        tokensCacheRead: 0,
        tokensOut: 50,
        costUsd: 1.0,
        outcome: 'pass',
        verificationTier: 'deterministic',
        verifiedBy: 'tests',
        lessonsApplied: [],
      },
      {
        runId: 'u_nov_20d',
        timestamp: '2026-11-15T12:00:00.000Z',
        threadId: 't1',
        userId: 'u1',
        projectId: 'p1',
        taskType: 'small-edit',
        agent: 'pi',
        model: 'openai/gpt-5',
        environment: 'hub',
        mode: 'build',
        durationMs: 100,
        tokensIn: 100,
        tokensCacheRead: 0,
        tokensOut: 50,
        costUsd: 3.0,
        outcome: 'pass',
        verificationTier: 'deterministic',
        verifiedBy: 'tests',
        lessonsApplied: [],
      },
      {
        runId: 'u_oct_50d',
        timestamp: '2026-10-10T12:00:00.000Z',
        threadId: 't1',
        userId: 'u1',
        projectId: 'p1',
        taskType: 'small-edit',
        agent: 'pi',
        model: 'openai/gpt-5',
        environment: 'hub',
        mode: 'build',
        durationMs: 100,
        tokensIn: 100,
        tokensCacheRead: 0,
        tokensOut: 50,
        costUsd: 6.0,
        outcome: 'pass',
        verificationTier: 'deterministic',
        verifiedBy: 'tests',
        lessonsApplied: [],
      },
    ];
    const unitProjects = [
      {
        id: 'p1',
        userId: 'u1',
        slug: 'p1',
        name: 'Proj 1',
        status: 'active' as const,
        goal: '',
        inScopeNow: '',
        notNow: '',
        createdAt: '',
        updatedAt: '',
      },
    ];
    const unitSubs = [
      {
        id: 'u1:acp:claude-max',
        userId: 'u1',
        engineKey: 'acp:claude-max',
        label: 'Claude Max',
        monthlyCostUsd: 100,
        updatedAt: '',
      },
    ];

    const monthRollup = computeProjectCostRollup(unitProjects, [], unitRuns, unitSubs, anchor, 'month');
    expect(monthRollup[0]?.runs).toBe(1);
    expect(monthRollup[0]?.directApiCostUsd).toBe(1.0);
    expect(monthRollup[0]?.amortizedSubCostUsd).toBe(100);

    const d30Rollup = computeProjectCostRollup(unitProjects, [], unitRuns, unitSubs, anchor, '30d');
    expect(d30Rollup[0]?.runs).toBe(2);
    expect(d30Rollup[0]?.directApiCostUsd).toBe(4.0);
    expect(d30Rollup[0]?.amortizedSubCostUsd).toBe(100);

    const allRollup = computeProjectCostRollup(unitProjects, [], unitRuns, unitSubs, anchor, 'all');
    expect(allRollup[0]?.runs).toBe(3);
    expect(allRollup[0]?.directApiCostUsd).toBe(10.0);
    expect(allRollup[0]?.amortizedSubCostUsd).toBe(100);

    // HTTP GET /api/learning/analytics?window=...
    const analyticsMonth = await hub.app.inject({
      method: 'GET',
      url: '/api/learning/analytics?window=month',
      headers: { cookie: aliceCookie },
    });
    expect(analyticsMonth.statusCode).toBe(200);
    const monthBody = analyticsMonth.json() as {
      window: string;
      routes: TaskRouteRule[];
      projectCosts: ProjectCostRollup[];
    };
    expect(monthBody.window).toBe('month');
    expect(monthBody.projectCosts.find((p) => p.projectId === project.id)?.directApiCostUsd).toBe(
      2.5,
    );

    const analyticsAll = await hub.app.inject({
      method: 'GET',
      url: '/api/learning/analytics?window=all',
      headers: { cookie: aliceCookie },
    });
    expect(analyticsAll.statusCode).toBe(200);
    const allBody = analyticsAll.json() as {
      window: string;
      projectCosts: ProjectCostRollup[];
    };
    expect(allBody.window).toBe('all');
    expect(allBody.projectCosts.find((p) => p.projectId === project.id)?.directApiCostUsd).toBe(7.5);

    const invalidWin = await hub.app.inject({
      method: 'GET',
      url: '/api/learning/analytics?window=bogus',
      headers: { cookie: aliceCookie },
    });
    expect(invalidWin.statusCode).toBe(400);
  });
});
