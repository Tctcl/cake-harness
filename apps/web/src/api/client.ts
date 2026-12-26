import type {
  AcpAgentId,
  ActiveRunSummary,
  AdminAssistState,
  AdminAuditEntry,
  AdminUserOverview,
  AgentMode,
  AnonymizedBenchmarkExport,
  ApiKeySummary,
  ApprovalRecord,
  ArtifactKind,
  ArtifactRecord,
  BridgedMcpTool,
  CheckRunResult,
  CustomEndpointRecord,
  DetectedAcpAgent,
  HubDockerStatus,
  HubSharedKeySummary,
  InstanceInfo,
  InvitePublic,
  KickstartRequest,
  KickstartSessionResult,
  KnowledgeFileRecord,
  LessonRecord,
  MarketSnapshot,
  MoveThreadRequest,
  MoveThreadResult,
  NocaObservation,
  PermissionMode,
  ProjectCostRollup,
  ProjectMemberRecord,
  ProjectPriority,
  ProjectRecord,
  PublicShareView,
  PushSubscriptionInput,
  PushSubscriptionSummary,
  RemoteMcpServerRecord,
  RunLogEntry,
  SecondOpinionReviewResult,
  ShadowSnapshotRecord,
  ShareGuestParticipant,
  ShareLinkRecord,
  ShareMode,
  ShareScope,
  SkillRecord,
  SkillSummary,
  SubscriptionCategory,
  SubscriptionPlanRecord,
  TaskRouteRule,
  ThreadChangesResponse,
  ThreadDraftState,
  ThreadEvent,
  ThreadRecord,
  TodaySummary,
  UserPublic,
  WorkerActivityEntry,
  WorkerHubPermissions,
  WorkerPairingSession,
  WorkerRecord,
} from '@cake/shared';

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export interface AuthStatusResponse {
  needsBootstrap: boolean;
  bootstrapTokenRequired?: boolean | undefined;
  authenticated: boolean;
  user: UserPublic | null;
  instance?: InstanceInfo | undefined;
  assist?: AdminAssistState | null | undefined;
  hasHubSharedKey?: boolean | undefined;
}

export interface AdminWorkerOverview extends WorkerRecord {
  username?: string | undefined;
}

export interface ApiKeyTestResult {
  ok: boolean;
  message?: string | undefined;
  error?: string | undefined;
}

export interface ConnectDashSsoResult {
  ok?: boolean | undefined;
  server?: RemoteMcpServerRecord | undefined;
  authorizeUrl?: string | undefined;
  message?: string | undefined;
}

export interface ImageAttachmentInput {
  name: string;
  mimeType: string;
  dataBase64: string;
}

export interface ThreadFileReadResult {
  path: string;
  content: string;
  truncated?: boolean | undefined;
  binary?: boolean | undefined;
  sizeBytes?: number | undefined;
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

export type StreamConnectionStatus = 'connecting' | 'open' | 'reconnecting' | 'closed';

export interface EventStreamOptions {
  threadId?: string | undefined;
  afterSeq: number;
  onEvent: (event: ThreadEvent) => void;
  onPauseAll?: ((pausedAll: boolean) => void) | undefined;
  onRunsUpdated?: ((payload: ActiveRunsResponse) => void) | undefined;
  onWorkersUpdated?: ((workers: WorkerRecord[] | null) => void) | undefined;
  onWorkerActivity?: ((entry: WorkerActivityEntry) => void) | undefined;
  onPairingUpdated?: ((pairing: WorkerPairingSession) => void) | undefined;
  onDraftUpdated?: ((draft: ThreadDraftState) => void) | undefined;
  onThreadRewound?: ((payload: { threadId: string; rewindToSeq: number }) => void) | undefined;
  onParticipantsUpdated?:
    | ((payload: {
        threadId?: string | undefined;
        token?: string | undefined;
        participants: ShareGuestParticipant[];
      }) => void)
    | undefined;
  onStatus?: ((status: StreamConnectionStatus) => void) | undefined;
  onCatchUp?: ((lastSeq: number) => void) | undefined;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(path, {
    ...init,
    headers,
    credentials: 'include',
  });

  if (response.status === 204) {
    return undefined as T;
  }

  const contentType = response.headers.get('content-type') ?? '';
  const isJson = contentType.includes('application/json');
  const body = isJson ? ((await response.json()) as unknown) : await response.text();

  if (!response.ok) {
    let message = response.statusText || `Request failed (${response.status})`;
    if (typeof body === 'object' && body !== null) {
      const record = body as Record<string, unknown>;
      if (typeof record.error === 'string' && record.error.trim()) {
        message = record.error;
      } else if (typeof record.message === 'string' && record.message.trim()) {
        message = record.message;
      }
    } else if (typeof body === 'string' && body.trim()) {
      message = body;
    }
    throw new ApiError(response.status, message);
  }

  return body as T;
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

function unwrapArrayAny<T>(data: unknown, keys: string[]): T[] {
  if (Array.isArray(data)) {
    return data as T[];
  }
  if (typeof data === 'object' && data !== null) {
    const record = data as Record<string, unknown>;
    for (const key of keys) {
      if (Array.isArray(record[key])) {
        return record[key] as T[];
      }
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

// Auth
export async function getAuthStatus(): Promise<AuthStatusResponse> {
  return requestJson<AuthStatusResponse>('/api/auth/status');
}

export async function bootstrapAdmin(input: {
  username: string;
  password: string;
  bootstrapToken?: string | undefined;
}): Promise<{ user: UserPublic }> {
  const data = await requestJson<unknown>('/api/auth/bootstrap', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return { user: unwrapObject<UserPublic>(data, 'user') };
}

export async function login(input: {
  username: string;
  password: string;
}): Promise<{ user: UserPublic }> {
  const data = await requestJson<unknown>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return { user: unwrapObject<UserPublic>(data, 'user') };
}

export async function logout(): Promise<void> {
  await requestJson<void>('/api/auth/logout', { method: 'POST' });
}

export async function joinWithInvite(input: {
  token: string;
  username: string;
  password: string;
}): Promise<{ user: UserPublic }> {
  const data = await requestJson<unknown>('/api/auth/join', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return { user: unwrapObject<UserPublic>(data, 'user') };
}

export async function changePassword(
  currentPassword: string,
  newPassword: string,
): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>('/api/auth/change-password', {
    method: 'POST',
    body: JSON.stringify({ currentPassword, newPassword }),
  });
}

export async function resetPasswordWithToken(
  token: string,
  password: string,
): Promise<{ ok: boolean; user?: UserPublic | undefined }> {
  const data = await requestJson<Record<string, unknown>>('/api/auth/reset-password', {
    method: 'POST',
    body: JSON.stringify({ token, password }),
  });
  const maybeUser =
    typeof data === 'object' && data !== null && 'user' in data
      ? (data.user as UserPublic | undefined)
      : undefined;
  return { ok: true, ...(maybeUser ? { user: maybeUser } : {}) };
}

export async function revokeAllSessions(): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>('/api/auth/revoke-all', {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export async function getMyAdminAudit(): Promise<AdminAuditEntry[]> {
  const data = await requestJson<unknown>('/api/auth/admin-audit');
  return unwrapArrayAny<AdminAuditEntry>(data, ['entries', 'audit']);
}

export async function listInvites(): Promise<InvitePublic[]> {
  const data = await requestJson<unknown>('/api/invites');
  return unwrapArray<InvitePublic>(data, 'invites');
}

export async function createInvite(input?: {
  canUseHubDocker?: boolean;
  monthlyBudgetUsd?: number | null;
  note?: string;
  expiresInDays?: number;
}): Promise<InvitePublic> {
  const data = await requestJson<unknown>('/api/invites', {
    method: 'POST',
    body: JSON.stringify(input ?? {}),
  });
  return unwrapObject<InvitePublic>(data, 'invite');
}

export async function deleteInvite(token: string): Promise<void> {
  await requestJson<void>(`/api/invites/${encodeURIComponent(token)}`, {
    method: 'DELETE',
  });
}

// Keys
export async function listKeys(): Promise<ApiKeySummary[]> {
  const data = await requestJson<unknown>('/api/keys');
  return unwrapArray<ApiKeySummary>(data, 'keys');
}

export async function addKey(input: {
  provider: string;
  label: string;
  apiKey: string;
}): Promise<ApiKeySummary> {
  const data = await requestJson<unknown>('/api/keys', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return unwrapObject<ApiKeySummary>(data, 'key');
}

export async function testApiKey(
  provider: string,
  apiKey: string,
): Promise<ApiKeyTestResult> {
  return requestJson<ApiKeyTestResult>('/api/keys/test', {
    method: 'POST',
    body: JSON.stringify({ provider, apiKey }),
  });
}

export async function deleteKey(id: string): Promise<void> {
  await requestJson<void>(`/api/keys/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

// Projects
export async function listProjects(): Promise<ProjectRecord[]> {
  const data = await requestJson<unknown>('/api/projects');
  return unwrapArray<ProjectRecord>(data, 'projects');
}

export async function createProject(input: {
  name: string;
  status?: 'active' | 'parked' | 'archived';
  goal?: string;
  inScopeNow?: string;
  notNow?: string;
  workspacePath?: string | null;
  priority?: ProjectPriority;
  commitments?: string;
}): Promise<ProjectRecord> {
  const data = await requestJson<unknown>('/api/projects', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return unwrapObject<ProjectRecord>(data, 'project');
}

export async function updateProject(
  id: string,
  patch: Partial<
    Pick<
      ProjectRecord,
      | 'name'
      | 'status'
      | 'goal'
      | 'inScopeNow'
      | 'notNow'
      | 'workspacePath'
      | 'priority'
      | 'commitments'
    >
  >,
): Promise<ProjectRecord> {
  const data = await requestJson<unknown>(`/api/projects/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  return unwrapObject<ProjectRecord>(data, 'project');
}

export async function deleteProject(projectId: string): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>(
    `/api/projects/${encodeURIComponent(projectId)}`,
    {
      method: 'DELETE',
    },
  );
}

// Threads
export async function listThreads(): Promise<ThreadRecord[]> {
  const data = await requestJson<unknown>('/api/threads');
  return unwrapArray<ThreadRecord>(data, 'threads');
}

export async function createThread(input: {
  title?: string;
  projectId?: string | null;
  environmentId?: string | null;
  environmentLabel?: string | null;
  useWorktree?: boolean;
  agentEngine?: string;
  model?: string;
  mode?: AgentMode;
  permissionMode?: PermissionMode;
  initialMessage?: string;
  attachments?: ImageAttachmentInput[] | undefined;
  clientMutationId?: string;
}): Promise<ThreadDetailResponse> {
  const data = await requestJson<unknown>('/api/threads', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  if (typeof data === 'object' && data !== null && 'thread' in data) {
    const typed = data as { thread: ThreadRecord; events?: ThreadEvent[]; approvals?: ApprovalRecord[] };
    return {
      thread: typed.thread,
      events: typed.events ?? [],
      ...(typed.approvals ? { approvals: typed.approvals } : {}),
    };
  }
  return { thread: data as ThreadRecord, events: [] };
}

export async function getThread(id: string): Promise<ThreadDetailResponse> {
  const data = await requestJson<unknown>(`/api/threads/${encodeURIComponent(id)}`);
  if (typeof data === 'object' && data !== null && 'thread' in data) {
    const typed = data as { thread: ThreadRecord; events?: ThreadEvent[]; approvals?: ApprovalRecord[] };
    return {
      thread: typed.thread,
      events: typed.events ?? [],
      ...(typed.approvals ? { approvals: typed.approvals } : {}),
    };
  }
  return { thread: data as ThreadRecord, events: [] };
}

export async function updateThread(
  id: string,
  patch: Partial<
    Pick<
      ThreadRecord,
      'title' | 'projectId' | 'environmentId' | 'agentEngine' | 'model' | 'mode' | 'permissionMode'
    >
  >,
): Promise<ThreadRecord> {
  const data = await requestJson<unknown>(`/api/threads/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  return unwrapObject<ThreadRecord>(data, 'thread');
}

export async function deleteThread(threadId: string): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>(
    `/api/threads/${encodeURIComponent(threadId)}`,
    {
      method: 'DELETE',
    },
  );
}

export async function sendMessage(
  threadId: string,
  input: {
    text: string;
    mode?: AgentMode;
    permissionMode?: PermissionMode;
    model?: string;
    attachments?: ImageAttachmentInput[] | undefined;
    clientMutationId?: string;
  },
): Promise<{ runId?: string; event?: ThreadEvent }> {
  return requestJson<{ runId?: string; event?: ThreadEvent }>(
    `/api/threads/${encodeURIComponent(threadId)}/messages`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
}

export const sendThreadMessage = sendMessage;

export async function steerThread(
  threadId: string,
  text: string,
): Promise<{
  ok: boolean;
  steered?: boolean | undefined;
  queued?: boolean | undefined;
  event?: ThreadEvent | undefined;
}> {
  return requestJson<{
    ok: boolean;
    steered?: boolean | undefined;
    queued?: boolean | undefined;
    event?: ThreadEvent | undefined;
  }>(`/api/threads/${encodeURIComponent(threadId)}/steer`, {
    method: 'POST',
    body: JSON.stringify({ text }),
  });
}

export async function forkThread(
  threadId: string,
  upToSeq?: number,
  title?: string,
): Promise<ThreadDetailResponse> {
  const body: Record<string, unknown> = {};
  if (upToSeq !== undefined) {
    body.upToSeq = upToSeq;
  }
  if (title !== undefined) {
    body.title = title;
  }
  const data = await requestJson<unknown>(
    `/api/threads/${encodeURIComponent(threadId)}/fork`,
    {
      method: 'POST',
      body: JSON.stringify(body),
    },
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

export async function readThreadFile(
  threadId: string,
  filePath: string,
): Promise<ThreadFileReadResult> {
  const data = await requestJson<unknown>(
    `/api/threads/${encodeURIComponent(threadId)}/file?path=${encodeURIComponent(filePath)}`,
  );
  return unwrapObject<ThreadFileReadResult>(data, 'file');
}

export async function stopThread(threadId: string): Promise<void> {
  await requestJson<void>(`/api/threads/${encodeURIComponent(threadId)}/stop`, {
    method: 'POST',
  });
}

export async function resolveApproval(
  threadId: string,
  approvalId: string,
  input: {
    decision: 'allow_once' | 'allow_session' | 'denied';
    callHash?: string;
    denyReason?: string;
    clientMutationId?: string;
  },
): Promise<ApprovalRecord> {
  const data = await requestJson<unknown>(
    `/api/threads/${encodeURIComponent(threadId)}/approvals/${encodeURIComponent(approvalId)}`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
  return unwrapObject<ApprovalRecord>(data, 'approval');
}

export async function approvePlan(
  threadId: string,
  planId: string,
  input?: { clientMutationId?: string },
): Promise<{ mode: AgentMode; runId?: string }> {
  return requestJson<{ mode: AgentMode; runId?: string }>(
    `/api/threads/${encodeURIComponent(threadId)}/plans/${encodeURIComponent(planId)}/approve`,
    {
      method: 'POST',
      body: JSON.stringify(input ?? {}),
    },
  );
}

// Runs & Pause All
export async function getActiveRuns(): Promise<ActiveRunsResponse> {
  const data = await requestJson<unknown>('/api/runs/active');
  if (typeof data === 'object' && data !== null) {
    const record = data as Record<string, unknown>;
    return {
      runs: Array.isArray(record.runs) ? (record.runs as ActiveRunSummary[]) : [],
      pausedAll: Boolean(record.pausedAll),
    };
  }
  return { runs: [], pausedAll: false };
}

export async function setPauseAll(paused: boolean): Promise<{ pausedAll: boolean }> {
  return requestJson<{ pausedAll: boolean }>('/api/runs/pause-all', {
    method: 'POST',
    body: JSON.stringify({ paused }),
  });
}

export async function getTodaySummary(): Promise<TodaySummary> {
  return requestJson<TodaySummary>('/api/runs/today');
}

export async function listRuns(limit = 50): Promise<RunLogEntry[]> {
  const data = await requestJson<unknown>(`/api/runs?limit=${encodeURIComponent(String(limit))}`);
  return unwrapArray<RunLogEntry>(data, 'runs');
}

// Workers (Slice 2)
export async function listWorkers(): Promise<WorkerRecord[]> {
  const data = await requestJson<unknown>('/api/workers');
  return unwrapArray<WorkerRecord>(data, 'workers');
}

export async function createWorkerPairing(): Promise<WorkerPairingSession> {
  const data = await requestJson<unknown>('/api/workers/pair', {
    method: 'POST',
    body: JSON.stringify({}),
  });
  return unwrapObject<WorkerPairingSession>(data, 'pairing');
}

export async function getWorkerPairing(id: string): Promise<WorkerPairingSession> {
  const data = await requestJson<unknown>(`/api/workers/pair/${encodeURIComponent(id)}`);
  return unwrapObject<WorkerPairingSession>(data, 'pairing');
}

export async function confirmWorkerPairing(
  id: string,
  confirm: boolean,
): Promise<{ pairing: WorkerPairingSession; worker?: WorkerRecord }> {
  const data = await requestJson<unknown>(
    `/api/workers/pair/${encodeURIComponent(id)}/confirm`,
    {
      method: 'POST',
      body: JSON.stringify({ confirm }),
    },
  );
  const record = data as { pairing?: WorkerPairingSession; worker?: WorkerRecord };
  const pairing = record.pairing ?? (data as WorkerPairingSession);
  return {
    pairing,
    ...(record.worker ? { worker: record.worker } : {}),
  };
}

export async function updateWorkerPermissions(
  workerId: string,
  patch: Partial<WorkerHubPermissions>,
): Promise<WorkerRecord> {
  const data = await requestJson<unknown>(
    `/api/workers/${encodeURIComponent(workerId)}/permissions`,
    {
      method: 'PATCH',
      body: JSON.stringify(patch),
    },
  );
  return unwrapObject<WorkerRecord>(data, 'worker');
}

export async function revokeWorker(workerId: string): Promise<WorkerRecord> {
  const data = await requestJson<unknown>(
    `/api/workers/${encodeURIComponent(workerId)}/revoke`,
    {
      method: 'POST',
      body: JSON.stringify({}),
    },
  );
  return unwrapObject<WorkerRecord>(data, 'worker');
}

export async function listWorkerActivity(params?: {
  workerId?: string;
  limit?: number;
}): Promise<WorkerActivityEntry[]> {
  const query = new URLSearchParams();
  if (params?.workerId) {
    query.set('workerId', params.workerId);
  }
  if (params?.limit !== undefined) {
    query.set('limit', String(params.limit));
  }
  const qs = query.toString();
  const data = await requestJson<unknown>(`/api/workers/activity${qs ? `?${qs}` : ''}`);
  if (Array.isArray(data)) {
    return data as WorkerActivityEntry[];
  }
  if (typeof data === 'object' && data !== null) {
    const record = data as Record<string, unknown>;
    if (Array.isArray(record.activity)) {
      return record.activity as WorkerActivityEntry[];
    }
    if (Array.isArray(record.entries)) {
      return record.entries as WorkerActivityEntry[];
    }
  }
  return [];
}

export async function listWorkerMcpTools(workerId: string): Promise<BridgedMcpTool[]> {
  const data = await requestJson<unknown>(
    `/api/workers/${encodeURIComponent(workerId)}/mcp/tools`,
  );
  return unwrapArray<BridgedMcpTool>(data, 'tools');
}

export async function observeWorkerNoca(
  workerId: string,
  lane: 'browser' | 'desktop',
  url?: string,
): Promise<NocaObservation> {
  const data = await requestJson<unknown>(
    `/api/workers/${encodeURIComponent(workerId)}/noca/observe`,
    {
      method: 'POST',
      body: JSON.stringify(url ? { lane, url } : { lane }),
    },
  );
  return unwrapObject<NocaObservation>(data, 'observation');
}

export interface AcpLoginChallengeResult {
  ok: boolean;
  agentId: AcpAgentId;
  profile: string;
  status: 'authenticated' | 'awaiting_browser' | 'failed';
  authUrl?: string | undefined;
  deviceCode?: string | undefined;
  output?: string | undefined;
  error?: string | undefined;
}

export interface AcpInstallResult {
  ok: boolean;
  agentId: AcpAgentId;
  installedPath?: string | undefined;
  output?: string | undefined;
  error?: string | undefined;
}

export async function renameWorker(workerId: string, name: string): Promise<WorkerRecord> {
  const data = await requestJson<unknown>(`/api/workers/${encodeURIComponent(workerId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ name }),
  });
  return unwrapObject<WorkerRecord>(data, 'worker');
}

export async function installWorkerAcp(
  workerId: string,
  agentId: AcpAgentId,
): Promise<AcpInstallResult> {
  const data = await requestJson<unknown>(
    `/api/workers/${encodeURIComponent(workerId)}/acp/install`,
    {
      method: 'POST',
      body: JSON.stringify({ agentId }),
    },
  );
  if (typeof data === 'object' && data !== null && 'ok' in data && !('result' in data)) {
    return data as AcpInstallResult;
  }
  return unwrapObject<AcpInstallResult>(data, 'result');
}

export async function loginWorkerAcp(
  workerId: string,
  agentId: AcpAgentId,
  profile?: string,
): Promise<AcpLoginChallengeResult> {
  const data = await requestJson<unknown>(
    `/api/workers/${encodeURIComponent(workerId)}/acp/login`,
    {
      method: 'POST',
      body: JSON.stringify(profile !== undefined ? { agentId, profile } : { agentId }),
    },
  );
  if (typeof data === 'object' && data !== null && 'ok' in data && !('result' in data)) {
    return data as AcpLoginChallengeResult;
  }
  return unwrapObject<AcpLoginChallengeResult>(data, 'result');
}

export async function setWorkerAcpProfile(
  workerId: string,
  agentId: AcpAgentId,
  profile: string,
  create?: boolean,
): Promise<{ worker?: WorkerRecord | undefined; acpAgents?: DetectedAcpAgent[] | undefined }> {
  const data = await requestJson<unknown>(
    `/api/workers/${encodeURIComponent(workerId)}/acp/profile`,
    {
      method: 'POST',
      body: JSON.stringify(
        create !== undefined ? { agentId, profile, create } : { agentId, profile },
      ),
    },
  );
  if (typeof data === 'object' && data !== null) {
    const rec = data as Record<string, unknown>;
    if ('worker' in rec && rec.worker) {
      return { worker: rec.worker as WorkerRecord };
    }
    if ('id' in rec && 'acpAgents' in rec) {
      return { worker: data as WorkerRecord };
    }
    if ('acpAgents' in rec && Array.isArray(rec.acpAgents)) {
      return { acpAgents: rec.acpAgents as DetectedAcpAgent[] };
    }
  }
  return {};
}

// Changes, Snapshots, Checks & Commit (Slice 3)
export async function getThreadChanges(
  threadId: string,
  baseSha?: string,
): Promise<ThreadChangesResponse> {
  const qs = baseSha ? `?baseSha=${encodeURIComponent(baseSha)}` : '';
  return requestJson<ThreadChangesResponse>(
    `/api/threads/${encodeURIComponent(threadId)}/changes${qs}`,
  );
}

export async function takeThreadSnapshot(
  threadId: string,
  label?: string,
): Promise<ShadowSnapshotRecord> {
  const data = await requestJson<unknown>(
    `/api/threads/${encodeURIComponent(threadId)}/snapshots`,
    {
      method: 'POST',
      body: JSON.stringify(label ? { label } : {}),
    },
  );
  return unwrapObject<ShadowSnapshotRecord>(data, 'snapshot');
}

export async function restoreThreadSnapshot(
  threadId: string,
  sha: string,
  options?: { rewindToSeq?: number },
): Promise<{
  undoSnapshot: ShadowSnapshotRecord;
  restoredSha: string;
  rewoundEventsCount?: number;
}> {
  return requestJson<{
    undoSnapshot: ShadowSnapshotRecord;
    restoredSha: string;
    rewoundEventsCount?: number;
  }>(
    `/api/threads/${encodeURIComponent(threadId)}/snapshots/${encodeURIComponent(sha)}/restore`,
    {
      method: 'POST',
      body: JSON.stringify(options ?? {}),
    },
  );
}

export async function revertChangedFile(
  threadId: string,
  filePath: string,
): Promise<{ undoSnapshot: ShadowSnapshotRecord }> {
  return requestJson<{ undoSnapshot: ShadowSnapshotRecord }>(
    `/api/threads/${encodeURIComponent(threadId)}/changes/revert-file`,
    {
      method: 'POST',
      body: JSON.stringify({ path: filePath }),
    },
  );
}

export async function revertChangedHunk(
  threadId: string,
  filePath: string,
  patch: string,
): Promise<{ undoSnapshot: ShadowSnapshotRecord }> {
  return requestJson<{ undoSnapshot: ShadowSnapshotRecord }>(
    `/api/threads/${encodeURIComponent(threadId)}/changes/revert-hunk`,
    {
      method: 'POST',
      body: JSON.stringify({ path: filePath, patch }),
    },
  );
}

export async function runThreadChecks(
  threadId: string,
  command?: string,
): Promise<{ check: CheckRunResult; run: RunLogEntry }> {
  return requestJson<{ check: CheckRunResult; run: RunLogEntry }>(
    `/api/threads/${encodeURIComponent(threadId)}/changes/checks`,
    {
      method: 'POST',
      body: JSON.stringify(command ? { command } : {}),
    },
  );
}

export async function commitThreadChanges(
  threadId: string,
  input: { message: string; files?: string[] },
): Promise<{ sha: string; summary: string; snapshot?: ShadowSnapshotRecord }> {
  return requestJson<{ sha: string; summary: string; snapshot?: ShadowSnapshotRecord }>(
    `/api/threads/${encodeURIComponent(threadId)}/changes/commit`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
}

export async function generateCommitMessage(
  threadId: string,
): Promise<{ message: string }> {
  const data = await requestJson<unknown>(
    `/api/threads/${encodeURIComponent(threadId)}/changes/commit-message`,
    {
      method: 'POST',
      body: JSON.stringify({}),
    },
  );
  if (typeof data === 'object' && data !== null) {
    const rec = data as Record<string, unknown>;
    if (typeof rec.message === 'string') {
      return { message: rec.message };
    }
    if (typeof rec.commitMessage === 'string') {
      return { message: rec.commitMessage };
    }
  }
  return { message: '' };
}

// Move Chat, Draft Sync, VAPID Web Push, Optional Hub Docker (Slice 4)
export async function moveThread(
  threadId: string,
  input: MoveThreadRequest,
): Promise<MoveThreadResult> {
  return requestJson<MoveThreadResult>(
    `/api/threads/${encodeURIComponent(threadId)}/move`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
}

export async function getThreadDraft(threadId: string): Promise<ThreadDraftState> {
  const data = await requestJson<unknown>(
    `/api/threads/${encodeURIComponent(threadId)}/draft`,
  );
  return unwrapObject<ThreadDraftState>(data, 'draft');
}

export async function saveThreadDraft(
  threadId: string,
  input: { text: string; lastReadSeq?: number },
): Promise<ThreadDraftState> {
  const data = await requestJson<unknown>(
    `/api/threads/${encodeURIComponent(threadId)}/draft`,
    {
      method: 'PUT',
      body: JSON.stringify(input),
    },
  );
  return unwrapObject<ThreadDraftState>(data, 'draft');
}

export async function getVapidPublicKey(): Promise<{ publicKey: string; enabled: boolean }> {
  return requestJson<{ publicKey: string; enabled: boolean }>(
    '/api/push/vapid-public-key',
  );
}

export async function listPushSubscriptions(): Promise<PushSubscriptionSummary[]> {
  const data = await requestJson<unknown>('/api/push/subscriptions');
  return unwrapArray<PushSubscriptionSummary>(data, 'subscriptions');
}

export async function subscribePush(
  input: PushSubscriptionInput,
): Promise<PushSubscriptionSummary> {
  const data = await requestJson<unknown>('/api/push/subscribe', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return unwrapObject<PushSubscriptionSummary>(data, 'subscription');
}

export async function unsubscribePush(endpoint: string): Promise<void> {
  await requestJson<void>('/api/push/subscribe', {
    method: 'DELETE',
    body: JSON.stringify({ endpoint }),
  });
}

export async function getHubDockerStatus(): Promise<HubDockerStatus> {
  return requestJson<HubDockerStatus>('/api/workers/docker/status');
}

export interface CloudEnvCreateResult {
  worker?: WorkerRecord | undefined;
  containerId?: string | undefined;
  name?: string | undefined;
  pairingId?: string | undefined;
  state?: string | undefined;
}

export interface DockerContainerActionResult {
  worker?: WorkerRecord | undefined;
  ok?: boolean | undefined;
  containerId?: string | undefined;
  state?: 'running' | 'stopped' | 'creating' | 'error' | undefined;
}

export async function createHubDockerSandbox(input?: {
  name?: string;
  preinstallAcp?: AcpAgentId[];
}): Promise<CloudEnvCreateResult> {
  const data = await requestJson<unknown>('/api/workers/docker', {
    method: 'POST',
    body: JSON.stringify(input ?? {}),
  });
  if (typeof data === 'object' && data !== null) {
    const rec = data as Record<string, unknown>;
    if ('worker' in rec && rec.worker) {
      return { worker: rec.worker as WorkerRecord };
    }
    if ('id' in rec && 'fingerprint' in rec) {
      return { worker: data as WorkerRecord };
    }
    return data as CloudEnvCreateResult;
  }
  return {};
}

export async function startDockerEnv(workerId: string): Promise<DockerContainerActionResult> {
  const data = await requestJson<unknown>(
    `/api/workers/${encodeURIComponent(workerId)}/docker/start`,
    {
      method: 'POST',
      body: JSON.stringify({}),
    },
  );
  if (typeof data === 'object' && data !== null) {
    const rec = data as Record<string, unknown>;
    if ('worker' in rec && rec.worker) {
      return { worker: rec.worker as WorkerRecord };
    }
    if ('id' in rec && 'fingerprint' in rec) {
      return { worker: data as WorkerRecord };
    }
    return data as DockerContainerActionResult;
  }
  return {};
}

export async function stopDockerEnv(workerId: string): Promise<DockerContainerActionResult> {
  const data = await requestJson<unknown>(
    `/api/workers/${encodeURIComponent(workerId)}/docker/stop`,
    {
      method: 'POST',
      body: JSON.stringify({}),
    },
  );
  if (typeof data === 'object' && data !== null) {
    const rec = data as Record<string, unknown>;
    if ('worker' in rec && rec.worker) {
      return { worker: rec.worker as WorkerRecord };
    }
    if ('id' in rec && 'fingerprint' in rec) {
      return { worker: data as WorkerRecord };
    }
    return data as DockerContainerActionResult;
  }
  return {};
}

export async function deleteDockerEnv(
  workerId: string,
  deleteVolume?: boolean,
): Promise<{ ok: boolean }> {
  const qs = deleteVolume ? '?deleteVolume=true' : '';
  return requestJson<{ ok: boolean }>(
    `/api/workers/${encodeURIComponent(workerId)}/docker${qs}`,
    {
      method: 'DELETE',
    },
  );
}

// Learning, Routing, Endpoints & Second Opinion (Slice 5)
export async function listLessons(
  scope?: string,
): Promise<{ lessons: LessonRecord[]; activeTokens: number; tokenBudget: number }> {
  const qs =
    scope && scope !== 'all' ? `?scope=${encodeURIComponent(scope)}` : '';
  const data = await requestJson<unknown>(`/api/learning/lessons${qs}`);
  if (typeof data === 'object' && data !== null) {
    const record = data as Record<string, unknown>;
    return {
      lessons: Array.isArray(record.lessons)
        ? (record.lessons as LessonRecord[])
        : [],
      activeTokens:
        typeof record.activeTokens === 'number' ? record.activeTokens : 0,
      tokenBudget:
        typeof record.tokenBudget === 'number' ? record.tokenBudget : 500,
    };
  }
  return { lessons: [], activeTokens: 0, tokenBudget: 500 };
}

export async function proposeLesson(input: {
  scope: string;
  title: string;
  rule: string;
  createdFromRun?: string | null;
}): Promise<LessonRecord> {
  const data = await requestJson<unknown>('/api/learning/lessons', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return unwrapObject<LessonRecord>(data, 'lesson');
}

export async function mutateLesson(
  id: string,
  input: {
    action: 'test' | 'stop' | 'promote' | 'revert' | 'retry' | 'promote_scope';
    targetScope?: string;
  },
): Promise<LessonRecord> {
  const data = await requestJson<unknown>(
    `/api/learning/lessons/${encodeURIComponent(id)}/action`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
  return unwrapObject<LessonRecord>(data, 'lesson');
}

export async function listKnowledgeFiles(): Promise<KnowledgeFileRecord[]> {
  const data = await requestJson<unknown>('/api/learning/files');
  return unwrapArray<KnowledgeFileRecord>(data, 'files');
}

export async function saveKnowledgeFile(
  relativePath: string,
  content: string,
): Promise<KnowledgeFileRecord> {
  const data = await requestJson<unknown>('/api/learning/files', {
    method: 'PUT',
    body: JSON.stringify({ relativePath, content }),
  });
  return unwrapObject<KnowledgeFileRecord>(data, 'file');
}

export async function deleteKnowledgeFile(relativePath: string): Promise<void> {
  await requestJson<void>(
    `/api/learning/files?path=${encodeURIComponent(relativePath)}`,
    {
      method: 'DELETE',
    },
  );
}

export async function listSkills(): Promise<SkillSummary[]> {
  const data = await requestJson<unknown>('/api/learning/skills');
  return unwrapArray<SkillSummary>(data, 'skills');
}

export async function getSkill(name: string): Promise<SkillRecord> {
  const data = await requestJson<unknown>(
    `/api/learning/skills/${encodeURIComponent(name)}`,
  );
  return unwrapObject<SkillRecord>(data, 'skill');
}

export async function saveSkill(input: {
  name: string;
  description: string;
  content: string;
}): Promise<SkillRecord> {
  const data = await requestJson<unknown>('/api/learning/skills', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return unwrapObject<SkillRecord>(data, 'skill');
}

export async function deleteSkill(slug: string): Promise<void> {
  await requestJson<void>(
    `/api/learning/skills/${encodeURIComponent(slug)}`,
    {
      method: 'DELETE',
    },
  );
}

export type LearningCostWindow = 'month' | '30d' | 'all';

export async function getLearningRouting(window?: LearningCostWindow): Promise<{
  routes: TaskRouteRule[];
  subscriptions: SubscriptionPlanRecord[];
  projectCosts: ProjectCostRollup[];
}> {
  const qs = window ? `?window=${encodeURIComponent(window)}` : '';
  const data = await requestJson<unknown>(`/api/learning/routing${qs}`);
  if (typeof data === 'object' && data !== null) {
    const record = data as Record<string, unknown>;
    return {
      routes: Array.isArray(record.routes)
        ? (record.routes as TaskRouteRule[])
        : [],
      subscriptions: Array.isArray(record.subscriptions)
        ? (record.subscriptions as SubscriptionPlanRecord[])
        : [],
      projectCosts: Array.isArray(record.projectCosts)
        ? (record.projectCosts as ProjectCostRollup[])
        : [],
    };
  }
  return { routes: [], subscriptions: [], projectCosts: [] };
}

export async function updateTaskRoute(
  taskType: string,
  input: { agentEngine: string; model: string },
): Promise<TaskRouteRule> {
  const data = await requestJson<unknown>(
    `/api/learning/routing/${encodeURIComponent(taskType)}`,
    {
      method: 'PUT',
      body: JSON.stringify(input),
    },
  );
  return unwrapObject<TaskRouteRule>(data, 'route');
}

export async function applyMeasuredDefaults(): Promise<{
  routes: TaskRouteRule[];
  updatedCount: number;
}> {
  const data = await requestJson<unknown>('/api/learning/routing/apply-measured', {
    method: 'POST',
    body: JSON.stringify({}),
  });
  if (typeof data === 'object' && data !== null) {
    const record = data as Record<string, unknown>;
    return {
      routes: Array.isArray(record.routes)
        ? (record.routes as TaskRouteRule[])
        : [],
      updatedCount:
        typeof record.updatedCount === 'number' ? record.updatedCount : 0,
    };
  }
  return { routes: [], updatedCount: 0 };
}

export async function saveSubscriptionPlan(input: {
  engineKey: string;
  label: string;
  monthlyCostUsd: number;
}): Promise<SubscriptionPlanRecord> {
  const data = await requestJson<unknown>('/api/learning/subscriptions', {
    method: 'PUT',
    body: JSON.stringify(input),
  });
  if (typeof data === 'object' && data !== null) {
    if ('subscription' in data) {
      return (data as { subscription: SubscriptionPlanRecord }).subscription;
    }
    if ('plan' in data) {
      return (data as { plan: SubscriptionPlanRecord }).plan;
    }
  }
  return data as SubscriptionPlanRecord;
}

export async function deleteSubscriptionPlan(id: string): Promise<void> {
  await requestJson<void>(
    `/api/learning/subscriptions/${encodeURIComponent(id)}`,
    {
      method: 'DELETE',
    },
  );
}

export const getLearningAnalytics = getLearningRouting;

export async function verifyRunHuman(
  runId: string,
  outcome: 'pass' | 'fail',
): Promise<RunLogEntry> {
  const data = await requestJson<unknown>(
    `/api/runs/${encodeURIComponent(runId)}/verify`,
    {
      method: 'POST',
      body: JSON.stringify({ outcome }),
    },
  );
  return unwrapObject<RunLogEntry>(data, 'run');
}

export async function exportAnonymizedBenchmarks(): Promise<AnonymizedBenchmarkExport> {
  return requestJson<AnonymizedBenchmarkExport>('/api/learning/export');
}

export async function getLearningMarket(params?: {
  category?: SubscriptionCategory;
  q?: string;
  uncensoredOnly?: boolean;
  limit?: number;
}): Promise<MarketSnapshot> {
  const search = new URLSearchParams();
  if (params?.category) {
    search.set('category', params.category);
  }
  if (params?.q && params.q.trim()) {
    search.set('q', params.q.trim());
  }
  if (params?.uncensoredOnly) {
    search.set('uncensoredOnly', 'true');
  }
  if (typeof params?.limit === 'number' && Number.isFinite(params.limit)) {
    search.set('limit', String(params.limit));
  }
  const qs = search.toString();
  const data = await requestJson<unknown>(
    qs ? `/api/learning/market?${qs}` : '/api/learning/market',
  );
  return unwrapObject<MarketSnapshot>(data, 'market');
}

export async function refreshLearningMarket(): Promise<MarketSnapshot> {
  const data = await requestJson<unknown>('/api/learning/market/refresh', {
    method: 'POST',
    body: JSON.stringify({}),
  });
  return unwrapObject<MarketSnapshot>(data, 'market');
}

export async function listCustomEndpoints(): Promise<CustomEndpointRecord[]> {
  const data = await requestJson<unknown>('/api/endpoints');
  return unwrapArray<CustomEndpointRecord>(data, 'endpoints');
}

export async function addCustomEndpoint(input: {
  name: string;
  providerId?: string;
  baseUrl: string;
  models: string[];
  apiKey?: string;
  isLocal?: boolean;
}): Promise<CustomEndpointRecord> {
  const data = await requestJson<unknown>('/api/endpoints', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return unwrapObject<CustomEndpointRecord>(data, 'endpoint');
}

export async function deleteCustomEndpoint(id: string): Promise<void> {
  await requestJson<void>(`/api/endpoints/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

// Remote HTTP MCP servers
export async function listRemoteMcpServers(): Promise<RemoteMcpServerRecord[]> {
  const data = await requestJson<unknown>('/api/mcp/servers');
  return unwrapArray<RemoteMcpServerRecord>(data, 'servers');
}

export async function addRemoteMcpServer(input: {
  name: string;
  url: string;
  authToken?: string;
  enabled?: boolean;
}): Promise<RemoteMcpServerRecord> {
  const data = await requestJson<unknown>('/api/mcp/servers', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return unwrapObject<RemoteMcpServerRecord>(data, 'server');
}

export async function updateRemoteMcpServer(
  id: string,
  patch: {
    name?: string;
    url?: string;
    authToken?: string;
    enabled?: boolean;
  },
): Promise<RemoteMcpServerRecord> {
  const data = await requestJson<unknown>(
    `/api/mcp/servers/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(patch),
    },
  );
  return unwrapObject<RemoteMcpServerRecord>(data, 'server');
}

export async function deleteRemoteMcpServer(id: string): Promise<void> {
  await requestJson<void>(`/api/mcp/servers/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function testRemoteMcpServer(id: string): Promise<{
  ok: boolean;
  server?: RemoteMcpServerRecord;
  toolCount?: number;
  error?: string;
}> {
  return requestJson<{
    ok: boolean;
    server?: RemoteMcpServerRecord;
    toolCount?: number;
    error?: string;
  }>(`/api/mcp/servers/${encodeURIComponent(id)}/test`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export async function connectDashSso(url?: string): Promise<ConnectDashSsoResult> {
  return requestJson<ConnectDashSsoResult>('/api/mcp/remote/connect-dash', {
    method: 'POST',
    body: JSON.stringify(url ? { url } : {}),
  });
}

// Admin Control Plane
export async function listAdminUsers(): Promise<AdminUserOverview[]> {
  const data = await requestJson<unknown>('/api/admin/users');
  return unwrapArray<AdminUserOverview>(data, 'users');
}

export async function updateAdminUser(
  id: string,
  patch: {
    isAdmin?: boolean;
    canUseHubDocker?: boolean;
    disabled?: boolean;
    monthlyBudgetUsd?: number | null;
  },
): Promise<AdminUserOverview> {
  const data = await requestJson<unknown>(`/api/admin/users/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  return unwrapObject<AdminUserOverview>(data, 'user');
}

export async function deleteAdminUser(id: string): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>(`/api/admin/users/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function createAdminPasswordResetLink(id: string): Promise<{
  token: string;
  resetUrl?: string | undefined;
  expiresAt?: string | undefined;
}> {
  return requestJson<{
    token: string;
    resetUrl?: string | undefined;
    expiresAt?: string | undefined;
  }>(`/api/admin/users/${encodeURIComponent(id)}/reset-password`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export async function revokeAdminUserSessions(id: string): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>(
    `/api/admin/users/${encodeURIComponent(id)}/revoke-sessions`,
    {
      method: 'POST',
      body: JSON.stringify({}),
    },
  );
}

export async function startAdminAssist(userId: string): Promise<AdminAssistState> {
  const data = await requestJson<unknown>('/api/admin/assist', {
    method: 'POST',
    body: JSON.stringify({ userId }),
  });
  return unwrapObject<AdminAssistState>(data, 'assist');
}

export async function stopAdminAssist(): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>('/api/admin/assist/stop', {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export async function listAdminAudit(): Promise<AdminAuditEntry[]> {
  const data = await requestJson<unknown>('/api/admin/audit');
  return unwrapArrayAny<AdminAuditEntry>(data, ['entries', 'audit']);
}

export async function listAdminSharedKeys(): Promise<HubSharedKeySummary[]> {
  const data = await requestJson<unknown>('/api/admin/shared-keys');
  return unwrapArray<HubSharedKeySummary>(data, 'keys');
}

export async function addAdminSharedKey(input: {
  provider: string;
  label?: string;
  apiKey: string;
  defaultMonthlyCapUsd?: number | null;
  enabled?: boolean;
}): Promise<HubSharedKeySummary> {
  const data = await requestJson<unknown>('/api/admin/shared-keys', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return unwrapObject<HubSharedKeySummary>(data, 'key');
}

export async function deleteAdminSharedKey(id: string): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>(
    `/api/admin/shared-keys/${encodeURIComponent(id)}`,
    {
      method: 'DELETE',
    },
  );
}

export async function listAdminWorkers(): Promise<AdminWorkerOverview[]> {
  const data = await requestJson<unknown>('/api/admin/workers');
  return unwrapArray<AdminWorkerOverview>(data, 'workers');
}

export async function revokeAdminWorker(
  id: string,
): Promise<{ ok: boolean; worker?: WorkerRecord | undefined }> {
  return requestJson<{ ok: boolean; worker?: WorkerRecord | undefined }>(
    `/api/admin/workers/${encodeURIComponent(id)}/revoke`,
    {
      method: 'POST',
      body: JSON.stringify({}),
    },
  );
}

export async function pauseAllHub(): Promise<{ pausedAll: boolean }> {
  return requestJson<{ pausedAll: boolean }>('/api/admin/pause-all', {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export async function requestSecondOpinionReview(
  threadId: string,
  input?: { agentEngine?: string; model?: string },
): Promise<SecondOpinionReviewResult> {
  const data = await requestJson<unknown>(
    `/api/threads/${encodeURIComponent(threadId)}/changes/review`,
    {
      method: 'POST',
      body: JSON.stringify(input ?? {}),
    },
  );
  return unwrapObject<SecondOpinionReviewResult>(data, 'review');
}

// Artifacts, Share Links, Guest Collaboration, Project Members & Kickstart (Slice 6)
export async function listThreadArtifacts(threadId: string): Promise<ArtifactRecord[]> {
  const data = await requestJson<unknown>(
    `/api/threads/${encodeURIComponent(threadId)}/artifacts`,
  );
  return unwrapArray<ArtifactRecord>(data, 'artifacts');
}

export async function createThreadArtifact(
  threadId: string,
  input: {
    artifactId?: string;
    title: string;
    kind: ArtifactKind;
    content: string;
    mimeType?: string;
    sourceLabel?: string;
    mcpAppUri?: string;
  },
): Promise<ArtifactRecord> {
  const data = await requestJson<unknown>(
    `/api/threads/${encodeURIComponent(threadId)}/artifacts`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
  return unwrapObject<ArtifactRecord>(data, 'artifact');
}

export async function listOwnerShares(): Promise<ShareLinkRecord[]> {
  const data = await requestJson<unknown>('/api/shares');
  return unwrapArray<ShareLinkRecord>(data, 'shares');
}

export async function getThreadShare(threadId: string): Promise<ShareLinkRecord | null> {
  try {
    const data = await requestJson<unknown>(
      `/api/threads/${encodeURIComponent(threadId)}/share`,
    );
    if (data === null || data === undefined) {
      return null;
    }
    if (typeof data === 'object' && 'share' in data) {
      const share = (data as { share: ShareLinkRecord | null }).share;
      return share ?? null;
    }
    return data as ShareLinkRecord;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      return null;
    }
    throw err;
  }
}

export async function createThreadShare(
  threadId: string,
  input?: { mode?: ShareMode; scope?: Partial<ShareScope>; artifactId?: string | null },
): Promise<ShareLinkRecord> {
  const data = await requestJson<unknown>(
    `/api/threads/${encodeURIComponent(threadId)}/share`,
    {
      method: 'POST',
      body: JSON.stringify(input ?? {}),
    },
  );
  return unwrapObject<ShareLinkRecord>(data, 'share');
}

export async function updateShareLink(
  token: string,
  patch: { mode?: ShareMode; scope?: Partial<ShareScope> },
): Promise<ShareLinkRecord> {
  const data = await requestJson<unknown>(`/api/shares/${encodeURIComponent(token)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  return unwrapObject<ShareLinkRecord>(data, 'share');
}

export async function revokeShareLink(token: string): Promise<void> {
  await requestJson<void>(`/api/shares/${encodeURIComponent(token)}`, {
    method: 'DELETE',
  });
}

export async function getPublicShare(token: string): Promise<PublicShareView> {
  const data = await requestJson<unknown>(`/api/public/s/${encodeURIComponent(token)}`);
  if (typeof data === 'object' && data !== null) {
    if ('share' in data) {
      return (data as { share: PublicShareView }).share;
    }
    if ('view' in data) {
      return (data as { view: PublicShareView }).view;
    }
  }
  return data as PublicShareView;
}

export async function sendPublicShareMessage(
  token: string,
  input: { displayName: string; text: string },
): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>(
    `/api/public/s/${encodeURIComponent(token)}/messages`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
}

export async function listProjectMembers(
  projectId: string,
): Promise<ProjectMemberRecord[]> {
  const data = await requestJson<unknown>(
    `/api/projects/${encodeURIComponent(projectId)}/members`,
  );
  return unwrapArray<ProjectMemberRecord>(data, 'members');
}

export async function addProjectMember(
  projectId: string,
  username: string,
): Promise<ProjectMemberRecord> {
  const data = await requestJson<unknown>(
    `/api/projects/${encodeURIComponent(projectId)}/members`,
    {
      method: 'POST',
      body: JSON.stringify({ username }),
    },
  );
  return unwrapObject<ProjectMemberRecord>(data, 'member');
}

export async function removeProjectMember(
  projectId: string,
  memberUserId: string,
): Promise<void> {
  await requestJson<void>(
    `/api/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(memberUserId)}`,
    {
      method: 'DELETE',
    },
  );
}

export async function kickstartProject(
  input: KickstartRequest,
): Promise<KickstartSessionResult> {
  const data = await requestJson<unknown>('/api/projects/kickstart', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return unwrapObject<KickstartSessionResult>(data, 'kickstart');
}

export async function kickstartProjectStep2(
  projectId: string,
  input: { threadId: string; agentEngine?: string; model?: string },
): Promise<{ runId?: string }> {
  return requestJson<{ runId?: string }>(
    `/api/projects/${encodeURIComponent(projectId)}/kickstart/step2`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
}

export interface PublicShareStreamOptions {
  token: string;
  afterSeq: number;
  onEvent: (event: ThreadEvent) => void;
  onParticipantsUpdated?: ((participants: ShareGuestParticipant[]) => void) | undefined;
  onShareUpdated?: ((view: Partial<PublicShareView>) => void) | undefined;
  onShareRevoked?: (() => void) | undefined;
  onStatus?: ((status: StreamConnectionStatus) => void) | undefined;
  onCatchUp?: (() => void) | undefined;
}

/**
 * Connects a guest viewer/collaborator to the public share SSE stream.
 */
export function connectPublicShareStream(options: PublicShareStreamOptions): () => void {
  let cursor = options.afterSeq;
  let closed = false;
  let source: EventSource | null = null;
  let reconnectTimer: number | null = null;

  const clearReconnect = (): void => {
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const buildUrl = (): string => {
    const params = new URLSearchParams();
    params.set('afterSeq', String(cursor));
    return `/api/public/s/${encodeURIComponent(options.token)}/stream?${params.toString()}`;
  };

  const handlePayload = (raw: string): void => {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown> | null;
      if (!parsed || typeof parsed !== 'object') {
        return;
      }
      if (typeof parsed.seq === 'number' && typeof parsed.type === 'string') {
        const event = parsed as unknown as ThreadEvent;
        if (event.seq > cursor) {
          cursor = event.seq;
        }
        options.onEvent(event);
      }
    } catch {
      // Ignore malformed public SSE payloads.
    }
  };

  const openStream = (): void => {
    if (closed) {
      return;
    }
    clearReconnect();
    if (source) {
      source.close();
      source = null;
    }
    options.onStatus?.('connecting');
    const es = new EventSource(buildUrl());
    source = es;

    es.onopen = () => {
      if (!closed) {
        options.onStatus?.('open');
      }
    };

    es.onmessage = (msg) => {
      handlePayload(msg.data);
    };

    es.addEventListener('thread_event', (msg) => {
      handlePayload((msg as MessageEvent<string>).data);
    });

    es.addEventListener('participants_updated', (msg) => {
      try {
        const parsed = JSON.parse((msg as MessageEvent<string>).data) as unknown;
        const participants = unwrapArray<ShareGuestParticipant>(parsed, 'participants');
        options.onParticipantsUpdated?.(participants);
      } catch {
        // Ignore malformed participants_updated frame.
      }
    });

    es.addEventListener('share_updated', (msg) => {
      try {
        const parsed = JSON.parse((msg as MessageEvent<string>).data) as Partial<PublicShareView>;
        options.onShareUpdated?.(parsed);
      } catch {
        // Ignore malformed share_updated frame.
      }
    });

    es.addEventListener('share_revoked', () => {
      options.onShareRevoked?.();
      closed = true;
      es.close();
      source = null;
      options.onStatus?.('closed');
    });

    es.onerror = () => {
      if (closed) {
        return;
      }
      options.onStatus?.('reconnecting');
      es.close();
      source = null;
      clearReconnect();
      reconnectTimer = window.setTimeout(() => {
        openStream();
      }, 2500);
    };
  };

  const handleCatchUp = (): void => {
    if (closed) {
      return;
    }
    if (document.visibilityState === 'visible') {
      options.onCatchUp?.();
      if (!source || source.readyState === EventSource.CLOSED) {
        openStream();
      }
    }
  };

  document.addEventListener('visibilitychange', handleCatchUp);
  window.addEventListener('online', handleCatchUp);
  openStream();

  return () => {
    closed = true;
    clearReconnect();
    document.removeEventListener('visibilitychange', handleCatchUp);
    window.removeEventListener('online', handleCatchUp);
    if (source) {
      source.close();
      source = null;
    }
    options.onStatus?.('closed');
  };
}

/**
 * Connects to the Hub SSE stream using EventSource with monotonic `afterSeq` tracking
 * and automatic catch-up on visibility restore / network online events.
 */
export function connectEventStream(options: EventStreamOptions): () => void {
  let cursor = options.afterSeq;
  let closed = false;
  let source: EventSource | null = null;
  let reconnectTimer: number | null = null;

  const clearReconnect = (): void => {
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const buildUrl = (): string => {
    const params = new URLSearchParams();
    params.set('afterSeq', String(cursor));
    if (options.threadId) {
      params.set('threadId', options.threadId);
    }
    return `/api/events?${params.toString()}`;
  };

  const handleThreadEvent = (raw: string): void => {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (typeof parsed !== 'object' || parsed === null) {
        return;
      }
      const record = parsed as Record<string, unknown>;
      if (typeof record.pausedAll === 'boolean' && !('seq' in record)) {
        options.onPauseAll?.(record.pausedAll);
        return;
      }
      if ('runs' in record && Array.isArray(record.runs) && typeof record.pausedAll === 'boolean') {
        options.onRunsUpdated?.(record as unknown as ActiveRunsResponse);
        return;
      }
      if (typeof record.seq === 'number' && typeof record.type === 'string') {
        const event = record as unknown as ThreadEvent;
        if (event.seq > cursor) {
          cursor = event.seq;
        }
        options.onEvent(event);
      }
    } catch {
      // Ignore malformed SSE payloads.
    }
  };

  const openStream = (): void => {
    if (closed) {
      return;
    }
    clearReconnect();
    if (source) {
      source.close();
      source = null;
    }

    options.onStatus?.('connecting');
    const es = new EventSource(buildUrl(), { withCredentials: true });
    source = es;

    es.onopen = () => {
      if (closed) {
        return;
      }
      options.onStatus?.('open');
    };

    es.onmessage = (msg) => {
      handleThreadEvent(msg.data);
    };

    es.addEventListener('thread_event', (msg) => {
      handleThreadEvent((msg as MessageEvent<string>).data);
    });

    es.addEventListener('pause_all', (msg) => {
      try {
        const payload = JSON.parse((msg as MessageEvent<string>).data) as { pausedAll?: boolean };
        if (typeof payload.pausedAll === 'boolean') {
          options.onPauseAll?.(payload.pausedAll);
        }
      } catch {
        // Ignore malformed pause_all frame.
      }
    });

    es.addEventListener('runs_updated', (msg) => {
      try {
        const payload = JSON.parse((msg as MessageEvent<string>).data) as ActiveRunsResponse;
        options.onRunsUpdated?.(payload);
      } catch {
        // Ignore malformed runs_updated frame.
      }
    });

    es.addEventListener('workers_updated', (msg) => {
      try {
        const parsed = JSON.parse((msg as MessageEvent<string>).data) as unknown;
        if (Array.isArray(parsed)) {
          options.onWorkersUpdated?.(parsed as WorkerRecord[]);
        } else if (
          typeof parsed === 'object' &&
          parsed !== null &&
          Array.isArray((parsed as Record<string, unknown>).workers)
        ) {
          options.onWorkersUpdated?.((parsed as { workers: WorkerRecord[] }).workers);
        } else {
          options.onWorkersUpdated?.(null);
        }
      } catch {
        // Ignore malformed workers_updated frame.
      }
    });

    es.addEventListener('worker_activity', (msg) => {
      try {
        const parsed = JSON.parse((msg as MessageEvent<string>).data) as unknown;
        const entry = unwrapObject<WorkerActivityEntry>(parsed, 'entry');
        if (entry && typeof entry.id === 'string') {
          options.onWorkerActivity?.(entry);
        }
      } catch {
        // Ignore malformed worker_activity frame.
      }
    });

    es.addEventListener('pairing_updated', (msg) => {
      try {
        const parsed = JSON.parse((msg as MessageEvent<string>).data) as unknown;
        const pairing = unwrapObject<WorkerPairingSession>(parsed, 'pairing');
        if (pairing && typeof pairing.id === 'string') {
          options.onPairingUpdated?.(pairing);
        }
      } catch {
        // Ignore malformed pairing_updated frame.
      }
    });

    es.addEventListener('draft_updated', (msg) => {
      try {
        const parsed = JSON.parse((msg as MessageEvent<string>).data) as unknown;
        const draft = unwrapObject<ThreadDraftState>(parsed, 'draft');
        if (draft && typeof draft.threadId === 'string' && typeof draft.text === 'string') {
          options.onDraftUpdated?.(draft);
        }
      } catch {
        // Ignore malformed draft_updated frame.
      }
    });

    es.addEventListener('thread_rewound', (msg) => {
      try {
        const parsed = JSON.parse((msg as MessageEvent<string>).data) as {
          threadId?: unknown;
          rewindToSeq?: unknown;
        };
        if (
          typeof parsed.threadId === 'string' &&
          typeof parsed.rewindToSeq === 'number'
        ) {
          options.onThreadRewound?.({
            threadId: parsed.threadId,
            rewindToSeq: parsed.rewindToSeq,
          });
        }
      } catch {
        // Ignore malformed thread_rewound frame.
      }
    });

    es.addEventListener('participants_updated', (msg) => {
      try {
        const parsed = JSON.parse((msg as MessageEvent<string>).data) as {
          threadId?: unknown;
          token?: unknown;
          participants?: unknown;
        };
        const participants = Array.isArray(parsed.participants)
          ? (parsed.participants as ShareGuestParticipant[])
          : unwrapArray<ShareGuestParticipant>(parsed, 'participants');
        options.onParticipantsUpdated?.({
          threadId: typeof parsed.threadId === 'string' ? parsed.threadId : undefined,
          token: typeof parsed.token === 'string' ? parsed.token : undefined,
          participants,
        });
      } catch {
        // Ignore malformed participants_updated frame.
      }
    });

    es.onerror = () => {
      if (closed) {
        return;
      }
      options.onStatus?.('reconnecting');
      es.close();
      source = null;
      clearReconnect();
      reconnectTimer = window.setTimeout(() => {
        openStream();
      }, 2000);
    };
  };

  const handleCatchUp = (): void => {
    if (closed) {
      return;
    }
    if (document.visibilityState === 'visible') {
      options.onCatchUp?.(cursor);
      if (!source || source.readyState === EventSource.CLOSED) {
        openStream();
      }
    }
  };

  document.addEventListener('visibilitychange', handleCatchUp);
  window.addEventListener('online', handleCatchUp);

  openStream();

  return () => {
    closed = true;
    clearReconnect();
    document.removeEventListener('visibilitychange', handleCatchUp);
    window.removeEventListener('online', handleCatchUp);
    if (source) {
      source.close();
      source = null;
    }
    options.onStatus?.('closed');
  };
}
