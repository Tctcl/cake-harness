import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth, type HubServices } from './context.js';

const PauseAllSchema = z
  .object({
    paused: z.boolean().optional(),
  })
  .optional();

export function registerRunsRoutes(app: FastifyInstance, services: HubServices): void {
  app.get('/api/runs/active', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    return {
      runs: services.eventHub.listActiveRuns(auth.user.id),
      pausedAll: services.eventHub.isPausedAll(auth.user.id),
    };
  });

  const handlePauseAll = async (userId: string, body: unknown) => {
    const parsed = PauseAllSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return { status: 400 as const, body: { error: 'Invalid pause-all payload' } };
    }
    const paused = parsed.data?.paused ?? true;
    if (paused) {
      const [piAborted, acpAborted] = await Promise.all([
        services.piEngine.pauseAllForUser(userId),
        services.acpBridge.pauseAllForUser(userId),
      ]);
      const workerAcks = await services.workerGateway.pauseAllForUser(userId, true);
      return {
        status: 200 as const,
        body: {
          pausedAll: true,
          abortedRunIds: [...piAborted, ...acpAborted],
          workerAcks,
        },
      };
    }
    services.eventHub.setPausedAll(userId, false);
    await services.workerGateway.pauseAllForUser(userId, false);
    return { status: 200 as const, body: { pausedAll: false, abortedRunIds: [] } };
  };

  app.post('/api/pause-all', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const res = await handlePauseAll(auth.user.id, request.body);
    return reply.status(res.status).send(res.body);
  });

  app.post('/api/runs/pause-all', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const res = await handlePauseAll(auth.user.id, request.body);
    return reply.status(res.status).send(res.body);
  });

  const handleSummaryToday = async (userId: string) => {
    return services.runsLogger.getTodaySummary(
      userId,
      services.workerGateway.countOnlineWorkers(userId),
      services.eventHub.isPausedAll(userId),
    );
  };

  app.get('/api/summary/today', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    return handleSummaryToday(auth.user.id);
  });

  app.get('/api/runs/today', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    return handleSummaryToday(auth.user.id);
  });

  app.get('/api/runs', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const queryObj = request.query as { limit?: string };
    const parsedLimit = queryObj.limit ? Number.parseInt(queryObj.limit, 10) : 50;
    const limit = Number.isInteger(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 500) : 50;
    const runs = await services.runsLogger.listRuns(auth.user.id, limit);
    return { runs };
  });
}
