import { Client } from 'pg'
import { afterAll, describe, expect, it } from 'vitest'

import { createSchema, openCakeDatabase } from '../storage/postgres/index.js'
import { PostgresConversationTodos } from './conversation-todos.js'
import type { TodoCommandCheck, TodoItemDraft, TodoRepoCheck } from './conversation-todos.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'

/**
 * Runs against a real server like the other repository suites: `DATABASE_URL` must point at a disposable database, and
 * each case gets its own table prefix. Without the variable the file reports nothing instead of failing, because the
 * gates must pass on a machine with no Postgres.
 */
const url = process.env['DATABASE_URL']

if (url === undefined) {
  describe.skip('PostgresConversationTodos (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const run = Math.random().toString(36).slice(2, 8)
  let caseIndex = 0
  const created: string[] = []

  const withTodos = async (
    use: (todos: PostgresConversationTodos, schema: PostgresSchema) => Promise<void>,
  ): Promise<void> => {
    const prefix = `todo${run}_${caseIndex++}_`
    const database = await openCakeDatabase(url, { prefix })
    created.push(...Object.values(createSchema(prefix).tables))
    try {
      await use(new PostgresConversationTodos(database.pool, database.schema), database.schema)
    } finally {
      await database.close()
    }
  }

  const erc: TodoCommandCheck = {
    kind: 'command',
    name: 'erc',
    command: 'kicad-cli pcb drc',
    expect: { kind: 'exit', code: 0 },
    timeoutSeconds: 60,
  }
  const checks: readonly TodoCommandCheck[] = [erc]

  const draft = (overrides: Partial<TodoItemDraft> & Pick<TodoItemDraft, 'title' | 'status'>): TodoItemDraft => ({
    checks: [],
    ...overrides,
  })

  describe('PostgresConversationTodos', () => {
    it('writes the whole ordered list, keeping ids and their results across an edit', async () => {
      await withTodos(async (todos) => {
        const first = await todos.replace(1, [
          draft({ title: 'BOM', status: 'done' }),
          draft({ title: 'Fix ERC wiring', status: 'in_progress', checks }),
        ])
        expect(first.map((item) => [item.id, item.title, item.position])).toEqual([
          [1, 'BOM', 0],
          [2, 'Fix ERC wiring', 1],
        ])

        const result = { passed: true, exitCode: 0, output: 'clean', at: 1_000, durationMs: 20 }
        await todos.record(1, 2, {
          status: 'done',
          results: { erc: result },
          verifiedEntry: 42,
          verifiedAt: 2_000,
        })

        // The model rewrites the list in a new order, keeping both ids: results and evidence follow the item, not the row.
        const reordered = await todos.replace(1, [
          draft({ id: 2, title: 'Fix ERC wiring', status: 'done', checks }),
          draft({ id: 1, title: 'BOM', status: 'pending' }),
        ])
        expect(reordered.map((item) => [item.id, item.position, item.status])).toEqual([
          [2, 0, 'done'],
          [1, 1, 'pending'],
        ])
        expect(reordered[0]?.results).toEqual({ erc: result })
        expect(reordered[0]?.verifiedEntry).toBe(42)
        expect(reordered[0]?.verifiedAt).toBe(2_000)
      })
    })

    it('drops an omitted item and hands its id to nothing', async () => {
      await withTodos(async (todos) => {
        await todos.replace(2, [
          draft({ title: 'A', status: 'pending' }),
          draft({ title: 'B', status: 'pending' }),
        ])
        const kept = await todos.replace(2, [draft({ id: 2, title: 'B', status: 'in_progress' })])

        expect(kept.map((item) => item.id)).toEqual([2])
        // A later add takes the next free ordinal, never the deleted one: a stale link must not start naming a new item.
        const added = await todos.replace(2, [
          draft({ id: 2, title: 'B', status: 'in_progress' }),
          draft({ title: 'C', status: 'pending' }),
        ])
        expect(added.map((item) => [item.id, item.title])).toEqual([[2, 'B'], [3, 'C']])
      })
    })

    it('clears the evidence when the checks change, because it no longer covers the item', async () => {
      await withTodos(async (todos) => {
        await todos.replace(3, [draft({ title: 'Gate drivers', status: 'in_progress', checks })])
        await todos.record(3, 1, {
          status: 'done',
          results: { erc: { passed: true, exitCode: 0, output: 'clean', at: 1_000, durationMs: 20 } },
          verifiedEntry: 7,
          verifiedAt: 1_000,
        })

        const changed = await todos.replace(3, [draft({
          id: 1,
          title: 'Gate drivers',
          status: 'in_progress',
          checks: [{ ...erc, command: 'kicad-cli pcb drc --all' }],
        })])

        expect(changed[0]?.results).toEqual({})
        expect(changed[0]?.verifiedEntry).toBeNull()
        expect(changed[0]?.verifiedAt).toBeNull()
      })
    })

    it('keeps the evidence of a reference that did not change, across a jsonb round trip', async () => {
      await withTodos(async (todos) => {
        const reference: TodoRepoCheck = { kind: 'repo', name: 'typecheck' }
        await todos.replace(5, [draft({ title: 'Type the API', status: 'in_progress', checks: [reference] })])
        const result = { passed: true, exitCode: 0, output: 'clean', at: 1_000, durationMs: 20 }
        await todos.record(5, 1, {
          status: 'done',
          results: { typecheck: result },
          verifiedAt: 2_000,
          verifiedEntry: 9,
        })

        const kept = await todos.replace(5, [
          draft({ id: 1, title: 'Type the API', status: 'done', checks: [reference] }),
        ])

        expect(kept[0]?.checks).toEqual([reference])
        expect(kept[0]?.results).toEqual({ typecheck: result })
        expect(kept[0]?.verifiedEntry).toBe(9)
      })
    })

    it('refuses an id this conversation does not have', async () => {
      await withTodos(async (todos) => {
        await expect(todos.replace(4, [draft({ id: 9, title: 'Ghost', status: 'pending' })]))
          .rejects.toThrow('there is no todo item with id 9')
      })
    })

    it('keeps each conversation’s list to itself', async () => {
      await withTodos(async (todos) => {
        await todos.replace(5, [draft({ title: 'Mine', status: 'pending' })])
        await todos.replace(6, [draft({ title: 'Yours', status: 'pending' })])
        await todos.replace(5, [])

        expect(await todos.read(5)).toEqual([])
        expect((await todos.read(6)).map((item) => item.title)).toEqual(['Yours'])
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
