import crypto from 'node:crypto';
import type {
  RunLogEntry,
  SecondOpinionReviewResult,
  ThreadChangesResponse,
  ThreadRecord,
  WorkspaceDiffResult,
} from '@cake/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { MOCK_MODEL_ID, MOCK_PROVIDER_ID, MOCK_REVIEW_MODEL_ID } from '../agent/pi-engine.js';
import { StoreConflictError, StoreNotFoundError } from '../db/store.js';
import {
  WorkerOfflineError,
  WorkerPolicyError,
  WorkerRpcError,
} from '../workers/gateway.js';
import { requireAuth, type HubServices } from './context.js';

const TakeSnapshotSchema = z
  .object({
    label: z.string().trim().min(1).max(200).optional(),
    turnNumber: z.number().int().nonnegative().nullable().optional(),
  })
  .optional();

const RestoreSnapshotSchema = z
  .object({
    rewindToSeq: z.number().int().nonnegative().optional(),
  })
  .optional();

const RevertFileSchema = z.object({
  path: z.string().trim().min(1).max(2000),
});

const RevertHunkSchema = z.object({
  path: z.string().trim().min(1).max(2000),
  patch: z.string().min(1).max(1_000_000),
});

const RunChecksSchema = z
  .object({
    command: z.string().trim().min(1).max(2000).optional(),
  })
  .optional();

const CommitChangesSchema = z.object({
  message: z.string().trim().min(1).max(4000),
  files: z.array(z.string().trim().min(1).max(2000)).optional(),
});

const ReviewChangesSchema = z
  .object({
    agentEngine: z.string().trim().min(1).max(64).optional(),
    model: z.string().trim().min(1).max(128).optional(),
  })
  .optional();

function formatDiffForReview(diff: WorkspaceDiffResult): string {
  if (diff.files.length === 0) {
    return '(No uncommitted workspace file changes detected.)';
  }
  const chunks: string[] = [];
  for (const file of diff.files.slice(0, 20)) {
    chunks.push(`### ${file.status} ${file.path} (+${file.added}/-${file.removed})`);
    for (const hunk of file.hunks.slice(0, 4)) {
      chunks.push(hunk.patch.slice(0, 2000));
    }
  }
  return chunks.join('\n').slice(0, 16_000);
}

function parseReviewOutcome(text: string): {
  readonly summary: string;
  readonly findings: string[];
  readonly passed: boolean | null;
} {
  const trimmed = text.trim();
  const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const findings: string[] = [];
  for (const line of lines) {
    const bulletMatch = /^(?:[-*]|\d+[.)])\s+(.+)$/.exec(line);
    if (bulletMatch?.[1]) {
      findings.push(bulletMatch[1].trim());
    }
  }

  let passed: boolean | null = null;
  if (/\bVERDICT\s*:\s*PASS\b/i.test(trimmed) || /^PASS\b/i.test(trimmed)) {
    passed = true;
  } else if (/\bVERDICT\s*:\s*FAIL\b/i.test(trimmed) || /^FAIL\b/i.test(trimmed)) {
    passed = false;
  } else if (findings.length > 0 && /\b(bug|vulnerab|regression|error|missing|issue)\b/i.test(trimmed)) {
    passed = false;
  }

  const summary =
    lines.find((l) => !/^(?:[-*]|\d+[.)])\s+/.test(l)) ??
    trimmed.slice(0, 300) ??
    'Review completed.';

  return { summary, findings, passed };
}

async function selectAlternativeReviewer(
  services: HubServices,
  userId: string,
  thread: ThreadRecord,
  requestedEngine?: string,
  requestedModel?: string,
): Promise<{ readonly reviewerEngine: string; readonly reviewerModel: string }> {
  const reviewerEngine = requestedEngine ?? 'pi';
  if (requestedModel) {
    return { reviewerEngine, reviewerModel: requestedModel };
  }

  const currentResolved = await services.piEngine.resolveModelRef(userId, thread.model);
  const currentRef = `${currentResolved.provider}/${currentResolved.modelId}`;

  const candidates: string[] = [];
  const keys = await services.store.listApiKeys(userId);
  const defaultByProvider: Record<string, string> = {
    anthropic: 'claude-sonnet-5-6',
    openai: 'gpt-5.4',
    google: 'gemini-3.6-flash',
    deepseek: 'deepseek-flash',
    'opencode-go': 'deepseek-v4.1-flash',
    openrouter: '~anthropic/claude-sonnet-latest',
  };
  for (const key of keys) {
    const modelId = defaultByProvider[key.provider];
    if (modelId) {
      candidates.push(`${key.provider}/${modelId}`);
    }
  }
  const endpoints = await services.store.listCustomEndpoints(userId);
  for (const ep of endpoints) {
    for (const m of ep.models) {
      candidates.push(`${ep.providerId}/${m}`);
    }
  }
  if (services.piEngine.enableMockModel) {
    candidates.push(`${MOCK_PROVIDER_ID}/${MOCK_REVIEW_MODEL_ID}`);
    candidates.push(`${MOCK_PROVIDER_ID}/${MOCK_MODEL_ID}`);
  }
  candidates.push(
    'openai/gpt-5.4',
    'anthropic/claude-sonnet-5-6',
    'google/gemini-3.6-flash',
    'opencode-go/deepseek-v4.1-flash',
  );

  const picked =
    candidates.find((c) => c !== currentRef && c !== thread.model) ??
    (currentRef === 'openai/gpt-5.4' ? 'anthropic/claude-sonnet-5-6' : 'openai/gpt-5.4');

  return { reviewerEngine, reviewerModel: picked };
}

const EMPTY_DIFF: WorkspaceDiffResult = {
  files: [],
  totalAdded: 0,
  totalRemoved: 0,
  truncated: false,
  skippedLargeFiles: [],
  isGitRepo: false,
  branch: null,
};

function handleChangesError(reply: FastifyReply, err: unknown) {
  if (err instanceof StoreNotFoundError) {
    return reply.status(404).send({ error: err.message });
  }
  if (err instanceof StoreConflictError) {
    return reply.status(err.statusCode).send({ error: err.message });
  }
  if (err instanceof WorkerOfflineError) {
    return reply.status(err.statusCode).send({ error: err.message, code: err.code });
  }
  if (err instanceof WorkerPolicyError) {
    return reply.status(err.statusCode).send({ error: err.message, code: err.code });
  }
  if (err instanceof WorkerRpcError) {
    return reply.status(err.statusCode).send({ error: err.message, code: err.code });
  }
  throw err;
}

async function requireThreadWithOnlineWorker(
  services: HubServices,
  userId: string,
  threadId: string,
): Promise<{ readonly thread: ThreadRecord; readonly workerId: string }> {
  const thread = await services.store.getThread(userId, threadId);
  if (!thread) {
    throw new StoreNotFoundError('Thread not found.');
  }
  if (!thread.environmentId || !services.workerGateway.isWorkerOnline(userId, thread.environmentId)) {
    throw new WorkerOfflineError('Thread does not have an online worker environment.');
  }
  return { thread, workerId: thread.environmentId };
}

export function registerChangesRoutes(app: FastifyInstance, services: HubServices): void {
  app.get('/api/threads/:id/changes', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const queryObj = request.query as { baseSha?: string };
    const baseSha =
      queryObj.baseSha && queryObj.baseSha.trim() !== '' ? queryObj.baseSha.trim() : undefined;

    const thread = await services.store.getThread(auth.user.id, id);
    if (!thread) {
      return reply.status(404).send({ error: 'Thread not found.' });
    }

    const workerId = thread.environmentId;
    const worker = workerId
      ? await services.workerGateway.getWorker(auth.user.id, workerId)
      : undefined;
    const online =
      workerId !== null && services.workerGateway.isWorkerOnline(auth.user.id, workerId);
    const lastCheck = services.workerGateway.getLastThreadCheck(auth.user.id, id);

    if (!workerId || !online) {
      const offlineResp: ThreadChangesResponse = {
        threadId: id,
        workerId: workerId ?? null,
        workerName: worker?.name ?? thread.environmentLabel ?? null,
        online: false,
        diff: EMPTY_DIFF,
        snapshots: [],
        lastCheck,
      };
      return offlineResp;
    }

    const workspacePath = thread.worktreePath ?? undefined;
    try {
      const [diff, snapshots] = await Promise.all([
        services.workerGateway.getWorkspaceDiff(auth.user.id, workerId, {
          ...(workspacePath !== undefined ? { workspacePath } : {}),
          ...(baseSha !== undefined ? { baseSha } : {}),
        }),
        services.workerGateway.listSnapshots(auth.user.id, workerId, {
          ...(workspacePath !== undefined ? { workspacePath } : {}),
        }),
      ]);

      const resp: ThreadChangesResponse = {
        threadId: id,
        workerId,
        workerName: worker?.name ?? thread.environmentLabel ?? null,
        online: true,
        diff,
        snapshots,
        lastCheck,
      };
      return resp;
    } catch (err) {
      if (err instanceof WorkerOfflineError) {
        const offlineResp: ThreadChangesResponse = {
          threadId: id,
          workerId,
          workerName: worker?.name ?? thread.environmentLabel ?? null,
          online: false,
          diff: EMPTY_DIFF,
          snapshots: [],
          lastCheck,
        };
        return offlineResp;
      }
      return handleChangesError(reply, err);
    }
  });

  app.post('/api/threads/:id/snapshots', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const parsed = TakeSnapshotSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid snapshot payload' });
    }

    try {
      const { thread, workerId } = await requireThreadWithOnlineWorker(services, auth.user.id, id);
      const workspacePath = thread.worktreePath ?? undefined;
      const snapshot = await services.workerGateway.takeSnapshot(auth.user.id, workerId, {
        label: parsed.data?.label ?? 'Manual snapshot',
        threadId: id,
        ...(parsed.data?.turnNumber !== undefined ? { turnNumber: parsed.data.turnNumber } : {}),
        ...(workspacePath !== undefined ? { workspacePath } : {}),
      });
      return { snapshot };
    } catch (err) {
      return handleChangesError(reply, err);
    }
  });

  app.post('/api/threads/:id/snapshots/:sha/restore', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id, sha } = request.params as { id: string; sha: string };
    if (!sha || sha.trim() === '') {
      return reply.status(400).send({ error: 'Snapshot SHA is required.' });
    }
    const parsed = RestoreSnapshotSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid restore payload' });
    }

    try {
      const { thread, workerId } = await requireThreadWithOnlineWorker(services, auth.user.id, id);
      const workspacePath = thread.worktreePath ?? undefined;
      const result = await services.workerGateway.restoreSnapshot(auth.user.id, workerId, {
        sha: sha.trim(),
        threadId: id,
        ...(workspacePath !== undefined ? { workspacePath } : {}),
      });

      const rewindToSeq = parsed.data?.rewindToSeq;
      let deletedEventsCount: number | undefined;
      if (rewindToSeq !== undefined) {
        deletedEventsCount = await services.store.deleteThreadEventsAfterSeq(
          auth.user.id,
          id,
          rewindToSeq,
        );
        services.eventHub.broadcastControl(auth.user.id, 'thread_rewound', {
          threadId: id,
          rewindToSeq,
        });
      }

      return {
        undoSnapshot: result.undoSnapshot ?? null,
        restoredSha: result.restoredSha,
        ...(rewindToSeq !== undefined
          ? {
              rewindToSeq,
              deletedEventsCount,
              rewoundEventsCount: deletedEventsCount,
            }
          : {}),
      };
    } catch (err) {
      return handleChangesError(reply, err);
    }
  });

  app.post('/api/threads/:id/changes/revert-file', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const parsed = RevertFileSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid revert-file payload' });
    }

    try {
      const { thread, workerId } = await requireThreadWithOnlineWorker(services, auth.user.id, id);
      const workspacePath = thread.worktreePath ?? undefined;
      const result = await services.workerGateway.revertFile(auth.user.id, workerId, {
        filePath: parsed.data.path,
        threadId: id,
        ...(workspacePath !== undefined ? { workspacePath } : {}),
      });
      return { undoSnapshot: result.undoSnapshot ?? null };
    } catch (err) {
      return handleChangesError(reply, err);
    }
  });

  app.post('/api/threads/:id/changes/revert-hunk', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const parsed = RevertHunkSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid revert-hunk payload' });
    }

    try {
      const { thread, workerId } = await requireThreadWithOnlineWorker(services, auth.user.id, id);
      const workspacePath = thread.worktreePath ?? undefined;
      const result = await services.workerGateway.revertHunk(auth.user.id, workerId, {
        filePath: parsed.data.path,
        patch: parsed.data.patch,
        threadId: id,
        ...(workspacePath !== undefined ? { workspacePath } : {}),
      });
      return { undoSnapshot: result.undoSnapshot ?? null };
    } catch (err) {
      return handleChangesError(reply, err);
    }
  });

  app.post('/api/threads/:id/changes/checks', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const parsed = RunChecksSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid checks payload' });
    }

    try {
      const { thread, workerId } = await requireThreadWithOnlineWorker(services, auth.user.id, id);
      const workspacePath = thread.worktreePath ?? undefined;
      const check = await services.workerGateway.runChecks(auth.user.id, workerId, {
        ...(parsed.data?.command !== undefined ? { command: parsed.data.command } : {}),
        ...(workspacePath !== undefined ? { workspacePath } : {}),
        threadId: id,
      });

      const run: RunLogEntry = {
        runId: `chk_${crypto.randomUUID()}`,
        timestamp: check.ranAt || new Date().toISOString(),
        threadId: id,
        userId: auth.user.id,
        taskType: 'check',
        agent: thread.agentEngine,
        model: thread.model,
        environment: thread.environmentLabel ?? workerId,
        mode: thread.mode,
        durationMs: check.durationMs,
        tokensIn: 0,
        tokensCacheRead: 0,
        tokensOut: 0,
        costUsd: 0,
        outcome: check.passed ? 'pass' : 'fail',
        verificationTier: 'deterministic',
        verifiedBy: `checks:exit-${check.exitCode}`,
        lessonsApplied: [],
      };
      await services.runsLogger.recordRun(run);

      return { check, run };
    } catch (err) {
      return handleChangesError(reply, err);
    }
  });

  app.post('/api/threads/:id/changes/commit', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const parsed = CommitChangesSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid commit payload' });
    }

    try {
      const { thread, workerId } = await requireThreadWithOnlineWorker(services, auth.user.id, id);
      const workspacePath = thread.worktreePath ?? undefined;
      const result = await services.workerGateway.commitChanges(auth.user.id, workerId, {
        message: parsed.data.message,
        ...(parsed.data.files !== undefined ? { files: parsed.data.files } : {}),
        threadId: id,
        ...(workspacePath !== undefined ? { workspacePath } : {}),
      });
      return {
        sha: result.sha,
        summary: result.summary,
        snapshot: result.snapshot ?? null,
      };
    } catch (err) {
      return handleChangesError(reply, err);
    }
  });

  app.post('/api/threads/:id/changes/review', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const parsed = ReviewChangesSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid review payload' });
    }

    const thread = await services.store.getThread(auth.user.id, id);
    if (!thread) {
      return reply.status(404).send({ error: 'Thread not found.' });
    }

    let diff: WorkspaceDiffResult = EMPTY_DIFF;
    if (thread.environmentId && services.workerGateway.isWorkerOnline(auth.user.id, thread.environmentId)) {
      try {
        diff = await services.workerGateway.getWorkspaceDiff(auth.user.id, thread.environmentId, {
          ...(thread.worktreePath ? { workspacePath: thread.worktreePath } : {}),
        });
      } catch {
        diff = EMPTY_DIFF;
      }
    }

    let scopeContent = '';
    if (thread.projectId) {
      const project = await services.store.getProject(auth.user.id, thread.projectId);
      if (project) {
        scopeContent =
          (await services.knowledgeTree.readFile(auth.user.id, `project/${project.slug}/scope.md`)) ??
          '';
      }
    }

    const { reviewerEngine, reviewerModel } = await selectAlternativeReviewer(
      services,
      auth.user.id,
      thread,
      parsed.data?.agentEngine,
      parsed.data?.model,
    );

    const reviewThread = await services.store.createThread(auth.user.id, {
      title: `Second opinion: ${thread.title}`,
      projectId: thread.projectId,
      environmentId: thread.environmentId,
      environmentLabel: thread.environmentLabel,
      worktreePath: thread.worktreePath ?? null,
      agentEngine: reviewerEngine,
      model: reviewerModel,
      mode: 'plan',
      permissionMode: 'ask',
    });

    const promptParts = [
      'Perform a skeptical adversarial second-opinion code & scope review (read-only).',
      'Look for bugs, security/isolation gaps, missing edge cases, and scope drift.',
      'Start with `VERDICT: PASS` or `VERDICT: FAIL`, followed by a brief summary and bulleted findings.',
      scopeContent.trim() ? `\n## Project Scope\n${scopeContent.trim()}` : '',
      `\n## Workspace Diff\n${formatDiffForReview(diff)}`,
    ].filter(Boolean);

    const turnEngine = reviewerEngine.startsWith('acp:')
      ? services.acpBridge
      : services.piEngine;

    const startRes = await turnEngine.startTurn({
      userId: auth.user.id,
      threadId: reviewThread.id,
      text: promptParts.join('\n'),
      authorName: auth.user.username,
      mode: 'plan',
      model: reviewerModel,
      ...(turnEngine === services.piEngine ? { taskType: 'security-audit' } : {}),
    });

    // Wait briefly for the review turn to settle so the HTTP endpoint returns complete findings.
    const deadline = Date.now() + 15_000;
    let assistantText = '';
    let failedError: string | undefined;
    for (;;) {
      const events = await services.store.listThreadEvents(auth.user.id, reviewThread.id);
      const assistantEvt = events.find(
        (e) => e.type === 'assistant_message' && e.payload.runId === startRes.runId,
      );
      if (assistantEvt && assistantEvt.type === 'assistant_message') {
        assistantText = assistantEvt.payload.text;
      }
      const completedEvt = events.find(
        (e) => e.type === 'run_completed' && e.payload.runId === startRes.runId,
      );
      const failedEvt = events.find(
        (e) => e.type === 'run_failed' && e.payload.runId === startRes.runId,
      );
      if (failedEvt && failedEvt.type === 'run_failed') {
        failedError = failedEvt.payload.error;
        break;
      }
      if (completedEvt || Date.now() >= deadline) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }

    const parsedOutcome = failedError
      ? { summary: failedError, findings: [failedError], passed: false as boolean | null }
      : parseReviewOutcome(assistantText);

    const result: SecondOpinionReviewResult = {
      reviewThreadId: reviewThread.id,
      reviewerEngine,
      reviewerModel,
      runId: startRes.runId,
      summary: parsedOutcome.summary,
      findings: parsedOutcome.findings,
      passed: parsedOutcome.passed,
    };
    return result;
  });
}
