import { describe, expect, it } from 'vitest'

import type { Logger } from '../logger.js'
import { createSchema } from '../storage/postgres/schema.js'
import { openTestDatabase } from '../test/postgres/database.js'
import { createBackgroundRunLog } from './run-log.js'

/**
 * The one wrapper around background work, on a real `background_job_runs`: what a job reports becomes the row, a failure
 * becomes a redacted one, and a row that cannot be written never costs the job its result.
 *
 * `DATABASE_URL` must point at a disposable database whose user may create databases; without it this file reports
 * nothing.
 */
const url = process.env['DATABASE_URL']

const THREAD_ID = '0b6f6b2e-2a1e-4f2c-9a54-9a1f2f1d3c11'

if (url === undefined) {
  describe.skip('background run log (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const logger = (): Logger & { readonly warnings: unknown[] } => {
    const warnings: unknown[] = []

    return {
      warn: (fields) => {
        warnings.push(fields)
      },
      error: () => undefined,
      warnings,
    }
  }

  describe('background run log', () => {
    it('records what a job reported and a failure it threw, with the failure redacted', async () => {
      const opened = await openTestDatabase()
      const log = logger()
      const runs = createBackgroundRunLog({ store: opened.database.pool, schema: opened.database.schema, log })
      try {
        await runs.run({ kind: 'title', threadId: THREAD_ID }, async () => ({
          outcome: 'succeeded',
          modelId: 'deepseek:model-one',
        }))
        await runs.run({ kind: 'title', threadId: THREAD_ID }, async () => ({
          outcome: 'skipped',
          detail: 'no background model is configured',
        }))
        await runs.run({ kind: 'title', threadId: THREAD_ID }, async () => {
          throw new Error('401 invalid api key sk-live-0123456789abcdef for /home/luke/projects/cake')
        })

        const listed = await runs.list()
        expect(listed.map((run) => run.outcome)).toEqual(['failed', 'skipped', 'succeeded'])
        expect(listed[0]).toMatchObject({
          kind: 'title',
          threadId: THREAD_ID,
          modelId: null,
          // The key and the path are what a stored failure must not carry; the status and the words stay.
          detail: '401 invalid api key <token> for <path>',
        })
        expect(listed[0]?.detail).toContain('401')
        expect(listed[0]?.detail).not.toContain('0123456789abcdef')
        expect(listed[1]).toMatchObject({ outcome: 'skipped', detail: 'no background model is configured' })
        expect(listed[2]).toMatchObject({ outcome: 'succeeded', modelId: 'deepseek:model-one', detail: '' })
        // Times are ISO strings, and a finished run took no negative time.
        expect(Date.parse(listed[2]?.finishedAt ?? '')).toBeGreaterThanOrEqual(Date.parse(listed[2]?.startedAt ?? ''))
        // A failure is logged too: a settings screen is not where a broken background model should be discovered.
        expect(log.warnings).toHaveLength(1)
      } finally {
        await opened.dispose()
      }
    }, 30_000)

    it('lists the newest runs first, honours a limit, and sweeps what is past the window', async () => {
      const opened = await openTestDatabase()
      const { pool, schema } = opened.database
      const runs = createBackgroundRunLog({ store: pool, schema, log: logger() })
      try {
        await pool.query(
          `INSERT INTO ${schema.tables.backgroundJobRuns}
            (kind, thread_id, model_id, started_at, finished_at, outcome, detail)
            VALUES ('title', $1, 'old-model', now() - interval '31 days', now() - interval '31 days', 'succeeded', ''),
              ('title', $1, 'recent-model', now() - interval '1 hour', now() - interval '1 hour', 'failed', 'a'),
              ('title', $1, 'newest-model', now(), now(), 'succeeded', '')`,
          [THREAD_ID],
        )

        const listed = await runs.list()
        expect(listed.map((run) => run.modelId)).toEqual(['newest-model', 'recent-model', 'old-model'])
        expect((await runs.list(1)).map((run) => run.modelId)).toEqual(['newest-model'])
        // The limit is capped rather than trusted: a caller cannot ask for the whole history.
        expect((await runs.list(10_000)).length).toBe(3)

        // The boot sweep is the whole retention policy: what it keeps is the last 30 days.
        await expect(runs.sweep()).resolves.toBe(1)
        expect((await runs.list()).map((run) => run.modelId)).toEqual(['newest-model', 'recent-model'])
      } finally {
        await opened.dispose()
      }
    }, 30_000)

    it('answers with no run when the row cannot be written, and never fails the job', async () => {
      const opened = await openTestDatabase()
      const log = logger()
      // A prefix no migration created: every statement is a real failure against a table that is not there.
      const runs = createBackgroundRunLog({ store: opened.database.pool, schema: createSchema('absent_'), log })
      try {
        await expect(runs.run({ kind: 'title', threadId: THREAD_ID }, async () => ({ outcome: 'succeeded' })))
          .resolves.toBeUndefined()
        expect(log.warnings).toHaveLength(1)
      } finally {
        await opened.dispose()
      }
    }, 30_000)
  })
}
