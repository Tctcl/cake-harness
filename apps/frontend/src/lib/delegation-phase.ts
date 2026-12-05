import type { ChatDelegation, ChatLive } from './chat-api.ts'

/**
 * Where a child is, as the panel's row says it. `running` and `waiting` are both live: a child parked at a question or
 * at an approval gate is still working, but it is not going anywhere until the person answers, which is the distinction
 * a reader needs from a row they only glance at.
 */
export type DelegationPhase = 'running' | 'waiting' | 'done' | 'failed'

/** The tool calls a child cannot leave on its own: a question only the person can answer, and an approval gate. */
const parked = (live: ChatLive): boolean =>
  live.tools.some(
    (tool) =>
      (tool.status === 'sleeping' || tool.status === 'waiting') &&
      (tool.approval !== null || (tool.name === 'ask_user' && tool.question !== null)),
  )

/** A child's phase is its stored status, with "running but parked on a person" read out as waiting. */
export const delegationPhaseOf = (delegation: Pick<ChatDelegation, 'status' | 'live'>): DelegationPhase => {
  if (delegation.status !== 'running') return delegation.status

  return parked(delegation.live) ? 'waiting' : 'running'
}

/** Finished children leave the top of the sidebar for the section at its bottom. */
export const delegationIsFinished = (delegation: Pick<ChatDelegation, 'status'>): boolean =>
  delegation.status !== 'running'
