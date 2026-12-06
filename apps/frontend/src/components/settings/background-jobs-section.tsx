import { useEffect, useState } from 'react'

import type { BackgroundJobOutcome, BackgroundJobRun } from '../../lib/background-jobs-api.ts'
import { listBackgroundJobRuns } from '../../lib/background-jobs-api.ts'
import { formatDuration } from '../../lib/insights-format.ts'

/** How many runs the view asks for: the last few days of an install's own work, not its whole history. */
const RUN_LIMIT = 50

const OUTCOMES: Record<BackgroundJobOutcome, { readonly label: string; readonly className: string }> = {
  succeeded: { label: 'Succeeded', className: 'text-muted-foreground' },
  failed: { label: 'Failed', className: 'text-destructive' },
  skipped: { label: 'Skipped', className: 'text-muted-foreground' },
}

const KINDS: Record<BackgroundJobRun['kind'], string> = { title: 'Title' }

const durationOf = (run: BackgroundJobRun): string => {
  const startedAt = Date.parse(run.startedAt)
  const finishedAt = Date.parse(run.finishedAt)
  if (Number.isNaN(startedAt) || Number.isNaN(finishedAt)) return '—'

  return formatDuration(finishedAt - startedAt)
}

/**
 * What the install did on its own: every background job leaves one row, whether it succeeded, was skipped or failed.
 *
 * The conversation is a way back into the chat, so a title nobody liked is one click from the conversation it named. The
 * rows carry no prompt and no answer — only which model ran, for how long, and why it ended the way it did.
 */
export function BackgroundJobsSection({
  onOpenThread,
}: {
  /** Opens the conversation a run worked on; a settings window with no chat behind it simply draws the name. */
  readonly onOpenThread?: ((threadId: string) => void) | undefined
}) {
  const [runs, setRuns] = useState<readonly BackgroundJobRun[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void listBackgroundJobRuns(RUN_LIMIT).then(
      (loaded) => {
        if (!cancelled) setRuns(loaded)
      },
      (failure: unknown) => {
        if (!cancelled) setError(failure instanceof Error ? failure.message : 'The background jobs could not be read.')
      },
    )

    return () => {
      cancelled = true
    }
  }, [])

  if (error !== null) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {error}
      </p>
    )
  }

  if (runs === null) return <p className="text-sm text-muted-foreground">Loading background jobs…</p>

  if (runs.length === 0) {
    return (
      <div className="flex max-w-prose flex-col gap-2 text-sm text-muted-foreground">
        <p>No background job has run yet.</p>
        <p>
          This is where work Cake does on its own is listed: an automatic conversation title, generated on the background
          model from Application once a conversation&apos;s run ends. Each run says which model ran, how long it took and
          why it was skipped or failed. Nothing of a conversation&apos;s text is kept here.
        </p>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="max-w-prose text-muted-foreground">
        Work Cake did on its own, newest first. Rows are kept for 30 days; a failed run is redacted before it is stored.
      </p>
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-left" aria-label="Background jobs">
          <thead className="bg-muted/50 text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">Kind</th>
              <th scope="col" className="px-3 py-2 font-medium">Conversation</th>
              <th scope="col" className="px-3 py-2 font-medium">Model</th>
              <th scope="col" className="px-3 py-2 font-medium">Ran</th>
              <th scope="col" className="px-3 py-2 font-medium">Duration</th>
              <th scope="col" className="px-3 py-2 font-medium">Outcome</th>
              <th scope="col" className="px-3 py-2 font-medium">Detail</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {runs.map((run) => {
              const outcome = OUTCOMES[run.outcome]
              const name = run.threadTitle ?? 'Untitled conversation'
              const threadId = run.threadId

              return (
                <tr key={run.id}>
                  <td className="px-3 py-2">{KINDS[run.kind]}</td>
                  <td className="px-3 py-2">
                    {threadId !== null && onOpenThread !== undefined ? (
                      <button
                        type="button"
                        className="text-left underline underline-offset-2 hover:text-foreground"
                        onClick={() => onOpenThread(threadId)}
                      >
                        {name}
                      </button>
                    ) : (
                      name
                    )}
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">{run.modelId ?? '—'}</td>
                  <td className="px-3 py-2 text-muted-foreground">
                    <time dateTime={run.startedAt}>{new Date(run.startedAt).toLocaleString()}</time>
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">{durationOf(run)}</td>
                  <td className={`px-3 py-2 ${outcome.className}`}>{outcome.label}</td>
                  <td className="px-3 py-2 text-muted-foreground">{run.detail === '' ? '—' : run.detail}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}
