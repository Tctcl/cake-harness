import type { ConversationId, Harness } from '@earendil-works/pi-durable'
import { LiveDoc } from '@earendil-works/pi-durable'
import type { Context } from '@earendil-works/chord/context'

import { approvalOf, decideApproval } from './approval-gate.js'
import type { ApprovalCard } from './approval-gate.js'

/** One call parked at its approval gate: the conversation it waits in, the call, and what it would do. */
export interface PendingApproval {
  readonly conversationId: ConversationId
  readonly callId: string
  readonly card: ApprovalCard
}

/**
 * Every call waiting for a person in these conversations, in slot order. One conversation is a thread's own; a sub
 * agent's call waits in its child conversation, so a caller that wants the whole tree passes both. Only a parked slot
 * holding a card counts: durable parks a call on a child task too, and that is work in flight rather than a question.
 */
export const pendingApprovals = async (
  harness: Pick<Harness, 'snapshot'>,
  conversations: readonly ConversationId[],
  context: Context,
): Promise<readonly PendingApproval[]> => {
  const found: PendingApproval[] = []
  for (const conversationId of conversations) {
    const live = await harness.snapshot(LiveDoc, conversationId, context)
    for (const slot of live?.tools ?? []) {
      if (slot.status !== 'sleeping' && slot.status !== 'waiting') continue
      const card = approvalOf(slot.details)
      if (card === undefined) continue
      found.push({ conversationId, callId: slot.callId, card })
    }
  }

  return found
}

/**
 * Let every call waiting in these conversations run without asking. This is what switching a conversation to YOLO does:
 * leaving a call parked would be the one prompt the mode promised not to show, and each call it answers is recorded in
 * the approvals audit as auto-approved, through the same path a person's own answer takes.
 */
export const autoApprovePending = async (
  harness: Pick<Harness, 'snapshot' | 'commit' | 'signal'>,
  conversations: readonly ConversationId[],
  context: Context,
): Promise<number> => {
  const waiting = await pendingApprovals(harness, conversations, context)
  let approved = 0
  for (const call of waiting) {
    const result = await decideApproval(harness, conversations, call.callId, { decision: 'yolo' }, context)
    if (result === 'approved') approved += 1
  }

  return approved
}
