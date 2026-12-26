import crypto from 'node:crypto';
import path from 'node:path';
import type {
  AcpAgentId,
  AgentMode,
  PermissionMode,
  RunOutcome,
  ThreadEvent,
  WorkerRecord,
} from '@cake/shared';
import type { RunsLogger } from '../agent/runs-log.js';
import type { StartTurnResult } from '../agent/pi-engine.js';
import { StoreConflictError, StoreNotFoundError, type HubStore } from '../db/store.js';
import type { EventStreamHub } from '../events/stream.js';
import type { WebPushService } from '../push/web-push.js';
import type { ApprovalGate } from '../security/approval-gate.js';
import type { GrantAxis } from '../security/permissions.js';
import type { WorkerGateway } from './gateway.js';

export type { AcpAgentId };

const VALID_ACP_AGENTS = new Set<AcpAgentId>([
  'opencode',
  'claude',
  'gemini',
  'agy',
  'codex',
  'copilot',
  'grok',
]);
const ACP_INIT_TIMEOUT_MS = 30_000;
const ACP_PROMPT_IDLE_TIMEOUT_MS = 10 * 60_000;
const ACP_PROMPT_MAX_TIMEOUT_MS = 60 * 60_000;
const WARM_SESSION_IDLE_TTL_MS = 30 * 60_000;
const PRIOR_CONTEXT_MAX_TURNS = 6;
const PRIOR_CONTEXT_MAX_CHARS = 6_000;

class AcpRpcError extends Error {
  readonly code: number | undefined;

  constructor(message: string, code?: number) {
    super(message);
    this.name = 'AcpRpcError';
    this.code = code;
  }
}

function isUnsupportedAcpMethodError(err: unknown): boolean {
  if (!(err instanceof AcpRpcError)) {
    return false;
  }
  if (err.code === -32601) {
    return true;
  }
  return /method not found|unsupported|not supported|not implemented|unknown method/i.test(
    err.message,
  );
}

function shouldForwardModel(model: string): boolean {
  const trimmed = model.trim();
  return trimmed.length > 0 && trimmed !== 'auto' && !trimmed.endsWith('/default');
}

function estimateTokens(chars: number): number {
  return chars > 0 ? Math.ceil(chars / 4) : 0;
}

function readFiniteNumber(obj: Record<string, unknown>, keys: readonly string[]): number | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
      return val;
    }
  }
  return undefined;
}

function extractAcpUsage(result: unknown): {
  tokensIn?: number;
  tokensOut?: number;
  tokensCacheRead?: number;
  costUsd?: number;
} {
  if (!result || typeof result !== 'object') {
    return {};
  }
  const rec = result as Record<string, unknown>;
  const meta =
    rec._meta && typeof rec._meta === 'object' ? (rec._meta as Record<string, unknown>) : undefined;
  const usage =
    rec.usage && typeof rec.usage === 'object'
      ? (rec.usage as Record<string, unknown>)
      : meta?.usage && typeof meta.usage === 'object'
        ? (meta.usage as Record<string, unknown>)
        : undefined;
  if (!usage) {
    return {};
  }
  const tokensIn = readFiniteNumber(usage, ['inputTokens', 'input_tokens', 'promptTokens', 'prompt_tokens']);
  const tokensOut = readFiniteNumber(usage, ['outputTokens', 'output_tokens', 'completionTokens', 'completion_tokens']);
  const tokensCacheRead = readFiniteNumber(usage, ['cacheReadTokens', 'cache_read_input_tokens', 'cachedTokens']);
  const costUsd = readFiniteNumber(usage, ['costUsd', 'totalCostUsd', 'total_cost_usd']);
  return {
    ...(tokensIn !== undefined ? { tokensIn } : {}),
    ...(tokensOut !== undefined ? { tokensOut } : {}),
    ...(tokensCacheRead !== undefined ? { tokensCacheRead } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
  };
}

function buildPriorContextSummary(
  events: readonly ThreadEvent[],
  beforeSeq: number,
): string | null {
  const relevant = events.filter(
    (
      e,
    ): e is Extract<ThreadEvent, { type: 'user_message' | 'assistant_message' }> =>
      e.seq < beforeSeq &&
      (e.type === 'user_message' || e.type === 'assistant_message'),
  );
  if (relevant.length === 0) {
    return null;
  }

  const recent = relevant.slice(-(PRIOR_CONTEXT_MAX_TURNS * 2));
  const formatted: string[] = [];
  for (const evt of recent) {
    const text = evt.payload.text.trim();
    if (!text) {
      continue;
    }
    const speaker = evt.type === 'user_message' ? 'User' : 'Assistant';
    formatted.push(`${speaker}: ${text}`);
  }
  if (formatted.length === 0) {
    return null;
  }

  const selected: string[] = [];
  let totalChars = 0;
  for (let i = formatted.length - 1; i >= 0; i -= 1) {
    const entry = formatted[i]!;
    const sepLen = selected.length > 0 ? 2 : 0;
    if (totalChars + sepLen + entry.length <= PRIOR_CONTEXT_MAX_CHARS) {
      selected.push(entry);
      totalChars += sepLen + entry.length;
    } else if (selected.length === 0) {
      selected.push(`${entry.slice(0, PRIOR_CONTEXT_MAX_CHARS - 3)}...`);
      break;
    } else {
      break;
    }
  }

  selected.reverse();
  return `Prior conversation context:\n${selected.join('\n\n')}`;
}

export interface AcpBridgeOptions {
  readonly store: HubStore;
  readonly runsLogger: RunsLogger;
  readonly eventHub: EventStreamHub;
  readonly workerGateway: WorkerGateway;
  readonly approvalGate: ApprovalGate;
  readonly webPush?: WebPushService | undefined;
}

interface PendingJsonRpc {
  readonly method: string;
  readonly resolve: (result: unknown) => void;
  readonly reject: (err: Error) => void;
  timer: NodeJS.Timeout;
  readonly maxTimer: NodeJS.Timeout | undefined;
  readonly idleTimeoutMs: number;
  readonly resetOnActivity: boolean;
}

interface WarmAcpSession {
  readonly userId: string;
  readonly threadId: string;
  readonly workerId: string;
  readonly acpSessionId: string;
  readonly remoteSessionId: string;
  readonly agentId: AcpAgentId;
  model: string;
  mode: AgentMode;
  readonly cwd: string;
  nextRpcId: number;
  idleTimer: NodeJS.Timeout | null;
  lastUsedAt: number;
  alive: boolean;
  activeTurn: ActiveAcpTurnState | null;
}

interface AcpSessionListenerHolder {
  activeTurn: ActiveAcpTurnState | null;
  warm: WarmAcpSession | null;
}

interface ActiveAcpTurnState {
  readonly runId: string;
  acpSessionId: string;
  readonly userId: string;
  readonly threadId: string;
  readonly projectId: string | null;
  readonly userEventSeq: number;
  readonly workerId: string;
  readonly workerName: string;
  readonly agentEngine: string;
  readonly agentId: AcpAgentId;
  readonly model: string;
  readonly mode: AgentMode;
  readonly permissionMode: PermissionMode;
  readonly startedAtMs: number;
  readonly assistantMessageId: string;
  nextRpcId: number;
  remoteSessionId: string | undefined;
  accumulatedText: string;
  pendingThought: string;
  promptChars: number;
  thoughtChars: number;
  toolArgsChars: number;
  toolResultChars: number;
  explicitTokensIn: number | undefined;
  explicitTokensOut: number | undefined;
  explicitTokensCacheRead: number | undefined;
  explicitCostUsd: number | undefined;
  readonly toolNamesByCallId: Map<string, string>;
  readonly pendingRpcs: Map<number, PendingJsonRpc>;
  readonly abortController: AbortController;
  rpcQueue: Promise<void>;
  abortReason: 'paused' | 'cancelled' | null;
  settled: boolean;
  readonly resolveSettled: () => void;
  readonly settledPromise: Promise<void>;
}

function parseAcpAgentId(agentEngine: string): AcpAgentId | null {
  if (!agentEngine.startsWith('acp:')) {
    return null;
  }
  const raw = agentEngine.slice(4).trim().toLowerCase() as AcpAgentId;
  return VALID_ACP_AGENTS.has(raw) ? raw : null;
}

function isAcpBinaryAllowed(worker: WorkerRecord, agentId: AcpAgentId): boolean {
  const allowedByPolicy = worker.localPolicy.allowedAcpBinaries.some((entry) => {
    const normalized = entry.replace(/\\/g, '/');
    const base = path.posix.basename(normalized).replace(/\.exe$/i, '').toLowerCase();
    return base === agentId || entry.trim().toLowerCase() === agentId;
  });
  if (!allowedByPolicy) {
    return false;
  }
  const detected = worker.acpAgents.find((a) => a.id === agentId);
  if (detected && !detected.available) {
    return false;
  }
  return true;
}

function extractTextFromContentBlock(block: unknown): string {
  if (!block || typeof block !== 'object') {
    return '';
  }
  const rec = block as Record<string, unknown>;
  if (rec.type === 'text' && typeof rec.text === 'string') {
    return rec.text;
  }
  return '';
}

function extractToolOutputText(update: Record<string, unknown>): string {
  if (typeof update.rawOutput === 'string') {
    return update.rawOutput;
  }
  if (update.rawOutput !== undefined && update.rawOutput !== null) {
    return JSON.stringify(update.rawOutput);
  }
  if (Array.isArray(update.content)) {
    const parts: string[] = [];
    for (const item of update.content) {
      if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        if (obj.content) {
          const text = extractTextFromContentBlock(obj.content);
          if (text) parts.push(text);
        } else {
          const text = extractTextFromContentBlock(obj);
          if (text) parts.push(text);
        }
      }
    }
    return parts.join('\n');
  }
  return '';
}

function mapToolKindToGrant(kind: unknown): GrantAxis {
  if (kind === 'read' || kind === 'search' || kind === 'fetch') {
    return 'read';
  }
  if (kind === 'edit' || kind === 'delete' || kind === 'move') {
    return 'write';
  }
  return 'execute';
}

/**
 * Bridges external ACP CLI agents (`opencode`, `claude`, `gemini`, `agy`, `codex`, `copilot`, `grok`)
 * running on a user's connected worker over the `/ws/worker` relay using JSON-RPC 2.0 ACP v1.
 */
export class AcpBridge {
  readonly #store: HubStore;
  readonly #runsLogger: RunsLogger;
  readonly #eventHub: EventStreamHub;
  readonly #workerGateway: WorkerGateway;
  readonly #approvalGate: ApprovalGate;
  readonly #webPush: WebPushService | undefined;
  readonly #activeTurnsByThread = new Map<string, ActiveAcpTurnState>();
  /** Ended turns that are still storing their last events and `runs.jsonl` line. `close()` waits for them. */
  readonly #finalizingTurns = new Set<Promise<void>>();
  readonly #warmSessions = new Map<string, WarmAcpSession>();
  readonly #startingThreads = new Set<string>();

  constructor(options: AcpBridgeOptions) {
    this.#store = options.store;
    this.#runsLogger = options.runsLogger;
    this.#eventHub = options.eventHub;
    this.#workerGateway = options.workerGateway;
    this.#approvalGate = options.approvalGate;
    this.#webPush = options.webPush;
  }

  async close(): Promise<void> {
    for (const state of [...this.#activeTurnsByThread.values()]) {
      await this.abortThread(state.userId, state.threadId, 'cancelled').catch(() => undefined);
    }
    this.#activeTurnsByThread.clear();
    for (const threadId of [...this.#warmSessions.keys()]) {
      this.#evictWarmSession(threadId, 'hub_closing');
    }
    await Promise.allSettled([...this.#finalizingTurns]);
  }

  async startTurn(input: {
    readonly userId: string;
    readonly threadId: string;
    readonly text: string;
    readonly authorName?: string | undefined;
    readonly mode?: AgentMode | undefined;
    readonly model?: string | undefined;
  }): Promise<StartTurnResult> {
    if (this.#eventHub.isPausedAll(input.userId)) {
      throw new StoreConflictError(
        'All runs are currently paused. Resume before sending a message.',
        409,
      );
    }

    const thread = await this.#store.getThread(input.userId, input.threadId);
    if (!thread) {
      throw new StoreNotFoundError('Thread not found.');
    }

    if (
      this.#startingThreads.has(input.threadId) ||
      this.#eventHub.getActiveRunByThread(input.userId, input.threadId) ||
      this.#activeTurnsByThread.has(input.threadId)
    ) {
      throw new StoreConflictError('Thread already has an active run.', 409);
    }

    this.#startingThreads.add(input.threadId);
    try {
      const effectiveMode = input.mode ?? thread.mode;
      const effectiveModel = input.model ?? thread.model;
      const runId = `run_${crypto.randomUUID()}`;

      const userEvent = await this.#eventHub.emitThreadEvent(
        input.userId,
        input.threadId,
        'user_message',
        {
          messageId: `msg_${crypto.randomUUID()}`,
          text: input.text,
          ...(input.authorName ? { authorName: input.authorName } : {}),
        },
      );

      if (effectiveMode !== thread.mode) {
        await this.#eventHub.emitThreadEvent(input.userId, input.threadId, 'mode_changed', {
          previousMode: thread.mode,
          mode: effectiveMode,
          permissionMode: thread.permissionMode,
        });
      }

      const agentId = parseAcpAgentId(thread.agentEngine);
      if (!agentId) {
        return await this.#failImmediately({
          runId,
          userId: input.userId,
          threadId: input.threadId,
          projectId: thread.projectId,
          agentEngine: thread.agentEngine,
          model: effectiveModel,
          mode: effectiveMode,
          environment: thread.environmentLabel ?? 'none',
          userEvent,
          error: `Unsupported ACP engine '${thread.agentEngine}'.`,
        });
      }

      const workerId = thread.environmentId;
      if (!workerId) {
        return await this.#failImmediately({
          runId,
          userId: input.userId,
          threadId: input.threadId,
          projectId: thread.projectId,
          agentEngine: thread.agentEngine,
          model: effectiveModel,
          mode: effectiveMode,
          environment: 'none',
          userEvent,
          error: `ACP agent '${agentId}' requires a connected worker environment.`,
        });
      }

      const worker = await this.#store.getWorker(input.userId, workerId);
      if (!worker) {
        return await this.#failImmediately({
          runId,
          userId: input.userId,
          threadId: input.threadId,
          projectId: thread.projectId,
          agentEngine: thread.agentEngine,
          model: effectiveModel,
          mode: effectiveMode,
          environment: thread.environmentLabel ?? workerId,
          userEvent,
          error: 'Target worker environment was not found.',
        });
      }

      if (!this.#workerGateway.isWorkerOnline(input.userId, worker.id)) {
        return await this.#failImmediately({
          runId,
          userId: input.userId,
          threadId: input.threadId,
          projectId: thread.projectId,
          agentEngine: thread.agentEngine,
          model: effectiveModel,
          mode: effectiveMode,
          environment: worker.name,
          userEvent,
          error: `Worker '${worker.name}' is offline.`,
        });
      }

      if (!isAcpBinaryAllowed(worker, agentId)) {
        return await this.#failImmediately({
          runId,
          userId: input.userId,
          threadId: input.threadId,
          projectId: thread.projectId,
          agentEngine: thread.agentEngine,
          model: effectiveModel,
          mode: effectiveMode,
          environment: worker.name,
          userEvent,
          error: `ACP binary '${agentId}' is not allowed or unavailable on worker '${worker.name}'.`,
        });
      }

      await this.#store.updateThread(input.userId, input.threadId, {
        mode: effectiveMode,
        model: effectiveModel,
        environmentLabel: worker.name,
        status: 'running',
      });

      const project = thread.projectId
        ? await this.#store.getProject(input.userId, thread.projectId)
        : undefined;
      const cwd = thread.worktreePath ?? project?.workspacePath ?? worker.rootPath;

      const existingWarm = this.#warmSessions.get(input.threadId);
      const canReuseWarm =
        existingWarm !== undefined &&
        existingWarm.alive &&
        existingWarm.userId === input.userId &&
        existingWarm.workerId === worker.id &&
        existingWarm.agentId === agentId &&
        existingWarm.cwd === cwd;

      if (existingWarm && !canReuseWarm) {
        this.#evictWarmSession(input.threadId, 'session_replaced');
      }

      let resolveSettled = (): void => {};
      const settledPromise = new Promise<void>((resolve) => {
        resolveSettled = resolve;
      });

      const abortController = new AbortController();
      const acpSessionId = canReuseWarm
        ? existingWarm.acpSessionId
        : `acp_${crypto.randomUUID()}`;
      const state: ActiveAcpTurnState = {
        runId,
        acpSessionId,
        userId: input.userId,
        threadId: input.threadId,
        projectId: thread.projectId,
        userEventSeq: userEvent.seq,
        workerId: worker.id,
        workerName: worker.name,
        agentEngine: thread.agentEngine,
        agentId,
        model: effectiveModel,
        mode: effectiveMode,
        permissionMode: thread.permissionMode,
        startedAtMs: Date.now(),
        assistantMessageId: `msg_${crypto.randomUUID()}`,
        nextRpcId: canReuseWarm ? existingWarm.nextRpcId : 1,
        remoteSessionId: canReuseWarm ? existingWarm.remoteSessionId : undefined,
        accumulatedText: '',
        pendingThought: '',
        promptChars: input.text.length,
        thoughtChars: 0,
        toolArgsChars: 0,
        toolResultChars: 0,
        explicitTokensIn: undefined,
        explicitTokensOut: undefined,
        explicitTokensCacheRead: undefined,
        explicitCostUsd: undefined,
        toolNamesByCallId: new Map(),
        pendingRpcs: new Map(),
        abortController,
        rpcQueue: Promise.resolve(),
        abortReason: null,
        settled: false,
        resolveSettled,
        settledPromise,
      };

      this.#activeTurnsByThread.set(input.threadId, state);

      await this.#eventHub.emitThreadEvent(input.userId, input.threadId, 'run_started', {
        runId,
        agentEngine: thread.agentEngine,
        model: effectiveModel,
        mode: effectiveMode,
      });

      this.#eventHub.registerActiveRun({
        runId,
        userId: input.userId,
        threadId: input.threadId,
        title: thread.title,
        status: 'running',
        step: `Running ${agentId} on ${worker.name}`,
        startedAt: new Date(state.startedAtMs).toISOString(),
        pausedAt: null,
        abortController,
      });

      void this.#executeAcpTurn(
        state,
        cwd,
        input.text,
        canReuseWarm ? existingWarm : undefined,
      );

      return { runId, userEvent, failedImmediately: false };
    } finally {
      this.#startingThreads.delete(input.threadId);
    }
  }

  async abortThread(
    userId: string,
    threadId: string,
    reason: 'paused' | 'cancelled',
  ): Promise<boolean> {
    const state = this.#activeTurnsByThread.get(threadId);
    if (!state || state.userId !== userId || state.settled) {
      const warm = this.#warmSessions.get(threadId);
      if (warm && warm.userId === userId) {
        this.#evictWarmSession(threadId, reason);
        return true;
      }
      return false;
    }

    state.abortReason = reason;
    state.abortController.abort(new Error(`ACP turn ${reason}`));
    await this.#approvalGate.cancelThreadWaiters(threadId, `ACP turn ${reason}`);

    if (state.remoteSessionId) {
      this.#workerGateway.sendAcpRpc(state.workerId, state.acpSessionId, {
        jsonrpc: '2.0',
        method: 'session/cancel',
        params: { sessionId: state.remoteSessionId },
      });
    }

    this.#evictWarmSession(threadId, reason);
    this.#workerGateway.killAcpSession(state.workerId, state.acpSessionId, reason);
    this.#rejectAllPendingRpcs(state, new Error(`ACP turn ${reason}`));

    await Promise.race([
      state.settledPromise,
      new Promise<void>((resolve) => setTimeout(resolve, 250)),
    ]);

    if (!state.settled) {
      await this.#finalizeTurn(state, {
        outcome: reason === 'paused' ? 'paused' : 'cancelled',
        error: undefined,
      });
    }
    return true;
  }

  async pauseAllForUser(userId: string): Promise<string[]> {
    this.#eventHub.setPausedAll(userId, true);
    await this.#approvalGate.cancelUserWaiters(userId, 'Paused via Pause All');
    const matching = [...this.#activeTurnsByThread.values()].filter(
      (s) => s.userId === userId && !s.settled,
    );
    const runIds = matching.map((s) => s.runId);
    await Promise.all(matching.map((s) => this.abortThread(userId, s.threadId, 'paused')));
    for (const [threadId, warm] of [...this.#warmSessions.entries()]) {
      if (warm.userId === userId) {
        this.#evictWarmSession(threadId, 'paused');
      }
    }
    return runIds;
  }

  async #failImmediately(input: {
    readonly runId: string;
    readonly userId: string;
    readonly threadId: string;
    readonly projectId: string | null;
    readonly agentEngine: string;
    readonly model: string;
    readonly mode: AgentMode;
    readonly environment: string;
    readonly userEvent: ThreadEvent;
    readonly error: string;
  }): Promise<StartTurnResult> {
    await this.#eventHub.emitThreadEvent(input.userId, input.threadId, 'run_failed', {
      runId: input.runId,
      error: input.error,
    });
    void this.#webPush
      ?.notify(input.userId, 'run_failed', {
        threadId: input.threadId,
        title: `Run failed (${input.agentEngine})`,
        body: input.error,
      })
      .catch(() => undefined);
    await this.#store.updateThread(input.userId, input.threadId, {
      mode: input.mode,
      model: input.model,
      status: 'failed',
    });
    await this.#runsLogger.recordRun({
      runId: input.runId,
      timestamp: new Date().toISOString(),
      threadId: input.threadId,
      userId: input.userId,
      ...(input.projectId ? { projectId: input.projectId } : {}),
      taskType: input.mode,
      agent: input.agentEngine,
      model: input.model,
      environment: input.environment,
      mode: input.mode,
      durationMs: 0,
      tokensIn: 0,
      tokensCacheRead: 0,
      tokensOut: 0,
      costUsd: 0,
      outcome: 'fail',
      verificationTier: 'unverified',
      verifiedBy: null,
      lessonsApplied: [],
    });
    return { runId: input.runId, userEvent: input.userEvent, failedImmediately: true };
  }

  #evictWarmSession(threadId: string, reason: string): void {
    const warm = this.#warmSessions.get(threadId);
    if (!warm) {
      return;
    }
    this.#warmSessions.delete(threadId);
    warm.alive = false;
    warm.activeTurn = null;
    if (warm.idleTimer) {
      clearTimeout(warm.idleTimer);
      warm.idleTimer = null;
    }
    this.#workerGateway.killAcpSession(warm.workerId, warm.acpSessionId, reason);
  }

  #scheduleWarmIdleTimer(warm: WarmAcpSession): void {
    if (warm.idleTimer) {
      clearTimeout(warm.idleTimer);
    }
    warm.lastUsedAt = Date.now();
    warm.idleTimer = setTimeout(() => {
      if (this.#warmSessions.get(warm.threadId) === warm) {
        this.#evictWarmSession(warm.threadId, 'idle_timeout');
      }
    }, WARM_SESSION_IDLE_TTL_MS);
    warm.idleTimer.unref();
  }

  async #trySetSessionModel(state: ActiveAcpTurnState, model: string): Promise<void> {
    if (!state.remoteSessionId || !shouldForwardModel(model)) {
      return;
    }
    try {
      await this.#sendRpcRequest(
        state,
        'session/set_model',
        { sessionId: state.remoteSessionId, modelId: model },
        { timeoutMs: ACP_INIT_TIMEOUT_MS },
      );
    } catch (err) {
      if (!isUnsupportedAcpMethodError(err)) {
        throw err;
      }
    }
  }

  async #trySetSessionMode(state: ActiveAcpTurnState, mode: AgentMode): Promise<void> {
    if (!state.remoteSessionId) {
      return;
    }
    try {
      await this.#sendRpcRequest(
        state,
        'session/set_mode',
        { sessionId: state.remoteSessionId, modeId: mode },
        { timeoutMs: ACP_INIT_TIMEOUT_MS },
      );
    } catch (err) {
      if (!isUnsupportedAcpMethodError(err)) {
        throw err;
      }
    }
  }

  async #executeAcpTurn(
    state: ActiveAcpTurnState,
    cwd: string,
    promptText: string,
    reusedWarm?: WarmAcpSession,
  ): Promise<void> {
    let warm: WarmAcpSession | undefined = reusedWarm;
    let listenerHolder: AcpSessionListenerHolder | undefined;
    let keepWarm = false;

    try {
      let effectivePromptText = promptText;

      if (warm) {
        if (warm.idleTimer) {
          clearTimeout(warm.idleTimer);
          warm.idleTimer = null;
        }
        warm.activeTurn = state;
        state.remoteSessionId = warm.remoteSessionId;
        state.acpSessionId = warm.acpSessionId;

        if (state.model !== warm.model) {
          await this.#trySetSessionModel(state, state.model);
          warm.model = state.model;
        }
        if (state.mode !== warm.mode) {
          await this.#trySetSessionMode(state, state.mode);
          warm.mode = state.mode;
        }
      } else {
        const priorEvents = await this.#store
          .listThreadEvents(state.userId, state.threadId)
          .catch(() => [] as ThreadEvent[]);
        const priorContext = buildPriorContextSummary(priorEvents, state.userEventSeq);
        if (priorContext) {
          effectivePromptText = `${priorContext}\n\nCurrent request:\n${promptText}`;
        }

        const holder: AcpSessionListenerHolder = {
          activeTurn: state,
          warm: null,
        };
        listenerHolder = holder;

        await this.#workerGateway.spawnAcpSession(
          state.userId,
          state.workerId,
          state.acpSessionId,
          state.agentId,
          cwd,
          {
            onRpc: (jsonRpc) => {
              const turn = holder.warm ? holder.warm.activeTurn : holder.activeTurn;
              if (!turn) {
                return;
              }
              turn.rpcQueue = turn.rpcQueue
                .then(() => this.#handleIncomingRpc(turn, jsonRpc))
                .catch(() => undefined);
            },
            onClosed: (reason) => {
              const activeTurn = holder.warm ? holder.warm.activeTurn : holder.activeTurn;
              if (holder.warm) {
                holder.warm.alive = false;
                if (holder.warm.idleTimer) {
                  clearTimeout(holder.warm.idleTimer);
                  holder.warm.idleTimer = null;
                }
                if (this.#warmSessions.get(state.threadId) === holder.warm) {
                  this.#warmSessions.delete(state.threadId);
                }
              }
              if (activeTurn) {
                this.#rejectAllPendingRpcs(
                  activeTurn,
                  new Error(`ACP session closed: ${reason}`),
                );
              }
            },
          },
        );

        await this.#sendRpcRequest(
          state,
          'initialize',
          {
            protocolVersion: 1,
            clientCapabilities: {
              fs: { readTextFile: false, writeTextFile: false },
              terminal: false,
            },
            clientInfo: {
              name: 'cake-hub',
              version: '0.1.0',
            },
          },
          { timeoutMs: ACP_INIT_TIMEOUT_MS },
        );

        const newSessionRes = (await this.#sendRpcRequest(
          state,
          'session/new',
          {
            cwd,
            mcpServers: [],
          },
          { timeoutMs: ACP_INIT_TIMEOUT_MS },
        )) as { sessionId?: string; modes?: { currentModeId?: string } } | undefined;

        if (!newSessionRes?.sessionId) {
          throw new Error('ACP session/new did not return a sessionId.');
        }
        state.remoteSessionId = newSessionRes.sessionId;

        if (shouldForwardModel(state.model)) {
          await this.#trySetSessionModel(state, state.model);
        }
        const initialModeId = newSessionRes.modes?.currentModeId;
        if (
          (initialModeId !== undefined && initialModeId !== state.mode) ||
          state.mode !== 'build'
        ) {
          await this.#trySetSessionMode(state, state.mode);
        }

        warm = {
          userId: state.userId,
          threadId: state.threadId,
          workerId: state.workerId,
          acpSessionId: state.acpSessionId,
          remoteSessionId: state.remoteSessionId,
          agentId: state.agentId,
          model: state.model,
          mode: state.mode,
          cwd,
          nextRpcId: state.nextRpcId,
          idleTimer: null,
          lastUsedAt: Date.now(),
          alive: true,
          activeTurn: state,
        };
        holder.warm = warm;
        this.#warmSessions.set(state.threadId, warm);
      }

      state.promptChars = effectivePromptText.length;

      const promptRes = (await this.#sendRpcRequest(
        state,
        'session/prompt',
        {
          sessionId: state.remoteSessionId,
          prompt: [{ type: 'text', text: effectivePromptText }],
        },
        {
          timeoutMs: ACP_PROMPT_IDLE_TIMEOUT_MS,
          maxTimeoutMs: ACP_PROMPT_MAX_TIMEOUT_MS,
          resetOnActivity: true,
        },
      )) as Record<string, unknown> | undefined;

      if (promptRes) {
        const usage = extractAcpUsage(promptRes);
        if (usage.tokensIn !== undefined) state.explicitTokensIn = usage.tokensIn;
        if (usage.tokensOut !== undefined) state.explicitTokensOut = usage.tokensOut;
        if (usage.tokensCacheRead !== undefined) state.explicitTokensCacheRead = usage.tokensCacheRead;
        if (usage.costUsd !== undefined) state.explicitCostUsd = usage.costUsd;
      }

      if (state.abortReason !== null || promptRes?.stopReason === 'cancelled') {
        const outcome: RunOutcome = state.abortReason === 'paused' ? 'paused' : 'cancelled';
        await this.#finalizeTurn(state, { outcome, error: undefined });
      } else {
        if (warm && warm.alive) {
          keepWarm = true;
          warm.nextRpcId = state.nextRpcId;
          warm.activeTurn = null;
          if (listenerHolder) {
            listenerHolder.activeTurn = null;
          }
          this.#scheduleWarmIdleTimer(warm);
        }
        await this.#finalizeTurn(state, { outcome: 'pass', error: undefined });
      }
    } catch (err) {
      if (state.settled) {
        return;
      }
      if (state.abortReason !== null) {
        await this.#finalizeTurn(state, {
          outcome: state.abortReason === 'paused' ? 'paused' : 'cancelled',
          error: undefined,
        });
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      await this.#finalizeTurn(state, { outcome: 'fail', error: message });
    } finally {
      if (warm) {
        warm.activeTurn = null;
      }
      if (listenerHolder) {
        listenerHolder.activeTurn = null;
      }
      if (!keepWarm) {
        if (this.#warmSessions.get(state.threadId) === warm) {
          this.#evictWarmSession(state.threadId, state.abortReason ?? 'turn_finished');
        } else {
          this.#workerGateway.killAcpSession(
            state.workerId,
            state.acpSessionId,
            state.abortReason ?? 'turn_finished',
          );
        }
      }
    }
  }

  #sendRpcRequest(
    state: ActiveAcpTurnState,
    method: string,
    params: unknown,
    options: {
      readonly timeoutMs: number;
      readonly maxTimeoutMs?: number | undefined;
      readonly resetOnActivity?: boolean | undefined;
    },
  ): Promise<unknown> {
    if (state.settled || state.abortReason !== null) {
      return Promise.reject(new Error('ACP turn aborted'));
    }
    const id = state.nextRpcId++;
    return new Promise((resolve, reject) => {
      const clearTimers = (pending: PendingJsonRpc): void => {
        clearTimeout(pending.timer);
        if (pending.maxTimer) {
          clearTimeout(pending.maxTimer);
        }
      };

      const startIdleTimer = (): NodeJS.Timeout => {
        const t = setTimeout(() => {
          const entry = state.pendingRpcs.get(id);
          if (entry) {
            clearTimers(entry);
            state.pendingRpcs.delete(id);
          }
          reject(new Error(`ACP request '${method}' timed out after ${options.timeoutMs}ms.`));
        }, options.timeoutMs);
        t.unref();
        return t;
      };

      const maxTimer =
        options.maxTimeoutMs !== undefined
          ? setTimeout(() => {
              const entry = state.pendingRpcs.get(id);
              if (entry) {
                clearTimers(entry);
                state.pendingRpcs.delete(id);
              }
              reject(
                new Error(
                  `ACP request '${method}' exceeded max duration of ${options.maxTimeoutMs}ms.`,
                ),
              );
            }, options.maxTimeoutMs)
          : undefined;
      maxTimer?.unref();

      const pending: PendingJsonRpc = {
        method,
        resolve,
        reject,
        timer: startIdleTimer(),
        maxTimer,
        idleTimeoutMs: options.timeoutMs,
        resetOnActivity: options.resetOnActivity === true,
      };
      state.pendingRpcs.set(id, pending);

      const sent = this.#workerGateway.sendAcpRpc(state.workerId, state.acpSessionId, {
        jsonrpc: '2.0',
        id,
        method,
        params,
      });
      if (!sent) {
        clearTimers(pending);
        state.pendingRpcs.delete(id);
        reject(new Error('Worker WebSocket disconnected while sending ACP RPC.'));
      }
    });
  }

  #resetActivityTimers(state: ActiveAcpTurnState): void {
    for (const [id, pending] of state.pendingRpcs.entries()) {
      if (!pending.resetOnActivity) {
        continue;
      }
      clearTimeout(pending.timer);
      const nextTimer = setTimeout(() => {
        const entry = state.pendingRpcs.get(id);
        if (entry) {
          clearTimeout(entry.timer);
          if (entry.maxTimer) {
            clearTimeout(entry.maxTimer);
          }
          state.pendingRpcs.delete(id);
        }
        pending.reject(
          new Error(
            `ACP request '${pending.method}' timed out after ${pending.idleTimeoutMs}ms.`,
          ),
        );
      }, pending.idleTimeoutMs);
      nextTimer.unref();
      pending.timer = nextTimer;
    }
  }

  async #handleIncomingRpc(state: ActiveAcpTurnState, jsonRpc: unknown): Promise<void> {
    if (!jsonRpc || typeof jsonRpc !== 'object' || state.settled) {
      return;
    }
    const msg = jsonRpc as Record<string, unknown>;

    // JSON-RPC response to one of our requests
    if (
      (typeof msg.id === 'number' || typeof msg.id === 'string') &&
      msg.method === undefined
    ) {
      const pending = typeof msg.id === 'number' ? state.pendingRpcs.get(msg.id) : undefined;
      if (!pending) {
        return;
      }
      clearTimeout(pending.timer);
      if (pending.maxTimer) {
        clearTimeout(pending.maxTimer);
      }
      state.pendingRpcs.delete(msg.id as number);
      if (msg.error && typeof msg.error === 'object') {
        const errObj = msg.error as Record<string, unknown>;
        const code = typeof errObj.code === 'number' ? errObj.code : undefined;
        pending.reject(
          new AcpRpcError(
            typeof errObj.message === 'string'
              ? errObj.message
              : `ACP error (${pending.method})`,
            code,
          ),
        );
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    // JSON-RPC notification from agent (`session/update`)
    if (msg.method === 'session/update' && msg.id === undefined) {
      this.#resetActivityTimers(state);
      await this.#handleSessionUpdate(state, msg.params);
      return;
    }

    // JSON-RPC request from agent to client (e.g. `session/request_permission`)
    if (typeof msg.method === 'string' && msg.id !== undefined) {
      if (msg.method === 'session/request_permission') {
        this.#resetActivityTimers(state);
        void this.#handlePermissionRequest(state, msg.id, msg.params);
        return;
      }

      this.#workerGateway.sendAcpRpc(state.workerId, state.acpSessionId, {
        jsonrpc: '2.0',
        id: msg.id,
        error: {
          code: -32601,
          message: `Method not supported by Hub ACP bridge: ${msg.method}`,
        },
      });
    }
  }

  async #handlePermissionRequest(
    state: ActiveAcpTurnState,
    rpcId: unknown,
    rawParams: unknown,
  ): Promise<void> {
    const params = (rawParams ?? {}) as Record<string, unknown>;
    const toolCall = (params.toolCall ?? {}) as Record<string, unknown>;
    const toolName =
      (typeof toolCall.name === 'string' && toolCall.name) ||
      (typeof toolCall.title === 'string' && toolCall.title) ||
      'acp_tool';

    const gateResult = await this.#approvalGate.gateAndAwaitApproval({
      userId: state.userId,
      threadId: state.threadId,
      runId: state.runId,
      toolName,
      requiredGrant: mapToolKindToGrant(toolCall.kind),
      args: toolCall.rawInput ?? {},
      agentGrants: ['read', 'write', 'execute'],
      mode: state.mode,
      permissionMode: state.permissionMode,
      isGuest: false,
      signal: state.abortController.signal,
    });

    if (state.settled || state.abortReason !== null) {
      return;
    }

    const options = Array.isArray(params.options)
      ? (params.options as Array<Record<string, unknown>>)
      : [];

    if (gateResult.approved) {
      const preferredKinds =
        gateResult.decision === 'allow_session'
          ? ['allow_always', 'allow_once']
          : ['allow_once', 'allow_always'];
      const allowOpt =
        options.find((o) => preferredKinds.includes(String(o.kind ?? ''))) ?? options[0];
      if (allowOpt && typeof allowOpt.optionId === 'string') {
        this.#workerGateway.sendAcpRpc(state.workerId, state.acpSessionId, {
          jsonrpc: '2.0',
          id: rpcId,
          result: {
            outcome: { outcome: 'selected', optionId: allowOpt.optionId },
          },
        });
        return;
      }
    }

    const rejectOpt = options.find(
      (o) => o.kind === 'reject_once' || o.kind === 'reject_always',
    );
    this.#workerGateway.sendAcpRpc(state.workerId, state.acpSessionId, {
      jsonrpc: '2.0',
      id: rpcId,
      result: {
        outcome:
          rejectOpt && typeof rejectOpt.optionId === 'string'
            ? { outcome: 'selected', optionId: rejectOpt.optionId }
            : { outcome: 'cancelled' },
      },
    });
  }

  async #handleSessionUpdate(state: ActiveAcpTurnState, rawParams: unknown): Promise<void> {
    if (!rawParams || typeof rawParams !== 'object' || state.settled) {
      return;
    }
    const params = rawParams as Record<string, unknown>;
    const update = (
      params.update && typeof params.update === 'object' ? params.update : params
    ) as Record<string, unknown>;

    const kind = update.sessionUpdate;
    if (typeof kind !== 'string') {
      return;
    }

    if (kind === 'agent_thought_chunk') {
      const chunk = extractTextFromContentBlock(update.content);
      if (chunk) {
        state.pendingThought += chunk;
        state.thoughtChars += chunk.length;
      }
      return;
    }

    await this.#flushPendingThought(state);

    if (kind === 'agent_message_chunk') {
      const delta = extractTextFromContentBlock(update.content);
      if (delta) {
        state.accumulatedText += delta;
        this.#eventHub.broadcastThreadEvent(state.userId, {
          seq: 0,
          threadId: state.threadId,
          timestamp: new Date().toISOString(),
          type: 'assistant_delta',
          payload: {
            runId: state.runId,
            messageId: state.assistantMessageId,
            delta,
          },
        });
      }
      return;
    }

    if (kind === 'tool_call') {
      const callId =
        typeof update.toolCallId === 'string' ? update.toolCallId : `call_${crypto.randomUUID()}`;
      const toolName =
        (typeof update.name === 'string' && update.name) ||
        (typeof update.title === 'string' && update.title) ||
        'tool';
      state.toolNamesByCallId.set(callId, toolName);
      const argsJson = JSON.stringify(update.rawInput ?? update.locations ?? {});
      state.toolArgsChars += argsJson.length;
      await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'tool_call', {
        runId: state.runId,
        callId,
        toolName,
        argsJson,
      });
      return;
    }

    if (kind === 'tool_call_update') {
      const status = update.status;
      if (status !== 'completed' && status !== 'failed') {
        return;
      }
      const callId =
        typeof update.toolCallId === 'string' ? update.toolCallId : `call_${crypto.randomUUID()}`;
      const toolName =
        state.toolNamesByCallId.get(callId) ??
        (typeof update.title === 'string' ? update.title : 'tool');
      const output = extractToolOutputText(update);
      state.toolResultChars += output.length;
      await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'tool_result', {
        runId: state.runId,
        callId,
        toolName,
        output,
        isError: status === 'failed',
      });
      return;
    }

    const usage = extractAcpUsage(update);
    if (usage.tokensIn !== undefined) state.explicitTokensIn = usage.tokensIn;
    if (usage.tokensOut !== undefined) state.explicitTokensOut = usage.tokensOut;
    if (usage.tokensCacheRead !== undefined) state.explicitTokensCacheRead = usage.tokensCacheRead;
    if (usage.costUsd !== undefined) state.explicitCostUsd = usage.costUsd;
  }

  async #flushPendingThought(state: ActiveAcpTurnState): Promise<void> {
    const trimmed = state.pendingThought.trim();
    if (!trimmed) {
      return;
    }
    state.pendingThought = '';
    await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'thought', {
      runId: state.runId,
      text: trimmed,
      model: state.model,
    });
  }

  #rejectAllPendingRpcs(state: ActiveAcpTurnState, err: Error): void {
    for (const [id, pending] of state.pendingRpcs.entries()) {
      clearTimeout(pending.timer);
      if (pending.maxTimer) {
        clearTimeout(pending.maxTimer);
      }
      state.pendingRpcs.delete(id);
      pending.reject(err);
    }
  }

  async #finalizeTurn(
    state: ActiveAcpTurnState,
    summary: {
      readonly outcome: RunOutcome;
      readonly error: string | undefined;
    },
  ): Promise<void> {
    if (state.settled) {
      return;
    }
    state.settled = true;
    this.#activeTurnsByThread.delete(state.threadId);
    this.#rejectAllPendingRpcs(state, new Error('ACP turn finalized'));

    const finalizing = this.#storeFinalizedTurn(state, summary);
    this.#finalizingTurns.add(finalizing);
    try {
      await finalizing;
    } finally {
      this.#finalizingTurns.delete(finalizing);
    }
  }

  async #storeFinalizedTurn(
    state: ActiveAcpTurnState,
    summary: {
      readonly outcome: RunOutcome;
      readonly error: string | undefined;
    },
  ): Promise<void> {
    const durationMs = Math.max(0, Date.now() - state.startedAtMs);
    const tokensIn =
      state.explicitTokensIn ?? estimateTokens(state.promptChars + state.toolResultChars);
    const tokensOut =
      state.explicitTokensOut ??
      estimateTokens(
        state.accumulatedText.length + state.thoughtChars + state.toolArgsChars,
      );
    const tokensCacheRead = state.explicitTokensCacheRead ?? 0;
    const costUsd = state.explicitCostUsd ?? 0;

    try {
      await this.#flushPendingThought(state);

      if (state.accumulatedText.trim().length > 0) {
        await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'assistant_message', {
          runId: state.runId,
          messageId: state.assistantMessageId,
          text: state.accumulatedText,
          model: state.model,
        });
      }

      if (summary.outcome === 'fail') {
        const errorMsg = summary.error ?? 'ACP run failed.';
        await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'run_failed', {
          runId: state.runId,
          error: errorMsg,
        });
        await this.#store.updateThread(state.userId, state.threadId, { status: 'failed' });
        void this.#webPush
          ?.notify(state.userId, 'run_failed', {
            threadId: state.threadId,
            title: `Run failed (${state.agentEngine})`,
            body: errorMsg,
          })
          .catch(() => undefined);
      } else if (summary.outcome === 'paused') {
        await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'run_paused', {
          runId: state.runId,
          reason: 'Paused by user',
        });
        await this.#store.updateThread(state.userId, state.threadId, { status: 'paused' });
      } else {
        await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'run_completed', {
          runId: state.runId,
          outcome: summary.outcome,
          durationMs,
          costUsd,
        });
        await this.#store.updateThread(state.userId, state.threadId, { status: 'finished' });
        if (summary.outcome === 'pass') {
          void this.#webPush
            ?.notify(state.userId, 'run_completed', {
              threadId: state.threadId,
              title: `Run finished (${state.agentEngine})`,
              body:
                state.accumulatedText.trim().slice(0, 200) ||
                `Completed in ${Math.round(durationMs / 1000)}s`,
            })
            .catch(() => undefined);
        }
      }

      await this.#runsLogger.recordRun({
        runId: state.runId,
        timestamp: new Date().toISOString(),
        threadId: state.threadId,
        userId: state.userId,
        ...(state.projectId ? { projectId: state.projectId } : {}),
        taskType: state.mode,
        agent: state.agentEngine,
        model: state.model,
        environment: state.workerName,
        mode: state.mode,
        durationMs,
        tokensIn,
        tokensCacheRead,
        tokensOut,
        costUsd,
        outcome: summary.outcome,
        verificationTier: 'unverified',
        verifiedBy: null,
        lessonsApplied: [],
      });
    } finally {
      this.#eventHub.removeActiveRun(state.runId);
      state.resolveSettled();
    }
  }
}
