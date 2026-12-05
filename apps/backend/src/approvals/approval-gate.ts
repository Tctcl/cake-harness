import { LiveDoc, defineDoc, defineEntry, defineSignal } from '@earendil-works/pi-durable'
import type {
  ConversationId,
  Harness,
  SignalState,
  TaskId,
  ToolExecutionResult,
  ToolPark,
  ToolRegistration,
  WakeReason,
} from '@earendil-works/pi-durable'
import type { JsonValue } from '@earendil-works/chord/json'
import type { Context } from '@earendil-works/chord/context'

import { calledByTool } from '../jobs/start-job.js'
import type { PermissionMode } from './permission-mode.js'
import { evaluateApproval, isJsonRecord } from './policy.js'
import type { ApprovalPolicy } from './policy.js'

/**
 * What a person answered at the gate. `once` lets this call run, `conversation` every later call of the tool, `deny`
 * refuses it — and `yolo` is not an answer to a card at all, but the record of a call the conversation's YOLO mode let
 * through without asking anyone.
 */
export type ApprovalChoice = 'once' | 'conversation' | 'deny' | 'yolo'

export type ApprovalAnswer = {
  readonly decision: ApprovalChoice
  /** Why a call was denied, kept small enough for a signal: the model reads it, so it is the point of the answer. */
  readonly reason?: string
}

/**
 * The decision delivered to a parked call, keyed by its call id — the shape `ask_user` answers under, so a restart
 * finds the same thing it would have found in memory: a signal that is either there or not.
 */
export const APPROVAL_DECISION = defineSignal({
  name: 'cake-tool-approval',
  version: 1,
  schema: {
    type: 'object',
    properties: {
      decision: { type: 'string', enum: ['once', 'conversation', 'deny', 'yolo'] },
      reason: { type: 'string', minLength: 1, maxLength: 2000 },
    },
    required: ['decision'],
    additionalProperties: false,
  },
})

/**
 * The tools a conversation's person has approved for its whole length. A conversation document rather than an entry:
 * the gate reads it before every gated call, and a scan of the transcript would grow with the conversation.
 */
export const ApprovedToolsDoc = defineDoc<{ tools: string[] }>({
  kind: 'cake.approved-tools',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  initial: () => ({ tools: [] }),
  // A handful of names: keeping one complete base is cheaper than a delta nobody rewinds.
  checkpointWhen: () => true,
})

/** One decision a person made at the gate: the audit trail, in the conversation it decided calls in. */
export type ToolApprovalRecord = {
  readonly callId: string
  readonly tool: string
  readonly decision: ApprovalChoice
  readonly reason?: string
}

/** A display-only entry like the agent switch divider: the model never reads an approval as something typed to it. */
export const ToolApprovalEntry = defineEntry<ToolApprovalRecord>('cake.tool-approval')

/** The audit line one YOLO call leaves: it ran unasked, and this is why. */
export const autoApprovalOf = (record: Pick<ToolApprovalRecord, 'callId' | 'tool'>): ToolApprovalRecord => ({
  callId: record.callId,
  tool: record.tool,
  decision: 'yolo',
})

/** The key the card travels under inside a tool slot's `details`, so no tool's own details look like one. */
const APPROVAL_DETAILS_KEY = 'cakeApproval'

/** What the chat shows while a call waits, and what the park carries into the task's checkpoint. */
export type ApprovalCard = {
  readonly tool: string
  /** The call's arguments as JSON text, clipped: the card is a view, and the transcript keeps the whole call. */
  readonly arguments: string
  /** Why the call was stopped: the rule that matched, or the tool's own setting. */
  readonly reason: string
}

/** How much of the arguments the card carries; a heredoc-sized `bash` call would otherwise fill the frame. */
const ARGUMENT_LIMIT = 1200

const clipped = (text: string): string =>
  text.length <= ARGUMENT_LIMIT ? text : `${text.slice(0, ARGUMENT_LIMIT)}\u2026`

const cardOf = (value: JsonValue | undefined): ApprovalCard | undefined => {
  if (!isJsonRecord(value)) return undefined
  const card = value[APPROVAL_DETAILS_KEY]
  if (!isJsonRecord(card)) return undefined
  const { tool, arguments: args, reason } = card
  if (typeof tool !== 'string' || typeof args !== 'string' || typeof reason !== 'string') return undefined

  return { tool, arguments: args, reason }
}

/** The card a live slot is holding, for the chat; undefined for every slot that is not waiting at a gate. */
export const approvalOf = (details: JsonValue | undefined): ApprovalCard | undefined => cardOf(details)

/** The record an audit entry carries, or `undefined` for an entry this version did not write. */
export const approvalRecordOf = (data: JsonValue | undefined): ToolApprovalRecord | undefined => {
  if (!isJsonRecord(data)) return undefined
  const { callId, tool, decision, reason } = data
  if (typeof callId !== 'string' || typeof tool !== 'string') return undefined
  if (decision !== 'once' && decision !== 'conversation' && decision !== 'deny' && decision !== 'yolo') return undefined
  if (reason !== undefined && typeof reason !== 'string') return undefined

  return reason === undefined ? { callId, tool, decision } : { callId, tool, decision, reason }
}

/** The line the transcript shows for one decision: short enough to read past, and complete enough to audit. */
export const approvalSummary = (record: ToolApprovalRecord): string => {
  if (record.decision === 'once') return `Approved ${record.tool} once`
  if (record.decision === 'conversation') return `Approved ${record.tool} for this conversation`
  if (record.decision === 'yolo') return `Auto-approved ${record.tool} (YOLO)`

  return record.reason === undefined
    ? `Denied ${record.tool}`
    : `Denied ${record.tool} · ${record.reason}`
}

const answerOf = (value: unknown): ApprovalAnswer | undefined => {
  if (!isJsonRecord(value)) return undefined
  const { decision, reason } = value
  if (decision !== 'once' && decision !== 'conversation' && decision !== 'deny' && decision !== 'yolo') return undefined
  if (reason !== undefined && typeof reason !== 'string') return undefined

  return reason === undefined ? { decision } : { decision, reason }
}

/**
 * What the gate needs of a running call: the durable reads and writes a tool's `execute` receives, narrowed to those it
 * uses so a test can hand it a plain object.
 */
export interface ApprovalGateApi {
  readonly callId: string
  readonly conversationId: number
  readonly wake: WakeReason | undefined
  readonly checkpoint: JsonValue | undefined
  /** The directory the call's tools work in, or `undefined` outside a workspace container. */
  readonly env: { readonly cwd: string } | undefined
  /** Whether this conversation runs every call that would need an approval without asking. */
  readonly permissionMode: PermissionMode
  /** Append the audit entry one auto-approved call leaves, in the conversation the call ran in. */
  record(record: ToolApprovalRecord, context: Context): Promise<void>
  /** Whether another tool made this call: a code mode script, which a person has no card to answer. */
  calledByTool(): Promise<boolean>
  details(value: JsonValue, context: Context): Promise<void>
  readSignal(
    token: typeof APPROVAL_DECISION,
    key: string,
    context: Context,
  ): Promise<SignalState<unknown> | undefined>
  snapshot(
    token: typeof ApprovedToolsDoc,
    conversationId: number,
    context: Context,
  ): Promise<Readonly<{ tools: string[] }> | undefined>
}

/** Either the call may run, or it ends here: refused outright, or parked until a person answers. */
export type ApprovalGateVerdict =
  | { readonly kind: 'run' }
  | { readonly kind: 'value'; readonly value: ToolExecutionResult | ToolPark<ApprovalCard> }

const refusal = (tool: string, reason: string): ToolExecutionResult => ({
  output: [{ type: 'text' as const, text: `${tool} did not run: ${reason}` }],
  isError: true,
})

const refusalOf = (verdict: { readonly reason: string }): string =>
  `the approval policy denies this call — ${verdict.reason}. Ask the user to allow it, or take another approach.`

/**
 * Decide one call, and park it when nobody has answered yet. The park is the whole mechanism: it publishes the card as
 * the slot's details, sleeps on the call's signal and carries the card as its checkpoint, so a restart re-enters this
 * function with `wake` set, the card in hand and the answer — if it was given while nothing was running — in memos.
 */
export const approvalGate = async (
  tool: string,
  args: unknown,
  api: ApprovalGateApi,
  context: Context,
  policy: ApprovalPolicy,
): Promise<ApprovalGateVerdict> => {
  const verdict = evaluateApproval(policy, {
    tool,
    arguments: args,
    workspacePath: api.env?.cwd,
  })

  if (verdict.decision === 'deny') {
    return { kind: 'value', value: refusal(tool, refusalOf(verdict)) }
  }
  if (verdict.decision === 'allow') return { kind: 'run' }

  // YOLO skips the prompt, not the grant: the tool was offered because a grant allowed it, and `deny` was answered above.
  // The audit entry is written before the call runs, so a call that ran unasked is never only in memory — and not at all
  // when something already answered this call, which is what the switch to YOLO does to the calls it finds waiting.
  if (api.permissionMode === 'yolo') {
    const answered = await api.readSignal(APPROVAL_DECISION, api.callId, context)
    if (answered?.kind !== 'value') {
      await api.record(autoApprovalOf({ callId: api.callId, tool }), context)
    }

    return { kind: 'run' }
  }

  // A call another tool made has no card to show and no route that could answer it: refusing is the only honest
  // answer left, because running it unreviewed is exactly what "ask" exists to prevent.
  if (await api.calledByTool()) {
    return {
      kind: 'value',
      value: refusal(
        tool,
        `this call needs an approval, and a tool calling a tool cannot ask for one. Run it directly, or set ${tool} to allow.`,
      ),
    }
  }

  // Approved for this conversation already: the answer outlives the call, so a second `git push` does not ask again.
  const approved = await api.snapshot(ApprovedToolsDoc, api.conversationId, context)
  if (approved?.tools.includes(tool) === true) return { kind: 'run' }

  const signal = await api.readSignal(APPROVAL_DECISION, api.callId, context)
  if (signal?.kind === 'value') {
    const answer = answerOf(signal.value)
    if (answer === undefined) throw new Error('the approval signal did not carry a decision')
    if (answer.decision !== 'deny') return { kind: 'run' }

    return { kind: 'value', value: refusal(tool, `the user denied this call — ${answer.reason ?? 'no reason given'}.`) }
  }
  if (api.wake?.reason === 'signal') {
    throw new Error('the approval signal woke this call without a committed decision')
  }

  const card = cardOf(api.checkpoint) ?? { tool, arguments: clipped(JSON.stringify(args)), reason: verdict.reason }
  // A wake from a registry change or a restart re-enters with the checkpoint in hand: the card is already published.
  if (api.checkpoint === undefined) await api.details({ [APPROVAL_DETAILS_KEY]: card }, context)

  return {
    kind: 'value',
    value: {
      kind: 'sleep',
      signals: [APPROVAL_DECISION.key(api.callId)],
      checkpoint: card,
    },
  }
}

export interface ApprovalGateOptions {
  /**
   * What decides one conversation's calls, read per call: its resolved approval policy and whether it asks at all.
   * Reading it rather than carrying it keeps an edit — a policy change, a switch to YOLO — deciding the next call.
   */
  readonly decisions: (conversationId: number) => Promise<{
    readonly policy: ApprovalPolicy
    readonly mode: PermissionMode
  }>
}

/**
 * The same tool, gated. Everything a tool is — its name, schema, structured output, replay policy, callers — stays as
 * the extension declared it; only `execute` is replaced, by the policy check and the park in front of it. That is how
 * this gate may park at all: pi-durable's `wraps` refuse a park of their own, a tool's own `execute` does not.
 */
export const gateTool = (tool: ToolRegistration, options: ApprovalGateOptions): ToolRegistration => ({
  ...tool,
  async execute(args, api, context) {
    const decisions = await options.decisions(api.conversationId)
    const verdict = await approvalGate(
      tool.name,
      args,
      {
        ...api,
        calledByTool: async () => await calledByTool(api, context),
        permissionMode: decisions.mode,
        record: async (record, recordContext) => {
          await api.commit(
            async (tx) => await tx.appendEntry(ToolApprovalEntry, api.conversationId, { data: record }),
            recordContext,
          )
        },
      },
      context,
      decisions.policy,
    )
    if (verdict.kind === 'value') return verdict.value

    return tool.execute(args, api, context)
  },
})

/** What one answer to a waiting call did, in the four states a client has to tell apart. */
export type ApprovalResult = 'approved' | 'denied' | 'already-decided' | 'not-found' | 'invalid'

/**
 * Answer a call waiting at its approval gate.
 *
 * Two durable steps, in the order that cannot lose the record: the conversation-wide approval and the audit entry
 * commit first, then the call is told. A crash between them leaves a call still waiting for an answer somebody can
 * simply give again; the reverse order could leave a call that ran with nothing recorded about who let it.
 */
export const decideApproval = async (
  harness: Pick<Harness, 'commit' | 'signal' | 'snapshot'>,
  /**
   * The conversations the call could be in: the thread's own, and those of its delegations. A sub agent's call is
   * answered from the conversation a person is looking at, and its card is drawn there.
   */
  conversations: readonly ConversationId[],
  callId: string,
  answer: ApprovalAnswer,
  context: Context,
): Promise<ApprovalResult> => {
  const found = await findGatedCall(harness, conversations, callId, context)
  if (found === 'already-decided') return 'already-decided'
  if (found === undefined) return 'not-found'
  const { conversationId, slot, card } = found

  await harness.commit(async (tx) => {
    if (answer.decision === 'conversation') {
      const doc = await tx.doc(ApprovedToolsDoc, conversationId)
      if (!doc.tools.includes(card.tool)) doc.tools = [...doc.tools, card.tool]
    }
    await tx.appendEntry(ToolApprovalEntry, conversationId, {
      data: {
        callId,
        tool: card.tool,
        decision: answer.decision,
        ...(answer.reason === undefined ? {} : { reason: answer.reason }),
      },
    })
  }, context)

  // The delivery `answerQuestion` makes too, which is also what enables scheduling for a parked task.
  const delivered = await harness.signal(slot.taskId, APPROVAL_DECISION, callId, answer, context)
  if (delivered === 'delivered') return answer.decision === 'deny' ? 'denied' : 'approved'
  if (delivered === 'duplicate' || delivered === 'closed') return 'already-decided'
  if (delivered === 'invalid') return 'invalid'

  return 'not-found'
}

/** The conversation a call is waiting in, and what it waits to do; or the settled answer that it is too late. */
const findGatedCall = async (
  harness: Pick<Harness, 'snapshot'>,
  conversations: readonly ConversationId[],
  callId: string,
  context: Context,
): Promise<
  { readonly conversationId: ConversationId; readonly slot: LiveSlot; readonly card: ApprovalCard }
  | 'already-decided'
  | undefined
> => {
  let settled = false
  for (const conversationId of conversations) {
    const live = await harness.snapshot(LiveDoc, conversationId, context)
    const slot = live?.tools?.find((candidate) => candidate.callId === callId)
    if (slot?.taskId === undefined) continue
    if (slot.status === 'done' || slot.status === 'running') settled = true
    // Only a call parked at an approval gate is answerable here: a tool's own park (an `ask_user` question, say)
    // reads its own signal, and a decision stored in a task that never waited on it would be a phantom approval.
    if (slot.status !== 'sleeping' && slot.status !== 'waiting') continue
    const card = approvalOf(slot.details)
    if (card === undefined) continue

    return { conversationId, slot: { taskId: slot.taskId, status: slot.status }, card }
  }

  return settled ? 'already-decided' : undefined
}

/** What an answerable slot is, as the search hands it to the decision. */
type LiveSlot = { readonly taskId: TaskId; readonly status: string }
