import { randomUUID } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import { openTestDatabase } from '../test/postgres/database.js'
import { PostgresStopReasons } from './stop-reason-repository.js'

/**
 * Runs against a real server like the other repository suites: `DATABASE_URL` must point at a disposable database, and
 * each case gets a database of its own, copied from the run's migrated template. Without the variable the file reports
 * nothing instead of failing, because the gates must pass on a machine with no Postgres.
 */
const url = process.env['DATABASE_URL']

if (url === undefined) {
  describe.skip('PostgresStopReasons (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {

  const withReasons = async (use: (reasons: PostgresStopReasons) => Promise<void>): Promise<void> => {
    // The template is already migrated, so the case needs no DDL of its own.
    const opened = await openTestDatabase()
    try {
      await use(new PostgresStopReasons(opened.database.pool, opened.database.schema))
    } finally {
      await opened.dispose()
    }
  }

  describe('PostgresStopReasons', () => {
    it('keeps one reason per thread, replaced by the next one', async () => {
      await withReasons(async (reasons) => {
        const thread = randomUUID()
        const other = randomUUID()

        await expect(reasons.read(thread)).resolves.toBeUndefined()

        await reasons.record(thread, { kind: 'restarted', resumed: true, detail: null })
        await reasons.record(other, { kind: 'restarted', resumed: false, detail: 'the thread was archived' })
        expect([await reasons.read(thread), await reasons.read(other)]).toEqual([
          { kind: 'restarted', resumed: true, detail: null },
          { kind: 'restarted', resumed: false, detail: 'the thread was archived' },
        ])

        await reasons.record(thread, { kind: 'session-failed', resumed: false, detail: 'the pool was closed' })
        await expect(reasons.read(thread)).resolves.toEqual({
          kind: 'session-failed',
          resumed: false,
          detail: 'the pool was closed',
        })
      })
    })

    it('forgets the reason once a run starts, leaving no row behind', async () => {
      await withReasons(async (reasons) => {
        const thread = randomUUID()
        await reasons.record(thread, { kind: 'restarted', resumed: true, detail: null })

        await reasons.clear(thread)
        await expect(reasons.read(thread)).resolves.toBeUndefined()
        // Clearing a thread that has no reason is not an error: a run starts in conversations that never stopped.
        await expect(reasons.clear(thread)).resolves.toBeUndefined()
      })
    })
  })
}
