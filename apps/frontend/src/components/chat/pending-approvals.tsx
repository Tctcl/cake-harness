import type { ChatApprovalCard, ChatDelegation } from '../../lib/chat-api.ts'
import { ApprovalCard } from './approval-card.tsx'

/** One call of a sub agent's own conversation that is waiting for a person to answer it. */
export interface ChildApproval {
  /** The child conversation's call id, which the thread's approval route answers by searching its delegations too. */
  readonly callId: string
  readonly subagentName: string
  readonly card: ChatApprovalCard
}

/**
 * Everything a conversation's sub agents are waiting on a person for. The child's own transcript draws its card in the
 * sidebar, which is not where somebody reading the chat is looking, so the same card is offered here: one approval
 * anywhere in the conversation tree is answerable from its main chat.
 */
export const childApprovalsOf = (delegations: readonly ChatDelegation[]): readonly ChildApproval[] =>
  delegations.flatMap((delegation) =>
    delegation.live.tools.flatMap((tool) =>
      // A parked call only holds a card while it waits at an approval gate; a slot waiting on a child task holds none.
      tool.approval !== null && (tool.status === 'sleeping' || tool.status === 'waiting')
        ? [{ callId: tool.id, subagentName: delegation.subagentName, card: tool.approval }]
        : [],
    ),
  )

export function PendingApprovals({
  threadId,
  delegations,
}: {
  readonly threadId: string
  readonly delegations: readonly ChatDelegation[]
}) {
  const approvals = childApprovalsOf(delegations)
  if (approvals.length === 0) return null

  return (
    <section
      aria-label="Approvals a sub agent is waiting on"
      className="mx-auto flex w-full max-w-3xl flex-col gap-2"
    >
      {approvals.map((approval) => (
        <ApprovalCard
          key={`${approval.subagentName}:${approval.callId}`}
          threadId={threadId}
          callId={approval.callId}
          card={approval.card}
          agentName={approval.subagentName}
        />
      ))}
    </section>
  )
}
