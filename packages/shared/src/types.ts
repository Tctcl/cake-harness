export type StatusKind = 'running' | 'needs-you' | 'paused' | 'finished' | 'failed';

export type InstanceProfile = 'personal' | 'business';

export interface InstanceInfo {
  name: string;
  profile: InstanceProfile;
  requireZdrAdvisory: boolean;
  defaultDashMcpName: string | null;
  defaultDashMcpUrl: string | null;
}

export type AgentMode = 'ask' | 'plan' | 'build';

export type PermissionMode = 'ask' | 'yolo';

export type VerificationTier = 'deterministic' | 'human' | 'llm-judge' | 'unverified';

export type RunOutcome = 'pass' | 'fail' | 'paused' | 'cancelled';

export interface UserPublic {
  id: string;
  username: string;
  isAdmin: boolean;
  canUseHubDocker: boolean;
  disabled?: boolean;
  monthlyBudgetUsd?: number | null;
  createdAt: string;
}

export interface AdminAssistState {
  active: boolean;
  realAdminUserId: string;
  realAdminUsername: string;
  targetUserId: string;
  targetUsername: string;
  startedAt: string;
}

export interface AdminUserOverview {
  id: string;
  username: string;
  isAdmin: boolean;
  canUseHubDocker: boolean;
  disabled: boolean;
  monthlyBudgetUsd: number | null;
  createdAt: string;
  lastActiveAt: string | null;
  keyCount: number;
  workerCount: number;
  onlineWorkerCount: number;
  monthSpendUsd: number;
}

export interface AdminAuditEntry {
  id: string;
  actorUserId: string;
  actorUsername: string;
  targetUserId: string | null;
  targetUsername: string | null;
  action: string;
  detail: string;
  createdAt: string;
}

export interface HubSharedKeySummary {
  id: string;
  provider: string;
  label: string;
  last4: string;
  enabled: boolean;
  defaultMonthlyCapUsd: number | null;
  createdAt: string;
}

export interface SsoClientSummary {
  id: string;
  name: string;
  redirectUris: string[];
  createdAt: string;
}

export interface InvitePublic {
  token: string;
  createdBy: string;
  canUseHubDocker?: boolean;
  monthlyBudgetUsd?: number | null;
  note?: string | null;
  expiresAt: string;
  usedBy: string | null;
  usedAt: string | null;
  createdAt: string;
}

export interface ApiKeySummary {
  id: string;
  provider: string;
  label: string;
  last4: string;
  createdAt: string;
}

export type ProjectPriority = 'p0' | 'p1' | 'p2' | 'p3' | 'archive' | 'delete';

export interface ProjectRecord {
  id: string;
  userId: string;
  slug: string;
  name: string;
  status: 'active' | 'parked' | 'archived';
  goal: string;
  inScopeNow: string;
  notNow: string;
  workspacePath?: string | null;
  priority?: ProjectPriority;
  commitments?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ThreadRecord {
  id: string;
  userId: string;
  projectId: string | null;
  title: string;
  environmentId: string | null;
  environmentLabel: string | null;
  worktreePath?: string | null;
  agentEngine: string;
  model: string;
  mode: AgentMode;
  permissionMode: PermissionMode;
  status: StatusKind;
  kickstartStep?: 1 | 2 | null;
  kickstartStep2Engine?: string | null;
  kickstartStep2Model?: string | null;
  updatedAt: string;
  createdAt: string;
}

interface ThreadEventEnvelope<TType extends string, TPayload> {
  seq: number;
  threadId: string;
  timestamp: string;
  type: TType;
  payload: TPayload;
}

export interface PlanStep {
  title: string;
  detail?: string;
}

export type ThreadEvent =
  | ThreadEventEnvelope<
      'user_message',
      {
        messageId: string;
        text: string;
        authorName?: string;
      }
    >
  | ThreadEventEnvelope<
      'assistant_delta',
      {
        runId: string;
        messageId: string;
        delta: string;
      }
    >
  | ThreadEventEnvelope<
      'assistant_message',
      {
        runId: string;
        messageId: string;
        text: string;
        model?: string;
      }
    >
  | ThreadEventEnvelope<
      'thought',
      {
        runId: string;
        text: string;
        model?: string;
        durationMs?: number;
        costUsd?: number;
      }
    >
  | ThreadEventEnvelope<
      'tool_call',
      {
        runId: string;
        callId: string;
        toolName: string;
        argsJson: string;
      }
    >
  | ThreadEventEnvelope<
      'tool_result',
      {
        runId: string;
        callId: string;
        toolName: string;
        output: string;
        isError: boolean;
        durationMs?: number;
      }
    >
  | ThreadEventEnvelope<
      'approval_requested',
      {
        approvalId: string;
        runId: string;
        toolName: string;
        argsJson: string;
        callHash: string;
        reason: string;
      }
    >
  | ThreadEventEnvelope<
      'approval_resolved',
      {
        approvalId: string;
        runId: string;
        decision: 'allow_once' | 'allow_session' | 'denied';
        denyReason: string | null;
      }
    >
  | ThreadEventEnvelope<
      'plan_proposed',
      {
        runId: string;
        planId: string;
        summary: string;
        steps: PlanStep[];
        targetFiles: string[];
        checks: string[];
        openQuestions: string[];
      }
    >
  | ThreadEventEnvelope<
      'plan_approved',
      {
        planId: string;
        nextMode: AgentMode;
      }
    >
  | ThreadEventEnvelope<
      'run_started',
      {
        runId: string;
        agentEngine: string;
        model: string;
        mode: AgentMode;
      }
    >
  | ThreadEventEnvelope<
      'run_paused',
      {
        runId: string;
        reason?: string;
      }
    >
  | ThreadEventEnvelope<
      'run_resumed',
      {
        runId: string;
      }
    >
  | ThreadEventEnvelope<
      'run_completed',
      {
        runId: string;
        outcome: RunOutcome;
        durationMs: number;
        costUsd: number;
      }
    >
  | ThreadEventEnvelope<
      'run_failed',
      {
        runId: string;
        error: string;
      }
    >
  | ThreadEventEnvelope<
      'tool_output_delta',
      {
        runId: string;
        toolCallId: string;
        chunk: string;
        stream?: 'stdout' | 'stderr';
      }
    >
  | ThreadEventEnvelope<
      'guest_notice',
      {
        message: string;
        level?: 'info' | 'error';
      }
    >
  | ThreadEventEnvelope<
      'mode_changed',
      {
        previousMode: AgentMode;
        mode: AgentMode;
        permissionMode: PermissionMode;
      }
    >
  | ThreadEventEnvelope<
      'artifact_emitted',
      {
        artifactId: string;
        runId?: string;
        title: string;
        kind: ArtifactKind;
        sourceLabel: string;
        version: number;
        mimeType: string;
        content: string;
        mcpAppUri?: string;
      }
    >;

export type ApprovalStatus = 'pending' | 'allow_once' | 'allow_session' | 'denied';

export interface ApprovalRecord {
  id: string;
  threadId: string;
  userId: string;
  toolName: string;
  argsJson: string;
  callHash: string;
  reason: string;
  status: ApprovalStatus;
  denyReason: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface RunLogEntry {
  runId: string;
  timestamp: string;
  threadId: string;
  userId: string;
  projectId?: string | null;
  parentRunId?: string | null;
  depth?: number;
  taskType: string;
  agent: string;
  model: string;
  environment: string;
  mode: AgentMode;
  durationMs: number;
  tokensIn: number;
  tokensCacheRead: number;
  tokensOut: number;
  costUsd: number;
  outcome: RunOutcome;
  verificationTier: VerificationTier;
  verifiedBy: string | null;
  lessonsApplied: string[];
}

export interface ActiveRunSummary {
  runId: string;
  threadId: string;
  title: string;
  status: 'running' | 'paused' | 'needs-you';
  step: string;
  startedAt: string;
  pausedAt: string | null;
}

export interface TodaySummary {
  runsToday: number;
  verifiedPassRate: number;
  verifiedCount: number;
  spendUsd: number;
  onlineWorkers: number;
  pausedAll: boolean;
}

// ---------------------------------------------------------------------------
// Slice 2: Outbound Workers, NOCA Controllers, External ACP, Local MCP Bridge
// ---------------------------------------------------------------------------

export type WorkerPermissionSetting = 'allow' | 'ask' | 'off';

export type WorkerCapabilityKey =
  | 'read'
  | 'write'
  | 'shell'
  | 'browser'
  | 'desktop'
  | 'network'
  | 'mcp';

/**
 * Local worker-side policy boundaries (`~/.cake-worker/policy.json`).
 * Enforced locally on the worker machine — Hub can NEVER widen these ceilings.
 */
export interface WorkerLocalPolicySummary {
  allowedRoots: string[];
  allowRead: boolean;
  allowWrite: boolean;
  allowShell: boolean;
  allowBrowser: boolean;
  allowDesktop: boolean;
  allowNetwork: boolean;
  allowLocalMcpBridge: boolean;
  allowedAcpBinaries: string[];
}

/**
 * Hub-side user permission matrix for a paired worker (always bounded by `localPolicy`).
 */
export interface WorkerHubPermissions {
  read: WorkerPermissionSetting;
  write: WorkerPermissionSetting;
  shell: WorkerPermissionSetting;
  browser: WorkerPermissionSetting;
  desktop: WorkerPermissionSetting;
  network: WorkerPermissionSetting;
  mcp: WorkerPermissionSetting;
}

export type AcpAgentId = 'opencode' | 'claude' | 'gemini' | 'agy' | 'codex' | 'copilot' | 'grok';

export interface DetectedAcpAgent {
  id: AcpAgentId;
  label: string;
  binaryPath: string;
  available: boolean;
  clientBrokerFs: boolean;
  clientBrokerTerminal: boolean;
  clientBrokerPermission: boolean;
  supportsMidTurnSteer: boolean;
  note?: string;
  installable?: boolean;
  authStatus?: 'unknown' | 'authenticated' | 'unauthenticated';
  authHint?: string;
  profiles?: string[];
  activeProfile?: string;
}

export interface BridgedMcpServerSummary {
  id: string;
  name: string;
  transport: 'http' | 'stdio';
  endpoint: string;
  online: boolean;
  toolCount: number;
}

export interface BridgedMcpTool {
  serverId: string;
  serverName: string;
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
}

export type WorkerConnectionState = 'online' | 'offline' | 'pending_confirm' | 'revoked';

export interface WorkerRecord {
  id: string;
  userId: string;
  name: string;
  kind: 'pc' | 'remote' | 'docker';
  platform: string;
  rootPath: string;
  publicKeyPem: string;
  fingerprint: string;
  status: WorkerConnectionState;
  latencyMs: number | null;
  lastSeenAt: string | null;
  localPolicy: WorkerLocalPolicySummary;
  permissions: WorkerHubPermissions;
  acpAgents: DetectedAcpAgent[];
  mcpServers: BridgedMcpServerSummary[];
  dockerContainerId?: string | null;
  dockerContainerState?: 'running' | 'stopped' | 'creating' | 'error' | null;
  createdAt: string;
  revokedAt: string | null;
}

export interface WorkerPairingSession {
  id: string;
  code: string;
  hubFingerprint: string;
  expiresAt: string;
  status: 'waiting' | 'awaiting_confirm' | 'confirmed' | 'rejected' | 'expired';
  pendingWorker?: {
    workerId: string;
    name: string;
    platform: string;
    rootPath: string;
    fingerprint: string;
    publicKeyPem: string;
  };
}

export interface WorkerActivityEntry {
  id: string;
  workerId: string;
  workerName: string;
  userId: string;
  timestamp: string;
  agent: string;
  kind: 'read' | 'write' | 'search' | 'shell' | 'browser' | 'desktop' | 'acp' | 'mcp' | 'policy';
  details: string;
  result: string;
  durationMs: number | null;
  allowed: boolean;
  opId?: string;
}

export interface NocaObservationNode {
  index: number;
  role: string;
  name: string;
  text?: string;
  selector?: string;
  bounds?: { x: number; y: number; width: number; height: number };
}

export interface NocaObservation {
  lane: 'browser' | 'desktop';
  stateId: string;
  title: string;
  url?: string;
  capturedAt: string;
  durationMs: number;
  nodes: NocaObservationNode[];
}

export interface NocaActionRequest {
  lane: 'browser' | 'desktop';
  stateId: string;
  action: 'navigate' | 'click' | 'type' | 'key' | 'focus' | 'observe';
  targetIndex?: number;
  selector?: string;
  url?: string;
  text?: string;
  key?: string;
  opId?: string;
}

export interface NocaActionResult {
  ok: boolean;
  code?: 'OK' | 'STALE_STATE' | 'POLICY_DENIED' | 'CONTROLLER_ERROR';
  stateId: string;
  detail: string;
  durationMs: number;
  observation?: NocaObservation;
}

// ---------------------------------------------------------------------------
// Slice 3: Cross-Platform Shadow Git Snapshots, Changes, Checks & Commit
// ---------------------------------------------------------------------------

export type DiffFileStatus = 'A' | 'M' | 'D' | 'R';

export interface DiffLine {
  kind: 'context' | 'add' | 'del';
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export interface DiffHunk {
  index: number;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  header: string;
  patch: string;
  lines: DiffLine[];
}

export interface DiffFileSummary {
  path: string;
  status: DiffFileStatus;
  added: number;
  removed: number;
  binary: boolean;
  truncated: boolean;
  hunks: DiffHunk[];
}

export interface ShadowSnapshotRecord {
  sha: string;
  label: string;
  threadId: string | null;
  turnNumber: number | null;
  eventSeq?: number | null;
  createdAt: string;
  changedFilesCount: number;
  skippedLargeFiles: string[];
}

export interface WorkspaceDiffResult {
  files: DiffFileSummary[];
  totalAdded: number;
  totalRemoved: number;
  truncated: boolean;
  skippedLargeFiles: string[];
  isGitRepo: boolean;
  branch: string | null;
}

export interface CheckRunResult {
  command: string;
  exitCode: number;
  passed: boolean;
  durationMs: number;
  output: string;
  ranAt: string;
}

export interface ThreadChangesResponse {
  threadId: string;
  workerId: string | null;
  workerName: string | null;
  online: boolean;
  diff: WorkspaceDiffResult;
  snapshots: ShadowSnapshotRecord[];
  lastCheck: CheckRunResult | null;
}

// ---------------------------------------------------------------------------
// Slice 4: Move Chat (git bundle), Worktrees, Lifecycle Hooks, Draft Sync,
//          VAPID Web Push, and Optional Hub Docker Sandbox
// ---------------------------------------------------------------------------

export interface WorkspaceWorktreeRecord {
  id: string;
  path: string;
  branch: string;
  headSha: string;
  isMain: boolean;
}

export interface WorkspaceHooksConfig {
  postEdit?: string;
  stopCheck?: string;
}

export interface HookExecutionResult {
  hook: 'postEdit' | 'stopCheck';
  command: string;
  exitCode: number;
  passed: boolean;
  durationMs: number;
  output: string;
}

export interface GitBundleExportResult {
  baseSha: string;
  branch: string | null;
  bundleBase64: string;
  sizeBytes: number;
  hasChanges: boolean;
  skippedLargeFiles: string[];
}

export interface MoveThreadRequest {
  targetEnvironmentId: string | null;
  transferChanges?: boolean;
  nextAgentEngine?: string;
  nextModel?: string;
  useWorktree?: boolean;
}

export interface MoveThreadResult {
  thread: ThreadRecord;
  transferredChanges: boolean;
  transferWarning?: string;
  worktreePath?: string | null;
}

export interface ThreadDraftState {
  threadId: string;
  text: string;
  lastReadSeq: number;
  updatedAt: string;
}

export type PushEventKind =
  | 'approval_needed'
  | 'plan_ready'
  | 'run_completed'
  | 'run_failed';

export interface PushSubscriptionInput {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}

export interface PushSubscriptionSummary {
  id: string;
  endpoint: string;
  createdAt: string;
}

export interface HubDockerStatus {
  enabled: boolean;
  dockerAvailable: boolean;
  canUseHubDocker: boolean;
  image?: string;
  activeCount?: number;
}

export interface AcpLoginChallengeResult {
  ok: boolean;
  agentId: AcpAgentId;
  profile: string;
  status: 'authenticated' | 'awaiting_browser' | 'failed';
  authUrl?: string;
  deviceCode?: string;
  output?: string;
  error?: string;
}

export interface AcpInstallResult {
  ok: boolean;
  agentId: AcpAgentId;
  installedPath?: string;
  output?: string;
  error?: string;
}

// ---------------------------------------------------------------------------
// Slice 5: Scoped Knowledge Tree, Measurable Lessons, Task Routing,
//          Subscription & Project Cost Rollup, Custom/Local OpenAI Endpoints,
//          Adversarial Second Opinion Review, and Anonymized Benchmark Export
// ---------------------------------------------------------------------------

export type KnowledgeScopeKind = 'me' | 'global' | 'domain' | 'project' | 'app';

export type LessonStatus = 'proposed' | 'testing' | 'proven' | 'reverted';

export interface LessonMetrics {
  baselineRuns: number;
  baselinePassRate: number | null;
  withLessonRuns: number;
  withLessonPassRate: number | null;
  medianDurationDeltaPct: number | null;
  medianCostDeltaPct: number | null;
}

export interface LessonRecord {
  id: string;
  scope: string; // e.g. 'global', 'domain/typescript', 'project/cake-v2', 'app/ghosthands'
  scopeKind: KnowledgeScopeKind;
  scopeLabel: string;
  slug: string;
  title: string;
  rule: string;
  status: LessonStatus;
  createdFromRun: string | null;
  updatedAt: string;
  tokenCost: number;
  metrics: LessonMetrics;
  relativePath: string;
}

export interface KnowledgeFileRecord {
  relativePath: string;
  scopeKind: KnowledgeScopeKind;
  scopeLabel: string;
  displayName: string;
  description: string;
  content: string;
  tokenCount: number;
  tokenLimit: number | null;
  updatedAt: string;
}

export type StandardTaskType =
  | 'small-edit'
  | 'repo-search'
  | 'ui-design'
  | 'systems-architecture'
  | 'security-audit'
  | 'phone-action'
  | 'general-qa';

export interface TaskRouteRule {
  taskType: string;
  label: string;
  agentEngine: string;
  model: string;
  runs: number;
  verifiedRuns: number;
  passRate: number | null;
  medianDurationMs: number | null;
  medianCostUsd: number | null;
  isSubscription: boolean;
  recommendedEngine?: string;
  recommendedModel?: string;
}

export interface SubscriptionPlanRecord {
  id: string;
  engineKey: string; // e.g. 'acp:claude', 'acp:gemini', 'acp:opencode', 'local'
  label: string;
  monthlyCostUsd: number;
  runsThisMonth: number;
  tokensThisMonth: number;
  apiEquivalentUsd: number;
  effectiveCostPerRunUsd: number | null;
  valueMultiplier: number | null;
}

export interface ProjectCostRollup {
  projectId: string | null;
  projectName: string;
  runs: number;
  verifiedPassRate: number | null;
  directApiCostUsd: number;
  amortizedSubCostUsd: number;
  totalEffectiveCostUsd: number;
}

export interface CustomEndpointRecord {
  id: string;
  name: string;
  providerId: string; // e.g. 'local-ollama', 'local-llama'
  baseUrl: string;
  models: string[];
  hasApiKey: boolean;
  last4: string | null;
  isLocal: boolean;
  createdAt: string;
}

export interface RemoteMcpServerRecord {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  hasAuthToken: boolean;
  last4: string | null;
  lastStatus: 'unknown' | 'online' | 'error';
  lastError: string | null;
  toolCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface SecondOpinionReviewResult {
  reviewThreadId: string;
  reviewerEngine: string;
  reviewerModel: string;
  runId: string;
  summary: string;
  findings: string[];
  passed: boolean | null;
}

export interface AnonymizedBenchmarkExport {
  schema: 'cake-benchmark-v1';
  exportedAt: string;
  entries: Array<{
    taskType: string;
    model: string;
    agent: string;
    durationMs: number;
    tokensIn: number;
    tokensCacheRead: number;
    tokensOut: number;
    costUsd: number;
    outcome: RunOutcome;
    verificationTier: VerificationTier;
  }>;
}

// ---------------------------------------------------------------------------
// Slice 6: Artifacts & MCP Apps (SEP-1865), Public Share Links (/s/:token),
//          Owner-Sovereign Guest Collaboration, Shared Projects, & Kickstart
// ---------------------------------------------------------------------------

export type ArtifactKind = 'html' | 'svg' | 'markdown' | 'mermaid' | 'mcp-app';

export interface ArtifactVersionRecord {
  version: number;
  content: string;
  mimeType: string;
  createdAt: string;
}

export interface ArtifactRecord {
  id: string;
  threadId: string;
  userId: string;
  title: string;
  kind: ArtifactKind;
  sourceLabel: string;
  mcpAppUri: string | null;
  latestVersion: number;
  versions: ArtifactVersionRecord[];
  createdAt: string;
  updatedAt: string;
}

export type ShareMode = 'view' | 'collaborate';

export interface ShareScope {
  artifacts: boolean;
  toolCalls: boolean;
  subagents: boolean;
}

export interface ShareGuestParticipant {
  guestId: string;
  displayName: string;
  joinedAt: string;
}

export interface ShareLinkRecord {
  token: string;
  targetType: 'thread' | 'artifact';
  threadId: string;
  artifactId: string | null;
  ownerUserId: string;
  mode: ShareMode;
  scope: ShareScope;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
  participants: ShareGuestParticipant[];
}

export interface PublicShareView {
  token: string;
  targetType: 'thread' | 'artifact';
  mode: ShareMode;
  title: string;
  ownerName: string;
  scope: ShareScope;
  events: ThreadEvent[];
  artifacts: ArtifactRecord[];
  activeArtifact?: ArtifactRecord | null;
  participants: ShareGuestParticipant[];
}

export interface ProjectMemberRecord {
  id: string;
  projectId: string;
  userId: string;
  username: string;
  addedBy: string;
  createdAt: string;
}

export interface KickstartRequest {
  name?: string;
  idea: string;
  step1AgentEngine?: string;
  step1Model?: string;
  step2AgentEngine?: string;
  step2Model?: string;
  environmentId?: string | null;
}

export interface KickstartSessionResult {
  project: ProjectRecord;
  thread: ThreadRecord;
  step: 1 | 2;
  step2AgentEngine: string;
  step2Model: string;
}

export interface SkillSummary {
  name: string;
  description: string;
  source: 'hub' | 'workspace';
  relativePath: string;
  tokenCount: number;
}

export interface SkillRecord extends SkillSummary {
  content: string;
  updatedAt: string;
}

// ---------------------------------------------------------------------------
// Market Intelligence & Curated Subscription Knowledgebase
// ---------------------------------------------------------------------------

export type SubscriptionCategory =
  | 'open-subagents'
  | 'frontier-acp'
  | 'uncensored-zdr'
  | 'lightspeed'
  | 'aggregator';

export type SubscriptionIntegrationMode =
  | 'acp-cli'
  | 'openai-api'
  | 'anthropic-api'
  | 'both'
  | 'web-only';

export interface MarketSubscriptionPlan {
  id: string;
  provider: string;
  planName: string;
  category: SubscriptionCategory;
  monthlyCostUsd: number;
  annualMonthlyUsd: number | null;
  integrationMode: SubscriptionIntegrationMode;
  acpCommand: string | null;
  openaiBaseUrl: string | null;
  anthropicBaseUrl: string | null;
  suggestedEngineKey: string;
  modelsSummary: string;
  quotaSummary: string;
  estimatedSubsidyMultiplier: string;
  privacyPosture: string;
  uncensoredFriendly: boolean;
  tosNote: string;
  bestRole: string;
  verifiedAt: string;
  sourceUrl: string;
}

export interface MarketFeedStatus {
  sourceId: string;
  label: string;
  url: string;
  lastSyncedAt: string | null;
  itemCount: number;
  status: 'fresh' | 'stale' | 'error' | 'never';
  error: string | null;
}

export interface MarketModelRecord {
  id: string;
  provider: string;
  name: string;
  inputUsdPer1M: number | null;
  outputUsdPer1M: number | null;
  cacheReadUsdPer1M: number | null;
  contextWindow: number | null;
  maxOutput: number | null;
  toolCalling: boolean;
  reasoning: boolean;
  vision: boolean;
  aiderPassRate: number | null;
  aiderCostUsd: number | null;
  sweBenchVerified: number | null;
  ugiScore: number | null;
  willingness10: number | null;
  tokensPerSec: number | null;
  ttftSec: number | null;
  sources: string[];
}

export interface SubscriptionRecommendation {
  planId: string;
  provider: string;
  planName: string;
  monthlyCostUsd: number;
  category: SubscriptionCategory;
  reason: string;
  estimatedMonthlySavingsUsd: number | null;
}

export interface MarketSnapshot {
  catalogVerifiedAt: string;
  feeds: MarketFeedStatus[];
  subscriptions: MarketSubscriptionPlan[];
  recommendations: SubscriptionRecommendation[];
  topModels: MarketModelRecord[];
  totalModelsIndexed: number;
}
