import crypto from 'node:crypto';
import type { InstanceInfo } from '@cake/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { StoreConflictError } from '../db/store.js';
import { generateToken, hashPassword, sha256Hex, verifyPassword } from '../security/crypto.js';
import {
  clearSessionCookie,
  getOptionalAuth,
  requireAdmin,
  requireAuth,
  SESSION_TTL_SECONDS,
  setSessionCookie,
  type HubServices,
} from './context.js';

const CredentialsSchema = z.object({
  username: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(/^[a-zA-Z0-9_.-]+$/, 'Username may only contain letters, numbers, _, ., -'),
  password: z.string().min(8).max(256),
});

const BootstrapSchema = CredentialsSchema.extend({
  bootstrapToken: z.string().trim().max(512).optional(),
});

function timingSafeTokenEquals(provided: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const b = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

const LoginSchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(256),
});

const CreateInviteSchema = z
  .object({
    canUseHubDocker: z.boolean().optional(),
    expiresInHours: z.number().int().min(1).max(24 * 90).optional(),
    expiresInDays: z.number().int().min(1).max(90).optional(),
  })
  .optional();

const JoinSchema = z.object({
  token: z.string().trim().min(1).max(256),
  username: CredentialsSchema.shape.username,
  password: CredentialsSchema.shape.password,
});

export function registerAuthRoutes(app: FastifyInstance, services: HubServices): void {
  app.get('/api/auth/status', async (request) => {
    const [userCount, auth] = await Promise.all([
      services.store.countUsers(),
      getOptionalAuth(request, services),
    ]);
    const instance: InstanceInfo = {
      name: services.config.instanceName,
      profile: services.config.instanceProfile,
      requireZdrAdvisory: services.config.instanceProfile === 'business',
      defaultDashMcpName: services.config.defaultDashMcpName,
      defaultDashMcpUrl: services.config.defaultDashMcpUrl,
    };
    return {
      needsBootstrap: userCount === 0,
      bootstrapTokenRequired: userCount === 0 && services.config.bootstrapToken !== null,
      authenticated: auth !== undefined,
      user: auth?.user ?? null,
      instance,
    };
  });

  app.post('/api/auth/bootstrap', async (request, reply) => {
    const rate = services.loginRateLimiter.check(request.ip);
    if (!rate.allowed) {
      reply.header('Retry-After', String(rate.retryAfterSeconds));
      return reply.status(429).send({ error: 'Too many setup attempts. Try again shortly.' });
    }

    const parsed = BootstrapSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid input' });
    }

    if (services.config.bootstrapToken !== null) {
      const provided = parsed.data.bootstrapToken ?? '';
      if (!provided || !timingSafeTokenEquals(provided, services.config.bootstrapToken)) {
        return reply.status(403).send({
          error: 'A valid setup token (CAKE_BOOTSTRAP_TOKEN) is required to create the initial admin account.',
        });
      }
    }

    const passwordHash = await hashPassword(parsed.data.password);
    try {
      const user = await services.store.bootstrapAdmin({
        username: parsed.data.username,
        passwordHash,
      });

      const rawToken = generateToken(32);
      const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
      await services.store.createSession({
        userId: user.id,
        tokenHash: sha256Hex(rawToken),
        expiresAt,
      });
      setSessionCookie(request, reply, services.config, rawToken);
      return reply.status(201).send({ user });
    } catch (err) {
      if (err instanceof StoreConflictError) {
        return reply.status(err.statusCode).send({ error: err.message });
      }
      throw err;
    }
  });

  app.post('/api/auth/login', async (request, reply) => {
    const rate = services.loginRateLimiter.check(request.ip);
    if (!rate.allowed) {
      reply.header('Retry-After', String(rate.retryAfterSeconds));
      return reply.status(429).send({ error: 'Too many login attempts. Try again shortly.' });
    }

    const parsed = LoginSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Invalid credentials payload.' });
    }

    const userRow = await services.store.getUserByUsername(parsed.data.username);
    if (!userRow) {
      return reply.status(401).send({ error: 'Invalid username or password.' });
    }

    const ok = await verifyPassword(parsed.data.password, userRow.passwordHash);
    if (!ok) {
      return reply.status(401).send({ error: 'Invalid username or password.' });
    }

    const rawToken = generateToken(32);
    const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
    await services.store.createSession({
      userId: userRow.id,
      tokenHash: sha256Hex(rawToken),
      expiresAt,
    });

    setSessionCookie(request, reply, services.config, rawToken);
    return {
      user: {
        id: userRow.id,
        username: userRow.username,
        isAdmin: userRow.isAdmin,
        canUseHubDocker: userRow.canUseHubDocker,
        createdAt: userRow.createdAt,
      },
    };
  });

  app.post('/api/auth/logout', async (request, reply) => {
    const auth = await getOptionalAuth(request, services);
    if (auth) {
      await services.store.deleteSession(auth.sessionId);
    }
    clearSessionCookie(request, reply, services.config);
    return { ok: true };
  });

  app.get('/api/auth/me', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    return { user: auth.user };
  });

  app.get('/api/invites', async (request, reply) => {
    const auth = await requireAdmin(request, reply, services);
    if (!auth) {
      return;
    }
    const invites = await services.store.listInvites();
    return { invites };
  });

  app.post('/api/invites', async (request, reply) => {
    const auth = await requireAdmin(request, reply, services);
    if (!auth) {
      return;
    }
    const parsed = CreateInviteSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Invalid invite options.' });
    }
    const hours =
      parsed.data?.expiresInHours ??
      (parsed.data?.expiresInDays !== undefined ? parsed.data.expiresInDays * 24 : 72);
    const invite = await services.store.createInvite({
      token: generateToken(32),
      createdBy: auth.user.id,
      canUseHubDocker: parsed.data?.canUseHubDocker ?? false,
      expiresAt: new Date(Date.now() + hours * 3600 * 1000).toISOString(),
    });
    return reply.status(201).send({ invite });
  });

  app.delete('/api/invites/:token', async (request, reply) => {
    const auth = await requireAdmin(request, reply, services);
    if (!auth) {
      return;
    }
    const { token } = request.params as { token: string };
    const deleted = await services.store.deleteInvite(token);
    if (!deleted) {
      return reply.status(404).send({ error: 'Invite not found.' });
    }
    return { ok: true };
  });

  app.post('/api/auth/join', async (request, reply) => {
    const rate = services.loginRateLimiter.check(request.ip);
    if (!rate.allowed) {
      reply.header('Retry-After', String(rate.retryAfterSeconds));
      return reply.status(429).send({ error: 'Too many join attempts. Try again shortly.' });
    }

    const parsed = JoinSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid input' });
    }

    const passwordHash = await hashPassword(parsed.data.password);
    try {
      const user = await services.store.redeemInviteAndCreateUser({
        token: parsed.data.token,
        username: parsed.data.username,
        passwordHash,
      });

      const rawToken = generateToken(32);
      const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
      await services.store.createSession({
        userId: user.id,
        tokenHash: sha256Hex(rawToken),
        expiresAt,
      });
      setSessionCookie(request, reply, services.config, rawToken);
      return reply.status(201).send({ user });
    } catch (err) {
      if (err instanceof StoreConflictError) {
        return reply.status(err.statusCode).send({ error: err.message });
      }
      throw err;
    }
  });
}
