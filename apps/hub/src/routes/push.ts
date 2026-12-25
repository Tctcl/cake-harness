import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth, type HubServices } from './context.js';

const SubscribeSchema = z.object({
  endpoint: z.string().trim().url().max(2048),
  keys: z.object({
    p256dh: z.string().trim().min(1).max(1024),
    auth: z.string().trim().min(1).max(1024),
  }),
});

const UnsubscribeSchema = z.object({
  endpoint: z.string().trim().url().max(2048),
});

export function registerPushRoutes(app: FastifyInstance, services: HubServices): void {
  app.get('/api/push/vapid-public-key', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    return {
      publicKey: services.webPush.publicKey,
      enabled: Boolean(services.webPush.publicKey),
    };
  });

  app.get('/api/push/subscriptions', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const stored = await services.store.listPushSubscriptions(auth.user.id);
    return {
      subscriptions: stored.map(({ id, endpoint, createdAt }) => ({
        id,
        endpoint,
        createdAt,
      })),
    };
  });

  app.post('/api/push/subscribe', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const parsed = SubscribeSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid push subscription payload' });
    }

    const subscription = await services.store.savePushSubscription(
      auth.user.id,
      parsed.data,
    );
    return reply.status(201).send({ subscription });
  });

  app.delete('/api/push/subscribe', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const queryEndpoint = (request.query as { endpoint?: string } | undefined)?.endpoint;
    const raw = request.body ?? (queryEndpoint ? { endpoint: queryEndpoint } : undefined);
    const parsed = UnsubscribeSchema.safeParse(raw);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid unsubscribe payload' });
    }

    const deleted = await services.store.deletePushSubscription(
      auth.user.id,
      parsed.data.endpoint,
    );
    return { ok: true, deleted };
  });
}
