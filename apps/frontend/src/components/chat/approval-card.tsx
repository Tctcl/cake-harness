import { ShieldAlertIcon } from 'lucide-react'
import { useState } from 'react'

import { approveToolCall } from '../../lib/chat-api.ts'
import type { ChatApprovalCard } from '../../lib/chat-api.ts'
import { Button } from '../ui/button.tsx'

/**
 * A call the policy stopped until somebody answers. The card is the whole conversation about it: what would run, why it
 * stopped, and three answers — let it run once, let this tool run for the rest of the conversation, or refuse it with a
 * reason the model reads and works around. Every answer is durable, so a reload or a restart does not lose it.
 */
export function ApprovalCard({
  threadId,
  callId,
  card,
  agentName,
}: {
  threadId: string
  callId: string
  card: ChatApprovalCard
  /** The sub agent whose call this is, when the card is shown outside its own transcript. */
  agentName?: string
}) {
  const [reason, setReason] = useState('')
  const [sending, setSending] = useState(false)
  const [answered, setAnswered] = useState<'once' | 'conversation' | 'deny' | null>(null)
  const [failure, setFailure] = useState<string | null>(null)

  const decide = async (decision: 'once' | 'conversation' | 'deny'): Promise<void> => {
    setSending(true)
    setFailure(null)
    try {
      const trimmed = reason.trim()
      await approveToolCall(
        threadId,
        callId,
        decision,
        decision === 'deny' && trimmed !== '' ? trimmed.slice(0, 2000) : undefined,
      )
      setAnswered(decision)
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'Your answer could not be sent.')
    } finally {
      setSending(false)
    }
  }

  const disabled = sending || answered !== null

  return (
    <section
      aria-label={`Approval needed ${agentName === undefined ? 'for' : `from ${agentName} for`} ${card.tool}`}
      className="flex flex-col gap-3 rounded-sm border border-amber-500/40 bg-amber-500/5 px-3 py-3"
    >
      <div className="flex items-center gap-2 text-sm font-medium">
        <ShieldAlertIcon className="size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
        <span>
          {agentName === undefined
            ? `${card.tool} is waiting for your approval`
            : `${agentName} is waiting for your approval of ${card.tool}`}
        </span>
      </div>
      <p className="text-xs text-muted-foreground">Stopped because it {card.reason}.</p>
      <pre className="max-h-48 overflow-auto rounded-sm bg-muted p-2 font-mono text-xs whitespace-pre-wrap">
        {card.arguments}
      </pre>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" disabled={disabled} onClick={() => void decide('once')}>
          Approve once
        </Button>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={disabled}
          onClick={() => void decide('conversation')}
        >
          Approve for this conversation
        </Button>
      </div>
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          void decide('deny')
        }}
      >
        <input
          aria-label="Reason for denying"
          className="min-w-0 flex-1 rounded-sm border border-input bg-background px-3 py-2 text-sm"
          disabled={disabled}
          maxLength={2000}
          placeholder="Why not? The model reads this."
          value={reason}
          onChange={(event) => setReason(event.currentTarget.value)}
        />
        <Button type="submit" size="sm" variant="ghost" disabled={disabled} className="text-destructive">
          Deny
        </Button>
      </form>
      {answered === null ? null : (
        <p className="text-xs text-muted-foreground">
          {answered === 'deny' ? 'Denied. The model reads your reason.' : 'Approved. The call is running.'}
        </p>
      )}
      {failure === null ? null : <p role="alert" className="text-sm text-destructive">{failure}</p>}
    </section>
  )
}
