import { describe, expect, it } from 'vitest'

import { openTestDatabase, withTestDatabase } from './database.js'
import { LOCAL_USER_ID } from '../../threads/local-user.js'

/**
 * The harness itself, against a real server: a case's database is a migrated copy of the run's template, holds nothing and
 * is nobody else's. What a dispose drops is left to the run's teardown, which the backend's runs check for leftovers.
 * Without `DATABASE_URL` this reports nothing.
 */
const url = process.env['DATABASE_URL']

/** The database a connection string names, so a case can be asked which one it was given. */
const nameOf = (connectionString: string): string => new URL(connectionString).pathname.replace('/', '')

if (url === undefined) {
  describe.skip('the Postgres test harness (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  describe('the Postgres test harness', () => {
    it('hands a case a migrated database with nothing in it', async () => {
      await withTestDatabase(async ({ database, url: caseUrl }) => {
        expect(nameOf(caseUrl)).toMatch(/^cake_t_\d+_\d+_[0-9a-f]{8}$/)
        // Every migration ran once, into the template, so the newest table is here without this case waiting for it.
        const present = await database.pool.query<{ present: boolean }>(
          'SELECT to_regclass($1) IS NOT NULL AS present',
          [database.schema.tables.projectBudgets],
        )
        expect(present.rows[0]?.present).toBe(true)
        // The only rows in it are the ones a migration seeds: the install's single owner, and nothing a case wrote.
        const users = await database.pool.query<{ id: string }>(`SELECT id FROM ${database.schema.tables.users}`)
        expect(users.rows).toEqual([{ id: LOCAL_USER_ID }])
        const threads = await database.pool.query<{ count: string }>(
          `SELECT count(*) AS count FROM ${database.schema.tables.chatThreads}`,
        )
        expect(Number(threads.rows[0]?.count)).toBe(0)
      })
    })

    it('gives two cases two databases, and closes each pool when the case lets it go', async () => {
      const first = await openTestDatabase()
      const second = await openTestDatabase()
      try {
        expect(first.url).not.toBe(second.url)
        await first.database.pool.query(
          `INSERT INTO ${first.database.schema.tables.users} (id, display_name) VALUES ($1, 'First')`,
          ['00000000-0000-4000-8000-0000000000ff'],
        )
        const other = await second.database.pool.query<{ ids: string[] }>(
          `SELECT array_agg(id::text) AS ids FROM ${second.database.schema.tables.users}`,
        )
        expect(other.rows[0]?.ids).toEqual([LOCAL_USER_ID])
      } finally {
        await first.dispose()
        await second.dispose()
      }

      // The drop is queued behind the worker rather than waited for — it forces a server checkpoint, which can take
      // minutes beside other suites — so what a dispose promises at once is that the pool is closed.
      await expect(first.database.pool.query('SELECT 1')).rejects.toThrow()
      await expect(second.database.pool.query('SELECT 1')).rejects.toThrow()
    })
  })
}
