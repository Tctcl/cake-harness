import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  ActiveRunSummary,
  AgentMode,
  ApprovalRecord,
  CheckRunResult,
  CustomEndpointRecord,
  MarketSnapshot,
  PermissionMode,
  RunLogEntry,
  SecondOpinionReviewResult,
  SkillSummary,
  ThreadChangesResponse,
  ThreadEvent,
  ThreadRecord,
  TodaySummary,
  UserPublic,
  WorkerRecord,
} from '@cake/shared';

export const DEFAULT_HUB_URL = 'http://127.0.0.1:3100';

export const ACP_ENGINE_IDS = [
  'opencode',
  'claude',
  'gemini',
  'agy',
  'codex',
  'copilot',
  'grok',
] as const;

const ACP_ENGINE_SET = new Set<string>(ACP_ENGINE_IDS);

/**
 * Normalizes a CLI/slash-command agent engine specifier (`pi`, `opencode`, ..., or `acp:<id>`).
 */
export function normalizeAgentEngine(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === 'pi') {
    return 'pi';
  }
  if (trimmed.startsWith('acp:')) {
    const id = trimmed.slice(4).trim();
    if (ACP_ENGINE_SET.has(id)) {
      return `acp:${id}`;
    }
    throw new Error(
      `Invalid agent engine "${raw}". Expected pi, ${ACP_ENGINE_IDS.join(', ')}, or acp:<id>.`,
    );
  }
  if (ACP_ENGINE_SET.has(trimmed)) {
    return `acp:${trimmed}`;
  }
  throw new Error(
    `Invalid agent engine "${raw}". Expected pi, ${ACP_ENGINE_IDS.join(', ')}, or acp:<id>.`,
  );
}

/**
 * Parses `/model <id>`, `/model <engine>/<model>`, or `/model acp:<id>` into a thread PATCH payload.
 */
export function parseModelPatchSpec(raw: string): {
  agentEngine?: string;
  model: string;
} {
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('acp:')) {
    const slashIdx = trimmed.indexOf('/');
    if (slashIdx === -1) {
      return { agentEngine: normalizeAgentEngine(trimmed), model: 'auto' };
    }
    const enginePart = trimmed.slice(0, slashIdx);
    const modelPart = trimmed.slice(slashIdx + 1).trim();
    return {
      agentEngine: normalizeAgentEngine(enginePart),
      model: modelPart || 'auto',
    };
  }

  const slashIdx = trimmed.indexOf('/');
  if (slashIdx !== -1) {
    const prefix = trimmed.slice(0, slashIdx).trim().toLowerCase();
    if (prefix === 'pi' || ACP_ENGINE_SET.has(prefix)) {
      const modelPart = trimmed.slice(slashIdx + 1).trim();
      return {
        agentEngine: normalizeAgentEngine(prefix),
        model: modelPart || 'auto',
      };
    }
  }

  return { model: trimmed };
}

/**
 * Resolves a paired (non-revoked) worker by exact ID or case-insensitive name prefix,
 * preferring online workers when multiple share a name or prefix.
 */
export function resolveWorkerByNameOrId(
  workers: readonly WorkerRecord[],
  query: string,
): WorkerRecord | null {
  const trimmed = query.trim();
  if (!trimmed) {
    return null;
  }
  const active = workers.filter((w) => w.status !== 'revoked');
  const exactId = active.find((w) => w.id === trimmed);
  if (exactId) {
    return exactId;
  }

  const lower = trimmed.toLowerCase();
  const exactNames = active.filter((w) => w.name.toLowerCase() === lower);
  if (exactNames.length > 0) {
    return exactNames.find((w) => w.status === 'online') ?? exactNames[0] ?? null;
  }

  const prefixMatches = active.filter((w) => w.name.toLowerCase().startsWith(lower));
  if (prefixMatches.length > 0) {
    return prefixMatches.find((w) => w.status === 'online') ?? prefixMatches[0] ?? null;
  }

  return null;
}

export interface TuiSessionData {
  hubUrl: string;
  cookie: string;
}

export interface AuthStatusResponse {
  needsBootstrap: boolean;
  authenticated: boolean;
  user: UserPublic | null;
}

export interface ThreadDetailResponse {
  thread: ThreadRecord;
  events: ThreadEvent[];
  approvals?: ApprovalRecord[];
}

export interface ActiveRunsResponse {
  runs: ActiveRunSummary[];
  pausedAll: boolean;
}

export interface CreateThreadInput {
  title?: string | undefined;
  projectId?: string | null | undefined;
  environmentId?: string | null | undefined;
  environmentLabel?: string | null | undefined;
  useWorktree?: boolean | undefined;
  agentEngine?: string | undefined;
  model?: string | undefined;
  mode?: AgentMode | undefined;
  permissionMode?: PermissionMode | undefined;
  initialMessage?: string | undefined;
  clientMutationId?: string | undefined;
}

export interface SendMessageOptions {
  mode?: AgentMode | undefined;
  permissionMode?: PermissionMode | undefined;
  model?: string | undefined;
  clientMutationId?: string | undefined;
}

export interface SendMessageResponse {
  ok?: boolean;
  runId?: string;
  event?: ThreadEvent;
  thread?: ThreadRecord;
}

export interface ConnectEventsOptions {
  afterSeq?: number | undefined;
  threadId?: string | undefined;
  signal: AbortSignal;
  onEvent: (eventName: string, data: unknown) => void;
  onError?: ((err: Error) => void) | undefined;
  reconnectDelayMs?: number | undefined;
}

export interface CakeHubClientOptions {
  hubUrl?: string | undefined;
  cookie?: string | undefined;
  sessionPath?: string | undefined;
  fetchImpl?: typeof fetch | undefined;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export function getDefaultSessionPath(override?: string): string {
  const fromArg = override?.trim();
  if (fromArg) {
    return path.resolve(fromArg);
  }
  const fromEnv = process.env.CAKE_TUI_SESSION_PATH?.trim();
  if (fromEnv) {
    return path.resolve(fromEnv);
  }
  return path.join(os.homedir(), '.cake', 'tui-session.json');
}

export function normalizeHubUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function isEquivalentHubUrl(a: string, b: string): boolean {
  const normA = normalizeHubUrl(a);
  const normB = normalizeHubUrl(b);
  if (normA === normB) {
    return true;
  }
  try {
    const urlA = new URL(normA);
    const urlB = new URL(normB);
    return (
      urlA.protocol === urlB.protocol &&
      urlA.port === urlB.port &&
      urlA.pathname.replace(/\/+$/, '') === urlB.pathname.replace(/\/+$/, '') &&
      urlA.search === urlB.search &&
      LOOPBACK_HOSTS.has(urlA.hostname.toLowerCase()) &&
      LOOPBACK_HOSTS.has(urlB.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

export function loadSession(sessionPath?: string): TuiSessionData | null {
  const filePath = getDefaultSessionPath(sessionPath);
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<TuiSessionData> | null;
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof parsed.hubUrl === 'string' &&
      parsed.hubUrl.trim() !== '' &&
      typeof parsed.cookie === 'string'
    ) {
      return {
        hubUrl: normalizeHubUrl(parsed.hubUrl),
        cookie: parsed.cookie,
      };
    }
  } catch {
    // Missing or unreadable session file is treated as unauthenticated.
  }
  return null;
}

export function saveSession(session: TuiSessionData, sessionPath?: string): string {
  const filePath = getDefaultSessionPath(sessionPath);
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const payload = JSON.stringify(
    {
      hubUrl: normalizeHubUrl(session.hubUrl),
      cookie: session.cookie,
    },
    null,
    2,
  );
  fs.writeFileSync(filePath, `${payload}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Ignore on filesystems without POSIX mode support.
  }
  return filePath;
}

export function clearSavedSession(sessionPath?: string): void {
  const filePath = getDefaultSessionPath(sessionPath);
  try {
    fs.unlinkSync(filePath);
  } catch {
    // Ignore missing session file.
  }
}

function extractSessionCookie(headers: Headers): string | null {
  const getSetCookie = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  const rawList: string[] =
    typeof getSetCookie === 'function'
      ? getSetCookie.call(headers)
      : (() => {
          const single = headers.get('set-cookie');
          return single ? [single] : [];
        })();

  if (rawList.length === 0) {
    return null;
  }

  const pairs: string[] = [];
  for (const header of rawList) {
    const firstPart = header.split(';', 1)[0]?.trim();
    if (firstPart && firstPart.includes('=')) {
      pairs.push(firstPart);
    }
  }
  if (pairs.length === 0) {
    return null;
  }
  const cakeCookie = pairs.find((pair) => pair.startsWith('cake_session='));
  return cakeCookie ?? pairs.join('; ');
}

function unwrapArray<T>(data: unknown, key: string): T[] {
  if (Array.isArray(data)) {
    return data as T[];
  }
  if (typeof data === 'object' && data !== null) {
    const value = (data as Record<string, unknown>)[key];
    if (Array.isArray(value)) {
      return value as T[];
    }
  }
  return [];
}

function unwrapObject<T>(data: unknown, key: string): T {
  if (typeof data === 'object' && data !== null && key in data) {
    return (data as Record<string, unknown>)[key] as T;
  }
  return data as T;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Typed REST + `?afterSeq=N` SSE client for Cake Hub.
 */
export class CakeHubClient {
  readonly hubUrl: string;
  readonly sessionPath: string;
  #cookie: string;
  readonly #fetch: typeof fetch;

  constructor(options: CakeHubClientOptions = {}) {
    this.sessionPath = getDefaultSessionPath(options.sessionPath);
    const stored = loadSession(this.sessionPath);
    const envUrl = process.env.CAKE_HUB_URL?.trim();
    const explicitUrl = options.hubUrl?.trim();
    const resolvedUrl = normalizeHubUrl(
      explicitUrl || envUrl || stored?.hubUrl || DEFAULT_HUB_URL,
    );

    this.hubUrl = resolvedUrl;
    this.#fetch = options.fetchImpl ?? globalThis.fetch;

    if (options.cookie !== undefined) {
      this.#cookie = options.cookie;
    } else if (stored && isEquivalentHubUrl(stored.hubUrl, resolvedUrl)) {
      this.#cookie = stored.cookie;
    } else {
      this.#cookie = '';
    }
  }

  get cookie(): string {
    return this.#cookie;
  }

  setCookie(cookie: string, persist = true): void {
    this.#cookie = cookie;
    if (persist && cookie) {
      saveSession({ hubUrl: this.hubUrl, cookie }, this.sessionPath);
    }
  }

  clearSession(): void {
    this.#cookie = '';
    clearSavedSession(this.sessionPath);
  }

  async #request<T>(
    apiPath: string,
    init: RequestInit = {},
    captureCookie = false,
  ): Promise<T> {
    const headers = new Headers(init.headers);
    if (init.body !== undefined && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    if (this.#cookie && !headers.has('Cookie')) {
      headers.set('Cookie', this.#cookie);
    }

    const url = `${this.hubUrl}${apiPath.startsWith('/') ? apiPath : `/${apiPath}`}`;
    const response = await this.#fetch(url, {
      ...init,
      headers,
    });

    if (captureCookie) {
      const nextCookie = extractSessionCookie(response.headers);
      if (nextCookie) {
        this.setCookie(nextCookie, true);
      }
    }

    if (response.status === 204) {
      return undefined as T;
    }

    const contentType = response.headers.get('content-type') ?? '';
    const isJson = contentType.includes('application/json');
    const body = isJson ? ((await response.json()) as unknown) : await response.text();

    if (!response.ok) {
      let message = response.statusText || `Request failed (${response.status})`;
      let code: string | undefined;
      if (typeof body === 'object' && body !== null) {
        const record = body as Record<string, unknown>;
        if (typeof record.error === 'string' && record.error.trim()) {
          message = record.error;
        } else if (typeof record.message === 'string' && record.message.trim()) {
          message = record.message;
        }
        if (typeof record.code === 'string') {
          code = record.code;
        }
      } else if (typeof body === 'string' && body.trim()) {
        message = body;
      }
      throw new ApiError(response.status, message, code);
    }

    return body as T;
  }

  async getAuthStatus(): Promise<AuthStatusResponse> {
    return this.#request<AuthStatusResponse>('/api/auth/status');
  }

  async login(username: string, password: string): Promise<UserPublic> {
    const data = await this.#request<unknown>(
      '/api/auth/login',
      {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      },
      true,
    );
    return unwrapObject<UserPublic>(data, 'user');
  }

  async bootstrap(username: string, password: string): Promise<UserPublic> {
    const data = await this.#request<unknown>(
      '/api/auth/bootstrap',
      {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      },
      true,
    );
    return unwrapObject<UserPublic>(data, 'user');
  }

  async logout(): Promise<void> {
    try {
      await this.#request<void>('/api/auth/logout', { method: 'POST' });
    } finally {
      this.clearSession();
    }
  }

  async listThreads(): Promise<ThreadRecord[]> {
    const data = await this.#request<unknown>('/api/threads');
    return unwrapArray<ThreadRecord>(data, 'threads');
  }

  async createThread(input: CreateThreadInput = {}): Promise<ThreadDetailResponse> {
    const payload = {
      ...input,
      clientMutationId: input.clientMutationId ?? crypto.randomUUID(),
    };
    const data = await this.#request<unknown>('/api/threads', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (typeof data === 'object' && data !== null && 'thread' in data) {
      const typed = data as {
        thread: ThreadRecord;
        events?: ThreadEvent[];
        approvals?: ApprovalRecord[];
      };
      return {
        thread: typed.thread,
        events: typed.events ?? [],
        ...(typed.approvals ? { approvals: typed.approvals } : {}),
      };
    }
    return { thread: data as ThreadRecord, events: [] };
  }

  async getThread(threadId: string): Promise<ThreadDetailResponse> {
    const data = await this.#request<unknown>(
      `/api/threads/${encodeURIComponent(threadId)}`,
    );
    if (typeof data === 'object' && data !== null && 'thread' in data) {
      const typed = data as {
        thread: ThreadRecord;
        events?: ThreadEvent[];
        approvals?: ApprovalRecord[];
      };
      return {
        thread: typed.thread,
        events: typed.events ?? [],
        ...(typed.approvals ? { approvals: typed.approvals } : {}),
      };
    }
    return { thread: data as ThreadRecord, events: [] };
  }

  async sendMessage(
    threadId: string,
    text: string,
    opts: SendMessageOptions = {},
  ): Promise<SendMessageResponse> {
    return this.#request<SendMessageResponse>(
      `/api/threads/${encodeURIComponent(threadId)}/messages`,
      {
        method: 'POST',
        body: JSON.stringify({
          text,
          ...(opts.mode !== undefined ? { mode: opts.mode } : {}),
          ...(opts.permissionMode !== undefined
            ? { permissionMode: opts.permissionMode }
            : {}),
          ...(opts.model !== undefined ? { model: opts.model } : {}),
          clientMutationId: opts.clientMutationId ?? crypto.randomUUID(),
        }),
      },
    );
  }

  async updateThread(
    threadId: string,
    patch: {
      environmentId?: string | null | undefined;
      environmentLabel?: string | null | undefined;
      agentEngine?: string | undefined;
      model?: string | undefined;
      mode?: AgentMode | undefined;
      permissionMode?: PermissionMode | undefined;
    },
  ): Promise<ThreadRecord> {
    const body: Record<string, unknown> = {};
    if (patch.environmentId !== undefined) body.environmentId = patch.environmentId;
    if (patch.environmentLabel !== undefined) body.environmentLabel = patch.environmentLabel;
    if (patch.agentEngine !== undefined) body.agentEngine = patch.agentEngine;
    if (patch.model !== undefined) body.model = patch.model;
    if (patch.mode !== undefined) body.mode = patch.mode;
    if (patch.permissionMode !== undefined) body.permissionMode = patch.permissionMode;

    const data = await this.#request<unknown>(
      `/api/threads/${encodeURIComponent(threadId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(body),
      },
    );
    return unwrapObject<ThreadRecord>(data, 'thread');
  }

  async updateThreadMode(
    threadId: string,
    mode: AgentMode,
    permissionMode?: PermissionMode,
  ): Promise<ThreadRecord> {
    return this.updateThread(threadId, { mode, permissionMode });
  }

  async updateThreadModel(threadId: string, model: string): Promise<ThreadRecord> {
    return this.updateThread(threadId, { model });
  }

  async stopThread(threadId: string): Promise<void> {
    await this.#request<void>(`/api/threads/${encodeURIComponent(threadId)}/stop`, {
      method: 'POST',
    });
  }

  async approvePlan(
    threadId: string,
    planId: string,
    opts?: { autoContinue?: boolean | undefined; clientMutationId?: string | undefined },
  ): Promise<{ mode: AgentMode; runId?: string | null | undefined }> {
    return this.#request<{ mode: AgentMode; runId?: string | null | undefined }>(
      `/api/threads/${encodeURIComponent(threadId)}/plans/${encodeURIComponent(planId)}/approve`,
      {
        method: 'POST',
        body: JSON.stringify({
          ...(opts?.autoContinue !== undefined ? { autoContinue: opts.autoContinue } : {}),
          clientMutationId: opts?.clientMutationId ?? crypto.randomUUID(),
        }),
      },
    );
  }

  async getActiveRuns(): Promise<ActiveRunsResponse> {
    const data = await this.#request<unknown>('/api/runs/active');
    if (typeof data === 'object' && data !== null) {
      const record = data as Record<string, unknown>;
      return {
        runs: Array.isArray(record.runs) ? (record.runs as ActiveRunSummary[]) : [],
        pausedAll: Boolean(record.pausedAll),
      };
    }
    return { runs: [], pausedAll: false };
  }

  async getTodaySummary(): Promise<TodaySummary> {
    return this.#request<TodaySummary>('/api/runs/today');
  }

  async pauseAll(paused: boolean): Promise<{ pausedAll: boolean }> {
    return this.#request<{ pausedAll: boolean }>('/api/runs/pause-all', {
      method: 'POST',
      body: JSON.stringify({ paused }),
    });
  }

  async resolveApproval(
    approvalId: string,
    decision: 'allow_once' | 'allow_session' | 'denied',
    callHash: string,
    denyReason?: string,
    opts?: { threadId?: string | undefined; clientMutationId?: string | undefined },
  ): Promise<ApprovalRecord> {
    const endpoint = opts?.threadId
      ? `/api/threads/${encodeURIComponent(opts.threadId)}/approvals/${encodeURIComponent(approvalId)}`
      : `/api/approvals/${encodeURIComponent(approvalId)}/resolve`;

    const data = await this.#request<unknown>(endpoint, {
      method: 'POST',
      body: JSON.stringify({
        decision,
        callHash,
        ...(denyReason !== undefined ? { denyReason } : {}),
        clientMutationId: opts?.clientMutationId ?? crypto.randomUUID(),
      }),
    });
    return unwrapObject<ApprovalRecord>(data, 'approval');
  }

  async listWorkers(): Promise<WorkerRecord[]> {
    const data = await this.#request<unknown>('/api/workers');
    return unwrapArray<WorkerRecord>(data, 'workers');
  }

  async listCustomEndpoints(): Promise<CustomEndpointRecord[]> {
    const data = await this.#request<unknown>('/api/endpoints');
    return unwrapArray<CustomEndpointRecord>(data, 'endpoints');
  }

  async getChanges(threadId: string): Promise<ThreadChangesResponse> {
    return this.#request<ThreadChangesResponse>(
      `/api/threads/${encodeURIComponent(threadId)}/changes`,
    );
  }

  async runChecks(
    threadId: string,
    command?: string,
  ): Promise<{ check: CheckRunResult; run: RunLogEntry }> {
    return this.#request<{ check: CheckRunResult; run: RunLogEntry }>(
      `/api/threads/${encodeURIComponent(threadId)}/changes/checks`,
      {
        method: 'POST',
        body: JSON.stringify(command ? { command } : {}),
      },
    );
  }

  async secondOpinion(
    threadId: string,
    opts?: { agentEngine?: string | undefined; model?: string | undefined },
  ): Promise<SecondOpinionReviewResult> {
    const data = await this.#request<unknown>(
      `/api/threads/${encodeURIComponent(threadId)}/changes/review`,
      {
        method: 'POST',
        body: JSON.stringify({
          ...(opts?.agentEngine !== undefined ? { agentEngine: opts.agentEngine } : {}),
          ...(opts?.model !== undefined ? { model: opts.model } : {}),
        }),
      },
    );
    return unwrapObject<SecondOpinionReviewResult>(data, 'review');
  }

  async listSkills(): Promise<SkillSummary[]> {
    const data = await this.#request<unknown>('/api/learning/skills');
    return unwrapArray<SkillSummary>(data, 'skills');
  }

  async getMarket(): Promise<MarketSnapshot> {
    const data = await this.#request<unknown>('/api/learning/market');
    return unwrapObject<MarketSnapshot>(data, 'market');
  }

  async refreshMarket(): Promise<MarketSnapshot> {
    const data = await this.#request<unknown>('/api/learning/market/refresh', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    return unwrapObject<MarketSnapshot>(data, 'market');
  }

  /**
   * Connects to `/api/events?afterSeq=N` via streaming `fetch`, dispatching parsed SSE frames
   * and reconnecting automatically with an updated monotonic `afterSeq` cursor.
   */
  async connectEvents(opts: ConnectEventsOptions): Promise<void> {
    let cursor = opts.afterSeq ?? 0;
    const baseDelayMs = opts.reconnectDelayMs ?? 1000;
    let attempt = 0;

    while (!opts.signal.aborted) {
      const params = new URLSearchParams();
      params.set('afterSeq', String(cursor));
      if (opts.threadId) {
        params.set('threadId', opts.threadId);
      }

      try {
        const headers = new Headers({ Accept: 'text/event-stream' });
        if (this.#cookie) {
          headers.set('Cookie', this.#cookie);
        }

        const response = await this.#fetch(
          `${this.hubUrl}/api/events?${params.toString()}`,
          {
            method: 'GET',
            headers,
            signal: opts.signal,
          },
        );

        if (!response.ok) {
          const err = new ApiError(
            response.status,
            `SSE connection failed (${response.status})`,
          );
          opts.onError?.(err);
          if (response.status === 401 || response.status === 403 || response.status === 404) {
            return;
          }
          attempt += 1;
          await sleep(Math.min(baseDelayMs * Math.pow(2, attempt - 1), 8000), opts.signal);
          continue;
        }

        if (!response.body) {
          throw new Error('SSE response had no readable body');
        }

        attempt = 0;
        cursor = await this.#consumeSseStream(response.body, cursor, opts);
      } catch (err) {
        if (opts.signal.aborted) {
          return;
        }
        const error = err instanceof Error ? err : new Error(String(err));
        opts.onError?.(error);
        attempt += 1;
        await sleep(Math.min(baseDelayMs * Math.pow(2, attempt - 1), 8000), opts.signal);
      }

      if (!opts.signal.aborted) {
        await sleep(Math.min(baseDelayMs, 2000), opts.signal);
      }
    }
  }

  async #consumeSseStream(
    body: ReadableStream<Uint8Array>,
    initialCursor: number,
    opts: ConnectEventsOptions,
  ): Promise<number> {
    let cursor = initialCursor;
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let eventName = 'message';
    let eventId: string | null = null;
    let dataLines: string[] = [];

    const dispatch = (): void => {
      if (dataLines.length === 0 && eventName === 'message' && eventId === null) {
        return;
      }
      const rawData = dataLines.join('\n');
      let parsedData: unknown = rawData;
      if (rawData.length > 0) {
        try {
          parsedData = JSON.parse(rawData) as unknown;
        } catch {
          parsedData = rawData;
        }
      }

      if (eventId !== null) {
        const parsedSeq = Number.parseInt(eventId, 10);
        if (Number.isFinite(parsedSeq) && parsedSeq > cursor) {
          cursor = parsedSeq;
        }
      }
      if (
        eventName === 'thread_event' &&
        typeof parsedData === 'object' &&
        parsedData !== null &&
        typeof (parsedData as { seq?: unknown }).seq === 'number'
      ) {
        const seq = (parsedData as { seq: number }).seq;
        if (seq > cursor) {
          cursor = seq;
        }
      }

      if (dataLines.length > 0 || eventName !== 'message') {
        opts.onEvent(eventName, parsedData);
      }

      eventName = 'message';
      eventId = null;
      dataLines = [];
    };

    try {
      while (!opts.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        buffer += decoder.decode(value, { stream: true });

        let newlineIdx = buffer.indexOf('\n');
        while (newlineIdx !== -1) {
          const rawLine = buffer.slice(0, newlineIdx);
          buffer = buffer.slice(newlineIdx + 1);
          const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;

          if (line === '') {
            dispatch();
          } else if (line.startsWith(':')) {
            // SSE comment / heartbeat
          } else {
            const colonIdx = line.indexOf(':');
            const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
            let valueStr = colonIdx === -1 ? '' : line.slice(colonIdx + 1);
            if (valueStr.startsWith(' ')) {
              valueStr = valueStr.slice(1);
            }
            if (field === 'event') {
              eventName = valueStr || 'message';
            } else if (field === 'data') {
              dataLines.push(valueStr);
            } else if (field === 'id') {
              eventId = valueStr;
            }
          }

          newlineIdx = buffer.indexOf('\n');
        }
      }
    } finally {
      reader.releaseLock();
    }

    return cursor;
  }
}
