import { Client } from 'pg'
import { afterAll, describe, expect, it } from 'vitest'

import { createSchema, openCakeDatabase } from '../storage/postgres/index.js'
import { PostgresConversationState, STATE_LIMIT } from './conversation-state.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'

/**
 * Runs against a real server like the other repository suites: `DATABASE_URL` must point at a disposable database, and
 * each case gets its own table prefix. Without the variable the file reports nothing instead of failing, because the
 * gates must pass on a machine with no Postgres.
 */
const url = process.env['DATABASE_URL']

if (url === undefined) {
  describe.skip('PostgresConversationState (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const run = Math.random().toString(36).slice(2, 8)
  let caseIndex = 0
  const created: string[] = []

  const withStates = async (
    use: (states: PostgresConversationState, schema: PostgresSchema) => Promise<void>,
  ): Promise<void> => {
    const prefix = `t${run}_${caseIndex++}_`
    // Opening the database applies the migrations, so the case needs no DDL of its own.
    const database = await openCakeDatabase(url, { prefix })
    created.push(...Object.values(createSchema(prefix).tables))
    try {
      await use(new PostgresConversationState(database.pool, database.schema), database.schema)
    } finally {
      await database.close()
    }
  }

  /** The rows themselves, because "forgotten" has to mean no row rather than an empty one. */
  const rowsOf = async (schema: PostgresSchema, conversationId: number): Promise<number> => {
    const client = new Client({ connectionString: url })
    await client.connect()
    try {
      const result = await client.query<{ count: string }>(
        `SELECT count(*) AS count FROM ${schema.tables.conversationState} WHERE conversation_id = $1`,
        [conversationId],
      )

      return Number(result.rows[0]?.count ?? 0)
    } finally {
      await client.end()
    }
  }

  describe('PostgresConversationState', () => {
    it('keeps one row per conversation and replaces it whole', async () => {
      await withStates(async (states) => {
        await expect(states.read(1)).resolves.toBeUndefined()

        await states.write(1, 'Rail: 51 V.')
        await states.write(2, 'Rail: 24 V.')
        expect([await states.read(1), await states.read(2)]).toEqual(['Rail: 51 V.', 'Rail: 24 V.'])

        await states.write(1, 'Dead end: Freerouting.')
        await expect(states.read(1)).resolves.toBe('Dead end: Freerouting.')
        await expect(states.read(2)).resolves.toBe('Rail: 24 V.')
      })
    })

    it('forgets the block with an empty write, leaving no row behind', async () => {
      await withStates(async (states, schema) => {
        await states.write(3, 'Rail: 51 V.')
        await expect(rowsOf(schema, 3)).resolves.toBe(1)

        await states.write(3, '')
        await expect(states.read(3)).resolves.toBeUndefined()
        await expect(rowsOf(schema, 3)).resolves.toBe(0)
        // Forgetting what was never pinned is not an error.
        await expect(states.write(4, '')).resolves.toBeUndefined()
      })
    })

    it('caps what it stores, since a schema maxLength is not enforced on the arguments', async () => {
      await withStates(async (states) => {
        const long = 'x'.repeat(STATE_LIMIT + 500)
        await states.write(5, long)

        await expect(states.read(5)).resolves.toBe('x'.repeat(STATE_LIMIT))
      })
    })
  })

  afterAll(async () => {
    if (created.length === 0) return
    const client = new Client({ connectionString: url })
    await client.connect()
    try {
      for (const table of created) {
        const drop = `DROP TABLE IF EXISTS ${table} CASCADE`
        await client.query(drop)
      }
    } finally {
      await client.end()
    }
  })
}
