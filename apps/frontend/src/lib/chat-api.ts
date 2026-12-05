import type { ApprovalPolicyLayer } from './approval-policy.ts'
import { request } from './http.ts'

/** The identity block above the new conversation dialog reads this: who the sessions belong to. */
export interface CurrentUser {
  readonly id: string
  readonly name: string
}

/** One part of a chat line, in the order the provider produced it or the user supplied it. */
export type ChatBlock =
  | { readonly type: 'text'; readonly text: string }
  /** `redacted` reasoning has no text on purpose: the provider only lets its signature travel back. */
  | { readonly type: 'thinking'; readonly text: string; readonly redacted: boolean }
  | {
      readonly type: 'toolCall'
      readonly callId: string
      readonly name: string
      readonly arguments: string
    }

/** One line of a thread's transcript, as the backend renders it. `id` is the durable entry id and the merge key. */
export interface ChatMessage {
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
   * The line's text; on a `switch` line it is the name of the agent the conversation moved to, and on a `permission`
   * line what the conversation's auto-approve setting now does.
   */
  readonly text: string
  readonly blocks: readonly ChatBlock[]
  readonly stopReason: string | null
  readonly errorMessage: string | null
  readonly reason: string | null
  /** What this answer cost, from the usage its own message carries; absent on every line but an assistant one. */
  readonly spend?:
    | {
        readonly input: number
        readonly output: number
        readonly billedTokens: number
        /** Null when nothing could price the call: the tokens are counted and the dollars are not. */
        readonly costUsd: number | null
      }
    | undefined
  /** The reminder Cake appended after this user's words; absent on every other line and on inputs that carried none. */
  readonly reminder?: string | undefined
  readonly sections?: readonly { readonly key: string; readonly text: string | null }[]
  readonly toolsAdded?: readonly string[]
  readonly toolsRemoved?: readonly string[]
  /** What a `job` line reports: the background job that finished, and the tool call it ran for. */
  readonly job?:
    | {
        readonly id: number
        readonly tool: string
        readonly label: string
        readonly failed: boolean
      }
    | undefined
  /** What a `check` line reports: the harness-run checks that decided an item's completion. */
  readonly check?: ChatTodoCheckLine | undefined
  /** What an `approval` line reports: one decision made at a tool call's gate, by a person or by the mode. */
  readonly approval?:
    | {
        readonly tool: string
        readonly decision: 'once' | 'conversation' | 'deny' | 'yolo'
        readonly reason: string | null
      }
    | undefined
}

/** Where one item is in its life. Only the harness sets `done`, after the item's checks pass. */
export type ChatTodoStatus = 'pending' | 'in_progress' | 'blocked' | 'done'

/** What a check's output must show for it to pass. */
export type ChatTodoExpectation =
  | { readonly kind: 'exit'; readonly code: number }
  | { readonly kind: 'contains'; readonly text: string }
  | { readonly kind: 'regex'; readonly pattern: string; readonly flags: string }

/** One acceptance check: a command the harness runs in the container, and what its result must show. */
export interface ChatTodoCheck {
  /** `repo` names a check the repository declares in `.cake/checks.json`, which completion resolves from the file. */
  readonly kind: 'command' | 'repo'
  readonly name: string
  /** Null for a repository check, and in a stream frame, which carries status only; the GET routes carry the command. */
  readonly command: string | null
  /** Null for a repository check: the file owns the command's expectation and timeout. */
  readonly expect: ChatTodoExpectation | null
  readonly timeoutSeconds: number | null
}

/** What one run of one check produced; the output is there on the routes and null in a stream frame. */
export interface ChatTodoResult {
  readonly passed: boolean
  readonly exitCode: number | null
  readonly at: number
  readonly durationMs: number
  readonly output: string | null
}

/** The sub agent an item is assigned to, as the panel reads it: who, in what state, since when and how it ended. */
export interface ChatTodoAssignee {
  /** The delegation `delegate` returned; the id the Sub agents panel keys the same child by. */
  readonly delegationId: string
  readonly subagentId: string
  readonly name: string
  readonly status: 'running' | 'done' | 'failed'
  readonly startedAt: number
  readonly finishedAt: number | null
  /** The child's own summary, clipped; null while it runs. */
  readonly summary: string | null
}

export interface ChatTodoItem {
  readonly id: number
  readonly position: number
  readonly title: string
  readonly detail: string
  readonly status: ChatTodoStatus
  readonly checks: readonly ChatTodoCheck[]
  readonly results: Readonly<Record<string, ChatTodoResult>>
  readonly verifiedAt: number | null
  /** The sub agent working on this item, or null when the agent works on it itself. */
  readonly assignee: ChatTodoAssignee | null
  /** When it first became in progress, or null while it has not started. */
  readonly startedAt: number | null
  /** When it became done, or null while it is not. */
  readonly finishedAt: number | null
  /** The note recorded on completion, or the reason a failed sub agent blocked it. Empty when there is none. */
  readonly outcome: string
}

/** One line of the check run a `check` message reports. */
export interface ChatTodoCheckLine {
  readonly itemId: number
  readonly title: string
  readonly passed: boolean
  readonly checks: readonly { readonly name: string; readonly passed: boolean; readonly exitCode: number | null }[]
}

/** The conversation's task list, with the sums the tab and the composer line read. */
export interface ChatTodoList {
  readonly items: readonly ChatTodoItem[]
  readonly done: number
  readonly total: number
  readonly failingChecks: number
}

/** One tool call from the run, joined with the result that answered it. */
export interface ChatToolCall {
  readonly id: string
  readonly entryId: number
  readonly name: string
  readonly arguments: string | null
  readonly status: 'running' | 'ok' | 'error'
  readonly result: string | null
  readonly durationMs: number | null
  readonly truncated: boolean
  readonly fullByteLength: number
}

export interface ChatToolCallDetails {
  readonly arguments: string | null
  readonly result: string | null
}

/** The model the newest answer ran with; absent until the agent has answered once. */
export interface ChatRun {
  readonly model: string
  readonly provider: string
  readonly thinkingLevel: string | null
}

/**
 * What the newest model call carried: the request the model answered. Its input side is the conversation's *current*
 * context, unlike `ChatUsage`, which is the sum of every call the conversation has ever made.
 */
export interface ChatContext {
  /** Prompt tokens the provider billed as uncached input. */
  readonly input: number
  readonly cacheRead: number
  readonly cacheWrite: number
  /** The answering model's window, or `null` when it left the catalog and the share is unknown. */
  readonly window: number | null
}

/** The conversation's spend so far, summed from the durable usage ledger. */
export interface ChatUsage {
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly total: number
  readonly cost: number
}

/** One block of the answer still being written, in the order the provider produced it. */
export type ChatLiveBlock = ChatBlock

/** A tool call as the run holds it now: the live slot, before the entry that will record it exists. */
export interface ChatLiveTool {
  readonly id: string
  readonly name: string
  readonly status: 'pending' | 'running' | 'sleeping' | 'waiting' | 'done'
  readonly output: string | null
  readonly droppedBytes: number
  readonly droppedLines: number
  readonly diagnostics: readonly string[]
  readonly question: { readonly text: string; readonly options: readonly string[]; readonly allowFreeText: boolean } | null
  /** What a call waiting at an approval gate would do, or null when nothing is waiting on a person. */
  readonly approval: ChatApprovalCard | null
}

/** A call stopped by the approval policy until somebody answers: what it is, and why it stopped. */
export interface ChatApprovalCard {
  readonly tool: string
  /** The call's arguments as JSON text, clipped by the backend. */
  readonly arguments: string
  readonly reason: string
}

/** Why a run ended without an answer, kept until a later run starts. */
export interface ChatRunFailure {
  readonly reason: string
  readonly detail: string | null
}

/**
 * Why the conversation is not moving, as the backend derived it. Every stop has one; `completed` is the answer for a
 * conversation that simply answered, and the banner says nothing for it.
 */
export type ChatStopReason =
  | { readonly kind: 'completed' }
  | { readonly kind: 'stopped' }
  /** A call is parked: a question only the person can answer, or one waiting for approval. */
  | { readonly kind: 'waiting'; readonly waiting: 'question' | 'approval' }
  /** The item whose completion gate last ran and failed. */
  | { readonly kind: 'check'; readonly itemId: number; readonly title: string; readonly check: string }
  | { readonly kind: 'budget'; readonly detail: string | null }
  | { readonly kind: 'failed'; readonly detail: string }
  /** Every account that offers the model is out of allowance or rate-limited; `detail` says when it resets. */
  | { readonly kind: 'exhausted'; readonly detail: string }
  /** A restart interrupted the run: picked up again, or not and `detail` says why. */
  | { readonly kind: 'restarted'; readonly resumed: boolean; readonly detail: string | null }

/** What the conversation is doing right now, straight from the durable live state. */
export interface ChatLive {
  readonly blocks: readonly ChatLiveBlock[]
  readonly tools: readonly ChatLiveTool[]
  readonly turns: number
  readonly compacting: number
  readonly failure: ChatRunFailure | null
}

/** A compact child conversation embedded in its parent's stream frame. */
export interface ChatDelegation {
  readonly id: string
  readonly subagentId: string
  readonly subagentName: string
  readonly status: 'running' | 'done' | 'failed'
  /** When the child started, epoch milliseconds: the row's elapsed time is measured from it. */
  readonly startedAt: number
  /** When the child finished, epoch milliseconds, or null while it still runs. */
  readonly finishedAt: number | null
  readonly worktreePath: string | null
  readonly worktreeBranch: string | null
  /** The parent item this delegation was started for, or null when it was started without one. */
  readonly todoItemId: number | null
  /** The child's own list, status only: counts and glyphs, never its check output. */
  readonly todos: ChatTodoList
  readonly live: ChatLive
  readonly messages: readonly ChatMessage[]
}

/** One frame of the stream: the visible window, its tool traffic, and the sums that describe the run. */
export interface ChatUpdate {
  /** Present on current servers; optional so an older stream remains readable during an upgrade. */
  readonly title?: string | null
  /**
   * A counter the server bumps for every frame it sends, so a client can see that it is still being talked to even when
   * the frame carries nothing new. Optional for the same reason as `title`.
   */
  readonly sequence?: number
  /** When the server built this frame, epoch milliseconds. Live time is measured from local receipts, not from this. */
  readonly emittedAt?: number
  readonly messages: ChatMessage[]
  readonly tools: ChatToolCall[]
  readonly run: ChatRun | null
  readonly usage: ChatUsage
  /** The newest model call's side of the ledger; absent only from a server that predates it. */
  readonly context?: ChatContext | null
  /** Absent only from a server that predates the live view; the client then treats the run as idle. */
  readonly live?: ChatLive
  readonly delegations: readonly ChatDelegation[]
  /** Absent only from a server that predates todos; the client then shows an empty list. */
  readonly todos?: ChatTodoList
  /** Why the conversation is not moving, or null while a run is working. Absent from a server that predates it. */
  readonly stop?: ChatStopReason | null
}

export interface RunSettingsOverrides {
  readonly modelId: string | null
  readonly thinkingLevel: ThinkingLevel | null
}

export type RunSettingsPatch = Partial<RunSettingsOverrides>

/**
 * How much the conversation asks before a tool call runs. `ask` obeys the approval policy and prompts when a call needs
 * it; `yolo` runs every call that would need an approval without asking, without widening what the agent may use.
 */
export type PermissionMode = 'ask' | 'yolo'

export interface ChatThread {
  readonly id: string
  readonly title: string | null
  readonly titleSource: 'user' | 'auto'
  readonly agentId: string
  /** The project the conversation is about, and the area of it it works in; both null for a project-less one. */
  readonly projectId: string | null
  readonly areaId: string | null
  /** Where a project-less conversation runs; a conversation in a project reads the project's environment instead. */
  readonly environmentId: string | null
  /** Whether this conversation asks before a call runs, or lets the ones that would ask run. */
  readonly permissionMode: PermissionMode
  readonly overrides: RunSettingsOverrides
}

/** One profile: what a conversation gets, and the text that steers it. */
export interface ChatAgent {
  readonly id: string
  /** The project that owns it, or `null` for a global definition offered to every project. */
  readonly projectId: string | null
  readonly name: string
  readonly description: string
  readonly isDefault: boolean
  /** Whether the agent reaches every available tool, rather than a narrower selection. */
  readonly allowAll: boolean
  readonly systemPromptAppend: string
  readonly instructions: string
  /** The model id, or `null` for the platform default. */
  readonly modelId: string | null
  readonly thinkingLevel: ThinkingLevel
  /** What the agent's tool calls may do once their grants allowed them; empty means the built-in defaults decide. */
  readonly approvalPolicy: ApprovalPolicyLayer
}

/** How hard the model reasons, in pi-ai's names. */
export const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type ThinkingLevel = (typeof THINKING_LEVELS)[number]

/** The model an agent runs when it names none; mirrors `DEFAULT_MODEL_KEY` in the backend. */
export const DEFAULT_MODEL_ID = 'deepseek:deepseek-v4.1-flash'

/** One page of transcript: `nextCursor` asks for the lines above it, a null cursor means the start is reached. */
export interface TranscriptPage {
  readonly messages: ChatMessage[]
  readonly nextCursor: string | null
}

export const MESSAGE_PAGE_SIZE = 40

// The backend answers failures as `{ error: { code, message } }`, so a failed call can carry its reason to the pane.
const send = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

/** The seeded local user. Until sign-in exists this is the only identity the backend can name. */
export const getMe = async (): Promise<CurrentUser> => await request<CurrentUser>('/me')

/**
 * Every live agent a conversation may run with: the global ones for `null`, one project's own otherwise. The right
 * sidebar names the one this conversation uses.
 */
export const listAgents = async (projectId: string | null): Promise<ChatAgent[]> =>
  (
    await request<{ agents: ChatAgent[] }>(
      projectId === null ? '/agents' : `/projects/${projectId}/agents`,
    )
  ).agents

/** Set a conversation's title; null drops it back to the untitled default. */
export const renameThread = async (id: string, title: string | null): Promise<ChatThread> =>
  await request<ChatThread>(`/threads/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title }),
  })

export const readThread = async (id: string): Promise<ChatThread> =>
  await request<ChatThread>(`/threads/${id}`)

/** Archiving is not deleting: the conversation leaves the live list and stays readable until it is restored. */
export const archiveThread = async (id: string): Promise<ChatThread> =>
  await request<ChatThread>(`/threads/${id}/archive`, { method: 'POST' })

export const listThreads = async (projectId: string | null): Promise<ChatThread[]> => {
  const query = projectId === null ? '' : `?projectId=${encodeURIComponent(projectId)}`

  return (await request<{ threads: ChatThread[] }>(`/threads${query}`)).threads
}

/** Set only this conversation's overrides; null restores the corresponding agent setting. */
export const updateThreadRunSettings = async (
  id: string,
  patch: RunSettingsPatch,
): Promise<ChatThread> =>
  await request<ChatThread>(`/threads/${id}/run-settings`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  })

/** One field of a conversation's overrides, as the backend names the one it had to drop. */
export type RunSettingsOverrideKey = keyof RunSettingsOverrides

/** A conversation that switched agent, and which of its overrides the switch had to drop. */
export interface AgentSwitch {
  readonly thread: ChatThread
  readonly clearedOverrides: readonly RunSettingsOverrideKey[]
}

/** Run this conversation with another agent of its project, from its next message on. */
export const switchThreadAgent = async (id: string, agentId: string): Promise<AgentSwitch> => {
  const switched = await request<ChatThread & { clearedOverrides: RunSettingsOverrideKey[] }>(
    `/threads/${id}/agent`,
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agentId }),
    },
  )
  const { clearedOverrides, ...thread } = switched

  return { thread, clearedOverrides }
}

/** A conversation whose permission mode changed, and how many waiting calls the switch let through. */
export interface PermissionModeSwitch {
  readonly thread: ChatThread
  readonly autoApproved: number
}

/**
 * Ask more, or ask nothing, for this conversation alone. `yolo` also answers the calls it was already waiting on, and
 * `autoApproved` says how many ran unasked because of it.
 */
export const setThreadPermissionMode = async (
  id: string,
  mode: PermissionMode,
): Promise<PermissionModeSwitch> => {
  const switched = await request<ChatThread & { autoApproved: number }>(`/threads/${id}/permission-mode`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode }),
  })
  const { autoApproved, ...thread } = switched

  return { thread, autoApproved }
}

/** Without an agent the default one answers: the project's own if it has one, the global default otherwise. */
export const createThread = async (
  agentId?: string,
  /** The project the new conversation is about, so its tools start in that folder. */
  projectId?: string | null,
  /** Where a conversation with no project runs; a project decides for its own conversations. */
  environmentId?: string | null,
): Promise<ChatThread> =>
  await request<ChatThread>('/threads', send({
    ...(agentId === undefined ? {} : { agentId }),
    ...(projectId === undefined || projectId === null ? {} : { projectId }),
    ...(environmentId === undefined || environmentId === null ? {} : { environmentId }),
  }))

/** One page of transcript, newest page first. `cursor` is the `nextCursor` of the page below this one. */
export const readMessages = async (threadId: string, cursor?: string): Promise<TranscriptPage> => {
  const query = new URLSearchParams({ limit: String(MESSAGE_PAGE_SIZE) })
  if (cursor !== undefined) query.set('cursor', cursor)

  return await request<TranscriptPage>(`/threads/${threadId}/messages?${query.toString()}`)
}

/** The conversation's task list with each check's clipped output, for the tab and its expanded rows. */
export const readThreadTodos = async (threadId: string): Promise<ChatTodoList> =>
  await request<ChatTodoList>(`/threads/${threadId}/todos`)

/** One item, fetched when a reader expands it; the stream frame carries no check output. */
export const readThreadTodoItem = async (threadId: string, itemId: number): Promise<ChatTodoItem> =>
  await request<ChatTodoItem>(`/threads/${threadId}/todos/${String(itemId)}`)

/** Fetch the unabridged entry data only when a reader expands a clipped tool call. */
export const readToolCallDetails = async (threadId: string, callId: string): Promise<ChatToolCallDetails> =>
  await request<ChatToolCallDetails>(
    `/threads/${threadId}/tool-calls/${encodeURIComponent(callId)}`,
  )

/**
 * Hand one message to the agent. The answer arrives on the thread's stream, not in this response, so a resolved promise
 * only means the input was admitted.
 */
/** Send one line. `budgetOverride` is the chat's "send this one anyway" when the month has reached its cap. */
export const sendMessage = async (
  threadId: string,
  message: string,
  options: { readonly budgetOverride?: boolean } = {},
): Promise<void> => {
  await request(
    `/threads/${threadId}/messages`,
    send({ message, ...(options.budgetOverride === true ? { budgetOverride: true } : {}) }),
  )
}

/** Deliver the person's answer to one parked ask_user call. */
export const answerQuestion = async (threadId: string, callId: string, answer: string): Promise<void> => {
  await request(
    `/threads/${threadId}/questions/${encodeURIComponent(callId)}/answer`,
    send({ answer }),
  )
}

/** Answer one call waiting at its approval gate. A deny's reason is what the model reads. */
export const approveToolCall = async (
  threadId: string,
  callId: string,
  decision: 'once' | 'conversation' | 'deny',
  reason?: string,
): Promise<void> => {
  await request(
    `/threads/${threadId}/approvals/${encodeURIComponent(callId)}`,
    send(reason === undefined ? { decision } : { decision, reason }),
  )
}

/**
 * Stop the run in flight. The backend answers once the run has actually stopped, so a resolved promise means the
 * conversation is idle again; the transcript then carries the partial answer as aborted.
 */
export const stopThread = async (threadId: string): Promise<void> => {
  await request(`/threads/${threadId}/stop`, send({}))
}

/**
 * Continue the context the stopped, interrupted or failed run left, without typing anything: the model answers the user
 * message or tool results that are already there. A resolved promise only means the run was admitted.
 */
export const resumeThread = async (threadId: string): Promise<void> => {
  await request(`/threads/${threadId}/resume`, send({}))
}

export const streamPath = (threadId: string): string => `/threads/${threadId}/stream`
