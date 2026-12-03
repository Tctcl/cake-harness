import { randomUUID } from 'node:crypto'

import { Client } from 'pg'
import { afterAll, describe, expect, it } from 'vitest'

import { createSchema, openCakeDatabase } from '../storage/postgres/index.js'
import { PostgresStopReasons } from './stop-reason-repository.js'

/**
 * Runs against a real server like the other repository suites: `DATABASE_URL` must point at a disposable database, and
 * each case gets its own table prefix. Without the variable the file reports nothing instead of failing, because the
 * gates must pass on a machine with no Postgres.
 */
const url = process.env['DATABASE_URL']

if (url === undefined) {
  describe.skip('PostgresStopReasons (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const run = Math.random().toString(36).slice(2, 8)
  let caseIndex = 0
  const created: string[] = []

  const withReasons = async (use: (reasons: PostgresStopReasons) => Promise<void>): Promise<void> => {
    const prefix = `t${run}_${caseIndex++}_`
    // Opening the database applies the migrations, so the case needs no DDL of its own.
    const database = await openCakeDatabase(url, { prefix })
    created.push(...Object.values(createSchema(prefix).tables))
    try {
      await use(new PostgresStopReasons(database.pool, database.schema))
    } finally {
      await database.close()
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
