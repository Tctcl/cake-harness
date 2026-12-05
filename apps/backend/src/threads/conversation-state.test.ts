import { Client } from 'pg'
import { describe, expect, it } from 'vitest'

import type { TestDatabase } from '../test/postgres/database.js'
import { openTestDatabase } from '../test/postgres/database.js'
import { PostgresConversationState, STATE_LIMIT } from './conversation-state.js'

/**
 * Runs against a real server like the other repository suites: `DATABASE_URL` must point at a disposable database, and
 * each case gets a database of its own, copied from the run's migrated template. Without the variable the file reports
 * nothing instead of failing, because the gates must pass on a machine with no Postgres.
 */
const url = process.env['DATABASE_URL']

if (url === undefined) {
  describe.skip('PostgresConversationState (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const withStates = async (
    use: (states: PostgresConversationState, opened: TestDatabase) => Promise<void>,
  ): Promise<void> => {
    // The template is already migrated, so the case needs no DDL of its own.
    const opened = await openTestDatabase()
    try {
      await use(new PostgresConversationState(opened.database.pool, opened.database.schema), opened)
    } finally {
      await opened.dispose()
    }
  }

  /** The rows themselves, because "forgotten" has to mean no row rather than an empty one. */
  const rowsOf = async (opened: TestDatabase, conversationId: number): Promise<number> => {
    const client = new Client({ connectionString: opened.url })
    await client.connect()
    try {
      const result = await client.query<{ count: string }>(
        `SELECT count(*) AS count FROM ${opened.database.schema.tables.conversationState} WHERE conversation_id = $1`,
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
      await withStates(async (states, opened) => {
        await states.write(3, 'Rail: 51 V.')
        await expect(rowsOf(opened, 3)).resolves.toBe(1)

        await states.write(3, '')
        await expect(states.read(3)).resolves.toBeUndefined()
        await expect(rowsOf(opened, 3)).resolves.toBe(0)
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
}
