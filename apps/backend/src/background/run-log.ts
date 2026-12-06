import type { Logger } from '../logger.js'
import type { Value } from '../storage/postgres/db.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'
import { redactSignature } from '../telemetry/redact.js'

/**
 * One run of background work, as a person reads it in Settings → Background jobs.
 *
 * The rows are a recent history, not a ledger: they expire after 30 days, and they carry no prompt, no transcript and no
 * model answer — only what ran, on which model, how long it took, and how it ended.
 */
export type BackgroundJobKind = 'title'

export type BackgroundJobOutcome = 'succeeded' | 'failed' | 'skipped'

/** How a job says it ended; the wrapper below turns this into the row, so a job never writes one itself. */
export interface BackgroundJobResult {
  readonly outcome: 'succeeded' | 'skipped'
  /** The model the job spent, when it called one. Absent or null for a job that called none. */
  readonly modelId?: string | null | undefined
  /** Why it was skipped, in one short line. It is redacted before it is stored. */
  readonly detail?: string | undefined
}

export interface BackgroundJobRun {
  readonly id: number
  readonly kind: BackgroundJobKind
  /** The conversation the job worked on, or null when it has been deleted since. */
  readonly threadId: string | null
  readonly threadTitle: string | null
  readonly modelId: string | null
  /** ISO timestamps: the route's schema says `format: date-time`, and nothing here needs a `Date` back. */
  readonly startedAt: string
  readonly finishedAt: string
  readonly outcome: BackgroundJobOutcome
  readonly detail: string
}

/** What the settings view reads; writing is not part of the API surface. */
export type BackgroundJobRuns = Pick<BackgroundRunLog, 'list'>

/** What the job needs from a pool: one query, its values, and what came back. */
export interface BackgroundRunStore {
  query(
    text: string,
    values: readonly Value[],
  ): Promise<{ readonly rowCount: number | null; readonly rows: readonly unknown[] }>
}

export interface BackgroundRunLogOptions {
  readonly store: BackgroundRunStore
  readonly schema: PostgresSchema
  readonly log: Logger
}

/** How long a run's row is kept. Shorter than `harness_events` on purpose: this is a recent history, not a baseline. */
const RETENTION_DAYS = 30

/** The newest runs a listing answers with, and the most a caller may ask for. */
export const BACKGROUND_JOB_RUNS_LIMIT = 50

const failureText = (failure: unknown): string => {
  if (failure instanceof Error) return failure.message
  if (typeof failure === 'string') return failure
  if (typeof failure === 'object' && failure !== null && 'errorMessage' in failure) {
    return typeof failure.errorMessage === 'string' ? failure.errorMessage : ''
  }

  return String(failure)
}

export interface BackgroundRunLog {
  /**
   * Wraps one job. However `work` ends, exactly one row is written: `succeeded` or `skipped` as it reported, `failed`
   * with the redacted failure when it threw. A failure is also logged, because a person should not have to open a settings
   * screen to learn that the background model is broken. Never throws: its caller is a run that has already finished.
   */
  run(
    scope: { readonly kind: BackgroundJobKind; readonly threadId: string },
    work: () => Promise<BackgroundJobResult>,
  ): Promise<void>
  /** The newest runs first, for the settings view. */
  list(limit?: number): Promise<readonly BackgroundJobRun[]>
  /** Deletes rows past the retention window, returns how many. Swept at boot, like `harness_events`. */
  sweep(): Promise<number>
}

const clip = (text: string): string => text.length <= 500 ? text : `${text.slice(0, 500)}…`

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const timeOf = (value: unknown): string => (value instanceof Date ? value.toISOString() : String(value))

const rowOf = (value: unknown): BackgroundJobRun | undefined => {
  if (!isRecord(value)) return undefined
  // `bigserial` arrives as text: `pg` keeps a bigint out of a JavaScript number unless asked, so it is parsed here.
  const id = Number(value['id'])
  const { thread_id: threadId, thread_title: threadTitle, model_id: modelId } = value
  const { started_at: startedAt, finished_at: finishedAt, outcome, detail } = value
  if (!Number.isInteger(id) || typeof outcome !== 'string' || typeof detail !== 'string') return undefined
  if (typeof startedAt !== 'string' && !(startedAt instanceof Date)) return undefined
  if (typeof finishedAt !== 'string' && !(finishedAt instanceof Date)) return undefined

  return {
    id,
    // The only kind there is so far; a second one turns this into a lookup.
    kind: 'title',
    threadId: typeof threadId === 'string' ? threadId : null,
    threadTitle: typeof threadTitle === 'string' ? threadTitle : null,
    modelId: typeof modelId === 'string' ? modelId : null,
    startedAt: timeOf(startedAt),
    finishedAt: timeOf(finishedAt),
    outcome: outcome === 'failed' || outcome === 'skipped' ? outcome : 'succeeded',
    detail,
  }
}

/**
 * The one place a background job is recorded.
 *
 * Jobs are wired here rather than in the job itself so that adding a kind cannot forget the row, and so that a job's own
 * code stays about the work: it returns what it did, this writes it down.
 */
export const createBackgroundRunLog = (options: BackgroundRunLogOptions): BackgroundRunLog => {
  const { store, schema, log } = options
  const table = schema.tables.backgroundJobRuns

  const record = async (entry: {
    readonly kind: BackgroundJobKind
    readonly threadId: string
    readonly modelId: string | null
    readonly startedAt: Date
    readonly finishedAt: Date
    readonly outcome: BackgroundJobOutcome
    readonly detail: string
  }): Promise<void> => {
    try {
      await store.query(
        `INSERT INTO ${table} (kind, thread_id, model_id, started_at, finished_at, outcome, detail)
          VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          entry.kind,
          entry.threadId,
          entry.modelId,
          entry.startedAt,
          entry.finishedAt,
          entry.outcome,
          entry.detail,
        ],
      )
    } catch (failure) {
      // The record of a background job is not worth failing it over: the job's own effect (a title) already happened.
      log.warn(
        { err: failureText(failure), kind: entry.kind, threadId: entry.threadId },
        'could not record a background job run',
      )
    }
  }

  return {
    async run(scope, work) {
      const startedAt = new Date()
      let result: BackgroundJobResult
      try {
        result = await work()
      } catch (failure) {
        const detail = clip(redactSignature(failureText(failure)))
        log.warn({ kind: scope.kind, threadId: scope.threadId, err: detail }, 'a background job failed')
        await record({
          ...scope,
          modelId: null,
          startedAt,
          finishedAt: new Date(),
          outcome: 'failed',
          detail,
        })
        return
      }

      await record({
        ...scope,
        modelId: result.modelId ?? null,
        startedAt,
        finishedAt: new Date(),
        outcome: result.outcome,
        detail: result.outcome === 'skipped' ? clip(redactSignature(result.detail ?? '')) : '',
      })
    },

    async list(limit = BACKGROUND_JOB_RUNS_LIMIT) {
      const capped = Math.min(Math.max(1, Math.trunc(limit)), BACKGROUND_JOB_RUNS_LIMIT)
      // The title joins the conversation's own row, so the view names a conversation rather than an id. A deleted one
      // leaves the run's row with no title, which is a run whose conversation is gone rather than a broken listing.
      const result = await store.query(
        `SELECT runs.id, runs.kind, runs.thread_id, threads.title AS thread_title, runs.model_id,
            runs.started_at, runs.finished_at, runs.outcome, runs.detail
           FROM ${table} AS runs
           LEFT JOIN ${schema.tables.chatThreads} AS threads ON threads.id = runs.thread_id
           ORDER BY runs.started_at DESC, runs.id DESC
           LIMIT $1`,
        [String(capped)],
      )

      return result.rows.flatMap((row) => {
        const run = rowOf(row)
        return run === undefined ? [] : [run]
      })
    },

    async sweep() {
      const swept = await store.query(
        `DELETE FROM ${table} WHERE started_at < now() - ($1 || ' days')::interval`,
        [String(RETENTION_DAYS)],
      )

      return swept.rowCount ?? 0
    },
  }
}
