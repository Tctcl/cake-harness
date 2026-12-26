import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { StoreConflictError } from '../db/store.js';
import { encryptSecret } from '../security/crypto.js';
import { requireAuth, type HubServices } from './context.js';

const CreateEndpointSchema = z.object({
  name: z.string().trim().min(1).max(120),
  providerId: z
    .string()
    .trim()
    .toLowerCase()
    .refine(
      (val) => val === '' || /^[a-z0-9][a-z0-9._-]{0,63}$/.test(val),
      'Invalid providerId format',
    )
    .optional(),
  baseUrl: z
    .string()
    .trim()
    .url('Invalid baseUrl')
    .refine((val) => val.startsWith('http://') || val.startsWith('https://'), {
      message: 'baseUrl must use http:// or https://',
    }),
  models: z.array(z.string().trim().min(1).max(200)).max(100).optional(),
  apiKey: z.string().trim().min(1).max(2048).optional(),
  isLocal: z.boolean().optional(),
});

function slugifyProviderId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '');
  return slug || 'custom-endpoint';
}

function maskLast4(secret: string): string {
  if (secret.length <= 4) {
    return secret;
  }
  return secret.slice(-4);
}

function inferIsLocal(baseUrl: string): boolean {
  try {
    const parsed = new URL(baseUrl);
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '[::1]' ||
      host === '0.0.0.0' ||
      host === 'host.docker.internal' ||
      host.endsWith('.local')
    );
  } catch {
    return false;
  }
}

export function registerEndpointsRoutes(app: FastifyInstance, services: HubServices): void {
  app.get('/api/endpoints', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const endpoints = await services.store.listCustomEndpoints(auth.user.id);
    return { endpoints };
  });

  app.post('/api/endpoints', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const parsed = CreateEndpointSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid endpoint payload' });
    }

    const rawKey = parsed.data.apiKey;
    const encryptedKey = rawKey
      ? encryptSecret(services.config.masterKey, auth.user.id, rawKey)
      : undefined;
    const last4 = rawKey ? maskLast4(rawKey) : undefined;
    const isLocal = parsed.data.isLocal ?? inferIsLocal(parsed.data.baseUrl);
    const providerId =
      parsed.data.providerId && parsed.data.providerId.length > 0
        ? parsed.data.providerId
        : slugifyProviderId(parsed.data.name);
    const dedupedModels = [...new Set(parsed.data.models ?? [])];
    const models = dedupedModels.length > 0 ? dedupedModels : ['default'];

    try {
      const endpoint = await services.store.createCustomEndpoint(auth.user.id, {
        name: parsed.data.name,
        providerId,
        baseUrl: parsed.data.baseUrl,
        models,
        ...(encryptedKey !== undefined ? { encryptedKey } : {}),
        ...(last4 !== undefined ? { last4 } : {}),
        isLocal,
      });
      return reply.status(201).send({ endpoint });
    } catch (err) {
      if (err instanceof StoreConflictError) {
        return reply.status(err.statusCode).send({ error: err.message });
      }
      throw err;
    }
  });

  app.delete('/api/endpoints/:id', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const deleted = await services.store.deleteCustomEndpoint(auth.user.id, id);
    if (!deleted) {
      return reply.status(404).send({ error: 'Endpoint not found.' });
    }
    return { ok: true };
  });
}
