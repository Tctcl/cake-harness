import { useEffect, useState } from 'react'

import type { WorkspaceUsage } from '../../lib/usage-api.ts'
import { readWorkspaceUsage } from '../../lib/usage-api.ts'
import { formatCap } from '../../lib/usage-format.ts'
import { Button } from '../ui/button.tsx'

/**
 * How close this workspace is to its monthly cap, said in the chat where the next turn is typed.
 *
 * It is a warning, not a gate: the backend refuses the turn at 100 % and the refusal arrives as an error, so this line
 * exists to say why before that happens, and — once the cap is reached — to offer the one turn the user may still send.
 * Nothing here touches a run in flight.
 */
export function BudgetBanner({
  workspaceId,
  running,
  refused,
  onContinue,
}: {
  workspaceId: string | null
  /** Whether a run is in flight: the figures move only when one ends, so that is when they are read again. */
  running: boolean
  /** A turn was just refused by the cap: the figures moved even though no run started, so they are read again. */
  refused: boolean
  /** Sends the refused line again with the override; absent when nothing was refused. */
  onContinue?: (() => void) | undefined
}) {
  // The workspace the figures belong to travels with them, so switching conversation cannot show another's cap for a
  // frame: what is rendered is derived, and the effect only replaces it.
  const [loaded, setLoaded] = useState<{ readonly workspaceId: string; readonly usage: WorkspaceUsage } | null>(null)

  useEffect(() => {
    if (workspaceId === null) return

    let cancelled = false
    void readWorkspaceUsage(workspaceId).then(
      (usage) => {
        if (!cancelled) setLoaded({ workspaceId, usage })
      },
      () => {
        // A budget line is not worth an error of its own: the usage tab reports what went wrong, and a chat that hid
        // the transcript behind a failed side read would be worse than one that says nothing.
        if (!cancelled) setLoaded(null)
      },
    )

    return () => {
      cancelled = true
    }
  }, [workspaceId, running, refused])

  const assessment = loaded?.workspaceId === workspaceId ? loaded.usage.assessment : undefined
  if (assessment === undefined || assessment.kind === null || assessment.limit === null) return null
  if (assessment.level === 'ok' || assessment.level === 'none') return null

  const figure = formatCap(assessment.kind, assessment.used, assessment.limit)
  const exceeded = assessment.level === 'exceeded'

  return (
    <div
      role={exceeded ? 'alert' : 'status'}
      className={`mx-auto w-full max-w-3xl px-4 text-sm ${exceeded ? 'text-destructive' : 'text-muted-foreground'}`}
    >
      <p>
        {exceeded
          ? `This workspace has reached its monthly budget (${figure}). A new turn is refused until the cap is raised.`
          : `This workspace has used ${figure} of its monthly budget.`}
        {onContinue === undefined ? null : (
          <>
            {' '}
            <Button variant="ghost" size="sm" onClick={onContinue}>
              Send this one anyway
            </Button>
          </>
        )}
      </p>
    </div>
  )
}
