import { Buffer } from 'node:buffer'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { Context } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai/models'
import { CodemodeSandbox } from '@earendil-works/pi-codemode'
import {
  CompactionEntry,
  ConversationBusy,
  DEFAULT_COMPACTION_POLICY,
  Harness,
  LiveDoc,
  ResetEntry,
  SystemEntry,
  SessionFailed,
  UsageDoc,
} from '@earendil-works/pi-durable'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'
import type {
  Conversation,
  ConversationId,
  Cursor,
  EntryRecord,
  InputEntry,
  UsageState,
} from '@earendil-works/pi-durable'
import { postgresStorage } from 'chord-postgres/pi-durable'
import type { PostgresStorage } from 'chord-postgres/pi-durable'

import type { Config } from './config.js'
import { AppError } from './errors.js'
import { loggerFor } from './logger.js'
import type { Logger } from './logger.js'
import type { ContextUsage } from './context-usage.js'
import { measureContext } from './context-usage.js'
import type { InsightsLaneInput, ThreadInsights } from './insights.js'
import { buildInsights } from './insights.js'
import { clipped, liveActivity } from './live-activity.js'
import { createFrameLimiter, stableFrameKey } from './frames.js'
import type { LiveActivity } from './live-activity.js'
import { AgentRepository } from './agents/agent-repository.js'
import type { AgentInput, AgentPatch, AgentProfile } from './agents/agent-repository.js'
import { agentInScope } from './agents/agent-scope.js'
import { seedGlobalAgents } from './agents/global-defaults.js'
import { createCapabilityApi } from './capabilities/api.js'
import type { CapabilityApi } from './capabilities/api.js'
import { createCredentialApi } from './credentials/api.js'
import type { CredentialApi } from './credentials/api.js'
import { CredentialRepository } from './credentials/credential-repository.js'
import { createEnvironmentApi } from './environments/api.js'
import type { EnvironmentApi } from './environments/api.js'
import { createSshKeyApi } from './ssh-keys/api.js'
import type { SshKeyApi } from './ssh-keys/api.js'
import { SshKeyRepository } from './ssh-keys/ssh-key-repository.js'
import { createAuthorizedKeyDelivery } from './ssh-keys/delivery.js'
import { noSecrets, createCipherGateSecrets } from './secrets/ciphergate.js'
import { DockerContainers } from './environments/container-runtime.js'
import { DockerDaemonInstaller } from './environments/daemon-installer.js'
import { dockerConnectionString } from './environments/docker-connection.js'
import { createExecutionEnvironment } from './environments/execution-env.js'
import { createCapabilityManifests } from './environments/capabilities.js'
import { EnvironmentRepository } from './environments/environment-repository.js'
import { createLibraryApi } from './library/api.js'
import type { LibraryApi } from './library/api.js'
import { CapabilityLinks } from './capabilities/capability-links.js'
import { SkillRepository } from './capabilities/text-repository.js'
import type { TextEntry } from './capabilities/text-repository.js'
import { createAccountSpendApi } from './usage/account-spend.js'
import type { AccountSpendApi } from './usage/account-spend.js'
import { createUsageApi } from './usage/api.js'
import type { UsageApi } from './usage/api.js'
import type { TurnSpend } from './usage/accounting.js'
import { turnSpendOf } from './usage/accounting.js'
import { admitTurn } from './usage/admission.js'
import { createMeterReader } from './usage/meters.js'
import { createUsageRecorder } from './usage/recorder.js'
import { UsageRepository } from './usage/usage-repository.js'
import { createProviderApi } from './providers/api.js'
import type { ProviderApi } from './providers/api.js'
import { AccountRepository, accountCredentials } from './providers/accounts.js'
import { fetchMeters } from './providers/provider-client.js'
import { CallJournal, createProviderRouter } from './providers/router-models.js'
import { RoutingRepository } from './providers/routing-repository.js'
import { OAuthService, oauthRefresh } from './providers/oauth.js'
import {
  mergeRunSettings,
  modelCatalogOf,
  resolveRunSettings,
  validateRunSettings,
  validateSubagentRunSettings,
} from './agents/run-settings.js'
import type {
  ModelCatalog,
  RunSettings,
  RunSettingsOverrides,
  RunSettingsPatch,
} from './agents/run-settings.js'
import type { ToolSelection } from './agents/tool-selection.js'
import { selectTools } from './agents/tool-selection.js'
import { syncToolCatalog } from './agents/tool-catalog.js'
import { composeSystemAppend } from './agents/base-prompt.js'
import { PromptSnapshotRepository } from './agents/prompt-snapshot.js'
import { createToolRegistry } from './agents/tool-registry.js'
import { reminderTools, withCapabilityExtensions } from './agents/capability-extensions.js'
import { createSkillsExtension } from './capabilities/skills.js'
import { McpServerAuthRepository } from './mcp/auth-repository.js'
import type { McpCatalog } from './mcp/catalog.js'
import { createMcpCatalog } from './mcp/catalog.js'
import { McpOauthFlowRepository } from './mcp/oauth-flow-repository.js'
import type { McpOauthService } from './mcp/oauth-service.js'
import { createMcpOauthService } from './mcp/oauth-service.js'
import { createMcpTokenKeeper } from './mcp/oauth-refresh.js'
import { McpServerRepository } from './mcp/server-repository.js'
import { createMcpSessions } from './mcp/sessions.js'
import { connectionOf } from './mcp/daemon.js'
import { createProjectApi, projectBinding } from './projects/api.js'
import type { ThreadPlace } from './environments/thread-environment.js'
import { environmentBinding, threadPlaceOf } from './environments/thread-environment.js'
import type { ProjectApi } from './projects/api.js'
import type { ProjectOverridesApi } from './projects/overrides-api.js'
import { ProjectItemRepository } from './projects/item-repository.js'
import { NO_EXCLUSIONS, availableInProject } from './projects/overrides.js'
import { createProjectOverridesApi } from './projects/overrides-api.js'
import { ProjectOverridesRepository } from './projects/overrides-repository.js'
import { ProjectRepository } from './projects/project-repository.js'
import { probeBraveKey, resolveWebSearchBackend } from './capabilities/web-search.js'
import type { WebSearchBackend } from './capabilities/web-search.js'
import {
  ToolApprovalEntry,
  approvalRecordOf,
  approvalSummary,
  decideApproval,
} from './approvals/approval-gate.js'
import type { ApprovalAnswer, ApprovalChoice } from './approvals/approval-gate.js'
import { ApprovalRepository } from './approvals/approval-repository.js'
import { PermissionModeEntry, permissionModeOf, permissionModeSummary } from './approvals/permission-mode.js'
import type { PermissionMode } from './approvals/permission-mode.js'
import { switchPermissionMode } from './approvals/permission-mode-switch.js'
import type { PermissionModeSwitch } from './approvals/permission-mode-switch.js'
import { autoApprovePending } from './approvals/pending-approvals.js'
import { createArtifactApi } from './artifacts/api.js'
import type { ArtifactApi, ArtifactThread } from './artifacts/api.js'
import { ArtifactRepository } from './artifacts/artifact-repository.js'
import { createShareApi } from './sharing/api.js'
import type { ShareApi } from './sharing/api.js'
import { conversationShareSource } from './sharing/conversation-share.js'
import { ShareLinkRepository } from './sharing/share-link-repository.js'
import { sharedMessages } from './sharing/shared-message.js'
import type { PreviousTurn } from './agents/turn-reminder.js'
import type { TurnReminderInput } from './agents/turn-reminder.js'
import { offerReminder, reminderOf } from './agents/turn-reminder.js'
import { readPreviousTurn } from './agents/previous-turn.js'
import { submitOrSteer } from './agents/steering.js'
import { SubagentRepository } from './subagents/subagent-repository.js'
import type {
  CallableSubagent,
  SubagentInput,
  SubagentPatch,
  SubagentProfile,
} from './subagents/subagent-repository.js'
import { DelegationRepository } from './delegations/delegation-repository.js'
import type { DelegationRecord } from './delegations/delegation-repository.js'
import { delegationTimingOf } from './delegations/delegation-timing.js'
import { environmentBootstrapToken } from './environments/bootstrap-token.js'
import { AuthService } from './auth/service.js'
import { coAuthorTrailer } from './auth/co-author.js'
import { ToolRepository } from './capabilities/tool-repository.js'
import {
  createSnapshotReports,
  listSnapshots,
  restoreSnapshot as restoreFromStore,
  takeSnapshot,
} from './snapshots/snapshot-store.js'
import { snapshotSummary } from './snapshots/snapshot-report.js'
import type { SnapshotEntry } from './snapshots/snapshot-report.js'
import { checkedSnapshotPaths } from './snapshots/snapshot-commands.js'
import { readTurnDiff, revertSnapshotPath as revertPath } from './snapshots/snapshot-diff-store.js'
import type { SnapshotDiffView } from './snapshots/snapshot-diff.js'
import { JobEntry, jobLineOf } from './jobs/job-entry.js'
import { ShellRuns, agentRunViewOf } from './shells/runs.js'
import type { AgentRunView, ShellRunSink } from './shells/runs.js'
import type { ShellRunAttachment } from './shells/runs.js'
import { TodoCheckEntry, todoCheckLineOf } from './capabilities/todo-entry.js'
import type { TodoCheckLine } from './capabilities/todo-entry.js'
import { createRepoChecks } from './capabilities/repo-checks.js'
import { PostgresConversationState } from './threads/conversation-state.js'
import { PostgresConversationTodos } from './threads/conversation-todos.js'
import type { ConversationTodosRepository, TodoItem } from './threads/conversation-todos.js'
import { assigningDelegations } from './delegations/assign-todo.js'
import { assigneesOf, todoViewOf } from './threads/todo-view.js'
import type { TodoView } from './threads/todo-view.js'
import type { TodoLinkSummary } from './threads/todo-render.js'
import { ASK_USER_ANSWER } from './capabilities/ask-user.js'
import { TOOL_TEXT_LIMIT } from './live-activity.js'
import { idFromNumber } from './storage/postgres/ids.js'
import { openCakeDatabase } from './storage/postgres/index.js'
import { isConnectFailure, withRetryUntil } from './storage/postgres/retry.js'
import { ensureLocalUser } from './threads/local-user.js'
import { createUpdateChecker } from './updates/checker.js'
import type { UpdateStatus } from './updates/checker.js'
import { createGithubReleases } from './updates/releases.js'
import type { ChatThread, ThreadTarget } from './threads/thread-repository.js'
import { ThreadRepository } from './threads/thread-repository.js'
import { updateThreadRunSettings as saveThreadRunSettings } from './threads/thread-run-settings.js'
import { PostgresStopReasons } from './threads/stop-reason-repository.js'
import type { StopReason } from './threads/stop-reason.js'
import { stopReasonOf } from './threads/stop-reason.js'
import { resumeInterruptedRuns } from './threads/resume-runs.js'
import { AgentSwitchEntry, switchThreadAgent, switchedAgentOf } from './threads/agent-switch.js'
import type { AgentSwitch } from './threads/agent-switch.js'
import { completeWithBackgroundChain } from './background/model-chain.js'
import type { BackgroundJobRuns } from './background/run-log.js'
import { createBackgroundRunLog } from './background/run-log.js'
import { AutoTitles, titleTranscript } from './threads/auto-title.js'
import { createTitleOnRunEnd } from './threads/title-on-run-end.js'
import { TriggerRepository } from './triggers/repository.js'
import type { TriggerApi } from './triggers/service.js'
import { TriggerService } from './triggers/service.js'
import { createHarnessTelemetry } from './telemetry/emitter.js'
import type { HarnessTelemetry } from './telemetry/emitter.js'
import { promptRenderEvent, reminderModeOf } from './telemetry/prompt.js'
import type { ReminderMode } from './telemetry/prompt.js'
import { createTurnTelemetry } from './telemetry/turns.js'

// One background context for the whole process: it never cancels and carries no telemetry.
const CONTEXT = BACKGROUND_CONTEXT


/**
 * How long a request waits for Postgres before answering 503. Reopening needs a connection, not a healthy Session, so
 * a restart within this window is invisible to the caller; past it the request fails and the next one tries again.
 */
const REOPEN_WINDOW_MS = 10_000
const REOPEN_RETRY = { baseDelayMs: 100, maxDelayMs: 1000 }

/**
 * Where pi-durable's tables live: a Postgres schema of its own, on the same database as Cake's. `owner` prefixes them
 * as `cake:<table>`, which keeps every name chord declares inside Postgres' 63-byte identifier limit.
 */
const DURABLE_SCHEMA = 'cake_durable'
const DURABLE_OWNER = 'cake'

/** How many entries a stream's window holds, as the minimum; it doubles that before dropping its oldest. */
const STREAM_WINDOW = 40

/** How often a watching client may receive a frame: twice a second is enough to look alive, and cheap to render. */
const FRAME_INTERVAL_MS = 500

/** One part of a chat line, in the same order as the model produced or received it. */
export type ChatBlock =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'thinking'; readonly text: string; readonly redacted: boolean }
  | {
      readonly type: 'toolCall'
      readonly callId: string
      readonly name: string
      readonly arguments: string
    }

/** One line of the transcript a chat pane renders, including context bookkeeping that must stay visible. */
export interface ChatMessage {
  /** Entry id, stable within the conversation and the handle a client keys and merges on. */
  readonly id: number
  readonly role:
    | 'user'
    | 'assistant'
    | 'compaction'
    | 'reset'
    | 'context'
    | 'switch'
    | 'job'
    | 'check'
    | 'approval'
    | 'permission'
  /**
   * Concatenated text blocks, kept for callers that only render plain text; a switch line carries the agent's name, a
   * permission line the mode a conversation moved to, and a job line the result Cake posted back.
   */
  readonly text: string
  readonly blocks: ChatBlock[]
  readonly stopReason: string | null
  readonly errorMessage: string | null
  /** Why context was compacted; null for every other line kind. */
  readonly reason: string | null
  /**
   * The reminder Cake appended after a user's own words, kept apart so the bubble shows only what was typed and the
   * exact text the model read stays visible and expandable.
   */
  readonly reminder?: string | undefined
  readonly sections?: readonly { readonly key: string; readonly text: string | null }[]
  readonly toolsAdded?: readonly string[]
  readonly toolsRemoved?: readonly string[]
  /**
   * What the answer cost, from the usage its own message carries: the one figure the transcript can show without
   * reading the ledger, and the reason the line under an assistant turn needs no second request.
   */
  readonly spend?: TurnSpend | undefined
  /** What a job line reports: which job finished and what it ran. */
  readonly job?: { readonly id: number; readonly tool: string; readonly label: string; readonly failed: boolean } | undefined
  /** What a check line reports: the harness-run checks that decided an item's completion. */
  readonly check?: TodoCheckLine | undefined
  /** What an approval line reports: one decision made at a tool call's gate, by a person or by the mode. */
  readonly approval?:
    | {
        readonly tool: string
        readonly decision: ApprovalChoice
        readonly reason: string | null
      }
    | undefined
}

/**
 * One tool call, joined from the assistant's call and the result entry that answers it: the call is keyed by the
 * provider's tool call id, so a call the model made but nothing answered stays `running` rather than disappearing.
 */
export interface ToolCallView {
  readonly id: string
  /** The assistant entry that made the call, or the result entry when no call entry is in the window. */
  readonly entryId: number
  readonly name: string
  /** The call's arguments as JSON text, or null when only the result was logged. */
  readonly arguments: string | null
  readonly status: 'running' | 'ok' | 'error'
  /** The result's text, or null while it is still running. */
  readonly result: string | null
  readonly durationMs: number | null
  readonly truncated: boolean
  readonly fullByteLength: number
}

export interface ToolCallDetails {
  readonly arguments: string | null
  readonly result: string | null
}

/** The model the newest answer ran with, so a client names the run instead of repeating a constant. */
export interface RunInfo {
  readonly model: string
  readonly provider: string
  readonly thinkingLevel: string | null
}

/**
 * The input side of the newest model call: how large the conversation's context was when the model answered. The usage
 * ledger is a running total, so it can say what the conversation has spent but never how full the context is now.
 */
export interface ContextSize {
  /** Prompt tokens the provider billed as uncached input. */
  readonly input: number
  readonly cacheRead: number
  readonly cacheWrite: number
  /** The answering model's window, or `null` when it left the catalog and the share is unknown. */
  readonly window: number | null
}

/**
 * The last answer in the window carries the usage of the request that produced it, which is the size of the context as
 * it stands — the figure a reader wants from "Context", where the ledger's totals only ever grow.
 */
export const contextSizeOf = (
  entries: readonly EntryRecord[],
  windowOf: (provider: string, model: string) => number | null = () => null,
): ContextSize | null => {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const message = entries[index]?.model?.find((candidate) => candidate.role === 'assistant')
    if (message?.role !== 'assistant') continue

    return {
      input: message.usage.input,
      cacheRead: message.usage.cacheRead,
      cacheWrite: message.usage.cacheWrite,
      window: windowOf(message.provider, message.model),
    }
  }

  return null
}

/** Spend of the conversation so far, summed from its usage ledger. */
export interface UsageTotals {
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly total: number
  readonly cost: number
}

/** One frame of a thread's stream: the window, its tool traffic, and the sums that describe the run. */
export interface DelegationUpdate {
  readonly id: string
  readonly subagentId: string
  readonly subagentName: string
  readonly status: 'running' | 'done' | 'failed'
  /** When the child started, epoch milliseconds: the panel measures a running child's elapsed time from it. */
  readonly startedAt: number
  /** When the child finished, epoch milliseconds, or null while it still runs. */
  readonly finishedAt: number | null
  readonly worktreePath: string | null
  readonly worktreeBranch: string | null
  /** The parent item this delegation was started for, or null when it was started without one. */
  readonly todoItemId: number | null
  /** The child's own list, status only: the parent sees how far it got without its detail in every frame. */
  readonly todos: TodoView
  readonly live: LiveActivity
  readonly messages: ChatMessage[]
}

export interface ThreadUpdate {
  /** Current title, including a background rename that did not add a transcript entry. */
  readonly title: string | null
  /**
   * Counts every frame this process sends, across threads, so it only ever grows: a client can tell that the stream is
   * still talking to it even when the frame carries nothing new.
   */
  readonly sequence: number
  /** When this frame was built, epoch milliseconds, so a stalled view can be measured against the server's clock. */
  readonly emittedAt: number
  readonly messages: ChatMessage[]
  readonly tools: ToolCallView[]
  readonly run: RunInfo | null
  readonly usage: UsageTotals
  /** The newest model call's own usage; `null` until the conversation has answered once. */
  readonly context: ContextSize | null
  readonly live: LiveActivity
  readonly delegations: DelegationUpdate[]
  /** The conversation's task list, status and evidence without check output; the routes carry the output. */
  readonly todos: TodoView
  /**
   * Why the conversation is not moving, or null while a run is working. Every stop has one, so the pane can say what
   * happened instead of leaving a spinner that never moves; `docs/durable.md` says how the reason is derived.
   */
  readonly stop: StopReason | null
}

/** Which slice of the transcript to read. The cursor is the opaque `nextCursor` of the page before it. */
export interface MessageQuery {
  readonly limit: number
  readonly cursor?: string | undefined
}

/** One page of transcript, oldest line first. An absent cursor means the page reaches the start of the conversation. */
export interface MessagePage {
  readonly messages: ChatMessage[]
  readonly nextCursor: string | null
}

/** Detaches a live stream observer. Safe to call once; resolves after the watch has stopped. */
export type StopWatch = () => Promise<void>

/**
 * What a new thread needs to be filed under. Every id is optional: a conversation with no project is filed under none, and
 * the owner's default agent stands in when a caller names neither it nor a project.
 */
export interface CreateThreadInput {
  readonly title: string | null
  readonly agentId?: string | undefined
  /** The project this conversation is about, and the area of it it works in. */
  readonly projectId?: string | undefined
  readonly areaId?: string | undefined
  /** The environment a project-less conversation runs in; a conversation in a project reads the project's instead. */
  readonly environmentId?: string | undefined
}

/** A listing is the live rows unless the caller asks for the archived ones. */
export interface ArchiveQuery {
  readonly archived?: boolean | undefined
}

/** What a restore did, and the turn it can be undone with. */
export interface SnapshotRestoreView {
  readonly files: number
  readonly sha: string
  readonly undo: number | null
}

/** What a revert of one path or one hunk of it did, and the turn that holds the state before it. */
export interface SnapshotRevertView {
  readonly path: string
  /** The hunk put back, by its order in the file's diff; null when the whole path went back. */
  readonly hunk: number | null
  readonly undo: number | null
}

export interface ThreadQuery extends ArchiveQuery {
  /** Narrow the listing to one project; `null` asks for the threads filed under none. */
  readonly projectId?: string | null | undefined
}

/** How a turn is admitted. The only override is the one the chat banner offers: this turn, once. */
export interface SubmitOptions {
  readonly budgetOverride?: boolean | undefined
  /**
   * Who the message came from, when nobody typed it. A fired trigger records its own entry so the transcript can say
   * "fired by *Nightly upstream check*" instead of showing it as the person's words.
   */
  readonly entry?: InputEntry | undefined
}

export interface Agent {
  /** Sessions, the owner's password and second factor, and the install's own settings. */
  readonly auth: AuthService
  readonly projects: ProjectApi
  /** One project's own choices inside the shared catalogue: the exclusions, its own rows, and its MCP auths. */
  readonly projectOverrides: ProjectOverridesApi
  /** The owner's global agents, independent of any project: what Settings → Agents & prompts edits. */
  globalAgents(query?: ArchiveQuery): Promise<AgentProfile[]>
  /** Create a profile filed in one project, which is what makes it reachable only there. */
  createAgent(projectId: string, input: AgentInput): Promise<AgentProfile>
  /** Create a global profile; the owner is this install's local user. */
  createGlobalAgent(input: AgentInput): Promise<AgentProfile>
  updateAgent(id: string, patch: AgentPatch): Promise<AgentProfile | undefined>
  archiveAgent(id: string): Promise<AgentProfile | undefined>
  restoreAgent(id: string): Promise<AgentProfile | undefined>
  deleteAgent(id: string): Promise<boolean>
  globalSubagents(query?: ArchiveQuery): Promise<SubagentProfile[]>
  createSubagent(projectId: string, input: SubagentInput): Promise<SubagentProfile>
  createGlobalSubagent(input: SubagentInput): Promise<SubagentProfile>
  updateSubagent(id: string, patch: SubagentPatch): Promise<SubagentProfile | undefined>
  archiveSubagent(id: string): Promise<SubagentProfile | undefined>
  restoreSubagent(id: string): Promise<SubagentProfile | undefined>
  deleteSubagent(id: string): Promise<boolean>
  delegations(threadId: string): Promise<DelegationRecord[]>
  /**
   * The shell runs this conversation can watch: its own, and those of its delegations' child conversations. One level,
   * because a sub agent is not offered `delegate` and so has no grandchildren.
   */
  agentRuns(threadId: string): Promise<readonly AgentRunView[]>
  /** Watch one of those runs; `undefined` when no run of this thread has that id. */
  attachAgentRun(threadId: string, runId: string, sink: ShellRunSink): Promise<ShellRunAttachment | undefined>
  /** The catalog of tools and skills, and who may reach which of them. */
  capabilities: CapabilityApi
  /** The pantry's items: what this install can browse, install, update, export and import. */
  readonly library: LibraryApi
  /** MCP servers, their auth methods, and which auth an agent's runs use. */
  readonly mcp: McpCatalog
  /** The two halves of an MCP sign-in: discovery and registration, then the token exchange. */
  readonly mcpOauth: McpOauthService
  /** The containers a conversation can run in, and which of them an agent works in. */
  environments: EnvironmentApi
  /**
   * One environment's container opened for reading its files, or `undefined` when it has none: an environment-less
   * conversation runs tools but has no file browser, the same reason its terminal tab is empty.
   */
  openEnvironment(environmentId: string, context: Context): Promise<ExecutionEnv | undefined>
  /** The keys this user owns: provider accounts and MCP credentials, listed without their secrets. */
  credentials: CredentialApi
  /** Public keys authorized in every environment container; generated private material is returned only at creation. */
  readonly sshKeys: SshKeyApi
  /** The provider keys this user stored, the models they reach, and what each project may spend. */
  providers: ProviderApi
  /** What each project has spent this month, per model and per agent, and the cap it may set. */
  usage: UsageApi
  /** What each provider account was charged this month, split into the estimated and the exact part. */
  accountSpend: AccountSpendApi
  /** The files agents sent to their conversations, and the bytes a card downloads. */
  readonly artifacts: ArtifactApi
  /** The links that make one artifact or one conversation readable without a session. */
  readonly shares: ShareApi
  /** Work that arrives without a person: webhooks, schedules and polled releases, and what each one fired. */
  readonly triggers: TriggerApi
  /** What the install did on its own, newest first: an automatic title today. */
  readonly backgroundJobs: BackgroundJobRuns
  /** What this install runs and whether a newer release exists, as of the last check. */
  updateStatus(): UpdateStatus
  /** Ask now rather than waiting for the interval. */
  checkForUpdates(): Promise<UpdateStatus>
  /** Threads of the local user, most recently changed first, narrowed to one project when one is named. */
  threads(query?: ThreadQuery): Promise<ChatThread[]>
  /** One thread, or `undefined` when the id is unknown. */
  thread(id: string): Promise<ChatThread | undefined>
  /** Create a thread together with the durable conversation that carries it. */
  createThread(input: CreateThreadInput): Promise<ChatThread>
  archiveThread(id: string): Promise<ChatThread | undefined>
  restoreThread(id: string): Promise<ChatThread | undefined>
  /** One page of the thread's transcript, newest page first when no cursor is given. */
  messages(threadId: string, query: MessageQuery): Promise<MessagePage>
  /** Full recorded arguments and result, or undefined when no call with this id exists in the thread. */
  toolCallDetails(threadId: string, callId: string): Promise<ToolCallDetails | undefined>
  /** Deliver an answer to a currently parked ask_user call. */
  answerQuestion(
    threadId: string,
    callId: string,
    answer: string,
  ): Promise<'answered' | 'already-answered' | 'not-found'>
  /**
   * Decide a tool call waiting at its approval gate: let this call run, let every later call of that tool in this
   * conversation run, or refuse it with a reason the model reads. Every decision is left in the transcript.
   */
  approveToolCall(
    threadId: string,
    callId: string,
    answer: ApprovalAnswer,
  ): Promise<'approved' | 'denied' | 'already-decided' | 'not-found'>
  /** What the thread's next request would carry, split by where its tokens go. */
  contextUsage(threadId: string): Promise<ContextUsage>
  /** The conversation's context and spend over time, from its transcript and its sub agents'. */
  insights(threadId: string): Promise<ThreadInsights>
  /** The snapshots this conversation's turns left in its container, newest first; empty without one. */
  snapshots(threadId: string): Promise<readonly SnapshotEntry[]>
  /**
   * Put one snapshot back into the container, whole or for the paths named. The state it replaces is snapshotted first,
   * which is the turn `undo` names.
   */
  restoreSnapshot(threadId: string, turn: number, paths?: readonly string[]): Promise<SnapshotRestoreView>
  /** What one of those snapshots changed: the files, each with its unified diff, capped and parsed. */
  snapshotDiff(threadId: string, turn: number): Promise<SnapshotDiffView>
  /**
   * Put one path back the way the snapshot before `turn` had it, or one hunk of it. The state it replaces is snapshotted
   * first, so a revert is undone by restoring the turn `undo` names, as a restore is.
   */
  revertSnapshotPath(
    threadId: string,
    turn: number,
    path: string,
    hunk: number | null,
  ): Promise<SnapshotRevertView>
  /** The conversation's task list with each check's clipped output, for the Todos tab and its expanded rows. */
  todos(threadId: string): Promise<TodoView>
  /** One item of that list, or `undefined` when the thread or the item is unknown. */
  todoItem(threadId: string, itemId: number): Promise<TodoView['items'][number] | undefined>
  /** Set a thread's title, or answer `undefined` when the id is unknown. */
  renameThread(id: string, title: string | null): Promise<ChatThread | undefined>
  /** Override this conversation alone, from its next message on. */
  updateThreadRunSettings(id: string, patch: RunSettingsPatch): Promise<ChatThread | undefined>
  /**
   * Run this conversation with another agent it may see, from its next message on. Overrides that no longer hold
   * are dropped, and `clearedOverrides` says which.
   */
  switchThreadAgent(id: string, agentId: string): Promise<AgentSwitch | undefined>
  /**
   * Ask more, or ask nothing: from the next call on, this conversation (and the sub agents it starts) either obeys its
   * approval policy or runs every call that would need an approval without asking. Switching to `yolo` also answers the
   * calls already waiting, and `autoApproved` says how many.
   */
  setThreadPermissionMode(id: string, mode: PermissionMode): Promise<PermissionModeSwitch | undefined>
  /**
   * Admit one input and return at once: the answer arrives through `watch`. Refused with `BUDGET_EXCEEDED` when the
   * project's month has reached its cap, unless `budgetOverride` asks for this one turn anyway.
   */
  submit(threadId: string, input: string, options?: SubmitOptions): Promise<string>
  /**
   * Stop the run in flight. Resolves once nothing of it is left running, so a caller that gets an answer knows the
   * conversation is idle; an idle conversation is left as it is.
   */
  stopThread(threadId: string): Promise<void>
  /**
   * Start a run on the context as it is, without a new message: the stopped, interrupted or failed run's user message or
   * tool results are what the model answers. Durable's `continue`, which is how a conversation resumes without typing.
   */
  resumeThread(threadId: string): Promise<void>
  /**
   * Follow the thread until the returned function is called; `onChange` gets the whole current window. `onEnd` is called
   * when the watcher stops on its own — the Session under it failed — so a reader can reconnect on a fresh one instead of
   * holding a stream that will never speak again.
   */
  watch(
    threadId: string,
    onChange: (update: ThreadUpdate) => void,
    onEnd?: () => void,
  ): Promise<StopWatch>
  close(): Promise<void>
}

type EntryMessage = NonNullable<EntryRecord['model']>[number]

const messageText = (message: EntryMessage): string => {
  const content = message.content
  if (typeof content === 'string') return content

  return content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('')
}

const chatBlocks = (message: EntryMessage): ChatBlock[] => {
  if (typeof message.content === 'string') return [{ type: 'text', text: message.content }]

  return message.content.flatMap((block): ChatBlock[] => {
    if (block.type === 'text') return [{ type: 'text', text: block.text }]
    if (block.type === 'thinking') {
      return [{ type: 'thinking', text: block.thinking, redacted: block.redacted ?? false }]
    }
    if (block.type === 'toolCall') {
      return [
        {
          type: 'toolCall',
          callId: block.id,
          name: block.name,
          arguments: clipped(JSON.stringify(block.arguments)),
        },

      ]
    }

    return []
  })
}

const compactionReason = (entry: EntryRecord): string | null => {
  const data: unknown = entry.data
  if (typeof data !== 'object' || data === null || Array.isArray(data) || !('reason' in data)) return null

  return typeof data.reason === 'string' ? data.reason : null
}

const DELEGATION_MESSAGE_LIMIT = 6

/** The compact child view embedded in a parent frame; committed lines are newest-last and capped for the UI. */
export const readDelegationUpdate = async (
  harness: Pick<Harness, 'conversation' | 'snapshot'>,
  delegation: DelegationRecord,
  entries?: readonly EntryRecord[],
  todos?: Pick<ConversationTodosRepository, 'read'>,
): Promise<DelegationUpdate> => {
  const child = entries === undefined
    ? await harness.conversation(idFromNumber<ConversationId>(delegation.childConversationId), CONTEXT)
    : undefined
  const page = child === undefined
    ? undefined
    : await child.entries({ order: 'descending' }, DELEGATION_MESSAGE_LIMIT, undefined, CONTEXT)
  const committed = entries ?? page?.items.toReversed() ?? []
  const live = await harness.snapshot(
    LiveDoc,
    idFromNumber<ConversationId>(delegation.childConversationId),
    CONTEXT,
  )
  const childTodos = todos === undefined ? [] : await todos.read(delegation.childConversationId)

  return {
    id: delegation.id,
    subagentId: delegation.subagentId,
    subagentName: delegation.subagentName,
    status: delegation.status,
    ...delegationTimingOf(delegation),
    worktreePath: delegation.worktreePath,
    worktreeBranch: delegation.worktreeBranch,
    todoItemId: delegation.todoItemId,
    todos: todoViewOf(childTodos, { outputs: false, commands: false }),
    live: liveActivity(live),
    messages: chatMessages(committed).slice(-DELEGATION_MESSAGE_LIMIT),
  }
}

const textLine = (entry: EntryRecord, role: 'compaction' | 'reset' | 'job' | 'check'): ChatMessage => {
  const message = entry.model?.[0]
  const text = message?.role === 'user' ? messageText(message) : ''
  const blocks = message?.role === 'user' ? chatBlocks(message) : []

  return {
    id: entry.id,
    role,
    text,
    blocks,
    stopReason: null,
    errorMessage: null,
    reason: role === 'compaction' ? compactionReason(entry) : null,
  }
}

/** The blocks a user entry's bubble shows: the reminder block Cake appended is dropped when it is the last one. */
const withoutReminder = (blocks: ChatBlock[], reminder: string | undefined): ChatBlock[] => {
  if (reminder === undefined) return blocks
  const last = blocks.at(-1)

  return last?.type === 'text' && last.text === reminder ? blocks.slice(0, -1) : blocks
}

/** The transcript as chat lines, with compaction and reset entries kept distinct from user input. */
export const chatMessages = (entries: readonly EntryRecord[]): ChatMessage[] =>
  entries.flatMap((entry): ChatMessage[] => {
    // A switch divider is a display-only entry: it records that the conversation changed agent without becoming a user
    // message the model would read as something the person typed.
    const switched = entry.kind === AgentSwitchEntry.kind ? switchedAgentOf(entry.data) : undefined
    if (switched !== undefined) {
      return [{
        id: entry.id,
        role: 'switch',
        text: switched.agentName,
        blocks: [],
        stopReason: null,
        errorMessage: null,
        reason: null,
      }]
    }

    if (entry.kind === SystemEntry.kind) {
      const message = entry.model?.find((candidate) => candidate.role === 'system')
      if (message === undefined) return []

      return [{
        id: entry.id,
        role: 'context',
        text: '',
        blocks: [],
        stopReason: null,
        errorMessage: null,
        reason: null,
        sections: Object.entries(message.sections ?? {}).map(([key, text]) => ({ key, text })),
        toolsAdded: (message.toolsAdded ?? []).map(({ name }) => name),
        toolsRemoved: (message.toolsRemoved ?? []).map(({ name }) => name),
      }]
    }

    // A job or a check run posts its result back as an input, so the model reads it as one; the transcript shows whose
    // words they are not.
    const job = entry.kind === JobEntry.kind ? jobLineOf(entry.data) : undefined
    if (job !== undefined) {
      return [{ ...textLine(entry, 'job'), job: { id: job.jobId, tool: job.tool, label: job.label, failed: job.failed } }]
    }

    const check = entry.kind === TodoCheckEntry.kind ? todoCheckLineOf(entry.data) : undefined
    if (check !== undefined) return [{ ...textLine(entry, 'check'), check }]

    // An approval is the person's, not the model's: a divider naming the decision, so the audit trail is readable in
    // the transcript it decided calls in, and never a message the model reads as something typed to it.
    if (entry.kind === ToolApprovalEntry.kind) {
      const record = approvalRecordOf(entry.data)
      if (record === undefined) return []

      return [{
        id: entry.id,
        role: 'approval',
        text: approvalSummary(record),
        blocks: [],
        stopReason: null,
        errorMessage: null,
        reason: null,
        approval: { tool: record.tool, decision: record.decision, reason: record.reason ?? null },
      }]
    }

    // A permission mode is a conversation setting, not a person's words: a divider like a switch, so the transcript
    // always says from where calls ran unasked.
    if (entry.kind === PermissionModeEntry.kind) {
      const mode = permissionModeOf(entry.data)
      if (mode === undefined) return []

      return [{
        id: entry.id,
        role: 'permission',
        text: permissionModeSummary(mode),
        blocks: [],
        stopReason: null,
        errorMessage: null,
        reason: null,
      }]
    }

    if (entry.kind === CompactionEntry.kind) return [textLine(entry, 'compaction')]
    if (entry.kind === ResetEntry.kind) return [textLine(entry, 'reset')]

    const message = entry.model?.[0]
    if (message?.role !== 'user' && message?.role !== 'assistant') return []

    if (message.role === 'user') {
      // The reminder travels as a second text block of the same message, so the bubble keeps the user's own words.
      const reminder = reminderOf(entry.data)
      const blocks = withoutReminder(chatBlocks(message), reminder)
      const text = blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('')

      return text === ''
        ? []
        : [
            {
              id: entry.id,
              role: 'user',
              text,
              blocks,
              stopReason: null,
              errorMessage: null,
              reason: null,
              ...(reminder === undefined ? {} : { reminder }),
            },
          ]
    }

    const text = messageText(message)
    const blocks = chatBlocks(message)
    const stopReason = message.stopReason
    const errorMessage = message.errorMessage ?? null
    if (blocks.length === 0 && stopReason !== 'error' && errorMessage === null) return []

    return [
      {
        id: entry.id,
        role: 'assistant',
        text,
        blocks,
        stopReason,
        errorMessage,
        reason: null,
        spend: turnSpendOf(message.usage),
      },
    ]
  })

/**
 * Tool traffic in order of appearance. An assistant entry carries the calls and a tool result entry answers one by its
 * provider call id, so walking the window in order always sees a call before the result that settles it.
 */
export const toolCalls = (entries: readonly EntryRecord[]): ToolCallView[] => {
  const calls = new Map<string, ToolCallView>()

  for (const entry of entries) {
    for (const message of entry.model ?? []) {
      if (message.role === 'assistant') {
        for (const block of message.content) {
          if (block.type !== 'toolCall' || calls.has(block.id)) continue

          const argumentsText = JSON.stringify(block.arguments)
          calls.set(block.id, {
            id: block.id,
            entryId: entry.id,
            name: block.name,
            arguments: clipped(argumentsText),
            status: 'running',
            result: null,
            durationMs: null,
            truncated: argumentsText.length > TOOL_TEXT_LIMIT,
            fullByteLength: Buffer.byteLength(argumentsText),
          })
        }
      }

      if (message.role !== 'toolResult') continue

      const result = messageText(message)
      const call = calls.get(message.toolCallId)
      const settled: Pick<ToolCallView, 'status' | 'result' | 'durationMs' | 'truncated' | 'fullByteLength'> = {
        status: message.isError ? 'error' : 'ok',
        result: clipped(result),
        durationMs: message.durationMs ?? null,
        truncated: (call?.truncated ?? false) || result.length > TOOL_TEXT_LIMIT,
        fullByteLength: (call?.fullByteLength ?? 0) + Buffer.byteLength(result),
      }
      calls.set(
        message.toolCallId,
        call === undefined
          ? {
              id: message.toolCallId,
              entryId: entry.id,
              name: message.toolName,
              arguments: null,
              ...settled,
            }
          : { ...call, ...settled },
      )
    }
  }

  return [...calls.values()]
}

const readToolCallDetails = async (
  conversation: Conversation,
  callId: string,
): Promise<ToolCallDetails | undefined> => {
  let cursor: Cursor | undefined
  let found = false
  let foundCall = false
  let args: string | null = null
  let result: string | null = null

  for (;;) {
    const page = await conversation.entries({ order: 'descending' }, 100, cursor, CONTEXT)
    for (const entry of page.items) {
      for (const message of entry.model ?? []) {
        if (message.role === 'assistant') {
          for (const block of message.content) {
            if (block.type !== 'toolCall' || block.id !== callId) continue
            found = true
            foundCall = true
            args = JSON.stringify(block.arguments)
          }
        } else if (message.role === 'toolResult' && message.toolCallId === callId) {
          found = true
          result = messageText(message)
        }
      }
    }

    if ((foundCall && result !== null) || page.next === undefined) break
    cursor = page.next
  }

  return found ? { arguments: args, result } : undefined
}

/** The model the newest answer ran with; absent until the agent has answered once. */
const runInfoOf = (entries: readonly EntryRecord[]): RunInfo | null => {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const message = entries[index]?.model?.find((candidate) => candidate.role === 'assistant')
    if (message?.role !== 'assistant') continue

    return {
      model: message.model,
      provider: message.provider,
      thinkingLevel: message.thinkingLevel ?? null,
    }
  }

  return null
}

/** Model spend only: a tool's own usage is not context accounting, and the ledger keeps the two apart. */
const usageTotals = (state: Readonly<UsageState> | undefined): UsageTotals => {
  const totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0 }

  for (const bucket of Object.values(state?.models ?? {})) {
    totals.input += bucket.input
    totals.output += bucket.output
    totals.cacheRead += bucket.cacheRead
    totals.cacheWrite += bucket.cacheWrite
    totals.total += bucket.totalTokens
    totals.cost += bucket.cost.total
  }

  return totals
}

/**
 * A durable cursor is JSON the caller only round-trips, so it travels as base64url text in a query string rather than as
 * a second shape this module would have to own.
 */
const encodeCursor = (cursor: Cursor): string =>
  Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url')

const decodeCursor = (value: string): Cursor => {
  const invalid = (): AppError =>
    new AppError('the cursor is not valid', { statusCode: 400, code: 'CURSOR_INVALID' })

  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))
  } catch {
    throw invalid()
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw invalid()

  return parsed as Cursor
}

/**
 * Pages of transcript entries, newest first, folded until the page has at least one chat line. Durable pages over every
 * entry, so a slice can hold only bookkeeping; walking on keeps an empty page from being a dead end for the pane.
 */
const MESSAGE_PAGE_ROUNDS = 5
const readMessages = async (
  conversation: Conversation,
  query: MessageQuery,
): Promise<MessagePage> => {
  let messages: ChatMessage[] = []
  let cursor = query.cursor === undefined ? undefined : decodeCursor(query.cursor)
  let next: Cursor | undefined

  for (let round = 0; round < MESSAGE_PAGE_ROUNDS; round += 1) {
    const page = await conversation.entries({ order: 'descending' }, query.limit, cursor, CONTEXT)
    messages = [...chatMessages(page.items).reverse(), ...messages]
    next = page.next

    if (next === undefined || page.items.length === 0 || messages.length > 0) break
    cursor = next
  }

  return { messages, nextCursor: next === undefined ? null : encodeCursor(next) }
}

/** Entries per page when a reader wants the whole transcript, and the ceiling on pages: a long conversation reads its tail. */
const TRANSCRIPT_PAGE = 200
const TRANSCRIPT_PAGE_LIMIT = 20

/**
 * A conversation's whole transcript, oldest first, paged newest-first so a conversation past the ceiling keeps the work a
 * reader is looking at. `truncated` says the oldest entries were left unread rather than implying the list is complete.
 */
const readWholeTranscript = async (
  conversation: Conversation,
): Promise<{ entries: EntryRecord[]; truncated: boolean }> => {
  const pages: (readonly EntryRecord[])[] = []
  let cursor: Cursor | undefined

  for (let round = 0; round < TRANSCRIPT_PAGE_LIMIT; round += 1) {
    const page = await conversation.entries({ order: 'descending' }, TRANSCRIPT_PAGE, cursor, CONTEXT)
    pages.push(page.items)
    if (page.next === undefined) {
      return { entries: pages.toReversed().flatMap((items) => items.toReversed()), truncated: false }
    }
    cursor = page.next
  }

  return { entries: pages.toReversed().flatMap((items) => items.toReversed()), truncated: true }
}

const unavailable = (error: unknown): AppError =>
  new AppError('the agent is unavailable', {
    statusCode: 503,
    code: 'AGENT_UNAVAILABLE',
    cause: error,
  })

const threadNotFound = (): AppError =>
  new AppError('the thread does not exist', { statusCode: 404, code: 'THREAD_NOT_FOUND' })

/**
 * The last frame again, saying why the run under it stopped.
 *
 * A storage failure kills the Session, and the Session is what would have committed a run failure into `pi.live`: after
 * it, nothing durable can tell the reader that the run died. The stream is still open, so the reason goes out on it — in
 * the field the pane already renders for a run that ended without an answer — and the work slots are cleared, because
 * nothing is working any more.
 */
export const failedUpdate = (last: ThreadUpdate, failure: unknown, sequence: number): ThreadUpdate => ({
  ...last,
  sequence,
  emittedAt: Date.now(),
  live: {
    blocks: [],
    tools: [],
    turns: 0,
    compacting: 0,
    failure: {
      // `faulted` is durable's own reason for a run that ended on an error, so the pane's existing notice shows it.
      reason: 'faulted',
      detail: failure instanceof Error ? failure.message : String(failure),
    },
  },
})

/**
 * Owns the harness and reopens it when its Session fails. Durable is explicit that this is the recovery: a `SessionFailed`
 * says "Reopen the Session; reopening recovers from what was committed", and nothing above storage retries.
 *
 * A reopen builds a new Storage too, not just a new harness: `chord-postgres` fails closed, so the storage that lost its
 * connection never speaks to the database again. Each harness owns the storage it was opened with, and closing one
 * closes that storage and its pool.
 *
 * One harness serves every thread. A harness is a Session over the whole log, not one conversation, so per-thread
 * conversations are looked up by id from the same instance.
 */
class Supervisor {
  #harness: Harness | undefined
  #opening: Promise<Harness> | undefined
  readonly #open: () => Promise<Harness>
  readonly #log: Logger
  /** Where a failure that nothing else can record goes: the thread's own reason row, so the pane can show it. */
  readonly #onSessionFailed: ((threadId: string, failure: unknown) => void) | undefined

  constructor(
    open: () => Promise<Harness>,
    log: Logger,
    onSessionFailed?: (threadId: string, failure: unknown) => void,
  ) {
    this.#open = open
    this.#log = log
    this.#onSessionFailed = onSessionFailed
  }

  /** The live harness, reopening first when the previous one was discarded. */
  async harness(): Promise<Harness> {
    const harness = this.#harness
    if (harness !== undefined) return harness

    return this.#reopen()
  }

  /**
   * Drop a failed harness: what it committed stays, and the next request resumes from there. This is the one recovery a
   * `SessionFailed` has, and until now nothing recorded that it happened, so a run that died mid-turn and one that only
   * lost its frames looked the same from the outside.
   */
  discard(threadId: string | undefined, failure: unknown): void {
    const harness = this.#harness
    // Logged even when no harness is held: the failure is what matters, and it is the thread id that makes it findable.
    this.#log.warn(
      {
        threadId: threadId ?? null,
        sessionFailed: failure instanceof SessionFailed,
        err: failure instanceof Error ? failure.message : String(failure),
      },
      'discarded the durable harness; the next request reopens it',
    )
    // Written down as well as logged: a session that died while a run was in flight is otherwise a view that stopped
    // moving for no visible reason, which is the one bug this record exists for.
    if (threadId !== undefined) this.#onSessionFailed?.(threadId, failure)
    if (harness === undefined) return
    this.#harness = undefined

    harness.close(CONTEXT).catch(() => {
      // The Session already failed; closing it is cleanup, and its error would only hide the cause.
    })
  }

  async close(): Promise<void> {
    const harness = this.#harness
    this.#harness = undefined
    await harness?.close(CONTEXT)
  }

  // Single-flight: concurrent requests during an outage wait on one reopen instead of racing to build harnesses.
  async #reopen(): Promise<Harness> {
    this.#opening ??= withRetryUntil(REOPEN_WINDOW_MS, REOPEN_RETRY, isConnectFailure, async () => {
      const harness = await this.#open()
      this.#harness = harness

      return harness
    }).finally(() => {
      this.#opening = undefined
    })

    return this.#opening
  }
}

/** The conversation a thread points at, or a 404 when the log no longer has it. */
const conversationOf = async (
  supervisor: Supervisor,
  id: ConversationId,
): Promise<Conversation> => {
  const harness = await supervisor.harness()
  const conversation = await harness.conversation(id, CONTEXT)
  if (conversation === undefined) throw threadNotFound()

  return conversation
}

/** The conversation a thread id names, resolving the row first so a 404 never depends on the log. */
const conversationFor = async (
  supervisor: Supervisor,
  threads: ThreadRepository,
  threadId: string,
): Promise<Conversation> => {
  const thread = await threads.find(threadId)
  if (thread === undefined) throw threadNotFound()

  return conversationOf(supervisor, idFromNumber(thread.durableConversationId))
}

/**
 * Which project and agent a new thread is filed under. A conversation filed under no project sees the owner's global
 * profiles only; one filed under a project sees those plus the project's own. Naming no agent takes the project's default,
 * which falls back to the owner's, because a thread without a profile has nothing to run.
 */
export const resolveThreadTarget = async (
  agents: AgentRepository,
  ownerId: string,
  input: CreateThreadInput,
): Promise<{ target: ThreadTarget; agent: AgentProfile }> => {
  const projectId = input.projectId ?? null

  if (input.agentId === undefined) {
    const fallback = await agents.default(ownerId, projectId)
    if (fallback === undefined) {
      throw new AppError('this project has no default agent', {
        statusCode: 400,
        code: 'AGENT_REQUIRED',
      })
    }

    return { target: { projectId, agentId: fallback.id }, agent: fallback }
  }

  const agent = await agents.find(input.agentId)
  if (agent === undefined || agent.kind !== 'agent') {
    throw new AppError('the agent does not exist', { statusCode: 404, code: 'AGENT_NOT_FOUND' })
  }
  // A project-owned profile is reachable only from its own project; the owner's global ones from anywhere.
  if (!agentInScope(agent, { projectId: projectId ?? undefined })) {
    throw new AppError('the agent belongs to another project', {
      statusCode: 400,
      code: 'AGENT_PROJECT_MISMATCH',
    })
  }
  if (agent.archivedAt !== null) {
    throw new AppError('the agent is archived', { statusCode: 409, code: 'AGENT_ARCHIVED' })
  }

  return { target: { projectId, agentId: agent.id }, agent }
}

/**
 * Two Postgres halves of one database: Cake's tables in the default schema, and pi-durable's log in a schema of its own
 * (see {@link openDurableStorage}). Neither falls back to in-process storage, so a missing or unreachable database is a
 * startup failure, not a degraded mode.
 */
export async function createAgent(config: Config, log: Logger = loggerFor(config)): Promise<Agent> {
  // Waiting at boot too: a database that is restarting deserves the same window as one that went away later.
  const database = await withRetryUntil(REOPEN_WINDOW_MS, REOPEN_RETRY, isConnectFailure, () =>
    openCakeDatabase(config.databaseUrl, { max: config.databasePoolSize }),
  )

  /**
   * pi-durable's `Storage` on `cake_durable`, opened fresh every time the harness is: chord-postgres latches a lost
   * connection, and closing this one closes the store and the pool it created. `cake` names its tables
   * `cake:<table>`, so nothing it declares can collide with Cake's.
   */
  const openDurableStorage = (): Promise<PostgresStorage> =>
    postgresStorage(
      { connection: config.databaseUrl, schema: DURABLE_SCHEMA, owner: DURABLE_OWNER },
      CONTEXT,
    )

  // The log's schema is created at boot rather than with the first thread, so a database that cannot hold it fails
  // startup like one that is not there. Nothing is kept from this open: the first harness brings its own storage.
  await (await openDurableStorage()).close(CONTEXT)

  // Cake's tables take their own pool; the repositories share it below.
  const threads = new ThreadRepository(database.pool, database.schema)
  // The harness event stream: buffered, batched and best effort, so a turn never waits for it and never fails on it.
  const telemetry: HarnessTelemetry = createHarnessTelemetry({ store: database.pool, schema: database.schema, log })
  // The run-end hook automatic titles hang off. It is built before the job it feeds, because the telemetry below needs it
  // and `AutoTitles` needs a repository the telemetry does not; `attach` joins the two halves further down.
  const titleOnRunEnd = createTitleOnRunEnd(log)
  const turnTelemetry = createTurnTelemetry({
    telemetry,
    log,
    // A run's end is the one signal a title job needs, and it arrives whether or not a browser is watching (see the
    // module). It is joined to the job further down, after `AutoTitles` exists.
    onRunFinished: (conversationId) => titleOnRunEnd.onRunFinished(conversationId),
  })
  // Every background job leaves one row here, so what the install did on its own can be read back (Settings →
  // Background jobs). The wrapper writes it, not the job.
  const backgroundRuns = createBackgroundRunLog({ store: database.pool, schema: database.schema, log })
  const environmentRepository = new EnvironmentRepository(database.pool, database.schema, config.sshPortRange)
  // Rows created before SSH ports existed get one here: a later boot finds no nulls and writes nothing.
  await environmentRepository.ensureSshPorts()
  const agents = new AgentRepository(database.pool, database.schema)
  const subagents = new SubagentRepository(database.pool, database.schema, agents)
  const delegations = new DelegationRepository(database.pool, database.schema)
  const tools = new ToolRepository(database.pool, database.schema)
  const skills = new SkillRepository(database.pool, database.schema)
  const mcpServers = new McpServerRepository(database.pool, database.schema)
  const mcpAuths = new McpServerAuthRepository(database.pool, database.schema, config.secrets)
  const links = new CapabilityLinks(database.pool, database.schema)
  // What each project took away from the shared catalogue, and which auth it chose for what it kept.
  const overrides = new ProjectOverridesRepository(database.pool, database.schema)
  const ownerId = await ensureLocalUser(database.pool, database.schema)
  // MCP servers belong to the owner, their auth methods are rows beside them, and the two link tables say who reaches
  // which. The catalog composes them so "which auth does this run use" has one answer.
  // A grant the server refused or that ran out is refreshed once, before anything calls it unusable. One keeper for the
  // install, so every catalog that resolves a grant shares its one refresh in flight per auth.
  const mcpTokenKeeper = createMcpTokenKeeper({ ownerId, store: mcpAuths, fetch: globalThis.fetch, log })
  const mcpCatalog = createMcpCatalog({
    ownerId,
    servers: mcpServers,
    auths: mcpAuths,
    tokenKeeper: mcpTokenKeeper,
    readAgent: async (id) => {
      const agent = await agents.find(id)

      return agent === undefined
        ? undefined
        : { name: agent.name, projectId: agent.projectId, archivedAt: agent.archivedAt }
    },
  })
  const mcpOauth = createMcpOauthService({
    ownerId,
    servers: mcpServers,
    auths: mcpAuths,
    flows: new McpOauthFlowRepository(database.pool, database.schema, config.secrets),
    publicUrl: config.publicUrl,
    fetch: globalThis.fetch,
  })
  // Every connected provider account of this install: a sealed key or OAuth pair, what its provider offers, and its health.
  const accountRepository = new AccountRepository(database.pool, database.schema, config.secrets)
  const routingRepository = new RoutingRepository(database.pool, database.schema)
  // What every model call used and cost, written from the durable commits below and summed by the usage routes.
  const usageRepository = new UsageRepository(database.pool, database.schema)
  const callJournal = new CallJournal()
  const usageRecorder = createUsageRecorder({ ledger: usageRepository, log, journal: callJournal, accounts: accountRepository })
  // The plan's windows are read through when a project asks; nothing about them is stored (see `usage/meters.ts`).
  const meters = createMeterReader({ ownerId, accounts: accountRepository, fetchMeters })
  const usage = createUsageApi({ ownerId, usage: usageRepository, meters })
  const accountSpend = createAccountSpendApi({ ownerId, usage: usageRepository })
  // Chats authenticate with the accounts: each is its own model-runtime provider (`<provider>~<account id>`), and the
  // router in front of them decides which one a model call spends (see `providers/router-models.ts`).
  const accountModels = createModels({
    credentials: accountCredentials(accountRepository, ownerId, (provider, credential) => oauthRefresh(provider, credential)),
  })
  const router = createProviderRouter({
    ownerId,
    models: accountModels,
    accounts: accountRepository,
    routing: routingRepository,
    journal: callJournal,
    log,
  })
  await router.refreshCatalog()
  const models = router.models
  const oauth = new OAuthService({
    ownerId,
    accounts: accountRepository,
    secrets: config.secrets,
    schema: database.schema,
    pool: database.pool,
    onAccount: async (account) => {
      router.adopt(account)
      await router.refreshCatalog()
    },
  })
  await oauth.sweep()
  // Raw harness events expire; the rollups that outlive them are a later table. Swept at boot, like the OAuth flows above.
  await telemetry.sweep()
  // Same shape, shorter window: a background run is a recent history, not a baseline anyone reads a quarter later.
  await backgroundRuns.sweep()
  const providers = createProviderApi({ ownerId, accounts: accountRepository, routing: routingRepository, router, oauth, log })
  // The user's own keys, apart from the MCP credentials a server definition carries: a key outlives the server it serves.
  const credentialRepository = new CredentialRepository(database.pool, database.schema, config.secrets)
  const userCredentials = createCredentialApi({
    ownerId,
    credentials: credentialRepository,
    // A search key is checked by searching with it; a key that answers one search is a key that works.
    searchKeys: { check: (key) => probeBraveKey(key) },
  })

  /** Which models can run: the one merged list, rebuilt whenever an account or a setting changed. */
  const modelCatalog = async (): Promise<ModelCatalog> => {
    if (router.list().length === 0) await router.refreshCatalog()

    return modelCatalogOf(router.list())
  }

  /**
   * The settings a run of `profile` uses right now: a model of the merged list, which the router resolves to an account.
   * Refused before the run starts, so a person is told what is wrong instead of watching a turn fail.
   */
  const runSettingsOf = async (
    profile: AgentProfile,
    overrides?: RunSettingsOverrides,
  ): Promise<RunSettings> => {
    const settings = resolveRunSettings(mergeRunSettings(profile, overrides), await modelCatalog())
    const decision = await router.routingOf(settings.model.modelId)
    if (decision.attempts.length === 0) {
      throw new AppError(
        `Every account that offers this model is out of allowance${decision.resetsAt === null ? '' : ` until ${decision.resetsAt.toISOString()}`}.`,
        { statusCode: 409, code: 'PROVIDER_EXHAUSTED' },
      )
    }

    return settings
  }

  const validateSubagentSettings = async (
    settings: {
      readonly modelId: string
      readonly allowedModels: readonly string[]
    },
  ): Promise<void> => {
    validateSubagentRunSettings(settings, await modelCatalog())
  }
  const auth = new AuthService({ pool: database.pool, schema: database.schema, secrets: config.secrets })
  /**
   * Where `web_search` searches, resolved per call: a backend switched on in Settings, a key added or deleted, or a
   * SearXNG address edited applies to the next search, with no restart and nothing cached here. The key is read only
   * when the Brave backend would spend it.
   */
  const webSearchBackend = async (): Promise<WebSearchBackend | undefined> => {
    const settings = await auth.currentSettings()

    return resolveWebSearchBackend({
      backend: settings.webSearchBackend,
      searxngUrl: settings.webSearchUrl,
      braveKey: settings.webSearchBackend === 'brave'
        ? await credentialRepository.readBraveSearchKey(ownerId)
        : undefined,
    })
  }

  // One registry for the process, so startup and every session agree about which tools exist.
  const codemodeSandbox = new CodemodeSandbox({ memoryLimitBytes: 256 * 1024 * 1024 })
  // The agent's shell runs live in this process, like terminal sessions: they are what the agent shell tab watches, and
  // a run that outlived the process would be a second history that could disagree with the transcript.
  const shellRuns = new ShellRuns()
  // What each tool call may do, resolved per conversation from the agent that runs it and the project it runs in.
  const approvals = new ApprovalRepository(database.pool, database.schema)
  const prompts = new PromptSnapshotRepository(database.pool, database.schema)
  // The block a conversation pins for itself, read for every reminder and written by the `state` tool.
  const states = new PostgresConversationState(database.pool, database.schema)
  // The task list the agent owns: written by `todo_update`, completed only through `todo_complete`'s check gate.
  const todos = new PostgresConversationTodos(database.pool, database.schema)
  // Why Cake itself ended a run: a restart it could not pick up, and a session that died under the pane.
  const stopReasons = new PostgresStopReasons(database.pool, database.schema)
  // What a conversation is about. Built here, before the registry, because the catalogue has to carry the project tools;
  // the two readers that need the environment (provisioning, instruction files) reach it through the closures below.
  const projectRepository = new ProjectRepository(database.pool, database.schema)
  const projects = createProjectApi({
    ownerId,
    projects: projectRepository,
    items: new ProjectItemRepository(database.pool, database.schema),
    threads,
    threadsOfProject: (projectId) => threads.listForProject(projectId),
    environments: environmentRepository,
    agentName: async (id) => (await agents.find(id))?.name,
    activityOf: async (conversationId) => {
      const harness = await supervisor.harness()

      return liveActivity(
        await harness.snapshot(LiveDoc, idFromNumber<ConversationId>(conversationId), CONTEXT),
      )
    },
    todosOf: (conversationId) => todos.read(conversationId),
    delegationsOf: (threadId) => delegations.listForThread(threadId),
    openForEnvironment: (environmentId, context) => executionEnvironment.openEnvironment(environmentId, undefined, context),
    openForConversation: (conversationId, cwd, context) =>
      executionEnvironment.open({ conversationId: idFromNumber<ConversationId>(conversationId), cwd }, context),
    githubToken: () => credentialRepository.readGithubToken(ownerId),
    context: CONTEXT,
  })
  const artifactRepository = new ArtifactRepository(database.pool, database.schema)
  /** The thread an artifact is filed under, following a delegation to the conversation that started it. */
  const artifactThreadOf = async (conversationId: number): Promise<ArtifactThread | undefined> => {
    const own = await threads.findByConversation(conversationId)
    if (own !== undefined) {
      return { id: own.id, projectId: own.projectId, conversationId: own.durableConversationId }
    }
    const delegation = await delegations.findByChildConversation(conversationId)
    const parent = delegation === undefined ? undefined : await threads.find(delegation.parentThreadId)

    return parent === undefined
      ? undefined
      : { id: parent.id, projectId: parent.projectId, conversationId: parent.durableConversationId }
  }
  const artifacts = createArtifactApi({
    ownerId,
    artifacts: artifactRepository,
    thread: async (threadId) => {
      const thread = await threads.find(threadId)

      return thread === undefined
        ? undefined
        : { id: thread.id, projectId: thread.projectId, conversationId: thread.durableConversationId }
    },
    threadOfConversation: artifactThreadOf,
  })
  const triggerRepository = new TriggerRepository(database.pool, database.schema, config.secrets)
  /**
   * The tools an agent holds right now, as names: frozen onto a trigger an agent builds, so the conversation it fires can
   * never be offered more than the agent could do when it made the trigger. `null` is "every tool", which is what an
   * agent with `allowAll` holds.
   */
  const toolNamesOf = async (profile: AgentProfile): Promise<readonly string[] | null> => {
    if (profile.allowAll) return null
    const [grants, catalog] = await Promise.all([links.readAgent(profile.id), tools.list(ownerId)])
    const names = new Map(catalog.map((tool) => [tool.id, tool.name]))

    return grants.tools.flatMap((id) => {
      const name = names.get(id)

      return name === undefined ? [] : [name]
    })
  }
  const triggerService = new TriggerService({
    repository: triggerRepository,
    ownerId,
    log,
    readAgent: (id) => agents.find(id),
    toolNamesOf,
    // A schedule's template names the project it belongs to; the folder is where that project's conversations run.
    describePlace: async (projectId) => {
      if (projectId === null) return { project: '', folder: '' }
      const project = await projectRepository.find(projectId)

      return project === undefined ? { project: '', folder: '' } : { project: project.name, folder: project.folder }
    },
  })

  const registry = createToolRegistry({
    systemPrompt: (conversationId) =>
      prompts.systemPrompt(conversationId, async () => (await auth.currentSettings()).systemPrompt),
    subagentSystemPrompt: (conversationId) =>
      prompts.systemPrompt(conversationId, async () => (await auth.currentSettings()).subagentSystemPrompt),
    states,
    todos,
    delegations,
    sandbox: codemodeSandbox,
    runs: shellRuns,
    delegate: {
      threads,
      agents,
      subagents,
      // The item a delegation was started for follows the child: in progress while it runs, blocked with the reason if it
      // fails. Wrapped here rather than in `delegate`, which should not have to know that a todo list exists.
      delegations: assigningDelegations({
        delegations,
        todos,
        report: (error) => log.warn({ error }, 'a todo item could not follow its delegation'),
      }),
      todos,
      // A sub agent cannot delegate, so its own selection is resolved with no callable list. A delegated conversation
      // runs in its parent's place, which the cwd seam resolves for it rather than here.
      toolSelection: async (profile) => toolSelectionOf(profile, [], undefined),
      runSettings: async (profile, modelId, thinkingLevel) =>
        runSettingsOf(profile, { modelId, thinkingLevel }),
      promptAppend: (conversationId, agentId, live) => prompts.append(conversationId, agentId, live),
    },
    // Read per call, not per container: turning the setting on or editing the address applies to the next command.
    coAuthor: async () => coAuthorTrailer(await auth.currentSettings()),
    projects: projects.tools,
    webSearch: webSearchBackend,
    // Read per call as well, so an edited policy decides the next call rather than the next conversation.
    approvals: { decisions: (conversationId) => approvals.decisionsFor(conversationId) },
    artifacts: { send: (input) => artifacts.send(input) },
    triggers: {
      create: async (conversationId, args) => {
        const thread = await threads.findByConversation(conversationId)
        if (thread === undefined) {
          throw new AppError('this run is not a conversation a trigger can belong to', {
            statusCode: 409,
            code: 'TRIGGER_NO_THREAD',
          })
        }
        // The trigger belongs to the conversation's project and names the agent that is running: a fire later resolves
        // its place the same way this conversation's own place was resolved.
        const created = await triggerService.create({
          ...args,
          agentId: thread.agentId,
          projectId: thread.projectId,
          environmentId: thread.environmentId,
          createdByAgentId: thread.agentId,
        })

        return { id: created.id, name: created.name }
      },
    },
    telemetry,
  })


  // The catalog is maintained automatically: agent grants and Plan's seeded grants must never need a manual sync.
  await syncToolCatalog(tools, ownerId, registry.snapshot())
  // Build, Plan and Explore exist once per owner, not once per project. The seed is keyed on the name and guarded by
  // NOT EXISTS, so booting again adds nothing and never overwrites an edit to a seeded profile.
  await seedGlobalAgents(database.pool, database.schema)

  const containers = new DockerContainers(config.docker)
  const sshKeyRepository = new SshKeyRepository(database.pool, database.schema)
  const sshKeys = createSshKeyApi({
    ownerId,
    keys: sshKeyRepository,
    onChange: createAuthorizedKeyDelivery({
      ownerId,
      keys: sshKeyRepository,
      environments: environmentRepository,
      containers,
    }),
  })

  const environments = createEnvironmentApi({
    ownerId,
    environments: environmentRepository,
    // The runtime is the only thing that talks to Docker; the routes decide nothing about it.
    containers,
    image: config.workspaceImage,
    backendUrl: config.workspaceBackendUrl,
    network: config.workspaceNetwork,
    sshHost: config.sshHost,
    authorizedKeys: () => sshKeyRepository.publicKeys(ownerId),
    bootstrapToken: (environmentId) => environmentBootstrapToken(config.secrets, environmentId),
    // No configured store is a reader that knows nothing: the manifest still serves tooling, and no credential.
    secrets: config.ciphergate === undefined ? noSecrets : createCipherGateSecrets(config.ciphergate),
    githubToken: () => credentialRepository.readGithubToken(ownerId),
    gitIdentity: async () => {
      const user = await auth.users.findById(ownerId)
      return user === undefined ? undefined : { name: user.gitName ?? user.displayName, email: user.gitEmail ?? '' }
    },
  })

  // Connection has no env option for its child: dockerode reads DOCKER_HOST in the bridge, so publish the validated
  // connection once before any bridge is spawned rather than making the bridge parse backend configuration itself.
  process.env['DOCKER_HOST'] = dockerConnectionString(config.docker)
  // Where a conversation runs: its project's environment and folder, or the environment it named for itself.
  const placeOf = (thread: Pick<ChatThread, 'projectId' | 'areaId' | 'environmentId'>) =>
    threadPlaceOf({ projects: projectRepository, environments: environmentRepository }, thread)
  const executionEnvironment = createExecutionEnvironment({
    threads,
    delegations,
    environments,
    installer: new DockerDaemonInstaller(config.docker),
    placeOf,
  })
  // The same provider the tools run through, so a manifest describes the container the turn will actually use.
  const manifests = createCapabilityManifests({ open: (target, context) => executionEnvironment.open(target, context) })
  // The same environment again, for one `git diff` before each reminder: the store lives in the container, not here.
  const reports = createSnapshotReports({ open: (target, context) => executionEnvironment.open(target, context) })
  // And once more for the checks the repository declares, which every reminder names and every completion resolves.
  const repoChecks = createRepoChecks({ open: (target, context) => executionEnvironment.open(target, context) })
  // The MCP servers an agent's grants name. Remote ones are called from here; a stdio one is a process started through the
  // same daemon the tools use, in the conversation's own container.
  const mcpSessions = createMcpSessions({
    ownerId,
    catalog: mcpCatalog,
    overrides,
    registry,
    log,
    openConnection: async (conversationId) =>
      connectionOf(await executionEnvironment.open(
        { conversationId: idFromNumber<ConversationId>(conversationId) },
        CONTEXT,
      )),
  })
  const supervisor = new Supervisor(async () => {
    const storage = await openDurableStorage()
    try {
      const harness = await Harness.open(
        storage,
        { models, registry, env: (target, context) => executionEnvironment.open(target, context) },
        CONTEXT,
      )
      // The ledger follows the log: every commit of every conversation carries the usage of the answer it committed.
      usageRecorder.observe(harness)
      // And the run boundaries: `pi.live` says when a run started and when it ended, watched or not.
      turnTelemetry.observe(harness)

      return harness
    } catch (error) {
      // `Harness.open` failed, so no Session holds this storage and nothing else will close its pool.
      await storage.close(CONTEXT).catch(() => undefined)
      throw error
    }
  }, log, (threadId, failure) => {
    // Not awaited: a session that already failed must not fail again through the row that explains it.
    void stopReasons
      .record(threadId, {
        kind: 'session-failed',
        resumed: false,
        detail: failure instanceof Error ? failure.message : String(failure),
      })
      .catch((error: unknown) => {
        log.error({ threadId, err: error }, 'could not record why the session failed')
      })
  })
  const shareLinks = new ShareLinkRepository(database.pool, database.schema)
  const shares = createShareApi({
    ownerId,
    links: shareLinks,
    artifacts,
    threadOwner: (threadId) => threads.ownerOf(threadId),
    threadTitle: async (threadId) => (await threads.find(threadId))?.title,
    // The reduction lives in `conversationShareSource`: this reads the log, the children and the conversation's files, and
    // the link's scope decides what of it leaves.
    conversation: async (threadId) => {
      const conversation = await conversationFor(supervisor, threads, threadId)
      const { entries, truncated } = await readWholeTranscript(conversation)
      const records = await delegations.listForThread(threadId)

      return await conversationShareSource({
        messages: chatMessages(entries),
        tools: toolCalls(entries),
        truncated,
        delegations: records,
        artifacts: await artifacts.list(threadId),
        childMessages: async (delegation) => {
          const harness = await supervisor.harness()
          const child = await harness.conversation(
            idFromNumber<ConversationId>(delegation.childConversationId),
            CONTEXT,
          )
          // A child whose log entry is gone leaves a sub agent with no transcript rather than a page that cannot open.
          if (child === undefined) return []
          const page = await readWholeTranscript(child)

          return sharedMessages(chatMessages(page.entries))
        },
      })
    },
  })
  const autoTitles = new AutoTitles({
    threads,
    settings: auth,
    readTranscript: async (thread) => {
      const conversation = await conversationOf(
        supervisor,
        idFromNumber<ConversationId>(thread.durableConversationId),
      )
      const page = await conversation.entries({ order: 'descending' }, STREAM_WINDOW, undefined, CONTEXT)

      return titleTranscript(chatMessages(page.items.toReversed()))
    },
    complete: async (chain, context, sessionId) => await completeWithBackgroundChain(models, chain, context, sessionId),
    runs: backgroundRuns,
  })
  // From here on a run that ends anywhere — a terminal, another browser, a trigger — is a title job.
  titleOnRunEnd.attach({ titles: autoTitles, threads })
  /**
   * The frame counter. One counter for every thread, so a frame's sequence never goes backwards: a client that receives a
   * lower number than before is looking at a different server, not at an older frame.
   */
  let frameSequence = 0

  /**
   * The current grant intersection, resolved on creation and again on every turn. `callable` is passed in because the
   * same read decides both whether `delegate` is offered and what the turn's reminder lists, and the two must agree.
   */
  const toolSelectionOf = async (
    profile: AgentProfile,
    callable: readonly CallableSubagent[],
    /** Where the conversation runs: a conversation with no place gets the environment-free tools and nothing else. */
    place: ThreadPlace | undefined,
    /** A conversation a trigger fired uses only the tools its trigger froze; absent for everything else. */
    allowlist?: readonly string[] | null,
  ): Promise<ToolSelection> => {
    const [agentGrants, catalog] = await Promise.all([
      links.readAgent(profile.id),
      tools.list(ownerId),
    ])

    return selectTools({
      agent: { allowAll: profile.allowAll, toolGrants: agentGrants.tools },
      hasEnvironment: place !== undefined,
      // Offered only when a call could search: a backend with no key, or a SearXNG URL that cannot be used, is not one.
      webSearch: (await webSearchBackend()) !== undefined,
      catalog: new Map(catalog.map((tool) => [tool.id, tool.name])),
      registry: registry.snapshot(),
      subagent: profile.kind === 'subagent',
      canDelegate: callable.length > 0,
      allowlist: allowlist ?? null,
    })
  }

  /**
   * The skills an agent is granted, read live: their names ride in the reminder and their bodies are behind the `skill`
   * tool, which is built from these same rows so the grant is the only thing that decides what can be read.
   */
  const grantedSkillsOf = async (
    profile: AgentProfile,
    /** Where the conversation runs, so the project that files it can exclude what it does not want. */
    place?: ThreadPlace | undefined,
  ): Promise<TextEntry[]> => {
    const projectId = place?.project?.id
    const [grants, catalog, excluded] = await Promise.all([
      links.readAgent(profile.id),
      skills.list(ownerId),
      // A project only ever takes things away: the grant still names the skill, the place it runs in does not offer it.
      projectId === undefined ? Promise.resolve(undefined) : overrides.exclusions(projectId),
    ])
    const granted = new Set(grants.skills)
    const excludedSkills = excluded?.skills ?? NO_EXCLUSIONS.skills

    return catalog.filter((skill) => granted.has(skill.id) && availableInProject(skill, projectId ?? null, excludedSkills))
  }

  /**
   * What the conversation's own log says about the turn before this one: when the person last spoke, the offer that turn
   * was given, and whether the full account it carried is still in the context. Paged backwards until it answers: one page
   * of a busy turn holds tool results and no user message at all.
   */
  const previousTurnOf = async (conversationId: number): Promise<PreviousTurn> => {
    const conversation = await conversationOf(supervisor, idFromNumber<ConversationId>(conversationId))

    return readPreviousTurn((limit, cursor) =>
      conversation.entries({ order: 'descending' }, limit, cursor, CONTEXT))
  }

  /**
   * Everything one turn offers the model, read fresh: the tool selection, and the reminder that names it after the user's
   * message. Rebuilding it here, per submission, is what keeps a sub agent assigned between two turns visible from the
   * second one on; nothing about the model's offer is cached in the system message.
   */
  const turnOfferOf = async (
    profile: AgentProfile,
    /** The conversation whose container and pinned state the reminder describes; absent before one exists. */
    conversationId?: number,
    /** The thread whose delegations point at items of this conversation's list; absent before one exists. */
    threadId?: string,
    /**
     * Where the conversation will run, when it has no thread yet: a new conversation is offered its tools before the
     * row that would answer `placeOf` exists.
     */
    pendingPlace?: ThreadPlace | undefined,
  ): Promise<{
    selection: ToolSelection
    reminder: string | undefined
    basis: string
    /** How the reminder was composed, which `turn.started` reports and the digest gate in the doc counts. */
    reminderMode: ReminderMode
    snapshotBase?: string
  }> => {
    const callable = profile.kind === 'agent'
      ? await subagents.callableBy(profile.id, profile.projectId ?? undefined)
      : []
    const previous = conversationId === undefined
      ? undefined
      : await previousTurnOf(conversationId).catch(() => undefined)
    // Read once: the thread answers both where the conversation runs and which tools a fired one may be offered.
    const thread = pendingPlace === undefined && threadId !== undefined ? await threads.find(threadId) : undefined
    const place = pendingPlace ?? (thread === undefined ? undefined : await placeOf(thread))
    const [selection, grantedSkills, environment, state, report, todoItems, repoCheckFacts, mcpExtensions, repositoryInstructions] = await Promise.all([
      toolSelectionOf(profile, callable, place, thread?.toolAllowlist ?? null),
      grantedSkillsOf(profile, place),
      // A manifest that cannot be read is not the user's problem: the turn goes ahead without the environment section.
      conversationId === undefined
        ? undefined
        : manifests.of(idFromNumber<ConversationId>(conversationId), CONTEXT).catch(() => undefined),
      // What the agent pinned for itself, re-stated every turn so it outlives a compaction. A read that fails is not the
      // turn's problem: the reminder simply has no block this time.
      conversationId === undefined ? undefined : states.read(conversationId).catch(() => undefined),
      // What the tree became since the last reminder. Reading it writes nothing, so a steer — which carries no
      // reminder — cannot consume the change the next turn has to see.
      conversationId === undefined
        ? undefined
        : reports.of(idFromNumber<ConversationId>(conversationId), previous?.snapshotBase ?? null, CONTEXT)
          .catch(() => undefined),
      // The list is its own half of the reminder: it moves constantly, so it must not re-buy the offer on every edit.
      conversationId === undefined ? undefined : todos.read(conversationId).catch(() => undefined),
      // The repository's declared checks: a menu the model names instead of spelling commands, so it rides the stable half.
      conversationId === undefined
        ? undefined
        : repoChecks.of(idFromNumber<ConversationId>(conversationId), CONTEXT).catch(() => undefined),
      // The agent's MCP servers, dialled for this turn: their tools are the ones the turn can actually call.
      mcpSessions.extensionsFor({
        profile,
        projectId: place?.project?.id ?? profile.projectId ?? undefined,
        conversationId,
      }),
      // The repository's own rules. They belong to the stable half, so an unchanged file set costs one line through the
      // basis digest and a compaction re-sends them; a read that fails drops the section rather than the turn.
      conversationId === undefined
        ? undefined
        : projects.instructionsFor(conversationId, threadId).catch(() => undefined),
    ])
    const snapshot = report === undefined ? undefined : snapshotSummary(report)
    const todoLinks = threadId === undefined || todoItems === undefined
      ? undefined
      : await linksOf(threadId, todoItems)
    // The two kinds of grant that are not tool grants: an agent's skills and its MCP servers. Both bring tools of their
    // own, so they join the selection rather than being filtered by it.
    const offer = withCapabilityExtensions(selection, [
      grantedSkills.length === 0 ? undefined : createSkillsExtension(grantedSkills),
      ...mcpExtensions,
    ])
    const input: TurnReminderInput = {
      instructions: profile.instructions,
      tools: reminderTools(offer.tools),
      subagents: callable,
      skills: grantedSkills.map(({ name, description }) => ({ name, description })),
      environment,
      state,
      snapshot,
      ...(todoItems === undefined ? {} : { todos: todoItems }),
      ...(repoCheckFacts === undefined ? {} : { repoChecks: repoCheckFacts }),
      ...(todoLinks === undefined ? {} : { todoLinks }),
      ...(repositoryInstructions === undefined ? {} : { repositoryInstructions }),
    }

    // The one place the prompt's pieces meet: what the offer will carry, by layer, and whether it is the digest. Neither
    // the text nor the tool arguments leave this process — sizes, counts and a mode are what a prompt question needs.
    const reminder = offerReminder(input, previous)
    // A thread being created resolves its offer before the conversation exists, and nothing rendered there reaches a
    // model: a `prompt.render` row is a prompt a turn will actually carry.
    if (conversationId !== undefined) {
      telemetry.emit(promptRenderEvent({
        conversationId,
        projectId: place?.project?.id ?? profile.projectId ?? null,
        agentId: profile.id,
        model: null,
        input,
        reminder: reminder.reminder,
      }))
    }

    return {
      selection: offer,
      ...reminder,
      reminderMode: reminderModeOf(input, reminder.reminder),
      ...(report?.head === undefined || report.head === null ? {} : { snapshotBase: report.head }),
    }
  }

  /**
   * How far each linked sub agent got, by parent item: counts only, because the parent needs the state and not the
   * child's detail, which would eat its context turn after turn.
   */
  const linksOf = async (
    threadId: string,
    items: readonly TodoItem[],
  ): Promise<ReadonlyMap<number, readonly TodoLinkSummary[]>> => {
    const byItem = new Map<number, TodoLinkSummary[]>()
    const records = await delegations.listForThread(threadId).catch(() => [])
    for (const record of records) {
      const itemId = record.todoItemId
      // A link to an item the agent has since deleted resolves to nothing, which is the point of storing no foreign key.
      if (itemId === null || !items.some((item) => item.id === itemId)) continue
      const child = await todos.read(record.childConversationId).catch(() => [])
      const links = byItem.get(itemId) ?? []
      links.push({
        name: record.subagentName,
        done: child.filter((item) => item.status === 'done').length,
        total: child.length,
      })
      byItem.set(itemId, links)
    }

    return byItem
  }

  /**
   * Where one conversation's snapshots live: its environment container, and the id the store files them under. The
   * default agent's conversations and a project without an environment answer `undefined` — there is nothing to snapshot.
   */
  const snapshotTargetOf = async (
    threadId: string,
  ): Promise<{ conversationId: number; env: ExecutionEnv | undefined }> => {
    const thread = await threads.find(threadId)
    if (thread === undefined) throw threadNotFound()
    const conversationId = Number(thread.durableConversationId)
    const env = await executionEnvironment.open(
      { conversationId: idFromNumber<ConversationId>(conversationId) },
      CONTEXT,
    )

    return { conversationId, env }
  }

  const updates = createUpdateChecker({
    channel: config.channel,
    deployment: config.deployment,
    version: config.version,
    releases: createGithubReleases(),
    intervalMs: config.updateCheckIntervalMs,
  })
  updates.start()

  // Durable keeps every run a restart cut off, and only `resume()` picks it up: without this a conversation the backend
  // restarted under stays visibly busy forever. Started, not awaited — the server has to serve whether or not the log
  // answers — and a conversation whose thread or project is gone is ended instead, with the reason its frame carries.
  void supervisor
    .harness()
    .then((harness) =>
      resumeInterruptedRuns({ harness, threads, delegations, stopReasons, log }),
    )
    .then((outcomes) => {
      if (outcomes.length === 0) return
      log.warn(
        {
          resumed: outcomes.filter((outcome) => outcome.resumed).length,
          ended: outcomes.filter((outcome) => !outcome.resumed).map((outcome) => outcome.reason),
        },
        'the last restart interrupted runs; the ones that could go on are resumed',
      )
    })
    .catch((error: unknown) => {
      log.error({ err: error }, 'failed to resume the runs the last restart interrupted')
    })

  const capabilities = createCapabilityApi({
    ownerId,
    tools,
    skills,
    links,
    readAgent: async (id) => {
      const agent = await agents.find(id)

      return agent === undefined
        ? undefined
        : { projectId: agent.projectId, archivedAt: agent.archivedAt }
    },
  })

  // One project's view of the shared catalogue: the exclusions, its own rows, and the auth it chose per server.
  const projectOverrides = createProjectOverridesApi({
    ownerId,
    readProject: async (id) => {
      const project = await projectRepository.find(id)

      return project === undefined ? undefined : { id: project.id }
    },
    overrides,
    readAgent: (id) => agents.find(id),
    listAgents: (projectId) => agents.listForProject(ownerId, projectId),
    createAgentInProject: (projectId, input) => agents.createForProject(projectId, input),
    listSkills: (query) => skills.list(ownerId, { projectId: query.projectId }),
    createSkill: (input, projectId) => skills.create(ownerId, input, projectId),
    listServers: (query) => mcpCatalog.servers.list({ projectId: query.projectId }),
    createServer: (input, projectId) => mcpCatalog.servers.create(input, projectId),
  })

  // The Library reads the pantry's index and the item files it pins. Its model list is the merged one, so a manifest's
  // hint is only written into a profile when this install can actually run that model.
  const library = createLibraryApi({
    pool: database.pool,
    schema: database.schema,
    ownerId,
    secrets: config.secrets,
    tokenKeeper: mcpTokenKeeper,
    models: async () =>
      [...(await modelCatalog()).models.values()].map((model) => ({ key: model.key, name: model.name })),
    config: config.library,
    log: (message) => {
      log.warn({ library: true }, message)
    },
  })

  // The owner id is resolved after the repositories are built, so the catalog takes it here rather than in its options.
  const agentApi: Agent = {
    library,
    auth,
    mcp: mcpCatalog,
    projectOverrides,
    mcpOauth,
    capabilities,
    projects,
    environments,
    openEnvironment: (environmentId, context) => executionEnvironment.openEnvironment(environmentId, undefined, context),
    credentials: userCredentials,
    sshKeys,
    providers,
    usage,
    accountSpend,
    artifacts,
    shares,
    triggers: triggerService,
    backgroundJobs: backgroundRuns,

    updateStatus() {
      return updates.status()
    },

    checkForUpdates() {
      return updates.check()
    },

    globalAgents(query) {
      return agents.listGlobal(ownerId, 'agent', { archived: query?.archived })
    },

    async createAgent(projectId, input) {
      validateRunSettings(input, await modelCatalog())

      return agents.createForProject(projectId, input)
    },

    async createGlobalAgent(input) {
      validateRunSettings(input, await modelCatalog())

      return agents.createGlobal(ownerId, input)
    },

    async updateAgent(id, patch) {
      const existing = await agents.find(id)
      if (existing === undefined || existing.kind !== 'agent') return undefined
      validateRunSettings(patch, await modelCatalog())

      return agents.update(id, patch)
    },

    async archiveAgent(id) {
      const existing = await agents.find(id)
      if (existing?.kind !== 'agent') return undefined

      return agents.archive(id)
    },

    async restoreAgent(id) {
      const existing = await agents.find(id)
      if (existing?.kind !== 'agent') return undefined

      return agents.restore(id)
    },

    async deleteAgent(id) {
      const existing = await agents.find(id)
      if (existing?.kind !== 'agent') return false

      return agents.remove(id)
    },

    globalSubagents(query) {
      return subagents.listGlobal(ownerId, { archived: query?.archived })
    },

    async createSubagent(projectId, input) {
      await validateSubagentSettings({
        modelId: input.modelId,
        allowedModels: input.allowedModels,
      })

      return subagents.createForProject(projectId, input)
    },

    async createGlobalSubagent(input) {
      await validateSubagentSettings({
        modelId: input.modelId,
        allowedModels: input.allowedModels,
      })

      return subagents.createGlobal(ownerId, input)
    },

    async updateSubagent(id, patch) {
      const existing = await subagents.find(id)
      if (existing === undefined) return undefined
      await validateSubagentSettings({
        modelId: patch.modelId ?? existing.modelId,
        allowedModels: patch.allowedModels ?? existing.allowedModels,
      })

      return subagents.update(id, patch)
    },

    archiveSubagent(id) {
      return subagents.archive(id)
    },

    restoreSubagent(id) {
      return subagents.restore(id)
    },

    deleteSubagent(id) {
      return subagents.remove(id)
    },

    delegations(threadId) {
      return delegations.listForThread(threadId)
    },

    threads(query) {
      return threads.list(ownerId, { projectId: query?.projectId, archived: query?.archived })
    },

    thread(id) {
      return threads.find(id)
    },

    archiveThread(id) {
      return threads.archive(id)
    },

    restoreThread(id) {
      return threads.restore(id)
    },

    renameThread(id, title) {
      return threads.rename(id, title)
    },

    updateThreadRunSettings(id, patch) {
      return saveThreadRunSettings({ threads, agents, modelCatalog }, id, patch)
    },

    async switchThreadAgent(id, agentId) {
      try {
        return await switchThreadAgent(
          {
            threads,
            agents,
            modelCatalog,
            record: async (thread, agent) => {
              const harness = await supervisor.harness()
              await harness.commit(
                (tx) => tx.appendEntry(
                  AgentSwitchEntry,
                  idFromNumber<ConversationId>(thread.durableConversationId),
                  { data: { agentId: agent.id, agentName: agent.name } },
                ),
                CONTEXT,
              )
            },
          },
          id,
          agentId,
        )
      } catch (error) {
        if (error instanceof SessionFailed) supervisor.discard(id, error)

        throw error instanceof AppError ? error : unavailable(error)
      }
    },

    async setThreadPermissionMode(id, mode) {
      try {
        return await switchPermissionMode(
          {
            threads,
            record: async (thread, next) => {
              const harness = await supervisor.harness()
              await harness.commit(
                (tx) => tx.appendEntry(
                  PermissionModeEntry,
                  idFromNumber<ConversationId>(thread.durableConversationId),
                  { data: { mode: next } },
                ),
                CONTEXT,
              )
            },
            // A call parked in this conversation or in one of its sub agents: leaving it waiting would be the prompt the
            // mode just promised to skip, and each of them is recorded as auto-approved.
            approvePending: async (thread) => {
              const harness = await supervisor.harness()
              const runs = await delegations.listForThread(thread.id)

              return await autoApprovePending(
                harness,
                [
                  idFromNumber<ConversationId>(thread.durableConversationId),
                  ...runs.map((run) => idFromNumber<ConversationId>(run.childConversationId)),
                ],
                CONTEXT,
              )
            },
          },
          id,
          mode,
        )
      } catch (error) {
        if (error instanceof SessionFailed) supervisor.discard(id, error)

        throw error instanceof AppError ? error : unavailable(error)
      }
    },

    async createThread(input) {
      try {
        const { target, agent: profile } = await resolveThreadTarget(agents, ownerId, input)
        // What the conversation is about: a project, and an area of that project when one is named.
        const bound = await projectBinding(projectRepository, target, input)
        // A project-less conversation may name the environment it runs in; a project decides for its own.
        const environmentId = await environmentBinding(
          environmentRepository,
          input.environmentId,
          bound.projectId ?? null,
        )
        const binding: ThreadTarget = { ...bound, environmentId }
        // The place is resolved before the row exists, so the conversation is created with the tools it will actually
        // have on its first turn.
        const place = await placeOf({ projectId: binding.projectId ?? null, areaId: binding.areaId ?? null, environmentId })
        // Resolved before anything is created: a conversation that could never run is refused with what to fix.
        const [settings, offer] = await Promise.all([
          runSettingsOf(profile),
          turnOfferOf(profile, undefined, undefined, place),
        ])
        const harness = await supervisor.harness()
        // Ownerless: a thread is a top-level transcript, not work a parent task owns. Forks get a task owner instead.
        // The agent's append is not configured here: the first message freezes it, so an edit made before the person
        // wrote anything still applies to the conversation that has not started.
        const conversation = await harness.createConversation(
          {
            ownership: { kind: 'ownerless' },
            agent: {
              model: settings.model,
              thinkingLevel: settings.thinkingLevel,
              ...offer.selection,
            },
          },
          CONTEXT,
        )

        return await threads.create(ownerId, conversation.id, binding, input.title)
      } catch (error) {
        if (error instanceof SessionFailed) supervisor.discard(undefined, error)

        throw error instanceof AppError ? error : unavailable(error)
      }
    },

    async answerQuestion(threadId, callId, answer) {
      try {
        const conversation = await conversationFor(supervisor, threads, threadId)
        const harness = await supervisor.harness()
        const live = await harness.snapshot(LiveDoc, conversation.id, CONTEXT)
        const slot = live?.tools?.find(
          (candidate) => candidate.callId === callId && candidate.name === 'ask_user',
        )
        if (slot?.taskId === undefined) return 'not-found'
        if (slot.status === 'done' || slot.status === 'running') return 'already-answered'
        if (slot.status !== 'sleeping' && slot.status !== 'waiting') return 'not-found'

        const delivered = await harness.signal(
          slot.taskId,
          ASK_USER_ANSWER,
          callId,
          answer,
          CONTEXT,
        )
        if (delivered === 'delivered') return 'answered'
        if (delivered === 'duplicate' || delivered === 'closed') return 'already-answered'
        if (delivered === 'invalid') {
          throw new AppError('the answer is not valid for this question', {
            statusCode: 400,
            code: 'QUESTION_ANSWER_INVALID',
          })
        }

        return 'not-found'
      } catch (error) {
        if (error instanceof SessionFailed) supervisor.discard(threadId, error)

        throw error instanceof AppError ? error : unavailable(error)
      }
    },

    async approveToolCall(threadId, callId, answer) {
      try {
        const conversation = await conversationFor(supervisor, threads, threadId)
        const [harness, runs] = await Promise.all([supervisor.harness(), delegations.listForThread(threadId)])
        // A sub agent's call is answered from the conversation a person is looking at: its card is drawn in the
        // delegation panel of that thread, so its call is looked for in the child conversations too.
        const conversations = [
          conversation.id,
          ...runs.map((run) => idFromNumber<ConversationId>(run.childConversationId)),
        ]
        const result = await decideApproval(harness, conversations, callId, answer, CONTEXT)
        if (result === 'invalid') {
          throw new AppError('the decision is not valid for this call', {
            statusCode: 400,
            code: 'APPROVAL_DECISION_INVALID',
          })
        }
        if (result === 'approved' || result === 'denied' || result === 'already-decided') return result

        return 'not-found'
      } catch (error) {
        if (error instanceof SessionFailed) supervisor.discard(threadId, error)

        throw error instanceof AppError ? error : unavailable(error)
      }
    },

    async messages(threadId, query) {
      try {
        const conversation = await conversationFor(supervisor, threads, threadId)

        return await readMessages(conversation, query)
      } catch (error) {
        if (error instanceof SessionFailed) supervisor.discard(threadId, error)

        throw error instanceof AppError ? error : unavailable(error)
      }
    },

    async toolCallDetails(threadId, callId) {
      try {
        const conversation = await conversationFor(supervisor, threads, threadId)

        return await readToolCallDetails(conversation, callId)
      } catch (error) {
        if (error instanceof SessionFailed) supervisor.discard(threadId, error)

        throw error instanceof AppError ? error : unavailable(error)
      }
    },

    async contextUsage(threadId) {
      try {
        const conversation = await conversationFor(supervisor, threads, threadId)
        // One read of the active range: the harness resolves head markers, edits and compaction for us.
        const view = await conversation.context(CONTEXT)
        const run = runInfoOf(view.entries)
        // A model that left the catalog still has a window worth reporting; without one, the share is unknown.
        const contextWindow = run === null ? null : (models.getModel(run.provider, run.model)?.contextWindow ?? null)

        return measureContext(
          view,
          run === null ? null : { provider: run.provider, modelId: run.model },
          contextWindow,
        )
      } catch (error) {
        if (error instanceof SessionFailed) supervisor.discard(threadId, error)

        throw error instanceof AppError ? error : unavailable(error)
      }
    },

    async snapshots(threadId) {
      const { conversationId, env } = await snapshotTargetOf(threadId)
      if (env === undefined) return []

      return await listSnapshots(env, conversationId, CONTEXT)
    },

    async todos(threadId) {
      const thread = await threads.find(threadId)
      if (thread === undefined) throw threadNotFound()
      const [items, records] = await Promise.all([
        todos.read(Number(thread.durableConversationId)),
        delegations.listForThread(threadId),
      ])

      return todoViewOf(items, { outputs: true, commands: true, assignees: assigneesOf(records) })
    },

    async agentRuns(threadId) {
      const thread = await threads.find(threadId)
      if (thread === undefined) throw threadNotFound()
      // A child conversation has no `chat_threads` row of its own, so the parent's delegations are how its runs are named.
      const records = await delegations.listForThread(threadId)
      const owners = new Map(records.map((record) => [record.childConversationId, record]))
      const conversationIds = [
        Number(thread.durableConversationId),
        ...records.map((record) => record.childConversationId),
      ]

      return shellRuns.list(conversationIds).map((run) => agentRunViewOf(run, owners.get(run.conversationId)))
    },

    async attachAgentRun(threadId, runId, sink) {
      const thread = await threads.find(threadId)
      if (thread === undefined) throw threadNotFound()
      const view = shellRuns.view(runId)
      if (view === undefined) return undefined
      // Authorization is the thread's, so a run of another conversation is a miss and not a redirect.
      if (view.conversationId !== Number(thread.durableConversationId)) {
        const records = await delegations.listForThread(threadId)
        if (!records.some((record) => record.childConversationId === view.conversationId)) return undefined
      }

      return shellRuns.attach(runId, sink)
    },

    async todoItem(threadId, itemId) {
      const thread = await threads.find(threadId)
      if (thread === undefined) throw threadNotFound()
      const items = await todos.read(Number(thread.durableConversationId))
      const found = items.find((item) => item.id === itemId)
      if (found === undefined) return undefined
      const assignees = assigneesOf(await delegations.listForThread(threadId))

      return todoViewOf([found], { outputs: true, commands: true, assignees }).items[0]
    },

    async restoreSnapshot(threadId, turn, paths) {
      const { conversationId, env } = await snapshotTargetOf(threadId)
      if (env === undefined) {
        throw new AppError('this conversation runs in no container, so it has no tree to restore', {
          statusCode: 409,
          code: 'SNAPSHOT_NO_CONTAINER',
        })
      }
      let checked: readonly string[]
      try {
        checked = checkedSnapshotPaths(paths ?? [])
      } catch (error) {
        throw new AppError(error instanceof Error ? error.message : String(error), {
          statusCode: 400,
          code: 'SNAPSHOT_PATH_INVALID',
        })
      }

      // The undo point first: a restore is the one action here that overwrites the person's work.
      const undo = await takeSnapshot(env, { conversationId, at: Date.now() }, CONTEXT)
      const outcome = await restoreFromStore(env, { conversationId, turn, paths: checked }, CONTEXT)
      if (outcome.status === 'missing') {
        throw new AppError(`there is no snapshot for turn ${String(turn)}`, {
          statusCode: 404,
          code: 'SNAPSHOT_NOT_FOUND',
        })
      }
      if (outcome.status === 'failed') {
        throw new AppError(outcome.reason, { statusCode: 409, code: 'SNAPSHOT_RESTORE_FAILED' })
      }

      return { files: outcome.files, sha: outcome.sha, undo: undo.status === 'committed' ? undo.turn : null }
    },

    async snapshotDiff(threadId, turn) {
      const { conversationId, env } = await snapshotTargetOf(threadId)
      if (env === undefined) {
        throw new AppError('this conversation runs in no container, so it has no tree to diff', {
          statusCode: 409,
          code: 'SNAPSHOT_NO_CONTAINER',
        })
      }
      const outcome = await readTurnDiff(env, conversationId, turn, CONTEXT)
      if (outcome.status === 'failed') {
        throw new AppError(outcome.reason, { statusCode: 409, code: 'SNAPSHOT_DIFF_FAILED' })
      }
      // A store with nothing in it and a conversation without that turn read the same way to the person asking.
      if (outcome.status !== 'ok') {
        throw new AppError(`there is no snapshot for turn ${String(turn)}`, {
          statusCode: 404,
          code: 'SNAPSHOT_NOT_FOUND',
        })
      }

      return outcome.diff
    },

    async revertSnapshotPath(threadId, turn, path, hunk) {
      const { conversationId, env } = await snapshotTargetOf(threadId)
      if (env === undefined) {
        throw new AppError('this conversation runs in no container, so it has no tree to revert', {
          statusCode: 409,
          code: 'SNAPSHOT_NO_CONTAINER',
        })
      }
      let checked: readonly string[]
      try {
        checked = checkedSnapshotPaths([path])
      } catch (error) {
        throw new AppError(error instanceof Error ? error.message : String(error), {
          statusCode: 400,
          code: 'SNAPSHOT_PATH_INVALID',
        })
      }
      const target = checked[0]
      if (target === undefined) {
        throw new AppError('a revert names exactly one path', { statusCode: 400, code: 'SNAPSHOT_PATH_INVALID' })
      }
      // The undo point first, exactly as a restore takes one: a revert overwrites the person's work too.
      const undo = await takeSnapshot(env, { conversationId, at: Date.now() }, CONTEXT)
      const outcome = await revertPath(env, { conversationId, turn, path: target, hunk }, CONTEXT)
      if (outcome.status === 'missing') {
        throw new AppError(`there is no snapshot for turn ${String(turn)}`, {
          statusCode: 404,
          code: 'SNAPSHOT_NOT_FOUND',
        })
      }
      if (outcome.status === 'missing-hunk') {
        throw new AppError(`the diff of turn ${String(turn)} holds no hunk ${hunk === null ? '' : String(hunk)} for ${target}`, {
          statusCode: 409,
          code: 'SNAPSHOT_HUNK_NOT_FOUND',
        })
      }
      if (outcome.status === 'failed') {
        throw new AppError(outcome.reason, { statusCode: 409, code: 'SNAPSHOT_REVERT_FAILED' })
      }

      return { path: outcome.path, hunk: outcome.hunk, undo: undo.status === 'committed' ? undo.turn : null }
    },

    async insights(threadId) {
      try {
        const conversation = await conversationFor(supervisor, threads, threadId)
        const harness = await supervisor.harness()
        const records = await delegations.listForThread(threadId)
        // Three reads in parallel: the main history is what the charts walk, the active context is what the next
        // request carries, and each child is a lane of its own.
        const [main, active, children] = await Promise.all([
          readWholeTranscript(conversation),
          conversation.context(CONTEXT),
          Promise.all(records.map(async (record): Promise<InsightsLaneInput> => {
            const child = await harness.conversation(
              idFromNumber<ConversationId>(record.childConversationId),
              CONTEXT,
            )
            const transcript = child === undefined ? null : await readWholeTranscript(child)

            return {
              id: record.id,
              name: record.subagentName,
              kind: 'subagent',
              status: record.status,
              entries: transcript?.entries ?? [],
            }
          })),
        ])

        return buildInsights({
          main: main.entries,
          active: active.entries,
          subagents: children,
          // A model that left the catalog still has a lane; its calls just cannot show a share of the window.
          windowOf: (provider, model) => models.getModel(provider, model)?.contextWindow ?? null,
          reserveTokens: DEFAULT_COMPACTION_POLICY.reserveTokens,
          truncated: main.truncated,
        })
      } catch (error) {
        if (error instanceof SessionFailed) supervisor.discard(threadId, error)

        throw error instanceof AppError ? error : unavailable(error)
      }
    },

    async submit(threadId, input, submitOptions) {
      const thread = await threads.find(threadId)
      if (thread === undefined) throw threadNotFound()
      // An archived thread is kept for reading; its conversation is not offered to the model again.
      if (thread.archivedAt !== null) {
        throw new AppError('the thread is archived', { statusCode: 409, code: 'THREAD_ARCHIVED' })
      }

      const profile = await agents.find(thread.agentId)
      if (profile === undefined) throw new AppError('the agent does not exist', { statusCode: 404, code: 'AGENT_NOT_FOUND' })
      // Before the turn is admitted, and never against one already running: a started run is left to finish, because
      // stopping it would still pay for what it used and lose the work that bought.
      // A global agent spends against the project the conversation runs in, not one of its own; a conversation filed
      // under no project spends against no cap.
      await admitTurn(usage, thread.projectId, submitOptions?.budgetOverride === true)
      // Outside the try: a missing key is the user's to fix, so it answers 409 with the fix rather than 503.
      const [settings, offer] = await Promise.all([
        runSettingsOf(profile, thread.overrides),
        turnOfferOf(profile, thread.durableConversationId, thread.id),
      ])

      try {
        // The person's own turn is the newest thing that happened, so whatever an earlier restart recorded no longer
        // describes this conversation. Cleared before the input is admitted, where a failure still leaves it intact.
        await stopReasons.clear(threadId)
        const conversation = await conversationOf(
          supervisor,
          idFromNumber(thread.durableConversationId),
        )
        // The append is frozen the first time this agent runs in the conversation, so switching back to it resumes the
        // text it started with rather than today's setting. `null` clears one an older turn baked in: the reminder has it.
        const append = composeSystemAppend(
          await prompts.append(Number(conversation.id), profile.id, async () => profile.systemPromptAppend),
        )
        // Reapply the agent and this thread's overrides every turn: durable configuration does not retain them for us.
        // Editing either one therefore applies from the next message, without interrupting a run already in flight.
        await conversation.configure(
          {
            model: settings.model,
            thinkingLevel: settings.thinkingLevel,
            ...offer.selection,
            instructions: append ?? null,
          },
          CONTEXT,
        )
        // The reminder rides on an ordinary turn rather than the system message: the model reads it right after the words
        // it describes, and it is rebuilt from the rows above on every turn instead of being patched into the log. A
        // message that arrives while the agent is working becomes a steer instead, which joins the run as it is.
        const { submission, steered } = await submitOrSteer(
          conversation,
          input,
          offer.reminder,
          CONTEXT,
          offer.basis,
          offer.snapshotBase,
          submitOptions?.entry,
        )
        // What the turn is, as one row: the model, the mode, the reminder's mode and a digest of each prompt layer. The
        // run's end is the turn observer's business, so nothing here waits for the answer.
        turnTelemetry.started({
          conversationId: Number(conversation.id),
          projectId: thread.projectId,
          agentId: profile.id,
          model: settings.model.modelId,
          provider: settings.model.provider,
          thinkingLevel: settings.thinkingLevel,
          permissionMode: thread.permissionMode,
          instructions: profile.instructions,
          append: append ?? null,
          tools: offer.selection.tools.map((tool) => tool.name),
          features: offer.selection.extensions.map((extension) => extension.name),
          reminderMode: offer.reminderMode,
          isSteer: steered,
          userChars: input.length,
        })

        return String(submission.id)
      } catch (error) {
        if (error instanceof SessionFailed) supervisor.discard(threadId, error)

        throw error instanceof AppError ? error : unavailable(error)
      }
    },

    async stopThread(threadId) {
      try {
        const conversation = await conversationFor(supervisor, threads, threadId)
        // Abort marks the run's live tasks and waits for them: the partial answer is committed as aborted, and inputs
        // still queued are withdrawn rather than started. The default scope leaves background work — a compaction the
        // conversation does not wait for — alone, because stopping the answer is what was asked for.
        await conversation.abort(CONTEXT)
        // Durable's `aborted` now describes the stop itself, so a restart's record would only upstage it.
        await stopReasons.clear(threadId)
      } catch (error) {
        if (error instanceof SessionFailed) supervisor.discard(threadId, error)

        throw error instanceof AppError ? error : unavailable(error)
      }
    },

    async resumeThread(threadId) {
      const thread = await threads.find(threadId)
      if (thread === undefined) throw threadNotFound()
      // An archived thread is kept for reading; its conversation is not offered to the model again.
      if (thread.archivedAt !== null) {
        throw new AppError('the thread is archived', { statusCode: 409, code: 'THREAD_ARCHIVED' })
      }

      try {
        const conversation = await conversationOf(supervisor, idFromNumber(thread.durableConversationId))
        // Nothing is typed and nothing is queued: durable starts a run on the context as it is, so the model answers the
        // user message or tool results the stopped run left behind. A busy conversation refuses it rather than queueing.
        await conversation.submit({ type: 'continue' }, CONTEXT)
        await stopReasons.clear(threadId)
      } catch (error) {
        if (error instanceof ConversationBusy) {
          throw new AppError('the run is still going', { statusCode: 409, code: 'RUN_IN_PROGRESS' })
        }
        if (error instanceof SessionFailed) supervisor.discard(threadId, error)

        throw error instanceof AppError ? error : unavailable(error)
      }
    },

    async watch(threadId, onChange, onEnd) {
      try {
        const conversation = await conversationFor(supervisor, threads, threadId)
        const harness = await supervisor.harness()
        // The window holds the newest entries and takes appends, so a long thread streams its tail rather than its head.
        const watch = await conversation.watch(CONTEXT, {
          min: STREAM_WINDOW,
          max: STREAM_WINDOW * 2,
        })
        const childEntries = new Map<number, readonly EntryRecord[]>()
        const childWatches = new Map<number, () => Promise<void>>()
        let entries = watch.value.entries
        let pending = false
        let stopped = false
        let draining: Promise<void> | undefined
        // The newest frame built, so a failure can be reported on top of the transcript the reader already has.
        let last: ThreadUpdate | undefined
        // One notice is enough: a later `schedule()` on a dead Session would fail again and repeat it.
        let failureReported = false
        // A frame carries the whole window, and durable commits tool output about every 100 ms: sending one per commit
        // saturates a browser during a chatty command. Two frames a second keep the run visibly alive at a fair cost.
        const frames = createFrameLimiter<ThreadUpdate>({
          intervalMs: FRAME_INTERVAL_MS,
          send: onChange,
          // `sequence` and `emittedAt` change on every emit, so the limiter compares the frame without them: otherwise
          // no two states ever look equal and the "nothing new to send" check never fires.
          key: stableFrameKey,
        })

        /**
         * Nothing durable will ever record this run's end: the Session that would have is gone, and the reader is on the
         * stream right now. The reason goes out on it — in the field the pane shows for a run that ended without an
         * answer — and the stream is ended, so the client reconnects on the reopened Session instead of holding a
         * transcript that can no longer change.
         */
        const reportFailure = (failure: unknown): void => {
          if (last === undefined || stopped || failureReported) return
          failureReported = true
          // Straight out, not through the limiter: the stream ends behind this frame, and a held one would be lost.
          frames.stop()
          frameSequence += 1
          onChange(failedUpdate(last, failure, frameSequence))
          onEnd?.()
        }
        // Parent and child commits share one serialized frame queue, so a fast child cannot emit an older parent frame
        // after a newer one. Child watches are attached as delegation rows appear in the parent's tool traffic.
        const emit = async (): Promise<void> => {
          const records = await delegations.listForThread(threadId)
          await Promise.all(records.map(async (record) => {
            if (childWatches.has(record.childConversationId)) return
            const child = await harness.conversation(
              idFromNumber<ConversationId>(record.childConversationId),
              CONTEXT,
            )
            if (child === undefined || stopped) return
            const childWatch = await child.watch(CONTEXT, { min: 8, max: 16 })
            childEntries.set(record.childConversationId, childWatch.value.entries)
            childWatches.set(record.childConversationId, async () => {
              await childWatch.stop()
            })
            childWatch.start(async (call) => {
              if (call.kind !== 'value') return
              childEntries.set(record.childConversationId, call.value.entries)
              schedule()
            })
          }))
          const [usage, live, children, currentThread, todoItems, recorded] = await Promise.all([
            harness.snapshot(UsageDoc, conversation.id, CONTEXT),
            harness.snapshot(LiveDoc, conversation.id, CONTEXT),
            Promise.all(records.map((record) =>
              readDelegationUpdate(harness, record, childEntries.get(record.childConversationId), todos),
            )),
            threads.find(threadId),
            todos.read(Number(conversation.id)),
            stopReasons.read(threadId),
          ])
          if (stopped) return

          const activity = liveActivity(live)
          frameSequence += 1
          const update: ThreadUpdate = {
            title: currentThread?.title ?? null,
            sequence: frameSequence,
            emittedAt: Date.now(),
            messages: chatMessages(entries),
            tools: toolCalls(entries),
            run: runInfoOf(entries),
            usage: usageTotals(usage),
            context: contextSizeOf(
              entries,
              (provider, model) => models.getModel(provider, model)?.contextWindow ?? null,
            ),
            live: activity,
            delegations: children,
            todos: todoViewOf(todoItems, { outputs: false, commands: false, assignees: assigneesOf(records) }),
            stop: stopReasonOf({ live, todos: todoItems, recorded }),
          }
          last = update
          frames.push(update)
        }
        const schedule = (): void => {
          if (stopped) return
          if (draining !== undefined) {
            pending = true
            return
          }
          draining = (async () => {
            do {
              pending = false
              await emit()
            } while (pending && !stopped)
          })().catch((error: unknown) => {
            if (error instanceof SessionFailed) supervisor.discard(threadId, error)
            reportFailure(error)
          }).finally(() => {
            draining = undefined
          })
        }

        await emit()
        const stopTitleListener = autoTitles.listen(threadId, schedule)
        watch.start(async (call) => {
          if (call.kind !== 'value') return
          entries = call.value.entries
          schedule()
        })

        return async () => {
          stopped = true
          frames.stop()
          stopTitleListener()
          await Promise.allSettled([
            (async () => { await watch.stop() })(),
            ...[...childWatches.values()].map((stop) => stop()),
          ])
          await draining
        }
      } catch (error) {
        if (error instanceof SessionFailed) supervisor.discard(threadId, error)

        throw error instanceof AppError ? error : unavailable(error)
      }
    },

    async close() {
      updates.stop()
      try {
        // Rows observed but not yet written are flushed with the process that paid for them.
        await usageRecorder.flush()
        await telemetry.close()
        await triggerService.close()
        await autoTitles.close()
        await mcpSessions.close()
        await supervisor.close()
      } finally {
        try {
          // No daemon or bridge may outlive the backend, even if harness shutdown reports a failed task.
          await executionEnvironment.close()
        } finally {
          try {
            await codemodeSandbox.close()
          } finally {
            await database.close()
          }
        }
      }
    },
  }

  // Firing goes through the same `submit` and `createThread` a person's message takes, and those only exist on the object
  // above, so the service is handed them here rather than reaching into the literal from the side.
  triggerService.attach({
    openThread: async (input) => {
      const thread = await agentApi.createThread({
        title: input.title,
        agentId: input.agentId,
        ...(input.projectId === null ? {} : { projectId: input.projectId }),
        ...(input.environmentId === null ? {} : { environmentId: input.environmentId }),
      })
      // Frozen at the visit, not at the fire: what the trigger's agent was granted when it made the trigger.
      if (input.toolAllowlist !== null) await threads.setToolAllowlist(thread.id, input.toolAllowlist)

      return thread
    },
    submit: async (threadId, message, entry) => {
      await agentApi.submit(threadId, message, { entry })
    },
  })
  // Tests drive the ticker themselves: a timer in a suite is a background read after the pool has closed.
  if (config.nodeEnv !== 'test') triggerService.start()

  return agentApi
}
