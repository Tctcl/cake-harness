import { request } from './http.ts'

/** The background work Cake does on a conversation's behalf, as one row of Settings → Background jobs. */
export type BackgroundJobKind = 'title'

export type BackgroundJobOutcome = 'succeeded' | 'failed' | 'skipped'

export interface BackgroundJobRun {
  readonly id: number
  readonly kind: BackgroundJobKind
  /** The conversation it worked on, or null when the thread is gone and the run outlived it. */
  readonly threadId: string | null
  /** That conversation's title, which is how the row names it. */
  readonly threadTitle: string | null
  readonly modelId: string | null
  readonly startedAt: string
  readonly finishedAt: string
  readonly outcome: BackgroundJobOutcome
  /** The redacted failure, or why the job was skipped. Never a prompt or a transcript. */
  readonly detail: string
}

/** The newest runs first; the backend caps the list at its own limit. */
export const listBackgroundJobRuns = async (limit?: number): Promise<readonly BackgroundJobRun[]> => {
  const query = limit === undefined ? '' : `?limit=${String(limit)}`
  const body = await request<{ runs: readonly BackgroundJobRun[] }>(`/background-jobs${query}`)

  return body.runs
}
