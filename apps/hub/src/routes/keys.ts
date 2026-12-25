import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { encryptSecret } from '../security/crypto.js';
import { requireAuth, type HubServices } from './context.js';

const AddKeySchema = z.object({
  provider: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1).max(128).optional(),
  apiKey: z.string().trim().min(4).max(1024),
});

function maskLast4(secret: string): string {
  if (secret.length <= 4) {
    return secret;
  }
  return secret.slice(-4);
}

export function registerKeysRoutes(app: FastifyInstance, services: HubServices): void {
  app.get('/api/keys', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const keys = await services.store.listApiKeys(auth.user.id);
    return { keys };
  });

  app.post('/api/keys', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const parsed = AddKeySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid API key payload' });
    }

    const encryptedKey = encryptSecret(
      services.config.masterKey,
      auth.user.id,
      parsed.data.apiKey,
    );
    const key = await services.store.createApiKey(auth.user.id, {
      provider: parsed.data.provider.toLowerCase(),
      label: parsed.data.label ?? parsed.data.provider,
      encryptedKey,
      last4: maskLast4(parsed.data.apiKey),
    });
    return reply.status(201).send({ key });
  });

  app.delete('/api/keys/:id', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const deleted = await services.store.deleteApiKey(auth.user.id, id);
    if (!deleted) {
      return reply.status(404).send({ error: 'API key not found.' });
    }
    return { ok: true };
  });
}
