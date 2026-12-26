import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type {
  AnonymizedBenchmarkExport,
  CustomEndpointRecord,
  KnowledgeFileRecord,
  LessonRecord,
  MarketSnapshot,
  ProjectCostRollup,
  RunLogEntry,
  SecondOpinionReviewResult,
  SkillRecord,
  SkillSummary,
  SubscriptionPlanRecord,
  TaskRouteRule,
} from '@cake/shared';
import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { afterEach, describe, expect, it } from 'vitest';
import { MOCK_MODEL_ID, MOCK_PROVIDER_ID, MOCK_REVIEW_MODEL_ID } from '../src/agent/pi-engine.js';
import {
  narrowChildGrants,
  SubagentLimitError,
  SubagentOrchestrator,
  SubagentPolicyError,
} from '../src/agent/subagents.js';
import {
  BUILTIN_SELF_SKILLS,
  CAKE_SELF_IDENTITY,
  getBuiltinSelfSkill,
  listBuiltinSelfSkillSummaries,
} from '../src/knowledge/self-guides.js';
import {
  composeSkillMenu,
  estimateTokens,
  KnowledgePathError,
  KnowledgeTree,
} from '../src/knowledge/tree.js';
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

describe('Slice 5: Knowledge Tree, Lessons, Routing, Endpoints, Subagents & Second Opinion', () => {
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
    options: { enableMockModel?: boolean; marketFetchFn?: typeof fetch } = {},
  ): Promise<{ hub: HubServerInstance; dataDir: string }> {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cake-s5-'));
    const hub = await createHubServer({
      sqlitePath: ':memory:',
      config: {
        dataDir,
        masterKey: crypto.randomBytes(32),
        secureCookies: false,
      },
      enableMockModel: options.enableMockModel ?? false,
      ...(options.marketFetchFn ? { marketFetchFn: options.marketFetchFn } : {}),
    });
    cleanups.push(async () => {
      await hub.close();
      await fs.rm(dataDir, { recursive: true, force: true });
    });
    return { hub, dataDir };
  }

  it('enforces path safety, brand.md task-type gating, narrowest-scope-wins, 500-token cap, and deterministic KV-safe output', async () => {
    const { hub, dataDir } = await createTestHub();
    const { adminCookie, adminUserId } = await bootstrapAndInviteSecondUser(hub);
    const tree = new KnowledgeTree(dataDir);

    // Path traversal / escape checks
    expect(() => tree.resolvePath(adminUserId, '../secret.md')).toThrow(KnowledgePathError);
    expect(() => tree.resolvePath(adminUserId, 'global/../../etc/passwd.md')).toThrow(
      KnowledgePathError,
    );
    expect(() => tree.resolvePath(adminUserId, '/etc/passwd.md')).toThrow(KnowledgePathError);
    expect(() => tree.resolvePath(adminUserId, 'C:\\secret.md')).toThrow(KnowledgePathError);
    expect(() => tree.resolvePath(adminUserId, 'global/bad\0.md')).toThrow(KnowledgePathError);

    const traversalApiRes = await hub.app.inject({
      method: 'PUT',
      url: '/api/learning/files',
      headers: { cookie: adminCookie },
      payload: { relativePath: '../outside.md', content: 'hack' },
    });
    expect(traversalApiRes.statusCode).toBe(400);

    // Write preferences (>300 tokens -> capped to 300 tokens in compose), scope.md, and brand.md
    const longPrefs = 'Always prefer strict TypeScript and concise answers. '.repeat(40);
    await hub.app.inject({
      method: 'PUT',
      url: '/api/learning/files',
      headers: { cookie: adminCookie },
      payload: { relativePath: 'me/preferences.md', content: longPrefs },
    });

    await hub.app.inject({
      method: 'PUT',
      url: '/api/learning/files',
      headers: { cookie: adminCookie },
      payload: {
        relativePath: 'project/cake-v2/scope.md',
        content: '## Goal\nShip Slice 5\n\n## In scope now\nKnowledge tree\n\n## Not now\nPlugins',
      },
    });

    await hub.app.inject({
      method: 'PUT',
      url: '/api/learning/files',
      headers: { cookie: adminCookie },
      payload: {
        relativePath: 'project/cake-v2/brand.md',
        content: 'Use calm slate palette and crisp 1px borders.',
      },
    });

    // Propose & force-promote lessons across app, project, domain, and global scopes
    const makeProvenLesson = async (
      scope: string,
      slug: string,
      title: string,
      rule: string,
    ) => {
      const created = await tree.proposeLesson(adminUserId, { scope, slug, title, rule });
      return tree.mutateLesson(adminUserId, created.id, { action: 'promote', force: true });
    };

    const globalLong = await makeProvenLesson(
      'global',
      'global-heavy',
      'Global heavy rule',
      'G'.repeat(900), // ~225 tokens
    );
    const domainLesson = await makeProvenLesson(
      'domain/typescript',
      'ts-strict',
      'TS strict mode',
      'Always enable exactOptionalPropertyTypes and noUncheckedIndexedAccess. '.repeat(6), // ~110 tokens
    );
    const projectLesson = await makeProvenLesson(
      'project/cake-v2',
      'cake-tests',
      'Run Vitest',
      'Verify Sacred Zones with Vitest after every edit. '.repeat(6), // ~80 tokens
    );
    const appLesson = await makeProvenLesson(
      'app/ghosthands',
      'app-state-id',
      'Bind state_id',
      'Always pass observed state_id on GUI actions.', // ~16 tokens
    );
    // Extra global lesson that would push total over 500 tokens when combined with narrower lessons
    const globalOverflow = await makeProvenLesson(
      'global',
      'global-overflow',
      'Global overflow',
      'Z'.repeat(800), // ~200 tokens
    );

    const nonDesignComposed = await tree.composeKnowledgeContext(adminUserId, {
      projectSlug: 'cake-v2',
      domain: 'typescript',
      appSlug: 'ghosthands',
      taskType: 'small-edit',
    });

    // brand.md must NOT be included for non-design task types
    expect(nonDesignComposed.promptBlock).toContain('## User Preferences');
    expect(nonDesignComposed.promptBlock).toContain('## Project Scope');
    expect(nonDesignComposed.promptBlock).not.toContain('## Brand Guidelines');
    expect(nonDesignComposed.promptBlock).not.toContain('calm slate palette');

    // Narrowest-scope-wins order: app -> project -> domain -> global
    const appPos = nonDesignComposed.promptBlock.indexOf(appLesson.title);
    const projPos = nonDesignComposed.promptBlock.indexOf(projectLesson.title);
    const domPos = nonDesignComposed.promptBlock.indexOf(domainLesson.title);
    const globPos = nonDesignComposed.promptBlock.indexOf(globalLong.title);
    expect(appPos).toBeGreaterThan(-1);
    expect(projPos).toBeGreaterThan(appPos);
    expect(domPos).toBeGreaterThan(projPos);
    expect(globPos).toBeGreaterThan(domPos);

    // Hard 500-token lesson budget cap & overflow excluded
    expect(nonDesignComposed.lessonTokensUsed).toBeLessThanOrEqual(500);
    expect(nonDesignComposed.lessonsApplied).not.toContain(globalOverflow.id);

    // User preferences capped at <= 300 tokens
    const prefsMatch = /## User Preferences\n([\s\S]*?)\n\n## Project Scope/.exec(
      nonDesignComposed.promptBlock,
    );
    expect(prefsMatch?.[1]).toBeDefined();
    expect(estimateTokens(prefsMatch![1]!)).toBeLessThanOrEqual(300);

    // brand.md IS included for ui-design / design / frontend
    const designComposed = await tree.composeKnowledgeContext(adminUserId, {
      projectSlug: 'cake-v2',
      domain: 'typescript',
      appSlug: 'ghosthands',
      taskType: 'ui-design',
    });
    expect(designComposed.promptBlock).toContain('## Brand Guidelines');
    expect(designComposed.promptBlock).toContain('calm slate palette');

    // Deterministic output (zero timestamps -> byte-identical across repeated calls)
    const designComposedRepeat = await tree.composeKnowledgeContext(adminUserId, {
      projectSlug: 'cake-v2',
      domain: 'typescript',
      appSlug: 'ghosthands',
      taskType: 'ui-design',
    });
    expect(designComposedRepeat.promptBlock).toBe(designComposed.promptBlock);
    expect(designComposedRepeat.lessonsApplied).toEqual(designComposed.lessonsApplied);
  });

  it('enforces evidence-gated lesson lifecycle (propose -> test -> 5 paired trials -> proven vs reverted + undo + scope promotion)', async () => {
    const { hub, dataDir } = await createTestHub();
    const { adminCookie, adminUserId } = await bootstrapAndInviteSecondUser(hub);

    // 1. Propose a lesson via API
    const proposeRes = await hub.app.inject({
      method: 'POST',
      url: '/api/learning/lessons',
      headers: { cookie: adminCookie },
      payload: {
        scope: 'project/cake-v2',
        slug: 'check-types',
        title: 'Run typecheck before reporting done',
        rule: 'Always execute pnpm typecheck after modifying TypeScript files.',
        createdFromRun: 'run_seed_1',
      },
    });
    expect(proposeRes.statusCode).toBe(201);
    const { lesson: proposed } = proposeRes.json() as { lesson: LessonRecord };
    expect(proposed.status).toBe('proposed');

    // Cannot promote without >= 5 paired trials unless force=true
    const prematurePromote = await hub.app.inject({
      method: 'POST',
      url: `/api/learning/lessons/${proposed.id}/action`,
      headers: { cookie: adminCookie },
      payload: { action: 'promote' },
    });
    expect(prematurePromote.statusCode).toBe(409);

    // Start testing
    const startTestRes = await hub.app.inject({
      method: 'POST',
      url: `/api/learning/lessons/${proposed.id}/action`,
      headers: { cookie: adminCookie },
      payload: { action: 'test' },
    });
    expect(startTestRes.statusCode).toBe(200);
    expect((startTestRes.json() as { lesson: LessonRecord }).lesson.status).toBe('testing');

    // Feed 5 paired improving trials (baseline 3/5 = 0.6, withLesson 5/5 = 1.0) -> auto-promotes to proven!
    let latestLesson!: LessonRecord;
    for (let i = 0; i < 5; i += 1) {
      const trialRes = await hub.app.inject({
        method: 'POST',
        url: `/api/learning/lessons/${proposed.id}/action`,
        headers: { cookie: adminCookie },
        payload: {
          action: 'test',
          trial: {
            baselinePassed: i < 3,
            withLessonPassed: true,
            baselineDurationMs: 1000,
            withLessonDurationMs: 800,
          },
        },
      });
      expect(trialRes.statusCode).toBe(200);
      latestLesson = (trialRes.json() as { lesson: LessonRecord }).lesson;
    }
    expect(latestLesson.status).toBe('proven');
    expect(latestLesson.metrics.baselineRuns).toBe(5);
    expect(latestLesson.metrics.withLessonRuns).toBe(5);
    expect(latestLesson.metrics.baselinePassRate).toBeCloseTo(0.6, 5);
    expect(latestLesson.metrics.withLessonPassRate).toBeCloseTo(1.0, 5);

    // Promote proven project lesson to global scope
    const promoteScopeRes = await hub.app.inject({
      method: 'POST',
      url: `/api/learning/lessons/${proposed.id}/action`,
      headers: { cookie: adminCookie },
      payload: { action: 'promote_scope', targetScope: 'global' },
    });
    expect(promoteScopeRes.statusCode).toBe(200);
    const { lesson: promotedGlobal } = promoteScopeRes.json() as { lesson: LessonRecord };
    expect(promotedGlobal.scope).toBe('global');
    expect(promotedGlobal.relativePath).toBe('global/check-types.md');

    // 1-click Undo (revert) keeps file on disk
    const undoRes = await hub.app.inject({
      method: 'POST',
      url: `/api/learning/lessons/${proposed.id}/action`,
      headers: { cookie: adminCookie },
      payload: { action: 'revert' },
    });
    expect(undoRes.statusCode).toBe(200);
    expect((undoRes.json() as { lesson: LessonRecord }).lesson.status).toBe('reverted');

    const diskPath = path.join(dataDir, 'knowledge', adminUserId, 'global', 'check-types.md');
    const diskContent = await fs.readFile(diskPath, 'utf8');
    expect(diskContent).toContain('status: "reverted"');

    // 2. Propose a second lesson that regresses over 5 paired trials -> auto-reverts
    const badRes = await hub.app.inject({
      method: 'POST',
      url: '/api/learning/lessons',
      headers: { cookie: adminCookie },
      payload: {
        scope: 'domain/security',
        slug: 'bad-rule',
        title: 'Skip checks to go faster',
        rule: 'Never run tests before finishing.',
      },
    });
    expect(badRes.statusCode).toBe(201);
    const { lesson: badLesson } = badRes.json() as { lesson: LessonRecord };

    await hub.app.inject({
      method: 'POST',
      url: `/api/learning/lessons/${badLesson.id}/action`,
      headers: { cookie: adminCookie },
      payload: { action: 'test' },
    });

    let afterRegress!: LessonRecord;
    for (let i = 0; i < 5; i += 1) {
      const r = await hub.app.inject({
        method: 'POST',
        url: `/api/learning/lessons/${badLesson.id}/action`,
        headers: { cookie: adminCookie },
        payload: {
          action: 'test',
          trial: { baselinePassed: true, withLessonPassed: i < 2 }, // 0.4 < 1.0
        },
      });
      afterRegress = (r.json() as { lesson: LessonRecord }).lesson;
    }
    expect(afterRegress.status).toBe('reverted');

    // Refuses to silently re-propose an identical reverted lesson
    const reproposeRes = await hub.app.inject({
      method: 'POST',
      url: '/api/learning/lessons',
      headers: { cookie: adminCookie },
      payload: {
        scope: 'domain/security',
        slug: 'bad-rule',
        title: 'Skip checks to go faster',
        rule: 'Never run tests before finishing.',
      },
    });
    expect(reproposeRes.statusCode).toBe(409);

    // Explicit retry resets trial counters and sets status back to testing
    const retryRes = await hub.app.inject({
      method: 'POST',
      url: `/api/learning/lessons/${badLesson.id}/action`,
      headers: { cookie: adminCookie },
      payload: { action: 'retry' },
    });
    expect(retryRes.statusCode).toBe(200);
    const { lesson: retried } = retryRes.json() as { lesson: LessonRecord };
    expect(retried.status).toBe('testing');
    expect(retried.metrics.baselineRuns).toBe(0);
    expect(retried.metrics.withLessonRuns).toBe(0);
  });

  it('computes task routing, subscription value multiplier, project cost rollup, human verification, and strict anonymized export', async () => {
    const { hub } = await createTestHub();
    const { adminCookie, adminUserId, userBCookie } = await bootstrapAndInviteSecondUser(hub);

    // Create a project and a thread linked to that project
    const projRes = await hub.app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { cookie: adminCookie },
      payload: { name: 'Alpha Project', slug: 'alpha' },
    });
    expect(projRes.statusCode).toBe(201);
    const { project } = projRes.json() as { project: { id: string } };

    const thrRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: adminCookie },
      payload: { title: 'Thread in Alpha', projectId: project.id },
    });
    expect(thrRes.statusCode).toBe(201);
    const { thread } = thrRes.json() as { thread: { id: string } };

    const nowIso = new Date().toISOString();
    const runs: RunLogEntry[] = [
      // Run 1: verified deterministic pass on acp:claude (subscription) for small-edit; missing projectId -> resolved via thread!
      {
        runId: 'run_s5_1',
        timestamp: nowIso,
        threadId: thread.id,
        userId: adminUserId,
        taskType: 'small-edit',
        agent: 'acp:claude',
        model: 'claude-sonnet-4-5',
        environment: 'pc',
        mode: 'build',
        durationMs: 2000,
        tokensIn: 1_000_000,
        tokensCacheRead: 0,
        tokensOut: 500_000,
        costUsd: 0,
        outcome: 'pass',
        verificationTier: 'deterministic',
        verifiedBy: 'tests:exit-0',
        lessonsApplied: ['lsn_secret_1'],
      },
      // Run 2: verified deterministic fail on pi (direct API) for small-edit
      {
        runId: 'run_s5_2',
        timestamp: nowIso,
        threadId: thread.id,
        userId: adminUserId,
        projectId: project.id,
        taskType: 'small-edit',
        agent: 'pi',
        model: 'openai/gpt-5',
        environment: 'pc',
        mode: 'build',
        durationMs: 4000,
        tokensIn: 100_000,
        tokensCacheRead: 0,
        tokensOut: 20_000,
        costUsd: 1.25,
        outcome: 'fail',
        verificationTier: 'deterministic',
        verifiedBy: 'tests:exit-1',
        lessonsApplied: [],
      },
      // Run 3: unverified run that will be human-verified via POST /api/runs/:id/verify
      {
        runId: 'run_s5_3',
        timestamp: nowIso,
        threadId: thread.id,
        userId: adminUserId,
        projectId: project.id,
        taskType: 'ui-design',
        agent: 'acp:claude',
        model: 'claude-sonnet-4-5',
        environment: 'pc',
        mode: 'plan',
        durationMs: 1500,
        tokensIn: 500_000,
        tokensCacheRead: 0,
        tokensOut: 500_000,
        costUsd: 0,
        outcome: 'pass',
        verificationTier: 'unverified',
        verifiedBy: null,
        lessonsApplied: [],
      },
    ];

    for (const run of runs) {
      await hub.runsLogger.recordRun(run);
    }

    // Tenant isolation: User B cannot verify User A's run
    const crossVerify = await hub.app.inject({
      method: 'POST',
      url: '/api/runs/run_s5_3/verify',
      headers: { cookie: userBCookie },
      payload: { outcome: 'pass' },
    });
    expect(crossVerify.statusCode).toBe(404);

    // User A verifies run_s5_3 as human pass
    const verifyRes = await hub.app.inject({
      method: 'POST',
      url: '/api/runs/run_s5_3/verify',
      headers: { cookie: adminCookie },
      payload: { outcome: 'pass' },
    });
    expect(verifyRes.statusCode).toBe(200);
    const { run: verifiedRun } = verifyRes.json() as { run: RunLogEntry };
    expect(verifiedRun.verificationTier).toBe('human');
    expect(verifiedRun.verifiedBy).toBe('alice');

    // Configure $20/mo subscription for acp:claude
    const subRes = await hub.app.inject({
      method: 'PUT',
      url: '/api/learning/subscriptions',
      headers: { cookie: adminCookie },
      payload: {
        subscriptions: [
          { engineKey: 'acp:claude', label: 'Claude Pro', monthlyCostUsd: 20 },
        ],
      },
    });
    expect(subRes.statusCode).toBe(200);
    const { subscriptions } = subRes.json() as { subscriptions: SubscriptionPlanRecord[] };
    expect(subscriptions).toHaveLength(1);
    const claudeSub = subscriptions[0]!;
    expect(claudeSub.runsThisMonth).toBe(2);
    expect(claudeSub.effectiveCostPerRunUsd).toBeCloseTo(10, 4); // $20 / 2 runs
    // Run 1: 1M in ($3) + 0.5M out ($7.5) = $10.5; Run 3: 0.5M in ($1.5) + 0.5M out ($7.5) = $9 => $19.5
    expect(claudeSub.apiEquivalentUsd).toBeCloseTo(19.5, 4);
    expect(claudeSub.valueMultiplier).toBeCloseTo(19.5 / 20, 3);

    // Check routing + project cost rollup
    const routingRes = await hub.app.inject({
      method: 'GET',
      url: '/api/learning/routing',
      headers: { cookie: adminCookie },
    });
    expect(routingRes.statusCode).toBe(200);
    const routingJson = routingRes.json() as {
      routes: TaskRouteRule[];
      subscriptions: SubscriptionPlanRecord[];
      projectCosts: ProjectCostRollup[];
    };

    const smallEditRule = routingJson.routes.find((r) => r.taskType === 'small-edit');
    expect(smallEditRule).toBeDefined();
    expect(smallEditRule!.verifiedRuns).toBe(2);
    expect(smallEditRule!.passRate).toBeCloseTo(0.5, 4);
    expect(smallEditRule!.recommendedEngine).toBe('acp:claude');
    expect(smallEditRule!.recommendedModel).toBe('claude-sonnet-4-5');

    // Apply measured recommendations
    const applyRes = await hub.app.inject({
      method: 'POST',
      url: '/api/learning/routing/apply-measured',
      headers: { cookie: adminCookie },
    });
    expect(applyRes.statusCode).toBe(200);
    const applyJson = applyRes.json() as { appliedCount: number; routes: TaskRouteRule[] };
    expect(applyJson.appliedCount).toBeGreaterThanOrEqual(1);
    const updatedSmallEdit = applyJson.routes.find((r) => r.taskType === 'small-edit')!;
    expect(updatedSmallEdit.agentEngine).toBe('acp:claude');
    expect(updatedSmallEdit.isSubscription).toBe(true);

    // Project cost rollup: $1.25 direct + $20 amortized (2 subscription runs * $10) = $21.25
    const alphaCost = routingJson.projectCosts.find((p) => p.projectId === project.id);
    expect(alphaCost).toBeDefined();
    expect(alphaCost!.runs).toBe(3);
    expect(alphaCost!.directApiCostUsd).toBeCloseTo(1.25, 4);
    expect(alphaCost!.amortizedSubCostUsd).toBeCloseTo(20, 4);
    expect(alphaCost!.totalEffectiveCostUsd).toBeCloseTo(21.25, 4);

    // Anonymized benchmark export: zero userId, threadId, runId, verifiedBy, lessonsApplied
    const exportRes = await hub.app.inject({
      method: 'GET',
      url: '/api/learning/export',
      headers: { cookie: adminCookie },
    });
    expect(exportRes.statusCode).toBe(200);
    const exported = exportRes.json() as AnonymizedBenchmarkExport;
    expect(exported.schema).toBe('cake-benchmark-v1');
    expect(exported.entries).toHaveLength(3);

    const serialized = JSON.stringify(exported);
    expect(serialized).not.toContain(adminUserId);
    expect(serialized).not.toContain(thread.id);
    expect(serialized).not.toContain('run_s5_1');
    expect(serialized).not.toContain('alice');
    expect(serialized).not.toContain('lsn_secret_1');
    expect(serialized).not.toContain('tests:exit-0');
    for (const entry of exported.entries) {
      expect(Object.keys(entry).sort()).toEqual([
        'agent',
        'costUsd',
        'durationMs',
        'model',
        'outcome',
        'taskType',
        'tokensCacheRead',
        'tokensIn',
        'tokensOut',
        'verificationTier',
      ]);
    }
  });

  it('encrypts custom endpoint keys at rest, isolates tenants, and streams local OpenAI-compatible models through PiEngine', async () => {
    const receivedAuthHeaders: Array<string | undefined> = [];
    const receivedPayloads: Array<{ model?: string; messages?: Array<{ role: string; content: unknown }> }> = [];

    // Spin up a real local mock OpenAI-compatible SSE server
    const mockOpenAiServer = http.createServer(async (req, res) => {
      receivedAuthHeaders.push(req.headers.authorization);
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(chunk as Buffer);
      }
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      if (bodyStr) {
        receivedPayloads.push(JSON.parse(bodyStr) as typeof receivedPayloads[number]);
      }

      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
      });
      const sseEvents = [
        {
          id: 'chatcmpl-local-1',
          object: 'chat.completion.chunk',
          created: 1700000000,
          model: 'qwen3-coder',
          choices: [{ index: 0, delta: { role: 'assistant', content: 'Local ' }, finish_reason: null }],
        },
        {
          id: 'chatcmpl-local-1',
          object: 'chat.completion.chunk',
          created: 1700000000,
          model: 'qwen3-coder',
          choices: [{ index: 0, delta: { content: 'Qwen3 OK' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 },
        },
      ];
      for (const evt of sseEvents) {
        res.write(`data: ${JSON.stringify(evt)}\n\n`);
      }
      res.write('data: [DONE]\n\n');
      res.end();
    });

    await new Promise<void>((resolve) => {
      mockOpenAiServer.listen(0, '127.0.0.1', () => resolve());
    });
    cleanups.push(
      () => new Promise<void>((resolve) => mockOpenAiServer.close(() => resolve())),
    );
    const port = (mockOpenAiServer.address() as AddressInfo).port;
    const localBaseUrl = `http://127.0.0.1:${port}/v1`;

    const { hub } = await createTestHub();
    const { adminCookie, adminUserId, userBCookie, userBId } =
      await bootstrapAndInviteSecondUser(hub);

    // User A creates a local endpoint WITHOUT an API key
    const epARes = await hub.app.inject({
      method: 'POST',
      url: '/api/endpoints',
      headers: { cookie: adminCookie },
      payload: {
        name: 'Local Ollama',
        providerId: 'local-ollama',
        baseUrl: localBaseUrl,
        models: ['qwen3-coder'],
        isLocal: true,
      },
    });
    expect(epARes.statusCode).toBe(201);
    const { endpoint: epA } = epARes.json() as { endpoint: CustomEndpointRecord };
    expect(epA.hasApiKey).toBe(false);
    expect(epA.last4).toBeNull();
    expect(epA.isLocal).toBe(true);

    // User B creates an endpoint WITH an API key (same providerId `local-ollama` -> isolated!)
    const secretKeyB = 'sk-local-secret-9999';
    const epBRes = await hub.app.inject({
      method: 'POST',
      url: '/api/endpoints',
      headers: { cookie: userBCookie },
      payload: {
        name: 'Bob Ollama',
        providerId: 'local-ollama',
        baseUrl: 'http://127.0.0.1:11434/v1',
        models: ['llama3'],
        apiKey: secretKeyB,
        isLocal: true,
      },
    });
    expect(epBRes.statusCode).toBe(201);
    const epBRawText = epBRes.body;
    expect(epBRawText).not.toContain(secretKeyB);
    const { endpoint: epB } = epBRes.json() as { endpoint: CustomEndpointRecord };
    expect(epB.hasApiKey).toBe(true);
    expect(epB.last4).toBe('9999');

    // Verify encrypted at rest in store
    const storedWithKey = await hub.store.getCustomEndpointWithKey(userBId, 'local-ollama');
    expect(storedWithKey?.encryptedKey).toBeDefined();
    expect(storedWithKey?.encryptedKey).not.toContain(secretKeyB);

    // Tenant isolation: User A cannot see or delete User B's endpoint
    const listARes = await hub.app.inject({
      method: 'GET',
      url: '/api/endpoints',
      headers: { cookie: adminCookie },
    });
    const listA = (listARes.json() as { endpoints: CustomEndpointRecord[] }).endpoints;
    expect(listA.map((e) => e.id)).toEqual([epA.id]);

    const crossDel = await hub.app.inject({
      method: 'DELETE',
      url: `/api/endpoints/${epB.id}`,
      headers: { cookie: adminCookie },
    });
    expect(crossDel.statusCode).toBe(404);

    // Verify PiEngine.resolveModelRef builds OpenAI-completions model with zero cost when local
    const resolved = await hub.piEngine.resolveModelRef(adminUserId, 'local-ollama/qwen3-coder');
    expect(resolved.provider).toBe('local-ollama');
    expect(resolved.modelId).toBe('qwen3-coder');
    expect(resolved.customModel?.api).toBe('openai-completions');
    expect(resolved.customModel?.baseUrl).toBe(localBaseUrl);
    expect(resolved.customModel?.cost).toEqual({
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    });

    // Add a proven lesson and start a real PiEngine turn streaming through our local mock OpenAI server
    const lesson = await hub.knowledgeTree.proposeLesson(adminUserId, {
      scope: 'global',
      slug: 'local-check',
      title: 'Be concise',
      rule: 'Keep local answers under 2 sentences.',
    });
    await hub.knowledgeTree.mutateLesson(adminUserId, lesson.id, {
      action: 'promote',
      force: true,
    });

    const threadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: adminCookie },
      payload: {
        title: 'Local Qwen3 Chat',
        model: 'local-ollama/qwen3-coder',
        mode: 'ask',
        initialMessage: 'Say hello from local endpoint.',
      },
    });
    expect(threadRes.statusCode).toBe(201);
    const { thread } = threadRes.json() as { thread: { id: string } };

    // Wait for turn completion
    const deadline = Date.now() + 8000;
    let events: Array<{ type: string; payload: Record<string, unknown> }> = [];
    for (;;) {
      const getRes = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${thread.id}`,
        headers: { cookie: adminCookie },
      });
      const body = getRes.json() as {
        events: Array<{ type: string; payload: Record<string, unknown> }>;
      };
      events = body.events;
      if (events.some((e) => e.type === 'run_completed' || e.type === 'run_failed')) {
        break;
      }
      if (Date.now() > deadline) {
        throw new Error('Timed out waiting for local OpenAI endpoint run');
      }
      await new Promise((r) => setTimeout(r, 25));
    }

    const assistantMsg = events.find((e) => e.type === 'assistant_message');
    expect(assistantMsg?.payload.text).toBe('Local Qwen3 OK');
    expect(receivedAuthHeaders[0]).toBe('Bearer local-no-key');
    expect(JSON.stringify(receivedPayloads[0])).toContain('Be concise');

    const loggedRuns = await hub.store.listRuns(adminUserId, 10);
    expect(loggedRuns[0]?.model).toBe('local-ollama/qwen3-coder');
    expect(loggedRuns[0]?.lessonsApplied).toContain(lesson.id);
  });

  it('enforces configurable recursive subagent maxDepth, maxTreeSpawns, monotonic grant narrowing, and parentRunId/depth propagation', async () => {
    const { hub } = await createTestHub();
    const { adminUserId } = await bootstrapAndInviteSecondUser(hub);

    expect(narrowChildGrants(['read'], ['read', 'write', 'execute'])).toEqual(['read']);

    const orchestrator = new SubagentOrchestrator({
      maxDepth: 2,
      maxTreeSpawns: 3,
      runsLogger: hub.runsLogger,
    });

    // Depth 0 -> Depth 1 read-only child succeeds
    const child1 = await orchestrator.spawnChild({
      userId: adminUserId,
      threadId: 'thr_sub_1',
      projectId: 'prj_sub_1',
      rootRunId: 'run_root_1',
      parentRunId: 'run_root_1',
      parentDepth: 0,
      parentGrants: ['read', 'write'],
      requestedGrants: ['read'],
    });
    expect(child1.context.depth).toBe(1);
    expect(child1.context.grants).toEqual(['read']);
    expect(child1.runEntry?.parentRunId).toBe('run_root_1');
    expect(child1.runEntry?.depth).toBe(1);

    // Read-only Depth 1 child CANNOT spawn a write Depth 2 grandchild!
    await expect(
      orchestrator.spawnChild({
        userId: adminUserId,
        threadId: 'thr_sub_1',
        rootRunId: 'run_root_1',
        parentRunId: child1.context.runId,
        parentDepth: child1.context.depth,
        parentGrants: child1.context.grants,
        requestedGrants: ['write'],
      }),
    ).rejects.toThrow(SubagentPolicyError);

    // Depth 1 -> Depth 2 read-only grandchild succeeds
    const grandchild = await orchestrator.spawnChild({
      userId: adminUserId,
      threadId: 'thr_sub_1',
      rootRunId: 'run_root_1',
      parentRunId: child1.context.runId,
      parentDepth: child1.context.depth,
      parentGrants: child1.context.grants,
      requestedGrants: ['read'],
    });
    expect(grandchild.context.depth).toBe(2);
    expect(grandchild.runEntry?.parentRunId).toBe(child1.context.runId);

    // Depth 2 -> Depth 3 exceeds maxDepth=2
    await expect(
      orchestrator.spawnChild({
        userId: adminUserId,
        threadId: 'thr_sub_1',
        rootRunId: 'run_root_1',
        parentRunId: grandchild.context.runId,
        parentDepth: grandchild.context.depth,
        parentGrants: grandchild.context.grants,
        requestedGrants: ['read'],
      }),
    ).rejects.toThrow(SubagentLimitError);

    // 3rd spawn in same tree succeeds, 4th exceeds maxTreeSpawns=3
    await orchestrator.spawnChild({
      userId: adminUserId,
      threadId: 'thr_sub_1',
      rootRunId: 'run_root_1',
      parentRunId: 'run_root_1',
      parentDepth: 0,
      parentGrants: ['read'],
      requestedGrants: ['read'],
    });
    await expect(
      orchestrator.spawnChild({
        userId: adminUserId,
        threadId: 'thr_sub_1',
        rootRunId: 'run_root_1',
        parentRunId: 'run_root_1',
        parentDepth: 0,
        parentGrants: ['read'],
        requestedGrants: ['read'],
      }),
    ).rejects.toThrow(SubagentLimitError);

    const persistedRuns = await hub.store.listRuns(adminUserId, 10);
    expect(persistedRuns.some((r) => r.parentRunId === child1.context.runId && r.depth === 2)).toBe(
      true,
    );
  });

  it('runs 1-click adversarial Second Opinion review creating a read-only plan review thread with an alternative model', async () => {
    const { hub } = await createTestHub({ enableMockModel: true });
    const { adminCookie, adminUserId } = await bootstrapAndInviteSecondUser(hub);

    const projRes = await hub.app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { cookie: adminCookie },
      payload: { name: 'Review Project', slug: 'review-proj' },
    });
    const { project } = projRes.json() as { project: { id: string } };

    await hub.knowledgeTree.writeFile(
      adminUserId,
      'project/review-proj/scope.md',
      '## Goal\nAuth hardening\n\n## In scope now\nSession cookies\n\n## Not now\nOAuth',
    );

    const thrRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: adminCookie },
      payload: {
        title: 'Implement auth',
        projectId: project.id,
        model: `${MOCK_PROVIDER_ID}/${MOCK_MODEL_ID}`,
        mode: 'build',
      },
    });
    expect(thrRes.statusCode).toBe(201);
    const { thread } = thrRes.json() as { thread: { id: string } };

    hub.piEngine.setMockResponses([
      fauxAssistantMessage(
        'VERDICT: FAIL\nMissing rate-limit guard on cookie refresh.\n- Add IpRateLimiter on refresh endpoint\n- Verify HttpOnly flag',
      ),
    ]);

    const reviewRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${thread.id}/changes/review`,
      headers: { cookie: adminCookie },
      payload: {},
    });
    expect(reviewRes.statusCode).toBe(200);
    const review = reviewRes.json() as SecondOpinionReviewResult;

    expect(review.reviewThreadId).not.toBe(thread.id);
    expect(review.reviewerEngine).toBe('pi');
    expect(review.reviewerModel).toBe(`${MOCK_PROVIDER_ID}/${MOCK_REVIEW_MODEL_ID}`);
    expect(review.reviewerModel).not.toBe(`${MOCK_PROVIDER_ID}/${MOCK_MODEL_ID}`);
    expect(review.passed).toBe(false);
    expect(review.findings).toEqual([
      'Add IpRateLimiter on refresh endpoint',
      'Verify HttpOnly flag',
    ]);

    // Verify created review thread is read-only 'plan' mode and prefixed with 'Second opinion:'
    const reviewThreadRes = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${review.reviewThreadId}`,
      headers: { cookie: adminCookie },
    });
    expect(reviewThreadRes.statusCode).toBe(200);
    const reviewThreadJson = reviewThreadRes.json() as {
      thread: { title: string; mode: string; permissionMode: string };
      events: Array<{ type: string; payload: { text?: string } }>;
    };
    expect(reviewThreadJson.thread.title).toBe('Second opinion: Implement auth');
    expect(reviewThreadJson.thread.mode).toBe('plan');
    expect(reviewThreadJson.thread.permissionMode).toBe('ask');
    const userPrompt = reviewThreadJson.events.find((e) => e.type === 'user_message');
    expect(userPrompt?.payload.text).toContain('Session cookies');
  });

  it('supports progressive-disclosure SKILL.md API, tenant isolation, path safety, deterministic menu, and on-demand cake_read_skill execution', async () => {
    const { hub, dataDir } = await createTestHub({ enableMockModel: true });
    const { adminCookie, adminUserId, userBCookie } = await bootstrapAndInviteSecondUser(hub);
    const tree = new KnowledgeTree(dataDir);

    const secretBodyPhrase = 'SECRET_SKILL_BODY_PHRASE_XYZ_987';

    // 1. Save skill via POST /api/learning/skills
    const createRes = await hub.app.inject({
      method: 'POST',
      url: '/api/learning/skills',
      headers: { cookie: adminCookie },
      payload: {
        name: 'Deploy Check',
        description: 'Run pre-deploy safety checklist',
        content: `# Deploy Check\n\nAlways verify migrations and ${secretBodyPhrase}.`,
      },
    });
    expect(createRes.statusCode).toBe(201);
    const { skill: createdSkill } = createRes.json() as { skill: SkillRecord };
    expect(createdSkill.name).toBe('Deploy Check');
    expect(createdSkill.description).toBe('Run pre-deploy safety checklist');
    expect(createdSkill.source).toBe('hub');
    expect(createdSkill.relativePath).toBe('skills/deploy-check/SKILL.md');
    expect(createdSkill.tokenCount).toBeGreaterThan(0);
    expect(createdSkill.content).toContain(secretBodyPhrase);

    // 2. List skills via GET /api/learning/skills (summaries only, no full body)
    const listRes = await hub.app.inject({
      method: 'GET',
      url: '/api/learning/skills',
      headers: { cookie: adminCookie },
    });
    expect(listRes.statusCode).toBe(200);
    const { skills } = listRes.json() as { skills: SkillSummary[] };
    expect(skills).toHaveLength(1);
    expect(skills[0]!.name).toBe('Deploy Check');
    expect(skills[0]!.relativePath).toBe('skills/deploy-check/SKILL.md');
    expect(JSON.stringify(skills)).not.toContain(secretBodyPhrase);

    // Also appears in Learning -> Files
    const filesRes = await hub.app.inject({
      method: 'GET',
      url: '/api/learning/files',
      headers: { cookie: adminCookie },
    });
    expect(filesRes.statusCode).toBe(200);
    const { files } = filesRes.json() as { files: KnowledgeFileRecord[] };
    expect(files.some((f) => f.relativePath === 'skills/deploy-check/SKILL.md')).toBe(true);

    // 3. Get skill by folder slug AND by frontmatter name; 404 when missing
    const bySlugRes = await hub.app.inject({
      method: 'GET',
      url: '/api/learning/skills/deploy-check',
      headers: { cookie: adminCookie },
    });
    expect(bySlugRes.statusCode).toBe(200);
    expect((bySlugRes.json() as { skill: SkillRecord }).skill.content).toContain(secretBodyPhrase);

    const byNameRes = await hub.app.inject({
      method: 'GET',
      url: `/api/learning/skills/${encodeURIComponent('Deploy Check')}`,
      headers: { cookie: adminCookie },
    });
    expect(byNameRes.statusCode).toBe(200);
    expect((byNameRes.json() as { skill: SkillRecord }).skill.relativePath).toBe(
      'skills/deploy-check/SKILL.md',
    );

    const missingRes = await hub.app.inject({
      method: 'GET',
      url: '/api/learning/skills/nonexistent-skill',
      headers: { cookie: adminCookie },
    });
    expect(missingRes.statusCode).toBe(404);

    // 4. Strict userId isolation
    const bobListRes = await hub.app.inject({
      method: 'GET',
      url: '/api/learning/skills',
      headers: { cookie: userBCookie },
    });
    expect(bobListRes.statusCode).toBe(200);
    expect((bobListRes.json() as { skills: SkillSummary[] }).skills).toEqual([]);

    const bobGetRes = await hub.app.inject({
      method: 'GET',
      url: '/api/learning/skills/deploy-check',
      headers: { cookie: userBCookie },
    });
    expect(bobGetRes.statusCode).toBe(404);

    // 5. Path traversal rejection (API & KnowledgeTree)
    await expect(tree.getSkill(adminUserId, '../secret')).rejects.toThrow(KnowledgePathError);
    await expect(tree.getSkill(adminUserId, 'a/b')).rejects.toThrow(KnowledgePathError);
    await expect(tree.getSkill(adminUserId, 'a\\b')).rejects.toThrow(KnowledgePathError);
    await expect(tree.getSkill(adminUserId, 'bad\0name')).rejects.toThrow(KnowledgePathError);

    const badPostRes = await hub.app.inject({
      method: 'POST',
      url: '/api/learning/skills',
      headers: { cookie: adminCookie },
      payload: { name: '../escape', description: 'evil', content: 'nope' },
    });
    expect(badPostRes.statusCode).toBe(400);

    const badGetRes = await hub.app.inject({
      method: 'GET',
      url: `/api/learning/skills/${encodeURIComponent('../escape')}`,
      headers: { cookie: adminCookie },
    });
    expect(badGetRes.statusCode).toBe(400);

    // 6. composeSkillMenu includes name + description ONLY (no secret body phrase, deterministic)
    const menu = composeSkillMenu(skills);
    expect(menu).toContain('- Deploy Check: Run pre-deploy safety checklist');
    expect(menu).not.toContain(secretBodyPhrase);
    expect(composeSkillMenu(skills)).toBe(menu);
    expect(composeSkillMenu([])).toBe('');

    // 7. Mock pi-durable turn invoking cake_read_skill in 'ask' mode loads SKILL.md & logs skill:<name>
    hub.piEngine.setMockResponses([
      fauxAssistantMessage(
        [fauxToolCall('cake_read_skill', { name: 'Deploy Check' })],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('Deploy check skill loaded and verified.'),
    ]);

    const threadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: adminCookie },
      payload: {
        title: 'Skill Progressive Disclosure Turn',
        model: `${MOCK_PROVIDER_ID}/${MOCK_MODEL_ID}`,
        mode: 'ask',
        initialMessage: 'Run the deploy check skill.',
      },
    });
    expect(threadRes.statusCode).toBe(201);
    const { thread } = threadRes.json() as { thread: { id: string } };

    const deadline = Date.now() + 8000;
    let events: Array<{ type: string; payload: Record<string, unknown> }> = [];
    for (;;) {
      const getRes = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${thread.id}`,
        headers: { cookie: adminCookie },
      });
      const body = getRes.json() as {
        events: Array<{ type: string; payload: Record<string, unknown> }>;
      };
      events = body.events;
      if (events.some((e) => e.type === 'run_completed' || e.type === 'run_failed')) {
        break;
      }
      if (Date.now() > deadline) {
        throw new Error('Timed out waiting for cake_read_skill mock turn');
      }
      await new Promise((r) => setTimeout(r, 25));
    }

    expect(events.some((e) => e.type === 'run_completed')).toBe(true);
    const toolCallEvt = events.find(
      (e) => e.type === 'tool_call' && e.payload.toolName === 'cake_read_skill',
    );
    expect(toolCallEvt).toBeDefined();

    const toolResultEvt = events.find(
      (e) => e.type === 'tool_result' && e.payload.toolName === 'cake_read_skill',
    );
    expect(toolResultEvt).toBeDefined();
    expect(toolResultEvt?.payload.isError).toBe(false);
    expect(String(toolResultEvt?.payload.output ?? '')).toContain(secretBodyPhrase);

    const loggedRuns = await hub.store.listRuns(adminUserId, 10);
    expect(loggedRuns[0]?.lessonsApplied).toContain('skill:Deploy Check');
  });

  it('provides 3-layer zero-bloat self-knowledge (compact identity, on-demand built-in guides, and Sacred-Zone-safe cake_inspect_self)', async () => {
    // Layer 1: Compact, deterministic, timestamp-free self-identity (< 200 tokens)
    expect(estimateTokens(CAKE_SELF_IDENTITY)).toBeLessThan(200);
    expect(CAKE_SELF_IDENTITY).toContain('cake_inspect_self');
    expect(CAKE_SELF_IDENTITY).toContain('cake_read_skill');

    // Layer 2: Built-in self skills (~250-400 tokens each) & menu progressive disclosure
    expect(BUILTIN_SELF_SKILLS.map((s) => s.name)).toEqual([
      'cake-workers',
      'cake-models',
      'cake-workflow',
      'cake-subscriptions',
      'cake-audit-projects',
      'cake-golden-defaults',
      'cake-qa-verify',
      'cake-standardize',
      'cake-refresh-radar',
    ]);
    for (const guide of BUILTIN_SELF_SKILLS) {
      expect(guide.tokenCount).toBeGreaterThanOrEqual(250);
      expect(guide.tokenCount).toBeLessThanOrEqual(400);
    }

    const builtinSummaries = listBuiltinSelfSkillSummaries();
    const builtinMenu = composeSkillMenu(builtinSummaries);
    expect(builtinMenu).toContain('- cake-workers:');
    expect(builtinMenu).toContain('- cake-models:');
    expect(builtinMenu).toContain('- cake-workflow:');
    expect(builtinMenu).toContain('- cake-subscriptions:');
    expect(builtinMenu).toContain('- cake-audit-projects:');
    expect(builtinMenu).toContain('- cake-golden-defaults:');
    expect(builtinMenu).toContain('- cake-qa-verify:');
    expect(builtinMenu).toContain('- cake-standardize:');
    expect(builtinMenu).toContain('- cake-refresh-radar:');
    // Full guide bodies must NOT leak into the menu
    expect(builtinMenu).not.toContain('deniedCommandPatterns');
    expect(builtinMenu).not.toContain('http://127.0.0.1:11434/v1');
    expect(builtinMenu).not.toContain('Restore files & rewind chat');
    expect(builtinMenu).not.toContain('zdr_only');
    expect(builtinMenu).not.toContain('Day-1 Project Audit & Commitments Triage');
    expect(builtinMenu).not.toContain('Disposable Code, Durable Invariants');
    expect(builtinMenu).not.toContain('Dad Test');
    expect(builtinMenu).not.toContain('Strict Types & Lint (20 pts)');
    expect(builtinMenu).not.toContain('[UNTRUSTED_WEB_DATA ...]');
    expect(getBuiltinSelfSkill('cake-workers')?.content).toContain('deniedCommandPatterns');
    expect(getBuiltinSelfSkill('cake-workflow')?.content).toContain('Restore files & rewind chat');
    expect(getBuiltinSelfSkill('cake-subscriptions')?.content).toContain('OpenCode Go');
    expect(getBuiltinSelfSkill('cake-audit-projects')?.content).toContain(
      'Project Triage & Commitments Board',
    );
    expect(getBuiltinSelfSkill('cake-golden-defaults')?.content).toContain(
      'Disposable Code, Durable Invariants',
    );
    expect(getBuiltinSelfSkill('cake-qa-verify')?.content).toContain('Dad Test');
    expect(getBuiltinSelfSkill('cake-standardize')?.content).toContain(
      'Strict Types & Lint (20 pts)',
    );
    expect(getBuiltinSelfSkill('cake-refresh-radar')?.content).toContain(
      '[UNTRUSTED_WEB_DATA ...]',
    );

    const { hub } = await createTestHub({ enableMockModel: true });
    const { adminCookie, adminUserId, userBCookie, userBId } =
      await bootstrapAndInviteSecondUser(hub);

    // Seed secret API key for Alice and another secret for Bob (tenant isolation + Sacred Zone #2)
    const aliceSecretKey = 'sk-super-secret-never-leak-9999';
    const bobSecretKey = 'sk-bob-secret-never-leak-7777';
    const keyRes = await hub.app.inject({
      method: 'POST',
      url: '/api/keys',
      headers: { cookie: adminCookie },
      payload: { provider: 'openai', label: 'Primary OpenAI', apiKey: aliceSecretKey },
    });
    expect(keyRes.statusCode).toBe(201);

    const bobKeyRes = await hub.app.inject({
      method: 'POST',
      url: '/api/keys',
      headers: { cookie: userBCookie },
      payload: { provider: 'anthropic', label: 'Bob Anthropic', apiKey: bobSecretKey },
    });
    expect(bobKeyRes.statusCode).toBe(201);

    // Seed custom endpoint for Alice
    const epRes = await hub.app.inject({
      method: 'POST',
      url: '/api/endpoints',
      headers: { cookie: adminCookie },
      payload: {
        name: 'Local Ollama',
        providerId: 'local-ollama',
        baseUrl: 'http://127.0.0.1:11434/v1',
        models: ['qwen3-coder'],
        isLocal: true,
      },
    });
    expect(epRes.statusCode).toBe(201);

    // Seed active worker + revoked worker for Alice, plus a worker for Bob
    await hub.store.createWorker(adminUserId, {
      id: 'wrk_alice_pc',
      name: 'Alice Desktop',
      kind: 'pc',
      platform: 'win32',
      rootPath: 'C:\\Projects\\cake-v2',
      publicKeyPem: '-----BEGIN PUBLIC KEY-----\nALICE_PUBLIC_KEY\n-----END PUBLIC KEY-----',
      fingerprint: 'fp_alice_1',
      status: 'offline',
      localPolicy: {
        allowedRoots: ['C:\\Projects\\cake-v2'],
        allowRead: true,
        allowWrite: true,
        allowShell: true,
        allowBrowser: false,
        allowDesktop: false,
        allowNetwork: false,
        allowLocalMcpBridge: false,
        allowedAcpBinaries: ['opencode'],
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

    await hub.store.createWorker(adminUserId, {
      id: 'wrk_alice_revoked',
      name: 'Old Revoked Laptop',
      kind: 'pc',
      platform: 'linux',
      rootPath: '/home/alice/repo',
      publicKeyPem: '-----BEGIN PUBLIC KEY-----\nREVOKED_KEY\n-----END PUBLIC KEY-----',
      fingerprint: 'fp_revoked_1',
      status: 'revoked',
      revokedAt: new Date().toISOString(),
      localPolicy: {
        allowedRoots: ['/home/alice/repo'],
        allowRead: true,
        allowWrite: false,
        allowShell: false,
        allowBrowser: false,
        allowDesktop: false,
        allowNetwork: false,
        allowLocalMcpBridge: false,
        allowedAcpBinaries: [],
      },
      permissions: {
        read: 'allow',
        write: 'off',
        shell: 'off',
        browser: 'off',
        desktop: 'off',
        network: 'off',
        mcp: 'off',
      },
      acpAgents: [],
      mcpServers: [],
    });

    await hub.store.createWorker(userBId, {
      id: 'wrk_bob_pc',
      name: 'Bob Laptop',
      kind: 'pc',
      platform: 'darwin',
      rootPath: '/Users/bob/code',
      publicKeyPem: '-----BEGIN PUBLIC KEY-----\nBOB_KEY\n-----END PUBLIC KEY-----',
      fingerprint: 'fp_bob_1',
      status: 'offline',
      localPolicy: {
        allowedRoots: ['/Users/bob/code'],
        allowRead: true,
        allowWrite: false,
        allowShell: false,
        allowBrowser: false,
        allowDesktop: false,
        allowNetwork: false,
        allowLocalMcpBridge: false,
        allowedAcpBinaries: [],
      },
      permissions: {
        read: 'allow',
        write: 'off',
        shell: 'off',
        browser: 'off',
        desktop: 'off',
        network: 'off',
        mcp: 'off',
      },
      acpAgents: [],
      mcpServers: [],
    });

    // Seed project, knowledge file, and proven lesson for Alice
    const projRes = await hub.app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { cookie: adminCookie },
      payload: { name: 'Cake Self Project', slug: 'cake-self' },
    });
    expect(projRes.statusCode).toBe(201);

    await hub.knowledgeTree.writeFile(
      adminUserId,
      'me/preferences.md',
      'Prefer concise strict TypeScript answers.',
    );
    const lsn = await hub.knowledgeTree.proposeLesson(adminUserId, {
      scope: 'global',
      slug: 'verify-build',
      title: 'Verify build',
      rule: 'Run typecheck and tests before finishing.',
    });
    await hub.knowledgeTree.mutateLesson(adminUserId, lsn.id, { action: 'promote', force: true });

    // Layer 3: Mock pi-durable turn invoking cake_read_skill('cake-workers') and cake_inspect_self
    hub.piEngine.setMockResponses([
      fauxAssistantMessage(
        [
          fauxToolCall('cake_read_skill', { name: 'cake-workers' }),
          fauxToolCall('cake_inspect_self', { section: 'models' }),
          fauxToolCall('cake_inspect_self', { section: 'workers' }),
          fauxToolCall('cake_inspect_self', { section: 'learning' }),
          fauxToolCall('cake_inspect_self', { section: 'overview' }),
        ],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('Self-knowledge and live Hub state inspected cleanly.'),
    ]);

    const threadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: adminCookie },
      payload: {
        title: 'Inspect Cake Self Knowledge',
        model: `${MOCK_PROVIDER_ID}/${MOCK_MODEL_ID}`,
        mode: 'ask',
        initialMessage: 'How are my workers, models, and learning configured?',
      },
    });
    expect(threadRes.statusCode).toBe(201);
    const { thread } = threadRes.json() as { thread: { id: string } };

    const deadline = Date.now() + 8000;
    let events: Array<{ type: string; payload: Record<string, unknown> }> = [];
    for (;;) {
      const getRes = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${thread.id}`,
        headers: { cookie: adminCookie },
      });
      const body = getRes.json() as {
        events: Array<{ type: string; payload: Record<string, unknown> }>;
      };
      events = body.events;
      if (events.some((e) => e.type === 'run_completed' || e.type === 'run_failed')) {
        break;
      }
      if (Date.now() > deadline) {
        throw new Error('Timed out waiting for self-knowledge mock turn');
      }
      await new Promise((r) => setTimeout(r, 25));
    }

    expect(events.some((e) => e.type === 'run_completed')).toBe(true);

    // Sacred Zone #2: plaintext secret keys or internal encrypted fields must NEVER appear in any thread event
    const serializedEvents = JSON.stringify(events);
    expect(serializedEvents).not.toContain(aliceSecretKey);
    expect(serializedEvents).not.toContain(bobSecretKey);
    expect(serializedEvents).not.toContain('encryptedKey');
    expect(serializedEvents).not.toContain('passwordHash');
    expect(serializedEvents).not.toContain('tokenHash');
    expect(serializedEvents).not.toContain('privateKeyPem');
    expect(serializedEvents).not.toContain('ALICE_PUBLIC_KEY');
    expect(serializedEvents).not.toContain('Bob Laptop');
    expect(serializedEvents).not.toContain('Old Revoked Laptop');

    const toolResults = events.filter((e) => e.type === 'tool_result');
    const skillResult = toolResults.find((e) => e.payload.toolName === 'cake_read_skill');
    expect(skillResult?.payload.isError).toBe(false);
    expect(String(skillResult?.payload.output ?? '')).toContain('~/.cake-worker/policy.json');
    expect(String(skillResult?.payload.output ?? '')).toContain('cake-agent --acp');

    const inspectResults = toolResults
      .filter((e) => e.payload.toolName === 'cake_inspect_self')
      .map((e) => {
        expect(e.payload.isError).toBe(false);
        return JSON.parse(String(e.payload.output)) as Record<string, unknown>;
      });

    const modelsResult = inspectResults.find((r) => r.section === 'models') as {
      apiKeys: Array<{ provider: string; label: string; last4: string }>;
      customEndpoints: Array<{
        name: string;
        providerId: string;
        baseUrl: string;
        models: string[];
        isLocal: boolean;
        hasApiKey: boolean;
      }>;
      taskRoutes: Array<{ taskType: string; agentEngine: string; model: string }>;
    };
    expect(modelsResult).toBeDefined();
    expect(modelsResult.apiKeys).toEqual([
      { provider: 'openai', label: 'Primary OpenAI', last4: '9999' },
    ]);
    expect(modelsResult.customEndpoints).toEqual([
      {
        name: 'Local Ollama',
        providerId: 'local-ollama',
        baseUrl: 'http://127.0.0.1:11434/v1',
        models: ['qwen3-coder'],
        isLocal: true,
        hasApiKey: false,
      },
    ]);
    expect(modelsResult.taskRoutes.length).toBeGreaterThanOrEqual(7);

    const workersResult = inspectResults.find((r) => r.section === 'workers') as {
      workers: Array<{ id: string; name: string; status: string }>;
    };
    expect(workersResult).toBeDefined();
    expect(workersResult.workers).toHaveLength(1);
    expect(workersResult.workers[0]?.id).toBe('wrk_alice_pc');
    expect(workersResult.workers[0]?.name).toBe('Alice Desktop');

    const learningResult = inspectResults.find((r) => r.section === 'learning') as {
      projects: Array<{ name: string; slug: string; status: string }>;
      skills: Array<{ name: string }>;
      lessonsCount: number;
      activeLessonTokens: number;
      lessonTokenBudget: number;
      files: string[];
    };
    expect(learningResult).toBeDefined();
    expect(learningResult.projects).toEqual([
      { name: 'Cake Self Project', slug: 'cake-self', status: 'active' },
    ]);
    expect(learningResult.skills.map((s) => s.name)).toEqual(
      expect.arrayContaining(['cake-workers', 'cake-models', 'cake-workflow']),
    );
    expect(learningResult.lessonsCount).toBe(1);
    expect(learningResult.activeLessonTokens).toBeGreaterThan(0);
    expect(learningResult.lessonTokenBudget).toBe(500);
    expect(learningResult.files).toContain('me/preferences.md');

    const overviewResult = inspectResults.find((r) => r.section === 'overview') as {
      thread: { id: string; mode: string; title: string };
      pausedAll: boolean;
      onlineWorkers: number;
      totalWorkers: number;
      activeProjects: number;
      totalThreads: number;
    };
    expect(overviewResult).toBeDefined();
    expect(overviewResult.thread.id).toBe(thread.id);
    expect(overviewResult.thread.mode).toBe('ask');
    expect(overviewResult.pausedAll).toBe(false);
    expect(overviewResult.onlineWorkers).toBe(0);
    expect(overviewResult.totalWorkers).toBe(1);
    expect(overviewResult.activeProjects).toBe(1);
    expect(overviewResult.totalThreads).toBe(1);
  });

  it('serves curated market subscriptions (OpenCode Go first), syncs 5 feeds with partial error isolation, exposes cake_inspect_self(market), and blocks guests', async () => {
    let failSweBench = false;
    let observedAaHeader: string | null = null;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

      if (url.includes('models.dev/api.json')) {
        return new Response(
          JSON.stringify({
            anthropic: {
              id: 'anthropic',
              models: {
                'claude-sonnet-4-5': {
                  id: 'claude-sonnet-4-5',
                  name: 'Claude Sonnet 4.5',
                  cost: { input: 3, output: 15, cache_read: 0.3 },
                  limit: { context: 200000, output: 64000 },
                  tool_call: true,
                  reasoning: true,
                  modalities: { input: ['text', 'image'] },
                },
              },
            },
            deepseek: {
              id: 'deepseek',
              models: {
                'deepseek-v4.1-flash': {
                  id: 'deepseek-v4.1-flash',
                  name: 'DeepSeek V4.1 Flash',
                  cost: { input: 0.12, output: 0.45 },
                  limit: { context: 128000, output: 16384 },
                  tool_call: true,
                },
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url.includes('openrouter.ai/api/v1/models')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'anthropic/claude-sonnet-4.5',
                name: 'Anthropic: Claude Sonnet 4.5',
                context_length: 200000,
                pricing: { prompt: '0.000003', completion: '0.000015' },
                supported_parameters: ['tools', 'reasoning'],
                architecture: { input_modalities: ['text', 'image'] },
              },
              {
                id: 'qwen/qwen3-coder:free',
                name: 'Qwen3 Coder (free)',
                context_length: 128000,
                pricing: { prompt: '0', completion: '0' },
                supported_parameters: ['tools'],
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url.includes('polyglot_leaderboard.yml')) {
        const yaml = [
          '- dirname: claude-sonnet-4-5',
          '  model: "claude-sonnet-4-5"',
          '  pass_rate_2: 81.2',
          '  total_cost: 24.50',
          '- model: deepseek-v4.1-flash',
          '  pass_rate_2: 74.6',
          '  total_cost: 1.85',
        ].join('\n');
        return new Response(yaml, { status: 200 });
      }

      if (url.includes('leaderboards.json')) {
        if (failSweBench) {
          return new Response('Upstream error', { status: 503, statusText: 'Service Unavailable' });
        }
        return new Response(
          JSON.stringify({
            leaderboards: [
              {
                name: 'Verified',
                results: [
                  { name: 'claude-sonnet-4-5', resolved: 73.4 },
                  { name: 'deepseek-v4.1-flash', resolved: 66.8 },
                ],
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url.includes('ugi-leaderboard-data.csv')) {
        const csv = [
          'Author/Model_Name,UGI,W/10',
          'cognitivecomputations/Dolphin-Mistral-24B,59.4,9.6',
          'deepseek/deepseek-v4.1-flash,46.1,6.2',
        ].join('\n');
        return new Response(csv, { status: 200 });
      }

      if (url.includes('artificialanalysis.ai')) {
        const hdrs = new Headers(init?.headers);
        observedAaHeader = hdrs.get('x-api-key');
        return new Response(
          JSON.stringify({
            data: [
              {
                slug: 'deepseek-v4-1-flash',
                name: 'DeepSeek V4.1 Flash',
                model_creator: { name: 'DeepSeek' },
                median_output_tokens_per_second: 195.4,
                median_time_to_first_token_seconds: 0.42,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      return new Response('Not Found', { status: 404 });
    };

    const { hub, dataDir } = await createTestHub({
      enableMockModel: true,
      marketFetchFn: mockFetch,
    });
    const { adminCookie, adminUserId } = await bootstrapAndInviteSecondUser(hub);

    // Unauthenticated request rejected
    const unauthRes = await hub.app.inject({ method: 'GET', url: '/api/learning/market' });
    expect(unauthRes.statusCode).toBe(401);

    // Seed 30-day API spend ($62 total across 6 non-subscription runs) + no ZDR endpoint
    const nowIso = new Date().toISOString();
    for (let i = 0; i < 6; i += 1) {
      await hub.runsLogger.recordRun({
        runId: `run_api_spend_${i}`,
        userId: adminUserId,
        threadId: 'thr_spend_1',
        parentRunId: null,
        depth: 0,
        timestamp: nowIso,
        projectId: null,
        taskType: i === 0 ? 'security-audit' : 'small-edit',
        model: 'anthropic/claude-sonnet-4-5',
        agent: 'pi',
        environment: 'hub',
        mode: 'build',
        durationMs: 1200,
        tokensIn: 5000,
        tokensCacheRead: 0,
        tokensOut: 1200,
        costUsd: i === 0 ? 12 : 10,
        outcome: 'pass',
        verificationTier: 'deterministic',
        verifiedBy: null,
        lessonsApplied: [],
      });
    }

    // 1. GET /api/learning/market returns OpenCode Go first + personalized recommendations
    const initialRes = await hub.app.inject({
      method: 'GET',
      url: '/api/learning/market',
      headers: { cookie: adminCookie },
    });
    expect(initialRes.statusCode).toBe(200);
    const initial = initialRes.json() as MarketSnapshot;

    expect(initial.subscriptions.length).toBe(24);
    expect(initial.subscriptions[0]?.id).toBe('opencode-go');
    expect(initial.subscriptions[0]?.planName).toBe('OpenCode Go');
    expect(initial.subscriptions[0]?.monthlyCostUsd).toBe(10);

    const recIds = initial.recommendations.map((r) => r.planId);
    expect(recIds[0]).toBe('opencode-go');
    expect(initial.recommendations[0]?.estimatedMonthlySavingsUsd).toBe(52); // round(62 - 10)
    expect(recIds).toContain('nanogpt-pro');
    expect(recIds).toContain('copilot-pro-plus');

    // Filtered GET checks
    const uncensoredRes = await hub.app.inject({
      method: 'GET',
      url: '/api/learning/market?category=uncensored-zdr&uncensoredOnly=true',
      headers: { cookie: adminCookie },
    });
    expect(uncensoredRes.statusCode).toBe(200);
    const uncensoredSnap = uncensoredRes.json() as MarketSnapshot;
    expect(uncensoredSnap.subscriptions.every((s) => s.uncensoredFriendly && s.category === 'uncensored-zdr')).toBe(true);
    expect(uncensoredSnap.subscriptions.map((s) => s.id)).toEqual(
      expect.arrayContaining(['chutes-plus', 'nanogpt-pro', 'venice-pro-plus', 'featherless-payg', 'deepinfra-zdr']),
    );

    // 2. POST /api/learning/market/refresh parses 5 feeds, persists market-cache.json, and uses optional AA key safely
    const aaSecret = 'aa-secret-key-xyz-9876';
    const saveAaRes = await hub.app.inject({
      method: 'POST',
      url: '/api/keys',
      headers: { cookie: adminCookie },
      payload: { provider: 'artificial-analysis', label: 'AA Key', apiKey: aaSecret },
    });
    expect(saveAaRes.statusCode).toBe(201);

    const refreshRes = await hub.app.inject({
      method: 'POST',
      url: '/api/learning/market/refresh',
      headers: { cookie: adminCookie },
    });
    expect(refreshRes.statusCode).toBe(200);
    expect(observedAaHeader).toBe(aaSecret);
    expect(refreshRes.body).not.toContain(aaSecret);

    const refreshed = refreshRes.json() as MarketSnapshot;
    expect(refreshed.totalModelsIndexed).toBeGreaterThanOrEqual(4);
    expect(refreshed.feeds.every((f) => f.status === 'fresh')).toBe(true);

    const sonnet = refreshed.topModels.find((m) => m.id === 'anthropic/claude-sonnet-4-5');
    expect(sonnet).toBeDefined();
    expect(sonnet?.inputUsdPer1M).toBe(3);
    expect(sonnet?.outputUsdPer1M).toBe(15);
    expect(sonnet?.aiderPassRate).toBe(81.2);
    expect(sonnet?.sweBenchVerified).toBe(73.4);
    expect(sonnet?.toolCalling).toBe(true);
    expect(sonnet?.vision).toBe(true);
    expect(sonnet?.sources).toEqual(
      expect.arrayContaining(['models.dev', 'openrouter', 'aider-polyglot', 'swe-bench']),
    );

    const deepseek = refreshed.topModels.find((m) => m.id === 'deepseek/deepseek-v4-1-flash');
    expect(deepseek).toBeDefined();
    expect(deepseek?.tokensPerSec).toBe(195.4);
    expect(deepseek?.ttftSec).toBe(0.42);
    expect(deepseek?.ugiScore).toBe(46.1);

    // Check UGI uncensored filter (willingness10 >= 7)
    const ugiRes = await hub.app.inject({
      method: 'GET',
      url: '/api/learning/market?uncensoredOnly=true',
      headers: { cookie: adminCookie },
    });
    const ugiSnap = ugiRes.json() as MarketSnapshot;
    expect(ugiSnap.topModels.some((m) => m.name.includes('Dolphin-Mistral-24B'))).toBe(true);
    expect(ugiSnap.topModels.every((m) => m.willingness10 !== null && m.willingness10 >= 7)).toBe(true);

    // Verify market-cache.json was persisted atomically on disk
    const cacheRaw = await fs.readFile(path.join(dataDir, 'market-cache.json'), 'utf8');
    expect(cacheRaw).toContain('claude-sonnet-4-5');

    // 3. Partial feed failure isolation: swe-bench fails with 503 while other feeds stay fresh and prior swe-bench scores are preserved
    failSweBench = true;
    const partialRes = await hub.app.inject({
      method: 'POST',
      url: '/api/learning/market/refresh',
      headers: { cookie: adminCookie },
    });
    expect(partialRes.statusCode).toBe(200);
    const partial = partialRes.json() as MarketSnapshot;
    const sweFeed = partial.feeds.find((f) => f.sourceId === 'swe-bench');
    const modelsDevFeed = partial.feeds.find((f) => f.sourceId === 'models.dev');
    expect(sweFeed?.status).toBe('error');
    expect(sweFeed?.error).toContain('503');
    expect(modelsDevFeed?.status).toBe('fresh');
    const preservedSonnet = partial.topModels.find((m) => m.id === 'anthropic/claude-sonnet-4-5');
    expect(preservedSonnet?.sweBenchVerified).toBe(73.4);

    // 4. cake_read_skill('cake-subscriptions') & cake_inspect_self('market') in a mock Pi turn
    hub.piEngine.setMockResponses([
      fauxAssistantMessage(
        [
          fauxToolCall('cake_read_skill', { name: 'cake-subscriptions' }),
          fauxToolCall('cake_inspect_self', { section: 'market' }),
        ],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('Market intelligence and subscription guide inspected.'),
    ]);

    const threadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie: adminCookie },
      payload: {
        title: 'Inspect Market Intelligence',
        model: `${MOCK_PROVIDER_ID}/${MOCK_MODEL_ID}`,
        mode: 'ask',
        initialMessage: 'What coding subscriptions should I use?',
      },
    });
    expect(threadRes.statusCode).toBe(201);
    const { thread } = threadRes.json() as { thread: { id: string } };

    const deadline = Date.now() + 8000;
    let events: Array<{ type: string; payload: Record<string, unknown> }> = [];
    for (;;) {
      const getRes = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${thread.id}`,
        headers: { cookie: adminCookie },
      });
      const body = getRes.json() as {
        events: Array<{ type: string; payload: Record<string, unknown> }>;
      };
      events = body.events;
      if (events.some((e) => e.type === 'run_completed' || e.type === 'run_failed')) {
        break;
      }
      if (Date.now() > deadline) {
        throw new Error('Timed out waiting for market inspect_self mock turn');
      }
      await new Promise((r) => setTimeout(r, 25));
    }

    expect(events.some((e) => e.type === 'run_completed')).toBe(true);
    expect(JSON.stringify(events)).not.toContain(aaSecret);

    const toolResults = events.filter((e) => e.type === 'tool_result');
    const subSkillRes = toolResults.find((e) => e.payload.toolName === 'cake_read_skill');
    expect(subSkillRes?.payload.isError).toBe(false);
    expect(String(subSkillRes?.payload.output ?? '')).toContain('OpenCode Go');
    expect(String(subSkillRes?.payload.output ?? '')).toContain('Featherless Developer PAYG ONLY');

    const marketInspectRes = toolResults.find((e) => e.payload.toolName === 'cake_inspect_self');
    expect(marketInspectRes?.payload.isError).toBe(false);
    const marketPayload = JSON.parse(String(marketInspectRes?.payload.output ?? '{}')) as {
      section: string;
      recommendations: Array<{ planId: string }>;
      subscriptions: Array<{ id: string }>;
      totalModelsIndexed: number;
    };
    expect(marketPayload.section).toBe('market');
    expect(marketPayload.subscriptions[0]?.id).toBe('opencode-go');
    expect(marketPayload.recommendations.map((r) => r.planId)).toContain('opencode-go');
    expect(marketPayload.totalModelsIndexed).toBeGreaterThanOrEqual(4);

    // 5. Shared-link guest collaborator is blocked from cake_inspect_self('market')
    const shareRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${thread.id}/share`,
      headers: { cookie: adminCookie },
      payload: {
        targetType: 'thread',
        mode: 'collaborate',
        scope: { artifacts: true, toolCalls: true, subagents: false },
      },
    });
    expect(shareRes.statusCode).toBe(201);
    const { share } = shareRes.json() as { share: { token: string } };

    hub.piEngine.setMockResponses([
      fauxAssistantMessage(
        [fauxToolCall('cake_inspect_self', { section: 'market' })],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('Cannot inspect owner market state as guest.'),
    ]);

    const guestTurnRes = await hub.app.inject({
      method: 'POST',
      url: `/api/public/s/${share.token}/messages`,
      payload: {
        displayName: 'Guest Eve',
        text: 'Inspect owner market state',
      },
    });
    expect(guestTurnRes.statusCode).toBe(201);
    const { runId: guestRunId } = guestTurnRes.json() as { runId: string };

    const guestDeadline = Date.now() + 8000;
    let guestEvents: Array<{ type: string; payload: Record<string, unknown> }> = [];
    for (;;) {
      const getRes = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${thread.id}`,
        headers: { cookie: adminCookie },
      });
      const body = getRes.json() as {
        events: Array<{ type: string; payload: Record<string, unknown> }>;
      };
      guestEvents = body.events;
      if (guestEvents.some((e) => e.type === 'run_completed' && e.payload.runId === guestRunId)) {
        break;
      }
      if (Date.now() > guestDeadline) {
        throw new Error('Timed out waiting for guest market inspect_self block');
      }
      await new Promise((r) => setTimeout(r, 25));
    }

    const guestRunEvents = guestEvents.filter((e) => e.payload.runId === guestRunId);
    const guestInspectResult = guestRunEvents.find(
      (e) => e.type === 'tool_result' && e.payload.toolName === 'cake_inspect_self',
    );
    expect(guestInspectResult).toBeUndefined();
    expect(JSON.stringify(guestRunEvents)).not.toContain('opencode-go');
    expect(JSON.stringify(guestRunEvents)).not.toContain('recommendations');
  });
});
