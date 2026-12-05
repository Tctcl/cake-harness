import type { Logger } from '../logger.js'
import type { Value } from '../storage/postgres/db.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'
import type { HarnessEvent } from './events.js'

/**
 * What the writer needs from a pool: one statement, its bound values, and how many rows it touched. Narrow on purpose —
 * the writer owns no transaction, and a test can watch one flush without a database in the way.
 */
export interface EventStore {
  query(text: string, values: readonly Value[]): Promise<{ readonly rowCount: number | null; readonly rows: readonly unknown[] }>
}

/** Rows that share one `INSERT`: the batch size, and how long a row waits in the buffer at the latest. */
const BATCH_SIZE = 200
const FLUSH_MS = 2000

/** How long raw events are kept. The rollups of the doc outlive them; these rows do not. */
const RETENTION_DAYS = 90

/** Column order of one row of `harness_events`, which is also the count of bound values per row. */
const COLUMNS = [
  'at',
  'project_id',
  'conversation_id',
  'agent_id',
  'kind',
  'turn',
  'step',
  'model',
  'tool',
  'outcome',
  'duration_ms',
  'bytes_in',
  'bytes_out',
  'payload',
] as const

const PLACEHOLDERS = COLUMNS.length

export interface HarnessTelemetryOptions {
  readonly store: EventStore
  readonly schema: PostgresSchema
  /** Where a dropped batch is reported: once for the life of the process, not once per failed flush. */
  readonly log: Logger
  /** Rows per `INSERT`. */
  readonly batchSize?: number
  /** The longest a row waits for company. */
  readonly flushMs?: number
}

/**
 * The event stream, as one object the process holds.
 *
 * Rows are buffered in memory and written in batches: a turn must never wait for a table nobody reads during it, and one
 * `INSERT` of two hundred rows costs a fraction of two hundred inserts. A write that fails is dropped rather than
 * retried — telemetry is best effort, and a queue that grows on a broken database is a memory leak with extra steps.
 */
export interface HarnessTelemetry {
  /** Queue one event. Never throws, never awaits: the caller is a turn. */
  emit(event: HarnessEvent): void
  /**
   * Called for every queued row, before it is written. The turn accounting listens so `turn.finished` can say how many
   * checks ran without a second query over the table it just wrote to.
   */
  onEmit(listener: (event: HarnessEvent) => void): void
  /** Writes everything buffered so far, or reports what could not be written. */
  flush(): Promise<void>
  /** Stops the timer and writes what is left, for a process that is going away. */
  close(): Promise<void>
  /** Rows a failed flush threw away since the process started. */
  readonly dropped: number
  /** Deletes raw rows past the retention window, returns how many. */
  sweep(): Promise<number>
  /**
   * The highest `turn` a conversation's `turn.started` rows carry, 0 for none: the ordinal survives a restart, so a
   * conversation's turns keep counting where the last process left them.
   */
  lastTurn(conversationId: number): Promise<number>
}

/**
 * The buffered writer behind `harness_events`.
 *
 * One `INSERT` per batch, and one failure reported once: a provider outage or a dropped connection must not turn into a
 * log line per two seconds, and must never reach the turn that emitted the row.
 */
export const createHarnessTelemetry = (options: HarnessTelemetryOptions): HarnessTelemetry => {
  const { store, schema, log } = options
  const batchSize = options.batchSize ?? BATCH_SIZE
  const flushMs = options.flushMs ?? FLUSH_MS
  const table = schema.tables.harnessEvents

  let buffer: HarnessEvent[] = []
  let dropped = 0
  let draining: Promise<void> | undefined
  let failureReported = false
  const listeners: ((event: HarnessEvent) => void)[] = []

  const insert = async (events: readonly HarnessEvent[]): Promise<void> => {
    const values: Value[] = events.flatMap((event) => [
      // `at` is the event's own time: a row that waited in the buffer still says when it happened.
      new Date(event.at),
      event.projectId,
      event.conversationId,
      event.agentId,
      event.kind,
      event.turn,
      event.step,
      event.model,
      event.tool,
      event.outcome,
      event.durationMs,
      event.bytesIn,
      event.bytesOut,
      JSON.stringify(event.payload),
    ])
    const rows = events.map((_, index) => {
      const bound = Array.from(
        { length: PLACEHOLDERS },
        (_unused, column) => `$${String(index * PLACEHOLDERS + column + 1)}`,
      )

      // `payload` is the one column bound as JSON text, so Postgres reads it as `jsonb` rather than inferring a string.
      return `(${bound.slice(0, -1).join(', ')}, ${bound.at(-1) ?? 'null'}::jsonb)`
    })

    await store.query(
      `INSERT INTO ${table} (${COLUMNS.join(', ')}) VALUES ${rows.join(', ')}`,
      values,
    )
  }

  const flush = async (): Promise<void> => {
    while (buffer.length > 0) {
      const batch = buffer
      buffer = []
      try {
        await insert(batch)
      } catch (error) {
        dropped += batch.length
        if (!failureReported) {
          failureReported = true
          log.warn(
            { err: error instanceof Error ? error.message : String(error), dropped },
            'dropped harness events after a failed flush; telemetry is best effort and never fails a turn',
          )
        }
      }
    }
  }

  const drain = (): Promise<void> => {
    draining ??= flush().finally(() => {
      draining = undefined
    })

    return draining
  }

  // `unref()` keeps the timer from holding the process open: a CLI that builds the backend and never listens must exit.
  const timer = setInterval(() => void drain(), flushMs)
  timer.unref()

  return {
    emit(event) {
      buffer.push(event)
      for (const listener of listeners) {
        try {
          listener(event)
        } catch {
          // A listener is bookkeeping, not the event: one that throws must not lose the row it was told about.
        }
      }
      if (buffer.length >= batchSize) void drain()
    },

    onEmit(listener) {
      listeners.push(listener)
    },

    async flush() {
      // Rows emitted while a batch was being written are their own batch: keep draining until nothing is queued.
      while (buffer.length > 0 || draining !== undefined) await drain()
    },

    async close() {
      clearInterval(timer)
      await drain()
    },

    get dropped() {
      return dropped
    },

    async sweep() {
      const swept = await store.query(
        `DELETE FROM ${table} WHERE at < now() - ($1 || ' days')::interval`,
        [String(RETENTION_DAYS)],
      )

      return swept.rowCount ?? 0
    },

    async lastTurn(conversationId) {
      const result = await store.query(
        `SELECT coalesce(max(turn), 0)::int AS turn FROM ${table} WHERE conversation_id = $1 AND kind = 'turn.started'`,
        [conversationId],
      )
      const row = result.rows[0]
      const turn = typeof row === 'object' && row !== null && 'turn' in row ? row.turn : 0

      return typeof turn === 'number' ? turn : 0
    },
  }
}
