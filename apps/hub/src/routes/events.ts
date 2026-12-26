import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireAuth, type HubServices } from './context.js';

export function registerEventsRoutes(app: FastifyInstance, services: HubServices): void {
  const handleStream = async (request: FastifyRequest, reply: FastifyReply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const query = request.query as { threadId?: string; afterSeq?: string };
    const threadId = query.threadId && query.threadId.trim() !== '' ? query.threadId.trim() : null;
    if (threadId !== null) {
      const thread = await services.store.getThread(auth.user.id, threadId);
      if (!thread) {
        return reply.status(404).send({ error: 'Thread not found.' });
      }
    }

    const parsedSeq = query.afterSeq ? Number.parseInt(query.afterSeq, 10) : 0;
    const afterSeq = Number.isFinite(parsedSeq) && parsedSeq > 0 ? parsedSeq : 0;

    reply.hijack();
    await services.eventHub.subscribe(auth.user.id, threadId, afterSeq, reply.raw);
  };

  app.get('/api/events/stream', handleStream);
  app.get('/api/events', handleStream);
}
