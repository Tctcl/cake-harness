import type { LessonStatus, RunOutcome, SubscriptionCategory } from '@cake/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { StoreConflictError, StoreNotFoundError } from '../db/store.js';
import { KnowledgePathError, LESSON_CONTEXT_TOKEN_LIMIT } from '../knowledge/tree.js';
import {
  buildAnonymizedExport,
  computeProjectCostRollup,
  computeSubscriptions,
  computeTaskRoutes,
  type CostRollupWindow,
} from '../learning/analytics.js';
import { decryptSecret } from '../security/crypto.js';
import { requireAuth, type HubServices } from './context.js';

const ProposeLessonSchema = z.object({
  scope: z.string().trim().min(1).max(160),
  slug: z.string().trim().min(1).max(120).optional(),
  title: z.string().trim().min(1).max(200),
  rule: z.string().trim().min(1).max(4000),
  createdFromRun: z.string().trim().min(1).max(128).nullable().optional(),
});

const TrialSchema = z.union([
  z.object({
    baselinePassed: z.boolean(),
    withLessonPassed: z.boolean(),
    baselineDurationMs: z.number().nonnegative().optional(),
    withLessonDurationMs: z.number().nonnegative().optional(),
    baselineCostUsd: z.number().nonnegative().optional(),
    withLessonCostUsd: z.number().nonnegative().optional(),
  }),
  z.object({
    arm: z.enum(['baseline', 'with_lesson']),
    passed: z.boolean(),
    durationMs: z.number().nonnegative().optional(),
    costUsd: z.number().nonnegative().optional(),
  }),
]);

const LessonActionSchema = z.object({
  action: z.enum(['test', 'stop', 'revert', 'retry', 'promote', 'promote_scope']),
  targetScope: z.string().trim().min(1).max(160).optional(),
  force: z.boolean().optional(),
  trial: TrialSchema.optional(),
});

const WriteKnowledgeFileSchema = z.object({
  relativePath: z.string().trim().min(1).max(500),
  content: z.string().max(200_000),
});

const SaveSkillSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional().default(''),
  content: z.string().max(200_000),
});

const UpsertTaskRouteSchema = z.object({
  agentEngine: z.string().trim().min(1).max(64),
  model: z.string().trim().min(1).max(128),
});

const SubscriptionItemSchema = z.object({
  engineKey: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1).max(120),
  monthlyCostUsd: z.number().nonnegative().max(100_000),
});

const UpdateSubscriptionsSchema = z.union([
  z.object({
    subscriptions: z.array(SubscriptionItemSchema).max(50),
  }),
  SubscriptionItemSchema,
]);

const VerifyRunSchema = z
  .object({
    outcome: z.enum(['pass', 'fail', 'paused', 'cancelled']).optional(),
    passed: z.boolean().optional(),
  })
  .optional();

const MarketCategorySchema = z.enum([
  'open-subagents',
  'frontier-acp',
  'uncensored-zdr',
  'lightspeed',
  'aggregator',
]);

const CostWindowSchema = z.enum(['month', '30d', 'all']);

function handleLearningError(reply: FastifyReply, err: unknown) {
  if (err instanceof StoreNotFoundError) {
    return reply.status(404).send({ error: err.message });
  }
  if (err instanceof StoreConflictError) {
    return reply.status(err.statusCode).send({ error: err.message });
  }
  if (err instanceof KnowledgePathError) {
    return reply.status(err.statusCode).send({ error: err.message });
  }
  throw err;
}

export function registerLearningRoutes(app: FastifyInstance, services: HubServices): void {
  app.get('/api/learning/lessons', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const q = request.query as { scope?: string; status?: string };
    const status =
      q.status === 'proposed' ||
      q.status === 'testing' ||
      q.status === 'proven' ||
      q.status === 'reverted'
        ? (q.status as LessonStatus)
        : undefined;
    try {
      const allLessons = await services.knowledgeTree.listLessons(auth.user.id);
      const activeTokens = allLessons
        .filter((l) => l.status === 'testing' || l.status === 'proven')
        .reduce((sum, l) => sum + l.tokenCost, 0);
      const lessons = allLessons.filter((l) => {
        if (q.scope && l.scope !== q.scope) {
          return false;
        }
        if (status && l.status !== status) {
          return false;
        }
        return true;
      });
      return { lessons, activeTokens, tokenBudget: LESSON_CONTEXT_TOKEN_LIMIT };
    } catch (err) {
      return handleLearningError(reply, err);
    }
  });

  app.post('/api/learning/lessons', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const parsed = ProposeLessonSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid lesson payload' });
    }
    try {
      const lesson = await services.knowledgeTree.proposeLesson(auth.user.id, parsed.data);
      return reply.status(201).send({ lesson });
    } catch (err) {
      return handleLearningError(reply, err);
    }
  });

  app.post('/api/learning/lessons/:id/action', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const parsed = LessonActionSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid lesson action payload' });
    }
    try {
      const lesson = await services.knowledgeTree.mutateLesson(auth.user.id, id, parsed.data);
      return { lesson };
    } catch (err) {
      return handleLearningError(reply, err);
    }
  });

  app.get('/api/learning/files', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    try {
      const files = await services.knowledgeTree.listFiles(auth.user.id);
      return { files };
    } catch (err) {
      return handleLearningError(reply, err);
    }
  });

  app.put('/api/learning/files', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const parsed = WriteKnowledgeFileSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid knowledge file payload' });
    }
    try {
      const file = await services.knowledgeTree.writeFile(
        auth.user.id,
        parsed.data.relativePath,
        parsed.data.content,
      );
      return { file };
    } catch (err) {
      return handleLearningError(reply, err);
    }
  });

  app.delete('/api/learning/files', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const q = request.query as { path?: string; relativePath?: string };
    const targetPath = (q.path ?? q.relativePath ?? '').trim();
    if (!targetPath) {
      return reply.status(400).send({ error: 'Query parameter "path" is required.' });
    }
    try {
      const deleted = await services.knowledgeTree.deleteFile(auth.user.id, targetPath);
      if (!deleted) {
        return reply.status(404).send({ error: 'Knowledge file not found.' });
      }
      return { ok: true, deleted: true };
    } catch (err) {
      return handleLearningError(reply, err);
    }
  });

  app.get('/api/learning/skills', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    try {
      const skills = await services.knowledgeTree.listSkills(auth.user.id);
      return { skills };
    } catch (err) {
      return handleLearningError(reply, err);
    }
  });

  app.get('/api/learning/skills/:name', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { name } = request.params as { name: string };
    try {
      const skill = await services.knowledgeTree.getSkill(auth.user.id, name);
      if (!skill) {
        return reply.status(404).send({ error: 'Skill not found.' });
      }
      return { skill };
    } catch (err) {
      return handleLearningError(reply, err);
    }
  });

  app.post('/api/learning/skills', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const parsed = SaveSkillSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid skill payload' });
    }
    try {
      const skill = await services.knowledgeTree.saveSkill(auth.user.id, parsed.data);
      return reply.status(201).send({ skill });
    } catch (err) {
      return handleLearningError(reply, err);
    }
  });

  app.delete('/api/learning/skills/:slug', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { slug } = request.params as { slug: string };
    try {
      const deleted = await services.knowledgeTree.deleteSkill(auth.user.id, slug);
      if (!deleted) {
        return reply.status(404).send({ error: 'Skill not found.' });
      }
      return { ok: true, deleted: true };
    } catch (err) {
      return handleLearningError(reply, err);
    }
  });

  const buildRoutingSnapshot = async (
    userId: string,
    window: CostRollupWindow = 'month',
  ) => {
    const [runs, overrides, storedSubs, projects, threads] = await Promise.all([
      services.store.listRuns(userId, 2000),
      services.store.listTaskRoutes(userId),
      services.store.listSubscriptions(userId),
      services.store.listProjects(userId),
      services.store.listThreads(userId),
    ]);
    const now = new Date();
    const routes = computeTaskRoutes(runs, overrides, storedSubs);
    const subscriptions = computeSubscriptions(storedSubs, runs, now);
    const projectCosts = computeProjectCostRollup(
      projects,
      threads,
      runs,
      storedSubs,
      now,
      window,
    );
    return { routes, subscriptions, projectCosts };
  };

  const resolveWindowQuery = (
    rawWindow: string | undefined,
    reply: FastifyReply,
  ): CostRollupWindow | undefined => {
    if (!rawWindow || rawWindow.trim() === '') {
      return 'month';
    }
    const parsed = CostWindowSchema.safeParse(rawWindow.trim());
    if (!parsed.success) {
      void reply
        .status(400)
        .send({ error: 'Invalid window parameter. Expected month, 30d, or all.' });
      return undefined;
    }
    return parsed.data;
  };

  app.get('/api/learning/routing', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const q = request.query as { window?: string };
    const window = resolveWindowQuery(q.window, reply);
    if (!window) {
      return;
    }
    return buildRoutingSnapshot(auth.user.id, window);
  });

  app.get('/api/learning/analytics', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const q = request.query as { window?: string };
    const window = resolveWindowQuery(q.window, reply);
    if (!window) {
      return;
    }
    const snapshot = await buildRoutingSnapshot(auth.user.id, window);
    return { window, ...snapshot };
  });

  app.put('/api/learning/routing/:taskType', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { taskType } = request.params as { taskType: string };
    const cleanTaskType = taskType.trim();
    if (!cleanTaskType || cleanTaskType.length > 64) {
      return reply.status(400).send({ error: 'Invalid taskType.' });
    }
    const parsed = UpsertTaskRouteSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid task route payload' });
    }
    await services.store.upsertTaskRoute(auth.user.id, {
      taskType: cleanTaskType,
      agentEngine: parsed.data.agentEngine,
      model: parsed.data.model,
    });
    const snapshot = await buildRoutingSnapshot(auth.user.id);
    const route = snapshot.routes.find((r) => r.taskType === cleanTaskType);
    return { route, ...snapshot };
  });

  app.post('/api/learning/routing/apply-measured', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const before = await buildRoutingSnapshot(auth.user.id);
    let appliedCount = 0;
    for (const rule of before.routes) {
      if (rule.recommendedEngine && rule.recommendedModel) {
        if (
          rule.agentEngine !== rule.recommendedEngine ||
          rule.model !== rule.recommendedModel
        ) {
          await services.store.upsertTaskRoute(auth.user.id, {
            taskType: rule.taskType,
            agentEngine: rule.recommendedEngine,
            model: rule.recommendedModel,
          });
          appliedCount += 1;
        }
      }
    }
    const after = await buildRoutingSnapshot(auth.user.id);
    return { appliedCount, updatedCount: appliedCount, ...after };
  });

  app.put('/api/learning/subscriptions', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const parsed = UpdateSubscriptionsSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid subscriptions payload' });
    }
    if ('subscriptions' in parsed.data) {
      await services.store.replaceSubscriptions(auth.user.id, parsed.data.subscriptions);
    } else {
      await services.store.upsertSubscription(auth.user.id, parsed.data);
    }
    const snapshot = await buildRoutingSnapshot(auth.user.id);
    return { subscriptions: snapshot.subscriptions, projectCosts: snapshot.projectCosts };
  });

  app.delete('/api/learning/subscriptions/:id', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const cleanId = id.trim();
    if (!cleanId) {
      return reply.status(400).send({ error: 'Subscription id is required.' });
    }
    const existing = await services.store.listSubscriptions(auth.user.id);
    const target = existing.find((s) => s.id === cleanId || s.engineKey === cleanId);
    if (!target) {
      return reply.status(404).send({ error: 'Subscription not found.' });
    }
    const remaining = existing
      .filter((s) => s.id !== target.id)
      .map((s) => ({
        engineKey: s.engineKey,
        label: s.label,
        monthlyCostUsd: s.monthlyCostUsd,
      }));
    await services.store.replaceSubscriptions(auth.user.id, remaining);
    return { ok: true };
  });

  app.post('/api/runs/:runId/verify', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { runId } = request.params as { runId: string };
    const parsed = VerifyRunSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid verify payload' });
    }

    let outcome: RunOutcome | undefined = parsed.data?.outcome;
    if (outcome === undefined && parsed.data?.passed !== undefined) {
      outcome = parsed.data.passed ? 'pass' : 'fail';
    }

    const run = await services.store.updateRunVerification(auth.user.id, runId, {
      ...(outcome !== undefined ? { outcome } : {}),
      verificationTier: 'human',
      verifiedBy: auth.user.username,
    });
    if (!run) {
      return reply.status(404).send({ error: 'Run not found.' });
    }
    return { run };
  });

  app.get('/api/learning/export', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const runs = await services.store.listRuns(auth.user.id, 5000);
    return buildAnonymizedExport(runs);
  });

  const buildMarketSnapshot = async (
    userId: string,
    queryParams?: {
      readonly category?: SubscriptionCategory | undefined;
      readonly query?: string | undefined;
      readonly uncensoredOnly?: boolean | undefined;
      readonly limit?: number | undefined;
    },
  ) => {
    const [runs, activeSubscriptions, customEndpoints] = await Promise.all([
      services.store.listRuns(userId, 2000),
      services.store.listSubscriptions(userId),
      services.store.listCustomEndpoints(userId),
    ]);
    return services.marketSync.getSnapshot({
      runs,
      activeSubscriptions,
      customEndpoints,
      requireZdrAdvisory: services.config.instanceProfile === 'business',
      ...(queryParams?.category ? { category: queryParams.category } : {}),
      ...(queryParams?.query ? { query: queryParams.query } : {}),
      ...(queryParams?.uncensoredOnly !== undefined
        ? { uncensoredOnly: queryParams.uncensoredOnly }
        : {}),
      ...(queryParams?.limit !== undefined ? { limit: queryParams.limit } : {}),
    });
  };

  app.get('/api/learning/market', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const q = request.query as {
      category?: string;
      q?: string;
      uncensoredOnly?: string;
      limit?: string;
    };

    let category: SubscriptionCategory | undefined;
    if (q.category && q.category.trim().length > 0) {
      const parsedCat = MarketCategorySchema.safeParse(q.category.trim());
      if (!parsedCat.success) {
        return reply.status(400).send({ error: 'Invalid market category.' });
      }
      category = parsedCat.data;
    }

    let limit: number | undefined;
    if (q.limit && q.limit.trim().length > 0) {
      const parsedLimit = Number(q.limit);
      if (!Number.isFinite(parsedLimit) || parsedLimit < 1) {
        return reply.status(400).send({ error: 'Invalid limit parameter.' });
      }
      limit = Math.min(Math.floor(parsedLimit), 200);
    }

    const uncensoredOnly = q.uncensoredOnly === 'true' || q.uncensoredOnly === '1';
    return buildMarketSnapshot(auth.user.id, {
      category,
      query: q.q,
      uncensoredOnly,
      limit,
    });
  });

  app.post('/api/learning/market/refresh', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    let artificialAnalysisApiKey: string | undefined;
    const aaRow = await services.store.getEncryptedApiKey(auth.user.id, 'artificial-analysis');
    if (aaRow) {
      artificialAnalysisApiKey = decryptSecret(
        services.config.masterKey,
        auth.user.id,
        aaRow.encryptedKey,
      );
    }
    await services.marketSync.refresh(
      artificialAnalysisApiKey ? { artificialAnalysisApiKey } : undefined,
    );
    return buildMarketSnapshot(auth.user.id);
  });
}
