import { AlertTriangleIcon, CircleHelpIcon, ListChecksIcon, RotateCcwIcon } from 'lucide-react'

import type { ChatStopReason } from '../../lib/chat-api.ts'
import { resumeRun } from '../../lib/chat-store.ts'
import { Button } from '../ui/button.tsx'

/**
 * Why the conversation is not moving, in one banner above the composer. Every stop has a reason, and most have an action:
 * a run that failed or was interrupted can be continued where it stopped, and a failing check can be opened. `completed`
 * says nothing at all — a conversation that answered has nothing to explain — and a run in flight carries no reason, so
 * this never competes with the view of the work itself.
 */

/** What the banner says, or null when there is nothing worth saying. */
const sentenceOf = (stop: ChatStopReason): string | null => {
  switch (stop.kind) {
    case 'completed':
      return null
    case 'stopped':
      return 'You stopped this run.'
    case 'waiting':
      return stop.waiting === 'question'
        ? 'The agent is waiting for your answer to its question.'
        : 'The agent is waiting for your approval of a tool call.'
    case 'check':
      return `A check is failing: ${stop.check} on “${stop.title}”.`
    case 'budget':
      return `The run reached its turn limit${stop.detail === null ? '' : ` (${stop.detail})`}.`
    case 'failed':
      return `The session failed: ${stop.detail}`
    case 'exhausted':
      return stop.detail
    case 'restarted':
      return stop.resumed
        ? 'A restart interrupted this run; it was picked up again.'
        : `A restart interrupted this run, and it was not resumed: ${stop.detail ?? 'no reason was recorded'}.`
  }
}

/** A failure is the one reason that gets the alarm styling; a check is a warning; the rest are notes. */
const toneOf = (stop: ChatStopReason): string => {
  if (stop.kind === 'failed') return 'border-destructive/40 text-destructive'
  if (stop.kind === 'check' || stop.kind === 'exhausted') return 'border-amber-500/40'

  return 'border-border'
}

export function StopBanner({
  threadId,
  stop,
  onOpenCheck,
}: {
  readonly threadId: string
  readonly stop: ChatStopReason
  /** Opens the Todos tab, where the failing check and its output live. */
  readonly onOpenCheck?: (() => void) | undefined
}) {
  const sentence = sentenceOf(stop)
  if (sentence === null) return null

  const canResume =
    stop.kind === 'stopped' ||
    stop.kind === 'budget' ||
    stop.kind === 'failed' ||
    // An exhausted allowance is retryable: the account may have been topped up, or another tier may have recovered.
    stop.kind === 'exhausted' ||
    (stop.kind === 'restarted' && !stop.resumed)
  const icon =
    stop.kind === 'failed' ? (
      <AlertTriangleIcon className="size-3 shrink-0 self-center" aria-hidden />
    ) : stop.kind === 'check' ? (
      <ListChecksIcon className="size-3 shrink-0 self-center" aria-hidden />
    ) : stop.kind === 'waiting' ? (
      <CircleHelpIcon className="size-3 shrink-0 self-center" aria-hidden />
    ) : (
      <RotateCcwIcon className="size-3 shrink-0 self-center" aria-hidden />
    )

  return (
    <section
      aria-label="Why did it stop?"
      className={`mx-auto flex w-full max-w-3xl flex-col gap-2 rounded-sm border px-3 py-2 text-xs ${toneOf(stop)}`}
    >
      <span className="font-medium text-muted-foreground">Why did it stop?</span>
      <div className="flex flex-wrap items-center gap-2">
        {icon}
        <span className="min-w-0 flex-1">{sentence}</span>
        {stop.kind === 'check' && onOpenCheck !== undefined ? (
          <Button type="button" variant="secondary" size="sm" onClick={onOpenCheck}>
            Open the failing check
          </Button>
        ) : null}
        {canResume ? (
          <Button type="button" variant="secondary" size="sm" onClick={() => resumeRun(threadId)}>
            {stop.kind === 'failed' ? 'Retry the turn' : 'Resume'}
          </Button>
        ) : null}
      </div>
    </section>
  )
}
