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
    monthlyBudgetUsd: z.number().min(0).max(100_000).nullable().optional(),
    note: z.string().trim().max(240).nullable().optional(),
    expiresInHours: z.number().int().min(1).max(24 * 90).optional(),
    expiresInDays: z.number().int().min(1).max(90).optional(),
  })
  .optional();

const JoinSchema = z.object({
  token: z.string().trim().min(1).max(256),
  username: CredentialsSchema.shape.username,
  password: CredentialsSchema.shape.password,
});

const ChangePasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(256),
    newPassword: CredentialsSchema.shape.password.optional(),
    password: CredentialsSchema.shape.password.optional(),
  })
  .refine((d) => Boolean(d.newPassword ?? d.password), {
    message: 'New password must be at least 8 characters.',
  });

const ResetPasswordSchema = z.object({
  token: z.string().trim().min(1).max(256),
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
    if (auth) {
      const sharedKeys = await services.store.listHubSharedKeys();
      return {
        needsBootstrap: userCount === 0,
        bootstrapTokenRequired: userCount === 0 && services.config.bootstrapToken !== null,
        authenticated: true,
        user: auth.user,
        assist: auth.assist ?? null,
        hasHubSharedKey: sharedKeys.some((k) => k.enabled),
        instance,
      };
    }
    return {
      needsBootstrap: userCount === 0,
      bootstrapTokenRequired: userCount === 0 && services.config.bootstrapToken !== null,
      authenticated: false,
      user: null,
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
    if (userRow.disabled) {
      return reply.status(403).send({ error: 'This account has been disabled by an administrator.' });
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
        disabled: Boolean(userRow.disabled),
        monthlyBudgetUsd: userRow.monthlyBudgetUsd ?? null,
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
    return { user: auth.user, assist: auth.assist ?? null };
  });

  app.post('/api/auth/password', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    if (auth.assist?.active) {
      return reply.status(403).send({
        error: 'Cannot change password while Admin Assist is active. Use a reset link instead.',
      });
    }
    const parsed = ChangePasswordSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid password payload.' });
    }
    const nextPassword = parsed.data.newPassword ?? parsed.data.password ?? '';
    const userRow = await services.store.getUserRowById(auth.user.id);
    if (!userRow) {
      return reply.status(404).send({ error: 'User not found.' });
    }
    const ok = await verifyPassword(parsed.data.currentPassword, userRow.passwordHash);
    if (!ok) {
      return reply.status(401).send({ error: 'Current password is incorrect.' });
    }
    const newHash = await hashPassword(nextPassword);
    await services.store.updateUserPassword(auth.user.id, newHash);
    return { ok: true };
  });

  app.post('/api/auth/reset-password', async (request, reply) => {
    const rate = services.loginRateLimiter.check(request.ip);
    if (!rate.allowed) {
      reply.header('Retry-After', String(rate.retryAfterSeconds));
      return reply.status(429).send({ error: 'Too many password reset attempts. Try again shortly.' });
    }

    const parsed = ResetPasswordSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid reset payload.' });
    }

    const newHash = await hashPassword(parsed.data.password);
    try {
      const user = await services.store.redeemPasswordReset(parsed.data.token, newHash);
      const rawToken = generateToken(32);
      const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
      await services.store.createSession({
        userId: user.id,
        tokenHash: sha256Hex(rawToken),
        expiresAt,
      });
      setSessionCookie(request, reply, services.config, rawToken);
      return { ok: true, user };
    } catch (err) {
      if (err instanceof StoreConflictError) {
        return reply.status(err.statusCode).send({ error: err.message });
      }
      throw err;
    }
  });

  app.post('/api/auth/sessions/revoke-all', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const targetId = (auth.realAdminUser ?? auth.user).id;
    const revokedCount = await services.store.deleteSessionsForUser(targetId);
    clearSessionCookie(request, reply, services.config);
    return { ok: true, revokedCount };
  });

  app.get('/api/auth/audit', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const audit = await services.store.listAdminAudit(100, auth.user.id);
    return { audit };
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
      createdBy: auth.adminUser.id,
      canUseHubDocker: parsed.data?.canUseHubDocker ?? false,
      monthlyBudgetUsd: parsed.data?.monthlyBudgetUsd,
      note: parsed.data?.note,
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
