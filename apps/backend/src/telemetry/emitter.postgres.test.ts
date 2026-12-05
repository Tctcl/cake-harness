import { describe, expect, it } from 'vitest'

import { silentLogger } from '../logger.js'
import type { CakeDatabase } from '../storage/postgres/index.js'
import { createSchema, MIGRATIONS, migrate } from '../storage/postgres/schema.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'
import { withTestDatabase } from '../test/postgres/database.js'
import { createHarnessTelemetry } from './emitter.js'
import type { EventStore } from './emitter.js'
import { harnessEvent } from './events.js'

/**
 * `harness_events` on a real server: the migration that creates it, and the buffered writer that fills it. A row is only
 * ever written by the writer, so the table and the batch are tested together — a buffered row nobody writes is the one
 * failure that would look like "no events" forever.
 *
 * `DATABASE_URL` must point at a disposable database whose user may create databases; without it this file reports
 * nothing.
 */
const url = process.env['DATABASE_URL']

/** A store that counts what it is asked to run, over the real pool: the flush's cost is part of its contract. */
const counting = (database: CakeDatabase): { readonly store: EventStore; readonly statements: string[] } => {
  const statements: string[] = []

  return {
    statements,
    store: {
      async query(text, values) {
        statements.push(text)

        return await database.pool.query(text, [...values])
      },
    },
  }
}

const rowsIn = async (database: CakeDatabase, schema: PostgresSchema = database.schema): Promise<
  readonly { kind: string; conversation_id: string | null; turn: number | null; at: Date; payload: unknown }[]
> => {
  const result = await database.pool.query<{
    kind: string
    conversation_id: string | null
    turn: number | null
    at: Date
    payload: unknown
  }>(`SELECT kind, conversation_id, turn, at, payload FROM ${schema.tables.harnessEvents} ORDER BY id`)

  return result.rows
}

const countIn = async (database: CakeDatabase): Promise<number> => (await rowsIn(database)).length

/** Waits for a write the writer started on its own — a full batch is flushed without anybody asking. */
const settle = async (database: CakeDatabase, expected: number): Promise<void> => {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    if (await countIn(database) >= expected) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

if (url === undefined) {
  describe.skip('harness events (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  describe('harness events', () => {
    it('were created by the migration with the doc’s columns and both of its indexes', async () => {
      await withTestDatabase(async (opened) => {
        const { database } = opened
        const { tables, indexes } = database.schema
        const nameOf = (name: string): string => name.replaceAll('"', '')

        const table = await database.pool.query<{ table_name: string | null }>(
          'SELECT to_regclass($1) AS table_name',
          [tables.harnessEvents],
        )
        expect(table.rows[0]?.table_name).toBe(nameOf(tables.harnessEvents))

        const columns = await database.pool.query<{ column_name: string }>(
          `SELECT column_name FROM information_schema.columns
            WHERE table_name = $1 ORDER BY ordinal_position`,
          [nameOf(tables.harnessEvents)],
        )
        expect(columns.rows.map((row) => row.column_name)).toEqual([
          'id',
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
        ])

        const found = await database.pool.query<{ indexname: string }>(
          'SELECT indexname FROM pg_indexes WHERE tablename = $1 ORDER BY indexname',
          [nameOf(tables.harnessEvents)],
        )
        // The bigserial primary key brings an index of its own; the two the doc names are the other two.
        expect(found.rows.map((row) => row.indexname)).toEqual([
          nameOf(indexes.harnessEventsAt),
          nameOf(indexes.harnessEventsConversation),
          `${nameOf(tables.harnessEvents)}_pkey`,
        ].sort())
        const definition = await database.pool.query<{ indexdef: string }>(
          'SELECT indexdef FROM pg_indexes WHERE tablename = $1 AND indexname = $2',
          [nameOf(tables.harnessEvents), nameOf(indexes.harnessEventsConversation)],
        )
        expect(definition.rows[0]?.indexdef).toContain('(conversation_id, turn)')

        // Every migration ran once into the template, so the ledger names the newest one and a second run adds nothing.
        const ledger = database.schema.tables.migrations
        const before = await database.pool.query<{ version: number; applied_at: Date }>(
          `SELECT version, applied_at FROM ${ledger} ORDER BY version`,
        )
        expect(before.rows.map((row) => row.version)).toContain(MIGRATIONS.at(-1)?.version)
        await migrate(database.pool, database.schema)
        const after = await database.pool.query<{ version: number; applied_at: Date }>(
          `SELECT version, applied_at FROM ${ledger} ORDER BY version`,
        )
        expect(after.rows).toEqual(before.rows)
      })
    })

    it('holds a row in the buffer until it is flushed, then writes it', async () => {
      await withTestDatabase(async (opened) => {
        const { database } = opened
        const { store, statements } = counting(database)
        // A flush an hour away: what the case sees is its own explicit flush, never the timer.
        const telemetry = createHarnessTelemetry({
          store,
          schema: database.schema,
          log: silentLogger,
          flushMs: 3_600_000,
        })
        try {
          telemetry.emit(harnessEvent({
            kind: 'turn.started',
            conversationId: 12,
            agentId: '00000000-0000-4000-8000-000000000001',
            turn: 3,
            model: 'a-model',
            payload: { isSteer: false, userChars: 11 },
          }))
          expect(await countIn(database)).toBe(0)

          await telemetry.flush()

          expect(await rowsIn(database)).toMatchObject([{
            kind: 'turn.started',
            conversation_id: '12',
            turn: 3,
            payload: { isSteer: false, userChars: 11 },
          }])
          expect(statements).toHaveLength(1)
          expect(telemetry.dropped).toBe(0)
        } finally {
          await telemetry.close()
        }
      })
    })

    it('writes a full batch as one INSERT without being asked', async () => {
      await withTestDatabase(async (opened) => {
        const { database } = opened
        const { store, statements } = counting(database)
        const telemetry = createHarnessTelemetry({
          store,
          schema: database.schema,
          log: silentLogger,
          batchSize: 200,
          flushMs: 3_600_000,
        })
        try {
          for (let index = 0; index < 200; index += 1) {
            telemetry.emit(harnessEvent({ kind: 'tool.call', conversationId: 4, turn: 1, tool: 'read' }))
          }
          await settle(database, 200)

          expect(await countIn(database)).toBe(200)
          // One statement for the whole batch, not one per row.
          expect(statements).toHaveLength(1)
          expect(statements[0]?.split('VALUES')).toHaveLength(2)
        } finally {
          await telemetry.close()
        }
      })
    })

    it('drops a batch, counts it and stays quiet when the table cannot be written', async () => {
      await withTestDatabase(async (opened) => {
        const { database } = opened
        // A prefix no migration created: the INSERT is a real statement against a table that is not there.
        const missing = createSchema('absent_')
        const telemetry = createHarnessTelemetry({
          store: database.pool,
          schema: missing,
          log: silentLogger,
          flushMs: 3_600_000,
        })
        try {
          telemetry.emit(harnessEvent({ kind: 'turn.started', conversationId: 1 }))
          telemetry.emit(harnessEvent({ kind: 'turn.finished', conversationId: 1 }))
          // A turn that emits is never told about a broken table: the flush swallows and counts it.
          await expect(telemetry.flush()).resolves.toBeUndefined()
          expect(telemetry.dropped).toBe(2)
          // And closing is not a second failure.
          await expect(telemetry.close()).resolves.toBeUndefined()
          expect(await countIn(database)).toBe(0)
        } finally {
          await telemetry.close()
        }
      })
    })

    it('deletes raw rows past ninety days and keeps the rest', async () => {
      await withTestDatabase(async (opened) => {
        const { database } = opened
        const telemetry = createHarnessTelemetry({
          store: database.pool,
          schema: database.schema,
          log: silentLogger,
          flushMs: 3_600_000,
        })
        try {
          const table = database.schema.tables.harnessEvents
          await database.pool.query(
            `INSERT INTO ${table} (at, kind) VALUES (now() - interval '91 days', 'turn.started'), (now(), 'turn.started')`,
          )

          expect(await telemetry.sweep()).toBe(1)
          expect(await rowsIn(database)).toHaveLength(1)
        } finally {
          await telemetry.close()
        }
      })
    })
  })
}
