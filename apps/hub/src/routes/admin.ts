import type { AdminAssistState, AdminUserOverview } from '@cake/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { encryptSecret, generateToken } from '../security/crypto.js';
import { requireAdmin, type HubServices } from './context.js';

const UpdateAdminUserSchema = z.object({
  isAdmin: z.boolean().optional(),
  canUseHubDocker: z.boolean().optional(),
  disabled: z.boolean().optional(),
  monthlyBudgetUsd: z.number().min(0).max(100_000).nullable().optional(),
});

const StartAssistSchema = z.object({
  userId: z.string().trim().min(1),
});

const UpsertSharedKeySchema = z.object({
  provider: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1).max(128).optional(),
  apiKey: z.string().trim().min(4).max(1024),
  defaultMonthlyCapUsd: z.number().min(0).max(100_000).nullable().optional(),
  enabled: z.boolean().optional(),
});

const PauseAllHubSchema = z
  .object({
    paused: z.boolean().optional(),
  })
  .optional();

function maskLast4(secret: string): string {
  if (secret.length <= 4) {
    return secret;
  }
  return secret.slice(-4);
}

function maxTimestamp(candidates: Array<string | null | undefined>): string | null {
  let latest: string | null = null;
  for (const ts of candidates) {
    if (!ts) {
      continue;
    }
    if (latest === null || ts > latest) {
      latest = ts;
    }
  }
  return latest;
}

export function registerAdminRoutes(app: FastifyInstance, services: HubServices): void {
  app.get('/api/admin/users', async (request, reply) => {
    const auth = await requireAdmin(request, reply, services);
    if (!auth) {
      return;
    }

    const users = await services.store.listAllUsers();
    const overviews: AdminUserOverview[] = await Promise.all(
      users.map(async (u) => {
        const [keys, workers, monthSpendUsd, recentRuns, threads] = await Promise.all([
          services.store.listApiKeys(u.id),
          services.workerGateway.listWorkers(u.id, false),
          services.store.getUserMonthSpendUsd(u.id),
          services.store.listRuns(u.id, 1),
          services.store.listThreads(u.id),
        ]);

        const onlineWorkerCount = workers.filter((w) => w.status === 'online').length;
        const ownLatestThread = threads.find((t) => t.userId === u.id)?.updatedAt;
        const lastWorkerSeen = maxTimestamp(workers.map((w) => w.lastSeenAt));
        const lastActiveAt = maxTimestamp([
          recentRuns[0]?.timestamp,
          lastWorkerSeen,
          ownLatestThread,
        ]);

        return {
          id: u.id,
          username: u.username,
          isAdmin: u.isAdmin,
          canUseHubDocker: u.canUseHubDocker,
          disabled: Boolean(u.disabled),
          monthlyBudgetUsd: u.monthlyBudgetUsd ?? null,
          createdAt: u.createdAt,
          lastActiveAt,
          keyCount: keys.length,
          workerCount: workers.length,
          onlineWorkerCount,
          monthSpendUsd,
        };
      }),
    );

    return { users: overviews };
  });

  app.patch('/api/admin/users/:id', async (request, reply) => {
    const auth = await requireAdmin(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const parsed = UpdateAdminUserSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid user update payload.' });
    }

    const target = await services.store.getUserById(id);
    if (!target) {
      return reply.status(404).send({ error: 'User not found.' });
    }

    const isSelf = id === auth.adminUser.id;
    const isSelfDisable = isSelf && parsed.data.disabled === true;
    const isSelfDemote = isSelf && parsed.data.isAdmin === false;
    if (isSelfDisable || isSelfDemote) {
      const allUsers = await services.store.listAllUsers();
      const otherActiveAdmins = allUsers.filter(
        (u) => u.id !== id && u.isAdmin && !u.disabled,
      );
      if (otherActiveAdmins.length === 0) {
        return reply.status(400).send({
          error: 'Cannot disable or demote the only active admin account.',
        });
      }
    }

    const updated = await services.store.updateUserAdmin(id, parsed.data);
    if (!updated) {
      return reply.status(404).send({ error: 'User not found.' });
    }

    if (parsed.data.disabled === true) {
      await services.store.deleteSessionsForUser(id);
    }

    const changedParts: string[] = [];
    if (parsed.data.isAdmin !== undefined) changedParts.push(`isAdmin=${parsed.data.isAdmin}`);
    if (parsed.data.canUseHubDocker !== undefined) {
      changedParts.push(`canUseHubDocker=${parsed.data.canUseHubDocker}`);
    }
    if (parsed.data.disabled !== undefined) changedParts.push(`disabled=${parsed.data.disabled}`);
    if (parsed.data.monthlyBudgetUsd !== undefined) {
      changedParts.push(`monthlyBudgetUsd=${parsed.data.monthlyBudgetUsd ?? 'unlimited'}`);
    }

    await services.store.recordAdminAudit({
      actorUserId: auth.adminUser.id,
      actorUsername: auth.adminUser.username,
      targetUserId: updated.id,
      targetUsername: updated.username,
      action: 'admin_user_updated',
      detail: changedParts.length > 0 ? changedParts.join(', ') : 'No fields changed',
    });

    return { user: updated };
  });

  app.delete('/api/admin/users/:id', async (request, reply) => {
    const auth = await requireAdmin(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    if (id === auth.adminUser.id) {
      return reply.status(400).send({ error: 'Cannot delete your own admin account.' });
    }

    const target = await services.store.getUserById(id);
    if (!target) {
      return reply.status(404).send({ error: 'User not found.' });
    }

    const workers = await services.workerGateway.listWorkers(id, false);
    for (const worker of workers) {
      await services.workerGateway.revokeWorker(id, worker.id).catch(() => undefined);
    }

    await services.store.deleteUserAndCleanup(id);

    await services.store.recordAdminAudit({
      actorUserId: auth.adminUser.id,
      actorUsername: auth.adminUser.username,
      targetUserId: target.id,
      targetUsername: target.username,
      action: 'admin_user_deleted',
      detail: `Offboarded user ${target.username} (${workers.length} worker(s) revoked)`,
    });

    return { ok: true, deleted: true };
  });

  app.post('/api/admin/users/:id/reset-link', async (request, reply) => {
    const auth = await requireAdmin(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const target = await services.store.getUserById(id);
    if (!target) {
      return reply.status(404).send({ error: 'User not found.' });
    }

    const token = generateToken(32);
    const expiresAt = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
    await services.store.createPasswordReset({
      token,
      userId: target.id,
      createdBy: auth.adminUser.id,
      expiresAt,
    });

    await services.store.recordAdminAudit({
      actorUserId: auth.adminUser.id,
      actorUsername: auth.adminUser.username,
      targetUserId: target.id,
      targetUsername: target.username,
      action: 'admin_reset_link_created',
      detail: `Created 24h one-time password reset link for ${target.username}`,
    });

    return { token, expiresAt };
  });

  app.post('/api/admin/users/:id/revoke-sessions', async (request, reply) => {
    const auth = await requireAdmin(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const target = await services.store.getUserById(id);
    if (!target) {
      return reply.status(404).send({ error: 'User not found.' });
    }

    const revokedCount = await services.store.deleteSessionsForUser(target.id);
    await services.store.recordAdminAudit({
      actorUserId: auth.adminUser.id,
      actorUsername: auth.adminUser.username,
      targetUserId: target.id,
      targetUsername: target.username,
      action: 'admin_sessions_revoked',
      detail: `Revoked ${revokedCount} active session(s) for ${target.username}`,
    });

    return { ok: true, revokedCount };
  });

  app.post('/api/admin/assist/start', async (request, reply) => {
    const auth = await requireAdmin(request, reply, services);
    if (!auth) {
      return;
    }
    const parsed = StartAssistSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid Admin Assist payload.' });
    }
    if (parsed.data.userId === auth.adminUser.id) {
      return reply
        .status(400)
        .send({ error: 'Cannot start Admin Assist for your own account.' });
    }

    const target = await services.store.getUserById(parsed.data.userId);
    if (!target) {
      return reply.status(404).send({ error: 'Target user not found.' });
    }

    const startedAt = new Date().toISOString();
    await services.store.setSessionAssist(auth.sessionId, target.id, startedAt);

    await services.store.recordAdminAudit({
      actorUserId: auth.adminUser.id,
      actorUsername: auth.adminUser.username,
      targetUserId: target.id,
      targetUsername: target.username,
      action: 'admin_assist_started',
      detail: `Started Admin Assist view as ${target.username}`,
    });

    const assist: AdminAssistState = {
      active: true,
      realAdminUserId: auth.adminUser.id,
      realAdminUsername: auth.adminUser.username,
      targetUserId: target.id,
      targetUsername: target.username,
      startedAt,
    };
    return { assist };
  });

  app.post('/api/admin/assist/stop', async (request, reply) => {
    const auth = await requireAdmin(request, reply, services);
    if (!auth) {
      return;
    }

    const previousAssist = auth.assist;
    await services.store.setSessionAssist(auth.sessionId, null, null);

    if (previousAssist?.active) {
      await services.store.recordAdminAudit({
        actorUserId: auth.adminUser.id,
        actorUsername: auth.adminUser.username,
        targetUserId: previousAssist.targetUserId,
        targetUsername: previousAssist.targetUsername,
        action: 'admin_assist_ended',
        detail: `Ended Admin Assist view as ${previousAssist.targetUsername}`,
      });
    }

    return { ok: true };
  });

  app.get('/api/admin/audit', async (request, reply) => {
    const auth = await requireAdmin(request, reply, services);
    if (!auth) {
      return;
    }
    const queryObj = request.query as { limit?: string; targetUserId?: string };
    const parsedLimit = queryObj.limit ? Number.parseInt(queryObj.limit, 10) : 100;
    const limit =
      Number.isInteger(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 500) : 100;
    const targetUserId =
      queryObj.targetUserId && queryObj.targetUserId.trim() !== ''
        ? queryObj.targetUserId.trim()
        : undefined;

    const audit = await services.store.listAdminAudit(limit, targetUserId);
    return { audit };
  });

  app.get('/api/admin/shared-keys', async (request, reply) => {
    const auth = await requireAdmin(request, reply, services);
    if (!auth) {
      return;
    }
    const keys = await services.store.listHubSharedKeys();
    return { keys };
  });

  app.post('/api/admin/shared-keys', async (request, reply) => {
    const auth = await requireAdmin(request, reply, services);
    if (!auth) {
      return;
    }
    const parsed = UpsertSharedKeySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid shared API key payload.' });
    }

    const provider = parsed.data.provider.toLowerCase();
    const encryptedValue = encryptSecret(
      services.config.masterKey,
      'hub-shared',
      parsed.data.apiKey,
    );
    const key = await services.store.upsertHubSharedKey({
      provider,
      label: parsed.data.label ?? `${provider} (Hub shared)`,
      encryptedValue,
      last4: maskLast4(parsed.data.apiKey),
      enabled: parsed.data.enabled ?? true,
      defaultMonthlyCapUsd: parsed.data.defaultMonthlyCapUsd,
      createdBy: auth.adminUser.id,
    });

    await services.store.recordAdminAudit({
      actorUserId: auth.adminUser.id,
      actorUsername: auth.adminUser.username,
      action: 'admin_shared_key_upserted',
      detail: `Configured Hub shared key for ${key.provider} (ending ${key.last4}, enabled=${key.enabled}, cap=${key.defaultMonthlyCapUsd ?? 'none'})`,
    });

    return reply.status(201).send({ key });
  });

  app.delete('/api/admin/shared-keys/:id', async (request, reply) => {
    const auth = await requireAdmin(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const deleted = await services.store.deleteHubSharedKey(id);
    if (!deleted) {
      return reply.status(404).send({ error: 'Shared key not found.' });
    }

    await services.store.recordAdminAudit({
      actorUserId: auth.adminUser.id,
      actorUsername: auth.adminUser.username,
      action: 'admin_shared_key_deleted',
      detail: `Deleted Hub shared key ${id}`,
    });

    return { ok: true };
  });

  app.get('/api/admin/workers', async (request, reply) => {
    const auth = await requireAdmin(request, reply, services);
    if (!auth) {
      return;
    }
    const queryObj = request.query as { includeRevoked?: string };
    const includeRevoked = queryObj.includeRevoked === 'true' || queryObj.includeRevoked === '1';

    const users = await services.store.listAllUsers();
    const allWorkers = (
      await Promise.all(
        users.map(async (u) => {
          const list = await services.workerGateway.listWorkers(u.id, includeRevoked);
          return list.map((w) => ({
            ...w,
            ownerUsername: u.username,
          }));
        }),
      )
    ).flat();

    return { workers: allWorkers };
  });

  app.post('/api/admin/workers/:id/revoke', async (request, reply) => {
    const auth = await requireAdmin(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const worker = await services.store.getWorkerByIdInternal(id);
    if (!worker) {
      return reply.status(404).send({ error: 'Worker not found.' });
    }

    const revoked = await services.workerGateway.revokeWorker(worker.userId, worker.id);
    const owner = await services.store.getUserById(worker.userId);

    await services.store.recordAdminAudit({
      actorUserId: auth.adminUser.id,
      actorUsername: auth.adminUser.username,
      targetUserId: worker.userId,
      targetUsername: owner?.username ?? null,
      action: 'admin_worker_revoked',
      detail: `Revoked worker ${worker.name} (${worker.id})`,
    });

    return { worker: revoked };
  });

  app.post('/api/admin/pause-all-hub', async (request, reply) => {
    const auth = await requireAdmin(request, reply, services);
    if (!auth) {
      return;
    }
    const parsed = PauseAllHubSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Invalid pause-all-hub payload.' });
    }

    const paused = parsed.data?.paused ?? true;
    const users = await services.store.listAllUsers();
    const abortedRunIds: string[] = [];
    const workerAcks: Array<{ userId: string; workerId: string; ok: boolean; killedCount?: number }> = [];

    for (const user of users) {
      if (paused) {
        const [piAborted, acpAborted] = await Promise.all([
          services.piEngine.pauseAllForUser(user.id),
          services.acpBridge.pauseAllForUser(user.id),
        ]);
        abortedRunIds.push(...piAborted, ...acpAborted);
        const acks = await services.workerGateway.pauseAllForUser(user.id, true);
        for (const ack of acks) {
          workerAcks.push({ userId: user.id, ...ack });
        }
      } else {
        services.eventHub.setPausedAll(user.id, false);
        await services.workerGateway.pauseAllForUser(user.id, false);
      }
    }

    await services.store.recordAdminAudit({
      actorUserId: auth.adminUser.id,
      actorUsername: auth.adminUser.username,
      action: 'admin_pause_all_hub',
      detail: paused
        ? `Triggered Hub-wide Pause All across ${users.length} user(s); aborted ${abortedRunIds.length} run(s)`
        : `Cleared Hub-wide Pause All across ${users.length} user(s)`,
    });

    return {
      ok: true,
      pausedAll: paused,
      usersAffected: users.length,
      abortedRunIds,
      workerAcks,
    };
  });
}
