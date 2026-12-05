import type { LiveState, RunFailure } from '@earendil-works/pi-durable'

import { approvalOf } from '../approvals/approval-gate.js'
import { isOutOfAllowance } from '../providers/router-models.js'

import type { TodoItem } from './conversation-todos.js'

/**
 * Why a conversation is not moving. Every stop has one, so the pane can say what happened instead of leaving a spinner
 * that never moves: the run answered, the person stopped it, a restart cut it off, it is waiting for an answer, a check
 * it must pass is failing, it used up its budget, or it failed.
 *
 * `completed` is a reason like the others because "nothing is wrong" is an answer; the banner renders nothing for it.
 */
export type StopReason =
  | { readonly kind: 'completed' }
  /** The person's own stop: durable records the run as `aborted`, so it is not a fault of the agent. */
  | { readonly kind: 'stopped' }
  /** A call is parked: a question only the person can answer, or a tool waiting for approval. */
  | { readonly kind: 'waiting'; readonly waiting: 'question' | 'approval' }
  /** The item whose completion gate last ran and failed: the one thing the person can look at to unblock the agent. */
  | { readonly kind: 'check'; readonly itemId: number; readonly title: string; readonly check: string }
  /** The run reached its turn limit (`maxTurns`), durable's `turn_limit`. */
  | { readonly kind: 'budget'; readonly detail: string | null }
  /** The session died under the run: a storage, model or provider error, with the text that named it. */
  | { readonly kind: 'failed'; readonly detail: string }
  /** Every account that offers the model is out of allowance or rate-limited; the detail says which, and the wait. */
  | { readonly kind: 'exhausted'; readonly detail: string }
  /** A restart interrupted the run: it was picked up again, or it was not and `detail` says why. */
  | { readonly kind: 'restarted'; readonly resumed: boolean; readonly detail: string | null }

/**
 * A reason Cake records itself, because durable's `pi.live.runFailure` cannot know it: the restart pass at startup, and
 * a `SessionFailed` the supervisor discarded. One row per thread, replaced by the next one.
 */
export interface StopRecord {
  readonly kind: 'restarted' | 'session-failed'
  /** On `restarted`: whether the run was picked up again. Always false for a session failure. */
  readonly resumed: boolean
  /** Why the run could not go on: the refusal, or the error the session died with. */
  readonly detail: string | null
}

export interface StopReasonInput {
  readonly live: Readonly<LiveState> | undefined
  /** The conversation's task list: a failing check is a reason the run is not finished. */
  readonly todos: readonly TodoItem[]
  readonly recorded: StopRecord | undefined
}

/**
 * The parked slot a run is waiting on a person for, if any. `ask_user` asks a question; any other parked call is only an
 * approval when it published a card. A slot parked without one is work in flight, not a question: durable's `waiting`
 * is a call parked on a child task (a `delegate` waiting for its sub agent), and a call can also sleep at its own
 * before-running gates. Saying "waiting for your approval" for either is a banner nobody can answer. `live-activity.ts`
 * reads the same card, which is why the banner and the card always agree.
 */
const parkedOf = (live: Readonly<LiveState> | undefined): 'question' | 'approval' | null => {
  for (const slot of live?.tools ?? []) {
    if (slot.status !== 'sleeping' && slot.status !== 'waiting') continue
    if (slot.name === 'ask_user') return 'question'
    if (approvalOf(slot.details) !== undefined) return 'approval'
  }

  return null
}

/** Durable's own account of why a run ended without an answer, in the words the banner uses. */
const failureOf = (failure: RunFailure): StopReason => {
  switch (failure.reason) {
    case 'aborted':
      return { kind: 'stopped' }
    case 'turn_limit':
      return { kind: 'budget', detail: failure.detail ?? null }
    // The host stopped while the model was answering, or cut the run off so often it could not go on: both restarts.
    case 'interrupted':
    case 'restart_limit':
      return { kind: 'restarted', resumed: false, detail: failure.detail ?? null }
    // A reset starts a new context on the same run, and a continue with nothing left to answer has nothing to do:
    // neither is a stop the person has to look at.
    case 'reset':
    case 'nothing_to_answer':
      return { kind: 'completed' }
    // A model error that names an exhausted allowance or a rate limit is its own reason: the person can act on it, and
    // the banner says how long the wait is instead of showing a failure they cannot fix by retrying now.
    case 'model_error':
      return isOutOfAllowance(failure.detail ?? '')
        ? { kind: 'exhausted', detail: failure.detail ?? '' }
        : { kind: 'failed', detail: failure.detail ?? failure.reason }
    // Every other reason is a failure of the thing that should have answered: the model, the provider, the session.
    case 'no_model':
    case 'faulted':
    case 'orphaned':
      return { kind: 'failed', detail: failure.detail ?? failure.reason }
  }
}

/** The first item, in list order, whose last run of a check failed: the list's own attention number, named. */
const failingCheckOf = (todos: readonly TodoItem[]): StopReason | null => {
  for (const item of todos) {
    const failed = Object.entries(item.results).find(([, result]) => !result.passed)
    if (failed !== undefined) {
      return { kind: 'check', itemId: item.id, title: item.title, check: failed[0] }
    }
  }

  return null
}

const restartedOf = (record: StopRecord): StopReason =>
  record.kind === 'session-failed'
    ? { kind: 'failed', detail: record.detail ?? 'the session failed' }
    : { kind: 'restarted', resumed: record.resumed, detail: record.detail }

/**
 * The one reason a frame carries. Precedence, and why: a session failure outranks everything because the frames around it
 * are exactly what stopped arriving; a parked call is what a working run is waiting for; the run's own failure is
 * durable's record of why it ended; a failing check is current state rather than history; the restart record explains a
 * run durable calls `aborted` or `interrupted` on our behalf; and a conversation with none of these answered.
 */
export const stopReasonOf = (input: StopReasonInput): StopReason | null => {
  const { live, todos, recorded } = input
  if (recorded?.kind === 'session-failed') return restartedOf(recorded)

  const parked = parkedOf(live)
  if (parked !== null) return { kind: 'waiting', waiting: parked }
  // A run in flight has not stopped, and the live view already says what it is doing.
  if (live?.run !== undefined) return null

  const failure = live?.runFailure
  if (failure !== undefined) {
    const reason = failureOf(failure)
    if (reason.kind !== 'completed') {
      // `aborted` and `interrupted` are what a run looks like when the restart pass ended it or cut it off: our own
      // record is the fuller account, and it is the only one that can say whether the run was picked up again.
      const ours = reason.kind === 'stopped' || reason.kind === 'restarted'
      if (ours && recorded !== undefined) return restartedOf(recorded)

      return reason
    }
  }

  const failing = failingCheckOf(todos)
  if (failing !== null) return failing
  if (recorded !== undefined) return restartedOf(recorded)

  return { kind: 'completed' }
}
