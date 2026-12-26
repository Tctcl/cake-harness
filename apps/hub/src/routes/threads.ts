import crypto from 'node:crypto';
import type { MoveThreadResult, ThreadEvent } from '@cake/shared';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { FileError } from '@earendil-works/pi-durable/env';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { StoreConflictError, StoreNotFoundError } from '../db/store.js';
import {
  WorkerOfflineError,
  WorkerPolicyError,
  WorkerRpcError,
} from '../workers/gateway.js';
import { requireAuth, type HubServices } from './context.js';

const MAX_ATTACHMENT_BASE64_BYTES = 4 * 1024 * 1024;
const MAX_WORKSPACE_FILE_BYTES = 256 * 1024;

const ImageAttachmentSchema = z.object({
  name: z.string().trim().min(1).max(255),
  mimeType: z.string().regex(/^image\/(png|jpeg|webp|gif)$/, 'Unsupported image mimeType'),
  dataBase64: z.string().trim().min(1).max(MAX_ATTACHMENT_BASE64_BYTES),
});

const FORKABLE_EVENT_TYPES = new Set<ThreadEvent['type']>([
  'user_message',
  'assistant_message',
  'thought',
  'tool_call',
  'tool_result',
  'artifact_emitted',
  'plan_proposed',
  'plan_approved',
]);

const CreateThreadSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  projectId: z.string().trim().min(1).nullable().optional(),
  environmentId: z.string().trim().min(1).nullable().optional(),
  environmentLabel: z.string().trim().min(1).nullable().optional(),
  useWorktree: z.boolean().optional(),
  agentEngine: z.string().trim().min(1).max(64).optional(),
  model: z.string().trim().min(1).max(128).optional(),
  mode: z.enum(['ask', 'plan', 'build']).optional(),
  permissionMode: z.enum(['ask', 'yolo']).optional(),
  initialMessage: z.string().trim().min(1).max(100_000).optional(),
  attachments: z.array(ImageAttachmentSchema).max(4).optional(),
  clientMutationId: z.string().trim().min(1).max(128).optional(),
});

const MoveThreadSchema = z.object({
  targetEnvironmentId: z.string().trim().min(1).nullable(),
  transferChanges: z.boolean().optional(),
  nextAgentEngine: z.string().trim().min(1).max(64).optional(),
  nextModel: z.string().trim().min(1).max(128).optional(),
  useWorktree: z.boolean().optional(),
});

const SaveDraftSchema = z.object({
  text: z.string().max(200_000),
  lastReadSeq: z.number().int().nonnegative().optional(),
});

const UpdateThreadSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  projectId: z.string().trim().min(1).nullable().optional(),
  environmentId: z.string().trim().min(1).nullable().optional(),
  environmentLabel: z.string().trim().min(1).nullable().optional(),
  agentEngine: z.string().trim().min(1).max(64).optional(),
  model: z.string().trim().min(1).max(128).optional(),
  mode: z.enum(['ask', 'plan', 'build']).optional(),
  permissionMode: z.enum(['ask', 'yolo']).optional(),
});

const SendMessageSchema = z.object({
  text: z.string().trim().min(1).max(100_000),
  mode: z.enum(['ask', 'plan', 'build']).optional(),
  permissionMode: z.enum(['ask', 'yolo']).optional(),
  model: z.string().trim().min(1).max(128).optional(),
  attachments: z.array(ImageAttachmentSchema).max(4).optional(),
  clientMutationId: z.string().trim().min(1).max(128).optional(),
});

const SteerThreadSchema = z.object({
  text: z.string().trim().min(1).max(100_000),
});

const ForkThreadSchema = z.object({
  upToSeq: z.number().int().nonnegative().optional(),
  title: z.string().trim().min(1).max(200).optional(),
});

const ReadThreadFileQuerySchema = z.object({
  path: z.string().trim().min(1).max(2000),
});

function fileErrorStatus(error: FileError): 400 | 403 | 404 {
  if (error.code === 'not_found') {
    return 404;
  }
  if (error.code === 'permission_denied') {
    return 403;
  }
  return 400;
}

const ResolveApprovalSchema = z.object({
  decision: z.enum(['allow_once', 'allow_session', 'denied']),
  denyReason: z.string().max(1000).optional(),
  callHash: z.string().trim().min(1).optional(),
  clientMutationId: z.string().trim().min(1).max(128).optional(),
});

const ApprovePlanSchema = z
  .object({
    clientMutationId: z.string().trim().min(1).max(128).optional(),
    autoContinue: z.boolean().optional(),
  })
  .optional();

export function registerThreadsRoutes(app: FastifyInstance, services: HubServices): void {
  app.get('/api/threads', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const threads = await services.store.listThreads(auth.user.id);
    return { threads };
  });

  app.post('/api/threads', { bodyLimit: 20 * 1024 * 1024 }, async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const parsed = CreateThreadSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid thread payload' });
    }

    const mutationId = parsed.data.clientMutationId;
    if (mutationId) {
      const cached = await services.store.getMutationResponse<Record<string, unknown>>(
        auth.user.id,
        `create_thread:${mutationId}`,
      );
      if (cached) {
        return reply.status(201).send(cached);
      }
    }

    if (parsed.data.projectId) {
      const project = await services.store.getProject(auth.user.id, parsed.data.projectId);
      if (!project) {
        return reply.status(404).send({ error: 'Project not found.' });
      }
    }

    let resolvedEnvironmentLabel = parsed.data.environmentLabel ?? null;
    if (parsed.data.environmentId && !resolvedEnvironmentLabel) {
      const worker = await services.store.getWorker(auth.user.id, parsed.data.environmentId);
      if (worker) {
        resolvedEnvironmentLabel = worker.name;
      }
    }

    const threadId = `thr_${crypto.randomUUID()}`;
    let worktreePath: string | null = null;
    if (parsed.data.useWorktree) {
      if (!parsed.data.environmentId) {
        return reply
          .status(400)
          .send({ error: 'useWorktree requires an environmentId.' });
      }
      try {
        const wt = await services.workerGateway.createWorktree(
          auth.user.id,
          parsed.data.environmentId,
          { worktreeId: threadId },
        );
        worktreePath = wt.path;
      } catch (err) {
        if (err instanceof StoreNotFoundError) {
          return reply.status(404).send({ error: err.message });
        }
        if (
          err instanceof StoreConflictError ||
          err instanceof WorkerOfflineError ||
          err instanceof WorkerPolicyError ||
          err instanceof WorkerRpcError
        ) {
          return reply.status(err.statusCode).send({ error: err.message });
        }
        throw err;
      }
    }

    const derivedTitle =
      parsed.data.title ??
      (parsed.data.initialMessage
        ? parsed.data.initialMessage.slice(0, 64).replace(/\s+/g, ' ').trim()
        : 'New chat');

    let thread = await services.store.createThread(auth.user.id, {
      id: threadId,
      title: derivedTitle || 'New chat',
      projectId: parsed.data.projectId ?? null,
      environmentId: parsed.data.environmentId ?? null,
      environmentLabel: resolvedEnvironmentLabel,
      worktreePath,
      agentEngine: parsed.data.agentEngine ?? 'pi',
      model: parsed.data.model ?? 'auto',
      mode: parsed.data.mode ?? 'ask',
      permissionMode: parsed.data.permissionMode ?? 'ask',
    });

    const events = [];
    if (parsed.data.initialMessage) {
      try {
        const result = thread.agentEngine.startsWith('acp:')
          ? await services.acpBridge.startTurn({
              userId: auth.user.id,
              threadId: thread.id,
              text: parsed.data.initialMessage,
              authorName: auth.user.username,
              mode: thread.mode,
              model: thread.model,
            })
          : await services.piEngine.startTurn({
              userId: auth.user.id,
              threadId: thread.id,
              text: parsed.data.initialMessage,
              authorName: auth.user.username,
              mode: thread.mode,
              model: thread.model,
              ...(parsed.data.attachments !== undefined
                ? { attachments: parsed.data.attachments }
                : {}),
            });
        events.push(result.userEvent);
        thread = (await services.store.getThread(auth.user.id, thread.id)) ?? thread;
      } catch (err) {
        if (err instanceof StoreConflictError) {
          return reply.status(err.statusCode).send({ error: err.message });
        }
        throw err;
      }
    }

    const response = { thread, events, approvals: [] };
    if (mutationId) {
      await services.store.saveMutationResponse(
        auth.user.id,
        `create_thread:${mutationId}`,
        response,
      );
    }
    return reply.status(201).send(response);
  });

  app.get('/api/threads/:id', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const thread = await services.store.getThread(auth.user.id, id);
    if (!thread) {
      return reply.status(404).send({ error: 'Thread not found.' });
    }
    const [events, approvals] = await Promise.all([
      services.store.listThreadEvents(auth.user.id, id),
      services.store.listThreadApprovals(auth.user.id, id),
    ]);
    return { thread, events, approvals };
  });

  app.patch('/api/threads/:id', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const parsed = UpdateThreadSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid thread patch' });
    }

    const existing = await services.store.getThread(auth.user.id, id);
    if (!existing) {
      return reply.status(404).send({ error: 'Thread not found.' });
    }

    if (parsed.data.projectId) {
      const project = await services.store.getProject(auth.user.id, parsed.data.projectId);
      if (!project) {
        return reply.status(404).send({ error: 'Project not found.' });
      }
    }

    let patchData = parsed.data;
    if (patchData.environmentId && patchData.environmentLabel === undefined) {
      const worker = await services.store.getWorker(auth.user.id, patchData.environmentId);
      if (worker) {
        patchData = { ...patchData, environmentLabel: worker.name };
      }
    }

    const updated = await services.store.updateThread(auth.user.id, id, patchData);
    if (!updated) {
      return reply.status(404).send({ error: 'Thread not found.' });
    }

    if (updated.mode !== existing.mode || updated.permissionMode !== existing.permissionMode) {
      await services.eventHub.emitThreadEvent(auth.user.id, id, 'mode_changed', {
        previousMode: existing.mode,
        mode: updated.mode,
        permissionMode: updated.permissionMode,
      });
    }

    return { thread: updated };
  });

  app.delete('/api/threads/:id', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const existing = await services.store.getThread(auth.user.id, id);
    if (!existing) {
      return reply.status(404).send({ error: 'Thread not found.' });
    }

    if (existing.agentEngine.startsWith('acp:')) {
      await services.acpBridge.abortThread(auth.user.id, id, 'cancelled');
    } else {
      await services.piEngine.abortThread(auth.user.id, id, 'cancelled');
    }

    const activeShare = await services.store.getThreadShareLink(auth.user.id, id);
    if (activeShare) {
      services.eventHub.disconnectShareGuests(activeShare.token);
    }

    const deleted = await services.store.deleteThread(auth.user.id, id);
    if (!deleted) {
      return reply.status(404).send({ error: 'Thread not found.' });
    }
    return { ok: true, id };
  });

  app.post('/api/threads/:id/move', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const parsed = MoveThreadSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid move payload' });
    }

    const existing = await services.store.getThread(auth.user.id, id);
    if (!existing) {
      return reply.status(404).send({ error: 'Thread not found.' });
    }

    if (services.eventHub.getActiveRunByThread(auth.user.id, id)) {
      return reply
        .status(409)
        .send({ error: 'Cannot move a thread while a run is active. Stop the run first.' });
    }

    const targetEnvId = parsed.data.targetEnvironmentId;
    let targetLabel = 'No Environment';
    let nextWorktreePath: string | null = null;
    let transferredChanges = false;
    let transferWarning: string | undefined;

    if (targetEnvId !== null) {
      const targetWorker = await services.store.getWorker(auth.user.id, targetEnvId);
      if (!targetWorker) {
        return reply.status(404).send({ error: 'Target worker environment not found.' });
      }
      if (targetWorker.status === 'revoked' || targetWorker.revokedAt !== null) {
        return reply.status(409).send({ error: 'Target worker has been revoked.' });
      }
      targetLabel = targetWorker.name;

      if (parsed.data.useWorktree) {
        try {
          const wt = await services.workerGateway.createWorktree(
            auth.user.id,
            targetWorker.id,
            { worktreeId: `${id}-wt-${Date.now()}` },
          );
          nextWorktreePath = wt.path;
        } catch (err) {
          if (
            err instanceof WorkerOfflineError ||
            err instanceof WorkerPolicyError ||
            err instanceof WorkerRpcError
          ) {
            return reply.status(err.statusCode).send({ error: err.message });
          }
          throw err;
        }
      }

      if (parsed.data.transferChanges) {
        const sourceWorkerId = existing.environmentId;
        const canTransferAcrossTarget =
          sourceWorkerId !== null &&
          (sourceWorkerId !== targetWorker.id || nextWorktreePath !== null);

        if (!sourceWorkerId) {
          transferWarning = 'Source thread has no attached worker environment to export changes from.';
        } else if (!canTransferAcrossTarget) {
          transferredChanges = false;
        } else if (
          !services.workerGateway.isWorkerOnline(auth.user.id, sourceWorkerId) ||
          !services.workerGateway.isWorkerOnline(auth.user.id, targetWorker.id)
        ) {
          transferWarning = 'Source or target worker is offline; local changes were not transferred.';
        } else {
          try {
            const bundle = await services.workerGateway.exportGitBundle(
              auth.user.id,
              sourceWorkerId,
              existing.worktreePath ?? undefined,
            );
            if (bundle.hasChanges) {
              await services.workerGateway.importGitBundle(auth.user.id, targetWorker.id, {
                baseSha: bundle.baseSha,
                bundleBase64: bundle.bundleBase64,
                ...(nextWorktreePath !== null ? { workspacePath: nextWorktreePath } : {}),
              });
              transferredChanges = true;
            } else {
              transferWarning = 'No uncommitted changes found on source workspace.';
            }
          } catch (err) {
            transferWarning =
              err instanceof Error
                ? `Change transfer skipped: ${err.message}`
                : 'Change transfer failed.';
          }
        }
      }
    } else if (parsed.data.transferChanges) {
      transferWarning = 'Moved to No Environment; local changes were not transferred.';
    }

    const updated = await services.store.updateThread(auth.user.id, id, {
      environmentId: targetEnvId,
      environmentLabel: targetLabel,
      worktreePath: nextWorktreePath,
      ...(parsed.data.nextAgentEngine !== undefined
        ? { agentEngine: parsed.data.nextAgentEngine }
        : {}),
      ...(parsed.data.nextModel !== undefined ? { model: parsed.data.nextModel } : {}),
    });

    if (!updated) {
      return reply.status(404).send({ error: 'Thread not found.' });
    }

    const result: MoveThreadResult = {
      thread: updated,
      transferredChanges,
      ...(transferWarning !== undefined ? { transferWarning } : {}),
      worktreePath: updated.worktreePath ?? null,
    };
    return result;
  });

  app.get('/api/threads/:id/draft', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const thread = await services.store.getThread(auth.user.id, id);
    if (!thread) {
      return reply.status(404).send({ error: 'Thread not found.' });
    }
    const draft = await services.store.getThreadDraft(auth.user.id, id);
    return {
      draft: draft ?? {
        threadId: id,
        text: '',
        lastReadSeq: 0,
        updatedAt: '',
      },
    };
  });

  app.put('/api/threads/:id/draft', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const parsed = SaveDraftSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid draft payload' });
    }

    try {
      const draft = await services.store.saveThreadDraft(auth.user.id, id, {
        text: parsed.data.text,
        lastReadSeq: parsed.data.lastReadSeq,
      });
      services.eventHub.broadcastControl(auth.user.id, 'draft_updated', { draft });
      return { draft };
    } catch (err) {
      if (err instanceof StoreNotFoundError) {
        return reply.status(404).send({ error: err.message });
      }
      throw err;
    }
  });

  app.post('/api/threads/:id/messages', { bodyLimit: 20 * 1024 * 1024 }, async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const parsed = SendMessageSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid message payload' });
    }

    const mutationId = parsed.data.clientMutationId;
    if (mutationId) {
      const cached = await services.store.getMutationResponse<Record<string, unknown>>(
        auth.user.id,
        `msg:${id}:${mutationId}`,
      );
      if (cached) {
        return cached;
      }
    }

    const existingThread = await services.store.getThread(auth.user.id, id);
    if (!existingThread) {
      return reply.status(404).send({ error: 'Thread not found.' });
    }

    if (parsed.data.permissionMode !== undefined) {
      await services.store.updateThread(auth.user.id, id, {
        permissionMode: parsed.data.permissionMode,
      });
    }

    try {
      const result = existingThread.agentEngine.startsWith('acp:')
        ? await services.acpBridge.startTurn({
            userId: auth.user.id,
            threadId: id,
            text: parsed.data.text,
            authorName: auth.user.username,
            mode: parsed.data.mode,
            model: parsed.data.model,
          })
        : await services.piEngine.startTurn({
            userId: auth.user.id,
            threadId: id,
            text: parsed.data.text,
            authorName: auth.user.username,
            mode: parsed.data.mode,
            model: parsed.data.model,
            ...(parsed.data.attachments !== undefined
              ? { attachments: parsed.data.attachments }
              : {}),
          });
      const thread = await services.store.getThread(auth.user.id, id);
      const response = {
        ok: true,
        runId: result.runId,
        event: result.userEvent,
        thread,
      };
      if (mutationId) {
        await services.store.saveMutationResponse(
          auth.user.id,
          `msg:${id}:${mutationId}`,
          response,
        );
      }
      return response;
    } catch (err) {
      if (err instanceof StoreNotFoundError) {
        return reply.status(404).send({ error: err.message });
      }
      if (err instanceof StoreConflictError) {
        return reply.status(err.statusCode).send({ error: err.message });
      }
      throw err;
    }
  });

  app.post('/api/threads/:id/steer', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const parsed = SteerThreadSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid steer payload' });
    }

    const existingThread = await services.store.getThread(auth.user.id, id);
    if (!existingThread) {
      return reply.status(404).send({ error: 'Thread not found.' });
    }

    try {
      if (!existingThread.agentEngine.startsWith('acp:')) {
        const steerRes = await services.piEngine.steerTurn(
          auth.user.id,
          id,
          parsed.data.text,
          auth.user.username,
        );
        if (steerRes.steered) {
          return reply.status(202).send({
            steered: true,
            event: steerRes.userEvent,
          });
        }
      }

      const turnEngine = existingThread.agentEngine.startsWith('acp:')
        ? services.acpBridge
        : services.piEngine;
      try {
        const result = await turnEngine.startTurn({
          userId: auth.user.id,
          threadId: id,
          text: parsed.data.text,
          authorName: auth.user.username,
        });
        const thread = await services.store.getThread(auth.user.id, id);
        return {
          steered: false,
          ok: true,
          runId: result.runId,
          event: result.userEvent,
          thread,
        };
      } catch (err) {
        // Handle narrow race where a turn started concurrently between steerTurn and startTurn.
        if (
          err instanceof StoreConflictError &&
          !existingThread.agentEngine.startsWith('acp:') &&
          !services.eventHub.isPausedAll(auth.user.id)
        ) {
          const retrySteer = await services.piEngine.steerTurn(
            auth.user.id,
            id,
            parsed.data.text,
            auth.user.username,
          );
          if (retrySteer.steered) {
            return reply.status(202).send({
              steered: true,
              event: retrySteer.userEvent,
            });
          }
        }
        throw err;
      }
    } catch (err) {
      if (err instanceof StoreNotFoundError) {
        return reply.status(404).send({ error: err.message });
      }
      if (err instanceof StoreConflictError) {
        return reply.status(err.statusCode).send({ error: err.message });
      }
      throw err;
    }
  });

  app.post('/api/threads/:id/fork', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const parsed = ForkThreadSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid fork payload' });
    }

    const source = await services.store.getThread(auth.user.id, id);
    if (!source) {
      return reply.status(404).send({ error: 'Thread not found.' });
    }

    const allEvents = await services.store.listThreadEvents(auth.user.id, id);
    const upToSeq = parsed.data.upToSeq;
    const eventsToCopy = allEvents.filter(
      (evt) =>
        FORKABLE_EVENT_TYPES.has(evt.type) &&
        (upToSeq === undefined || evt.seq <= upToSeq),
    );

    const forkedTitle = (parsed.data.title ?? `${source.title} (branch)`).slice(0, 200);
    const createdThread = await services.store.createThread(auth.user.id, {
      title: forkedTitle || 'New chat (branch)',
      projectId: source.projectId,
      environmentId: source.environmentId,
      environmentLabel: source.environmentLabel,
      worktreePath: source.worktreePath ?? null,
      agentEngine: source.agentEngine,
      model: source.model,
      mode: source.mode,
      permissionMode: source.permissionMode,
    });

    const copiedEvents: ThreadEvent[] = [];
    for (const evt of eventsToCopy) {
      const appended = await services.store.appendThreadEvent(
        auth.user.id,
        createdThread.id,
        evt.type,
        evt.payload as never,
      );
      copiedEvents.push(appended);
    }

    const thread = (await services.store.getThread(auth.user.id, createdThread.id)) ?? createdThread;
    return reply.status(201).send({ thread, copiedEvents });
  });

  app.get('/api/threads/:id/file', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const parsedQuery = ReadThreadFileQuerySchema.safeParse(request.query ?? {});
    if (!parsedQuery.success) {
      return reply
        .status(400)
        .send({ error: parsedQuery.error.issues[0]?.message ?? 'Missing or invalid path parameter.' });
    }

    const thread = await services.store.getThread(auth.user.id, id);
    if (!thread) {
      return reply.status(404).send({ error: 'Thread not found.' });
    }
    if (!thread.environmentId) {
      return reply
        .status(400)
        .send({ error: 'Thread does not have an attached worker environment.' });
    }

    const worker = await services.store.getWorker(auth.user.id, thread.environmentId);
    if (!worker) {
      return reply.status(404).send({ error: 'Worker environment not found.' });
    }
    if (!worker.localPolicy.allowRead || worker.permissions.read === 'off') {
      return reply.status(403).send({ error: 'Worker read permission is disabled.' });
    }

    let workspacePath: string | undefined = thread.worktreePath ?? undefined;
    if (!workspacePath && thread.projectId) {
      const project = await services.store.getProject(auth.user.id, thread.projectId);
      if (project?.workspacePath) {
        workspacePath = project.workspacePath;
      }
    }

    const requestedPath = parsedQuery.data.path;
    try {
      const env = await services.workerGateway.openRemoteEnv(
        auth.user.id,
        thread.environmentId,
        workspacePath,
      );
      try {
        const isAbs =
          requestedPath.startsWith('/') || /^[A-Za-z]:[\\/]/.test(requestedPath);
        let targetPath = requestedPath;
        if (!isAbs) {
          const joined = await env.joinPath([env.cwd, requestedPath], BACKGROUND_CONTEXT);
          if (!joined.ok) {
            return reply
              .status(fileErrorStatus(joined.error))
              .send({ error: joined.error.message });
          }
          targetPath = joined.value;
        }

        let content = '';
        let truncated = false;
        let readCompleted = false;

        if (typeof env.openBinaryReader === 'function') {
          const readerRes = await env.openBinaryReader(
            targetPath,
            undefined,
            BACKGROUND_CONTEXT,
          );
          if (readerRes.ok) {
            try {
              const chunkRes = await readerRes.value.read(
                0,
                MAX_WORKSPACE_FILE_BYTES + 1,
                BACKGROUND_CONTEXT,
              );
              if (!chunkRes.ok) {
                return reply
                  .status(fileErrorStatus(chunkRes.error))
                  .send({ error: chunkRes.error.message });
              }
              const bytes = chunkRes.value;
              if (bytes.byteLength > MAX_WORKSPACE_FILE_BYTES) {
                truncated = true;
                content = Buffer.from(bytes.subarray(0, MAX_WORKSPACE_FILE_BYTES)).toString('utf8');
              } else {
                content = Buffer.from(bytes).toString('utf8');
              }
              readCompleted = true;
            } finally {
              await readerRes.value.close(BACKGROUND_CONTEXT).catch(() => undefined);
            }
          } else if (readerRes.error.code !== 'not_supported') {
            return reply
              .status(fileErrorStatus(readerRes.error))
              .send({ error: readerRes.error.message });
          }
        }

        if (!readCompleted) {
          const readRes = await env.readTextFile(targetPath, BACKGROUND_CONTEXT);
          if (!readRes.ok) {
            return reply
              .status(fileErrorStatus(readRes.error))
              .send({ error: readRes.error.message });
          }
          const buf = Buffer.from(readRes.value, 'utf8');
          if (buf.byteLength > MAX_WORKSPACE_FILE_BYTES) {
            truncated = true;
            content = buf.subarray(0, MAX_WORKSPACE_FILE_BYTES).toString('utf8');
          } else {
            content = readRes.value;
          }
        }

        const lineCount = content.length === 0 ? 0 : content.split(/\r?\n/).length;
        return {
          path: requestedPath,
          content,
          truncated,
          lineCount,
        };
      } finally {
        await env.cleanup(BACKGROUND_CONTEXT).catch(() => undefined);
      }
    } catch (err) {
      if (err instanceof StoreNotFoundError) {
        return reply.status(404).send({ error: err.message });
      }
      if (
        err instanceof WorkerOfflineError ||
        err instanceof WorkerPolicyError ||
        err instanceof WorkerRpcError
      ) {
        return reply.status(err.statusCode).send({ error: err.message });
      }
      const message = err instanceof Error ? err.message : String(err);
      if (/outside allowedroots|permission/i.test(message)) {
        return reply.status(403).send({ error: message });
      }
      if (/not found|enoent/i.test(message)) {
        return reply.status(404).send({ error: message });
      }
      throw err;
    }
  });

  app.post('/api/threads/:id/stop', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const thread = await services.store.getThread(auth.user.id, id);
    if (!thread) {
      return reply.status(404).send({ error: 'Thread not found.' });
    }
    if (thread.agentEngine.startsWith('acp:')) {
      await services.acpBridge.abortThread(auth.user.id, id, 'cancelled');
    } else {
      await services.piEngine.abortThread(auth.user.id, id, 'cancelled');
    }
    return { ok: true };
  });

  app.post('/api/threads/:threadId/plans/:planId/approve', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { threadId, planId } = request.params as { threadId: string; planId: string };
    const parsed = ApprovePlanSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Invalid plan approval payload' });
    }

    const mutationId = parsed.data?.clientMutationId;
    if (mutationId) {
      const cached = await services.store.getMutationResponse<Record<string, unknown>>(
        auth.user.id,
        `plan_approve:${threadId}:${planId}:${mutationId}`,
      );
      if (cached) {
        return cached;
      }
    }

    const existing = await services.store.getThread(auth.user.id, threadId);
    if (!existing) {
      return reply.status(404).send({ error: 'Thread not found.' });
    }

    const updated = await services.store.updateThread(auth.user.id, threadId, { mode: 'build' });
    if (!updated) {
      return reply.status(404).send({ error: 'Thread not found.' });
    }

    await services.eventHub.emitThreadEvent(auth.user.id, threadId, 'plan_approved', {
      planId,
      nextMode: 'build',
    });

    let runId: string | null = null;
    const autoContinue = parsed.data?.autoContinue !== false;
    const hasActiveRun = services.eventHub.getActiveRunByThread(auth.user.id, threadId) !== undefined;
    const isPaused = services.eventHub.isPausedAll(auth.user.id);

    if (autoContinue && !hasActiveRun && !isPaused) {
      const turnEngine = updated.agentEngine.startsWith('acp:')
        ? services.acpBridge
        : services.piEngine;
      const result = await turnEngine.startTurn({
        userId: auth.user.id,
        threadId,
        text: 'The plan is approved. Proceed to implement the approved plan step by step and verify your changes.',
        authorName: auth.user.username,
        mode: 'build',
        model: updated.model,
      });
      runId = result.runId;
    }

    const response = { mode: updated.mode, runId };
    if (mutationId) {
      await services.store.saveMutationResponse(
        auth.user.id,
        `plan_approve:${threadId}:${planId}:${mutationId}`,
        response,
      );
    }
    return response;
  });

  const handleResolveApproval = async (
    userId: string,
    approvalId: string,
    threadId: string | undefined,
    body: unknown,
  ) => {
    const parsed = ResolveApprovalSchema.safeParse(body);
    if (!parsed.success) {
      return {
        status: 400 as const,
        body: { error: parsed.error.issues[0]?.message ?? 'Invalid approval payload' },
      };
    }

    const mutationId = parsed.data.clientMutationId;
    if (mutationId) {
      const cached = await services.store.getMutationResponse<Record<string, unknown>>(
        userId,
        `approval:${approvalId}:${mutationId}`,
      );
      if (cached) {
        return { status: 200 as const, body: cached };
      }
    }

    const approval = await services.approvalGate.resolveApproval(userId, approvalId, {
      decision: parsed.data.decision,
      denyReason: parsed.data.denyReason,
      expectedCallHash: parsed.data.callHash,
      threadId,
    });
    if (!approval) {
      return { status: 404 as const, body: { error: 'Approval not found.' } };
    }

    const response = { approval };
    if (mutationId) {
      await services.store.saveMutationResponse(
        userId,
        `approval:${approvalId}:${mutationId}`,
        response,
      );
    }
    return { status: 200 as const, body: response };
  };

  app.post('/api/approvals/:id/resolve', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    try {
      const res = await handleResolveApproval(auth.user.id, id, undefined, request.body);
      return reply.status(res.status).send(res.body);
    } catch (err) {
      if (err instanceof StoreConflictError) {
        return reply.status(err.statusCode).send({ error: err.message });
      }
      throw err;
    }
  });

  app.post('/api/threads/:threadId/approvals/:id', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { threadId, id } = request.params as { threadId: string; id: string };
    try {
      const res = await handleResolveApproval(auth.user.id, id, threadId, request.body);
      return reply.status(res.status).send(res.body);
    } catch (err) {
      if (err instanceof StoreConflictError) {
        return reply.status(err.statusCode).send({ error: err.message });
      }
      throw err;
    }
  });
}
