import type { Pool } from 'pg'

import type { PostgresSchema } from '../storage/postgres/schema.js'
import type { StopRecord } from './stop-reason.js'

/**
 * The reasons Cake records itself, one row per thread. Durable already keeps a run's own end in `pi.live.runFailure`;
 * what it cannot keep is Cake's part of "why did it stop": whether a restart picked the run up again, and the error that
 * killed the session the pane was following. That is what this table holds, and the next reason replaces it: it
 * describes one stop, not a history.
 */
export interface StopReasonRepository {
  read(threadId: string): Promise<StopRecord | undefined>
  record(threadId: string, record: StopRecord): Promise<void>
  /** Forget the reason, for the moment a run starts and it stops describing anything on screen. */
  clear(threadId: string): Promise<void>
}

interface StopReasonRow {
  readonly kind: StopRecord['kind']
  readonly resumed: boolean
  readonly detail: string | null
}

export class PostgresStopReasons implements StopReasonRepository {
  readonly #pool: Pool
  readonly #schema: PostgresSchema

  constructor(pool: Pool, schema: PostgresSchema) {
    this.#pool = pool
    this.#schema = schema
  }

  async read(threadId: string): Promise<StopRecord | undefined> {
    const result = await this.#pool.query<StopReasonRow>(
      `SELECT kind, resumed, detail FROM ${this.#schema.tables.threadStopReasons} WHERE thread_id = $1`,
      [threadId],
    )
    const row = result.rows[0]
    if (row === undefined) return undefined

    return { kind: row.kind, resumed: row.resumed, detail: row.detail }
  }

  async record(threadId: string, record: StopRecord): Promise<void> {
    await this.#pool.query(
      `INSERT INTO ${this.#schema.tables.threadStopReasons} (thread_id, kind, resumed, detail)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (thread_id) DO UPDATE
          SET kind = EXCLUDED.kind, resumed = EXCLUDED.resumed, detail = EXCLUDED.detail, recorded_at = now()`,
      [threadId, record.kind, record.resumed, record.detail],
    )
  }

  async clear(threadId: string): Promise<void> {
    await this.#pool.query(`DELETE FROM ${this.#schema.tables.threadStopReasons} WHERE thread_id = $1`, [threadId])
  }
}
