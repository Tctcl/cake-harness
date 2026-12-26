import type { HubDockerStatus } from '@cake/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { StoreConflictError, StoreNotFoundError } from '../db/store.js';
import { CloudEnvManager, DockerApiError } from '../workers/cloud-env-manager.js';
import {
  WorkerOfflineError,
  WorkerPolicyError,
  WorkerRpcError,
} from '../workers/gateway.js';
import { requireAuth, type HubServices } from './context.js';

function isHubDockerEnabled(): boolean {
  const raw = process.env.CAKE_ENABLE_HUB_DOCKER?.trim().toLowerCase();
  return raw === '1' || raw === 'true';
}

const ConfirmPairingSchema = z.object({
  confirm: z.boolean(),
});

const RenameWorkerSchema = z.object({
  name: z.string().trim().min(1).max(80),
});

const AcpAgentIdSchema = z.enum([
  'opencode',
  'claude',
  'gemini',
  'agy',
  'codex',
  'copilot',
  'grok',
]);

const AcpInstallSchema = z.object({
  agentId: AcpAgentIdSchema,
});

const AcpLoginSchema = z.object({
  agentId: AcpAgentIdSchema,
  profile: z.string().trim().min(1).max(64).optional(),
});

const AcpProfileSchema = z.object({
  agentId: AcpAgentIdSchema,
  profile: z.string().trim().min(1).max(64),
  create: z.boolean().optional(),
});

const CreateCloudEnvSchema = z
  .object({
    name: z.string().trim().min(1).max(60).optional(),
    preinstallAcp: z.array(AcpAgentIdSchema).max(7).optional(),
  })
  .optional();

const PermissionSettingSchema = z.enum(['allow', 'ask', 'off']);

const UpdatePermissionsSchema = z.object({
  read: PermissionSettingSchema.optional(),
  write: PermissionSettingSchema.optional(),
  shell: PermissionSettingSchema.optional(),
  browser: PermissionSettingSchema.optional(),
  desktop: PermissionSettingSchema.optional(),
  network: PermissionSettingSchema.optional(),
  mcp: PermissionSettingSchema.optional(),
});

const McpCallSchema = z.object({
  serverId: z.string().trim().min(1),
  toolName: z.string().trim().min(1),
  args: z.record(z.unknown()).optional(),
  mode: z.enum(['ask', 'plan', 'build']).optional(),
  permissionMode: z.enum(['ask', 'yolo']).optional(),
  opId: z.string().trim().min(1).optional(),
});

const NocaObserveSchema = z.object({
  lane: z.enum(['browser', 'desktop']),
  url: z.string().trim().min(1).optional(),
  mode: z.enum(['ask', 'plan', 'build']).optional(),
  permissionMode: z.enum(['ask', 'yolo']).optional(),
});

const NocaActionSchema = z.object({
  lane: z.enum(['browser', 'desktop']),
  stateId: z.string().trim().min(1),
  action: z.enum(['navigate', 'click', 'type', 'key', 'focus', 'observe']),
  targetIndex: z.number().int().nonnegative().optional(),
  selector: z.string().trim().min(1).optional(),
  url: z.string().trim().min(1).optional(),
  text: z.string().optional(),
  key: z.string().trim().min(1).optional(),
  opId: z.string().trim().min(1).optional(),
  mode: z.enum(['ask', 'plan', 'build']).optional(),
  permissionMode: z.enum(['ask', 'yolo']).optional(),
});

function handleWorkerError(reply: FastifyReply, err: unknown) {
  if (err instanceof StoreNotFoundError) {
    return reply.status(404).send({ error: err.message });
  }
  if (err instanceof StoreConflictError) {
    return reply.status(err.statusCode).send({ error: err.message });
  }
  if (err instanceof WorkerOfflineError) {
    return reply.status(err.statusCode).send({ error: err.message, code: err.code });
  }
  if (err instanceof WorkerRpcError) {
    return reply.status(err.statusCode).send({ error: err.message, code: err.code });
  }
  if (err instanceof WorkerPolicyError) {
    return reply.status(err.statusCode).send({
      error: err.message,
      code: err.code,
      decision: err.decision,
      ...(err.callHash !== undefined ? { callHash: err.callHash } : {}),
    });
  }
  if (err instanceof DockerApiError) {
    return reply.status(502).send({
      error: err.message,
      code: 'DOCKER_API_ERROR',
    });
  }
  throw err;
}

export function registerWorkersRoutes(
  app: FastifyInstance,
  services: HubServices,
  cloudEnvManager: CloudEnvManager = new CloudEnvManager(),
): void {
  app.get('/api/workers', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const queryObj = request.query as { includeRevoked?: string };
    const includeRevoked = queryObj.includeRevoked === 'true' || queryObj.includeRevoked === '1';
    const workers = await services.workerGateway.listWorkers(auth.user.id, includeRevoked);
    return { workers };
  });

  app.patch('/api/workers/:id', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const parsed = RenameWorkerSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid worker rename payload' });
    }
    try {
      const worker = await services.workerGateway.renameWorker(
        auth.user.id,
        id,
        parsed.data.name,
      );
      return { worker };
    } catch (err) {
      return handleWorkerError(reply, err);
    }
  });

  app.post('/api/workers/pair', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const pairing = await services.workerGateway.createPairing(auth.user.id);
    return reply.status(201).send({ pairing });
  });

  app.get('/api/workers/pair/:id', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const pairing = await services.workerGateway.getPairing(auth.user.id, id);
    if (!pairing) {
      return reply.status(404).send({ error: 'Pairing session not found.' });
    }
    return { pairing };
  });

  app.post('/api/workers/pair/:id/confirm', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const parsed = ConfirmPairingSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid pairing confirmation payload' });
    }

    try {
      const result = await services.workerGateway.confirmPairing(
        auth.user.id,
        id,
        parsed.data.confirm,
      );
      return result;
    } catch (err) {
      return handleWorkerError(reply, err);
    }
  });

  app.get('/api/workers/activity', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const queryObj = request.query as { workerId?: string; limit?: string };
    const workerId =
      queryObj.workerId && queryObj.workerId.trim() !== ''
        ? queryObj.workerId.trim()
        : undefined;
    const parsedLimit = queryObj.limit ? Number.parseInt(queryObj.limit, 10) : 100;
    const limit = Number.isInteger(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 500) : 100;

    const activity = await services.store.listWorkerActivity(auth.user.id, {
      ...(workerId !== undefined ? { workerId } : {}),
      limit,
    });
    return { activity };
  });

  app.get('/api/workers/docker/status', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const enabled = isHubDockerEnabled();
    const canUseHubDocker = auth.user.canUseHubDocker;
    const dockerAvailable =
      enabled && canUseHubDocker ? await cloudEnvManager.probeAvailable() : false;

    if (!enabled) {
      const status: HubDockerStatus = {
        enabled,
        dockerAvailable,
        canUseHubDocker,
      };
      return status;
    }

    const workers = await services.workerGateway.listWorkers(auth.user.id, false);
    const activeCount = workers.filter(
      (w) =>
        w.kind === 'docker' &&
        (w.status === 'online' || w.dockerContainerState === 'running'),
    ).length;

    const status: HubDockerStatus = {
      enabled,
      dockerAvailable,
      canUseHubDocker,
      image: cloudEnvManager.image,
      activeCount,
    };
    return status;
  });

  app.post('/api/workers/docker', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    if (!auth.user.canUseHubDocker) {
      return reply.status(403).send({
        error: 'Hub Docker sandbox access is not permitted for this user.',
        code: 'DOCKER_FORBIDDEN',
      });
    }
    if (!isHubDockerEnabled()) {
      return reply.status(503).send({
        error:
          'Hub Docker sandbox is disabled on this server (set CAKE_ENABLE_HUB_DOCKER=1 and configure DOCKER_HOST to enable).',
        code: 'DOCKER_DISABLED',
      });
    }

    const parsed = CreateCloudEnvSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid cloud env payload' });
    }

    const dockerAvailable = await cloudEnvManager.probeAvailable();
    if (!dockerAvailable) {
      return reply.status(503).send({
        error: 'Docker Engine API is not reachable on the Hub host.',
        code: 'DOCKER_UNAVAILABLE',
      });
    }

    const name = parsed.data?.name ?? 'Cloud Env';
    const pairing = await services.workerGateway.createPairing(auth.user.id, {
      autoConfirmCloud: true,
    });
    const hubInternalUrl =
      process.env.CAKE_INTERNAL_HUB_URL?.trim() ||
      process.env.PUBLIC_URL?.trim() ||
      cloudEnvManager.hubInternalUrl;

    try {
      const created = await cloudEnvManager.createCloudEnv({
        userId: auth.user.id,
        name,
        hubInternalUrl,
        pairCode: pairing.code,
        preinstallAcp: parsed.data?.preinstallAcp,
      });

      await services.workerGateway.autoConfirmCloudPairing(auth.user.id, pairing.id, {
        dockerContainerId: created.containerId,
        dockerContainerState: 'running',
      });

      return reply.status(201).send({
        containerId: created.containerId,
        name,
        pairingId: pairing.id,
        state: 'creating',
      });
    } catch (err) {
      return handleWorkerError(reply, err);
    }
  });

  app.post('/api/workers/:id/docker/start', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    if (!auth.user.canUseHubDocker) {
      return reply.status(403).send({
        error: 'Hub Docker sandbox access is not permitted for this user.',
        code: 'DOCKER_FORBIDDEN',
      });
    }
    const { id } = request.params as { id: string };
    const worker = await services.workerGateway.getWorker(auth.user.id, id);
    if (!worker) {
      return reply.status(404).send({ error: 'Worker not found.' });
    }
    if (worker.kind !== 'docker' || !worker.dockerContainerId) {
      return reply.status(409).send({
        error: 'Worker is not a Hub-managed Docker cloud environment.',
      });
    }
    try {
      await cloudEnvManager.startContainer(worker.dockerContainerId);
      await services.store.updateWorker(auth.user.id, id, {
        dockerContainerState: 'running',
      });
      await services.eventHub.broadcastWorkersUpdated(
        auth.user.id,
        await services.workerGateway.listWorkers(auth.user.id, false),
      );
      return { ok: true, containerId: worker.dockerContainerId, state: 'running' };
    } catch (err) {
      return handleWorkerError(reply, err);
    }
  });

  app.post('/api/workers/:id/docker/stop', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    if (!auth.user.canUseHubDocker) {
      return reply.status(403).send({
        error: 'Hub Docker sandbox access is not permitted for this user.',
        code: 'DOCKER_FORBIDDEN',
      });
    }
    const { id } = request.params as { id: string };
    const worker = await services.workerGateway.getWorker(auth.user.id, id);
    if (!worker) {
      return reply.status(404).send({ error: 'Worker not found.' });
    }
    if (worker.kind !== 'docker' || !worker.dockerContainerId) {
      return reply.status(409).send({
        error: 'Worker is not a Hub-managed Docker cloud environment.',
      });
    }
    try {
      await cloudEnvManager.stopContainer(worker.dockerContainerId);
      await services.store.updateWorker(auth.user.id, id, {
        dockerContainerState: 'stopped',
      });
      await services.eventHub.broadcastWorkersUpdated(
        auth.user.id,
        await services.workerGateway.listWorkers(auth.user.id, false),
      );
      return { ok: true, containerId: worker.dockerContainerId, state: 'stopped' };
    } catch (err) {
      return handleWorkerError(reply, err);
    }
  });

  app.delete('/api/workers/:id/docker', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    if (!auth.user.canUseHubDocker) {
      return reply.status(403).send({
        error: 'Hub Docker sandbox access is not permitted for this user.',
        code: 'DOCKER_FORBIDDEN',
      });
    }
    const { id } = request.params as { id: string };
    const worker = await services.workerGateway.getWorker(auth.user.id, id);
    if (!worker) {
      return reply.status(404).send({ error: 'Worker not found.' });
    }
    if (worker.kind !== 'docker' || !worker.dockerContainerId) {
      return reply.status(409).send({
        error: 'Worker is not a Hub-managed Docker cloud environment.',
      });
    }
    const queryObj = request.query as { deleteVolume?: string };
    const deleteVolume =
      queryObj.deleteVolume === '1' || queryObj.deleteVolume === 'true';

    try {
      await cloudEnvManager.removeContainer(worker.dockerContainerId, deleteVolume);
      await services.store.updateWorker(auth.user.id, id, {
        dockerContainerState: 'stopped',
      });
      await services.workerGateway.revokeWorker(auth.user.id, id);
      return {
        ok: true,
        containerId: worker.dockerContainerId,
        deletedVolume: deleteVolume,
      };
    } catch (err) {
      return handleWorkerError(reply, err);
    }
  });

  app.post('/api/workers/:id/acp/install', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const parsed = AcpInstallSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid ACP install payload' });
    }
    try {
      const result = await services.workerGateway.installAcpAgent(
        auth.user.id,
        id,
        parsed.data.agentId,
      );
      const worker = await services.workerGateway.getWorker(auth.user.id, id);
      return { result, ...(worker ? { acpAgents: worker.acpAgents } : {}) };
    } catch (err) {
      return handleWorkerError(reply, err);
    }
  });

  app.post('/api/workers/:id/acp/login', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const parsed = AcpLoginSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid ACP login payload' });
    }
    try {
      const result = await services.workerGateway.loginAcpAgent(
        auth.user.id,
        id,
        parsed.data.agentId,
        parsed.data.profile,
      );
      const worker = await services.workerGateway.getWorker(auth.user.id, id);
      return { result, ...(worker ? { acpAgents: worker.acpAgents } : {}) };
    } catch (err) {
      return handleWorkerError(reply, err);
    }
  });

  app.post('/api/workers/:id/acp/profile', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const parsed = AcpProfileSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid ACP profile payload' });
    }
    try {
      return await services.workerGateway.setAcpProfile(
        auth.user.id,
        id,
        parsed.data.agentId,
        parsed.data.profile,
        parsed.data.create,
      );
    } catch (err) {
      return handleWorkerError(reply, err);
    }
  });

  app.get('/api/workers/:id/worktrees', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const queryObj = request.query as { workspacePath?: string };
    const workspacePath =
      queryObj.workspacePath && queryObj.workspacePath.trim() !== ''
        ? queryObj.workspacePath.trim()
        : undefined;
    try {
      const worktrees = await services.workerGateway.listWorktrees(
        auth.user.id,
        id,
        workspacePath,
      );
      return { worktrees };
    } catch (err) {
      return handleWorkerError(reply, err);
    }
  });

  app.delete('/api/workers/:id/worktrees/:worktreeId', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id, worktreeId } = request.params as { id: string; worktreeId: string };
    const queryObj = request.query as { workspacePath?: string };
    const workspacePath =
      queryObj.workspacePath && queryObj.workspacePath.trim() !== ''
        ? queryObj.workspacePath.trim()
        : undefined;
    try {
      await services.workerGateway.removeWorktree(auth.user.id, id, {
        worktreeId,
        workspacePath,
      });
      return { ok: true };
    } catch (err) {
      return handleWorkerError(reply, err);
    }
  });

  app.patch('/api/workers/:id/permissions', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const parsed = UpdatePermissionsSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid permissions payload' });
    }

    try {
      const worker = await services.workerGateway.updateWorkerPermissions(
        auth.user.id,
        id,
        parsed.data,
      );
      return { worker };
    } catch (err) {
      return handleWorkerError(reply, err);
    }
  });

  app.post('/api/workers/:id/revoke', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    try {
      const worker = await services.workerGateway.revokeWorker(auth.user.id, id);
      return { worker };
    } catch (err) {
      return handleWorkerError(reply, err);
    }
  });

  app.get('/api/workers/:id/mcp/tools', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const queryObj = request.query as { serverId?: string };
    const serverId =
      queryObj.serverId && queryObj.serverId.trim() !== ''
        ? queryObj.serverId.trim()
        : undefined;
    try {
      const tools = await services.workerGateway.listMcpTools(auth.user.id, id, serverId);
      return { tools };
    } catch (err) {
      return handleWorkerError(reply, err);
    }
  });

  app.post('/api/workers/:id/mcp/call', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const parsed = McpCallSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid MCP call payload' });
    }
    try {
      const result = await services.workerGateway.callMcpTool(auth.user.id, id, {
        serverId: parsed.data.serverId,
        toolName: parsed.data.toolName,
        args: parsed.data.args ?? {},
        mode: parsed.data.mode ?? 'build',
        permissionMode: parsed.data.permissionMode ?? 'ask',
        ...(parsed.data.opId !== undefined ? { opId: parsed.data.opId } : {}),
      });
      return result;
    } catch (err) {
      return handleWorkerError(reply, err);
    }
  });

  app.post('/api/workers/:id/noca/observe', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const parsed = NocaObserveSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid NOCA observe payload' });
    }
    try {
      const observation = await services.workerGateway.nocaObserve(
        auth.user.id,
        id,
        parsed.data.lane,
        parsed.data.url,
        {
          mode: parsed.data.mode,
          permissionMode: parsed.data.permissionMode,
        },
      );
      return { observation };
    } catch (err) {
      return handleWorkerError(reply, err);
    }
  });

  app.post('/api/workers/:id/noca/action', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const parsed = NocaActionSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid NOCA action payload' });
    }
    const { mode, permissionMode } = parsed.data;
    const actionReq = {
      lane: parsed.data.lane,
      stateId: parsed.data.stateId,
      action: parsed.data.action,
      ...(parsed.data.targetIndex !== undefined ? { targetIndex: parsed.data.targetIndex } : {}),
      ...(parsed.data.selector !== undefined ? { selector: parsed.data.selector } : {}),
      ...(parsed.data.url !== undefined ? { url: parsed.data.url } : {}),
      ...(parsed.data.text !== undefined ? { text: parsed.data.text } : {}),
      ...(parsed.data.key !== undefined ? { key: parsed.data.key } : {}),
      ...(parsed.data.opId !== undefined ? { opId: parsed.data.opId } : {}),
    };
    try {
      const result = await services.workerGateway.nocaAction(auth.user.id, id, actionReq, {
        mode,
        permissionMode,
      });
      return { result };
    } catch (err) {
      return handleWorkerError(reply, err);
    }
  });
}
