import type { Context } from '@earendil-works/chord/context'
import { describe, expect, it } from 'vitest'

import { silentLogger } from '../logger.js'
import { withTestDatabase } from '../test/postgres/database.js'
import type { TodoCommandCheck } from '../threads/conversation-todos.js'
import { runTodoChecks } from '../capabilities/todo-checks.js'
import type { CheckEnvironment } from '../capabilities/todo-checks.js'
import { createHarnessTelemetry } from './emitter.js'

/**
 * `check.run`, written by the runner that actually runs an item's checks. The command is a stub — what is under test is
 * the row, not the container — but the runner, the emitter and the table are the real ones.
 *
 * `DATABASE_URL` must point at a disposable database whose user may create databases; without it this file reports
 * nothing.
 */
const url = process.env['DATABASE_URL']

const CONTEXT = undefined as unknown as Context

/** One command's outcome, in the order the checks ask for it. */
const environment = (outcomes: readonly { readonly exitCode: number; readonly output?: string }[]): CheckEnvironment => {
  let index = 0

  return {
    cwd: '/home/dev/workspace',
    async exec(_command: string | readonly string[], options: { onOutput?: (text: string) => void } | undefined) {
      const outcome = outcomes[Math.min(index, outcomes.length - 1)]
      index += 1
      if (outcome === undefined) throw new Error('no outcome was queued for this command')
      options?.onOutput?.(outcome.output ?? '')

      return { ok: true, value: { exitCode: outcome.exitCode } }
    },
  } as unknown as CheckEnvironment
}

const check = (name: string, command: string): TodoCommandCheck => ({
  kind: 'command',
  name,
  command,
  expect: { kind: 'exit', code: 0 },
  timeoutSeconds: 60,
})

interface Row {
  readonly kind: string
  readonly conversation_id: string | null
  readonly outcome: string | null
  readonly duration_ms: number | null
  readonly payload: Record<string, unknown>
}

if (url === undefined) {
  describe.skip('check.run (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  describe('check.run', () => {
    it('records one row per check that ran, with the item, the exit code and where the check came from', async () => {
      await withTestDatabase(async (opened) => {
        const telemetry = createHarnessTelemetry({
          store: opened.database.pool,
          schema: opened.database.schema,
          log: silentLogger,
          flushMs: 3_600_000,
        })
        try {
          const env = environment([{ exitCode: 0, output: 'built' }, { exitCode: 1, output: '3 violations' }])
          const { ran } = await runTodoChecks(
            [check('build', 'pnpm build'), check('drc', 'kicad-cli pcb drc')],
            env,
            CONTEXT,
            {
              now: () => Date.now(),
              deadline: Date.now() + 60_000,
              telemetry: {
                telemetry,
                conversationId: 21,
                todoId: 4,
                trigger: 'todo_complete',
                sources: new Map([['build', 'command'], ['drc', 'repo']] as const),
              },
            },
          )
          expect(ran).toBe(true)
          await telemetry.flush()

          const rows = (await opened.database.pool.query<Row>(
            `SELECT kind, conversation_id, outcome, duration_ms, payload
               FROM ${opened.database.schema.tables.harnessEvents} ORDER BY id`,
          )).rows
          expect(rows.map((row) => [row.kind, row.outcome])).toEqual([
            ['check.run', 'passed'],
            ['check.run', 'failed'],
          ])
          expect(rows[0]).toMatchObject({ conversation_id: '21' })
          expect(rows[0]?.duration_ms).toBeGreaterThanOrEqual(0)
          expect(rows[0]?.payload).toMatchObject({
            source: 'command',
            name: 'build',
            exitCode: 0,
            phase: 'after',
            todoId: 4,
            trigger: 'todo_complete',
          })
          // A check named from `.cake/checks.json` says so: the two are different questions about the harness.
          expect(rows[1]?.payload).toMatchObject({ source: 'repo', name: 'drc', exitCode: 1 })
          // The output itself stays out of the table.
          expect(JSON.stringify(rows)).not.toContain('3 violations')
        } finally {
          await telemetry.close()
        }
      })
    }, 30_000)
  })
}
