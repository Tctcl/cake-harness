import type { Context } from '@earendil-works/chord/context'
import type { ToolExecutionApi, ToolExecutionResult } from '@earendil-works/pi-durable'
import { describe, expect, it } from 'vitest'

import type {
  ConversationTodosRepository,
  TodoCheck,
  TodoCompletion,
  TodoItem,
  TodoItemDraft,
} from '../threads/conversation-todos.js'
import { executeTodoComplete, executeTodoUpdate } from './todos.js'
import type { CheckEnvironment } from './todo-checks.js'

const CONTEXT = undefined as unknown as Context
const NOW = 1_700_000_000_000

const erc: TodoCheck = {
  name: 'erc',
  command: 'kicad-cli pcb drc',
  expect: { kind: 'exit', code: 0 },
  timeoutSeconds: 60,
}

const item = (overrides: Partial<TodoItem> & Pick<TodoItem, 'id' | 'title' | 'status'>): TodoItem => ({
  position: overrides.id,
  detail: '',
  checks: [],
  results: {},
  verifiedEntry: null,
  verifiedAt: null,
  ...overrides,
})

/** The repository as the tools see it: a list in memory, and what was recorded, so a case can assert either. */
const repository = (initial: readonly TodoItem[] = []) => {
  const state = { items: [...initial] }
  const completions: { itemId: number; completion: TodoCompletion }[] = []
  const todos: Pick<ConversationTodosRepository, 'read' | 'replace' | 'record'> = {
    read: async () => state.items,
    replace: async (_conversationId, drafts) => {
      state.items = drafts.map((draft: TodoItemDraft, index) => ({
        id: draft.id ?? index + 1,
        position: index,
        title: draft.title,
        detail: draft.detail ?? '',
        status: draft.status,
        checks: draft.checks ?? [],
        results: {},
        verifiedEntry: null,
        verifiedAt: null,
      }))

      return state.items
    },
    record: async (_conversationId, itemId, completion) => {
      completions.push({ itemId, completion })
      state.items = state.items.map((current) => current.id === itemId
        ? {
            ...current,
            status: completion.status,
            results: completion.results,
            verifiedEntry: completion.verifiedEntry,
            verifiedAt: completion.verifiedAt,
          }
        : current)

      return state.items.find((current) => current.id === itemId)
    },
  }

  return { todos, state, completions }
}

const environment = (outcomes: readonly ({ exitCode: number; output?: string } | Error)[]): CheckEnvironment => {
  let index = 0

  return {
    cwd: '/home/dev/workspace',
    async exec(_command: string | readonly string[], options: { onOutput?: (text: string) => void } | undefined) {
      const outcome = outcomes[Math.min(index, outcomes.length - 1)]
      index += 1
      if (outcome === undefined) throw new Error('no outcome was queued')
      if (outcome instanceof Error) throw outcome
      options?.onOutput?.(outcome.output ?? '')

      return { ok: true, value: { exitCode: outcome.exitCode } }
    },
  } as unknown as CheckEnvironment
}

/** The handle a check entry is written through; the count is what proves one was or was not written. */
const conversation = () => {
  const written: string[] = []
  const handle = {
    id: 1,
    async submit(draft: { content?: unknown }) {
      written.push(JSON.stringify(draft))

      return {
        id: 1,
        async status() {
          return { type: 'input', status: 'placed', entry: 77 }
        },
      }
    },
  }

  return { written, handle }
}

const api = (overrides: {
  env?: CheckEnvironment | undefined
  conversation?: ReturnType<typeof conversation>['handle']
} = {}) => ({
  conversationId: 1,
  now: () => NOW,
  ...('env' in overrides ? { env: overrides.env } : {}),
  async conversation() {
    return overrides.conversation
  },
}) as unknown as Pick<ToolExecutionApi, 'conversationId' | 'conversation' | 'now' | 'env'>

const text = (result: ToolExecutionResult): string =>
  (result.output ?? []).flatMap((block) => block.type === 'text' ? [block.text] : []).join('\n')

describe('todo_update', () => {
  it('rejects done, naming todo_complete, so the model cannot claim the gate', async () => {
    const { todos } = repository()
    const result = await executeTodoUpdate(
      { items: [{ title: 'Fix ERC wiring', status: 'done' }] },
      api(),
      { todos },
    )

    expect(result.isError).toBe(true)
    expect(text(result)).toContain('todo_update cannot set "done"')
    expect(text(result)).toContain('todo_complete')
  })

  it('rejects a second item in progress, and says where parallel work belongs', async () => {
    const { todos } = repository()
    const result = await executeTodoUpdate({
      items: [
        { title: 'Route the gate drivers', status: 'in_progress' },
        { title: 'Fix ERC wiring', status: 'in_progress' },
      ],
    }, api(), { todos })

    expect(result.isError).toBe(true)
    expect(text(result)).toContain('At most one item can be in progress')
    expect(text(result)).toContain('sub agents')
  })

  it('stores the list and answers with what it stored, not what was asked for', async () => {
    const { todos, state } = repository()
    const result = await executeTodoUpdate({
      items: [
        { title: 'BOM', status: 'pending' },
        { title: 'Fix ERC wiring', status: 'in_progress', checks: [erc] },
      ],
    }, api(), { todos })

    expect(result.isError).toBeUndefined()
    expect(state.items.map((entry) => entry.title)).toEqual(['BOM', 'Fix ERC wiring'])
    expect(text(result)).toContain('Saved 2 items: 1 in progress, 1 pending, 0 blocked, 0 done.')
    expect(text(result)).toContain('> [in progress] Fix ERC wiring')
  })

  it('keeps an item that is already done with the same checks, so completed work is not deleted', async () => {
    const { todos, state } = repository([item({ id: 1, title: 'BOM', status: 'done', checks: [erc] })])
    const result = await executeTodoUpdate({
      items: [
        { id: 1, title: 'BOM', status: 'done', checks: [erc] },
        { title: 'Fix ERC wiring', status: 'in_progress' },
      ],
    }, api(), { todos })

    expect(result.isError).toBeUndefined()
    expect(state.items.map((entry) => entry.id)).toEqual([1, 2])
  })

  it('rejects a done item whose checks changed, because its evidence no longer covers it', async () => {
    const { todos } = repository([item({ id: 1, title: 'BOM', status: 'done', checks: [erc] })])
    const result = await executeTodoUpdate({
      items: [{ id: 1, title: 'BOM', status: 'done', checks: [{ ...erc, command: 'other' }] }],
    }, api(), { todos })

    expect(result.isError).toBe(true)
    expect(text(result)).toContain('todo_complete')
  })
})

describe('todo_complete', () => {
  it('rejects an id the conversation does not have, before anything runs', async () => {
    const { todos, completions } = repository([item({ id: 1, title: 'BOM', status: 'pending' })])
    const result = await executeTodoComplete({ id: 9 }, api(), { todos }, CONTEXT)

    expect(result.isError).toBe(true)
    expect(text(result)).toContain('There is no todo item 9')
    expect(text(result)).toContain('1 (BOM)')
    expect(completions).toEqual([])
  })

  it('completes an item with no checks without writing a check entry, and says so', async () => {
    const { todos, completions } = repository([item({ id: 1, title: 'BOM', status: 'in_progress' })])
    const entries = conversation()
    const result = await executeTodoComplete({ id: 1 }, api({ conversation: entries.handle }), { todos }, CONTEXT)

    expect(result.isError).toBeUndefined()
    expect(completions[0]?.completion).toMatchObject({ status: 'done', verifiedEntry: null, verifiedAt: NOW })
    expect(entries.written).toEqual([])
    expect(text(result)).toContain('the harness verified nothing and wrote no check entry')
  })

  it('refuses to run checks without a container, leaving the item unchanged', async () => {
    const { todos, completions } = repository([item({ id: 1, title: 'Fix ERC wiring', status: 'in_progress', checks: [erc] })])
    const result = await executeTodoComplete({ id: 1 }, api({ env: undefined }), { todos }, CONTEXT)

    expect(result.isError).toBe(true)
    expect(text(result)).toContain('needs a workspace container')
    expect(completions).toEqual([])
  })

  it('marks the item done only when every check passes', async () => {
    const { todos, completions } = repository([
      item({ id: 1, title: 'Fix ERC wiring', status: 'in_progress', checks: [erc] }),
    ])
    const entries = conversation()
    const result = await executeTodoComplete(
      { id: 1 },
      api({ env: environment([{ exitCode: 0, output: 'clean' }]), conversation: entries.handle }),
      { todos },
      CONTEXT,
    )

    expect(result.isError).toBeUndefined()
    expect(completions[0]?.completion).toMatchObject({ status: 'done', verifiedAt: NOW, verifiedEntry: 77 })
    expect(entries.written).toHaveLength(1)
    expect(entries.written[0]).toContain('cake.todo-check')
    expect(text(result)).toContain('"Fix ERC wiring" is done')
  })

  it('is not done when one check of several fails, even though the others passed', async () => {
    const checks: TodoCheck[] = [
      { ...erc, name: 'build', command: 'pnpm build' },
      { ...erc, name: 'erc', command: 'kicad-cli pcb drc' },
    ]
    const { todos, completions } = repository([
      item({ id: 1, title: 'Fix ERC wiring', status: 'in_progress', checks }),
    ])
    const result = await executeTodoComplete(
      { id: 1 },
      api({ env: environment([{ exitCode: 0 }, { exitCode: 3, output: '3 unconnected pads' }]) }),
      { todos },
      CONTEXT,
    )

    expect(result.isError).toBe(true)
    expect(completions[0]?.completion.status).toBe('in_progress')
    expect(text(result)).toContain('1 of 2 checks failed')
  })

  it('keeps a failing item in progress and reports the failure as an error', async () => {
    const { todos, completions } = repository([
      item({ id: 1, title: 'Fix ERC wiring', status: 'in_progress', checks: [erc] }),
    ])
    const result = await executeTodoComplete(
      { id: 1 },
      api({ env: environment([{ exitCode: 3, output: '3 unconnected pads' }]) }),
      { todos },
      CONTEXT,
    )

    expect(result.isError).toBe(true)
    expect(completions[0]?.completion).toMatchObject({ status: 'in_progress', verifiedAt: null, verifiedEntry: null })
    expect(text(result)).toContain('is not done')
    expect(text(result)).toContain('erc (exit 3)')
    expect(text(result)).toContain('3 unconnected pads')
  })

  it('turns a timeout and an exit 127 into recorded failures', async () => {
    const checks: TodoCheck[] = [
      { ...erc, name: 'test', command: 'pnpm test', timeoutSeconds: 5 },
      { ...erc, name: 'cli', command: 'kicad-cli --version' },
    ]
    const timeout = await executeTodoComplete(
      { id: 1 },
      api({
        env: {
          cwd: '/home/dev/workspace',
          async exec(command: string) {
            return command === 'pnpm test'
              ? { ok: false, error: { code: 'timeout', message: 'timed out' } }
              : { ok: true, value: { exitCode: 127 } }
          },
        } as unknown as CheckEnvironment,
      }),
      { todos: repository([item({ id: 1, title: 'Fix ERC wiring', status: 'in_progress', checks })]).todos },
      CONTEXT,
    )

    expect(timeout.isError).toBe(true)
    expect(text(timeout)).toContain('the command timed out after 5s')
    expect(text(timeout)).toContain('cli (exit 127)')
  })

  it('writes no second entry when the outcome is the same as the last recorded run', async () => {
    const result = { passed: true, exitCode: 0, output: 'clean', at: 1, durationMs: 1 }
    const { todos, completions } = repository([
      item({ id: 1, title: 'Fix ERC wiring', status: 'in_progress', checks: [erc], results: { erc: result } }),
    ])
    const entries = conversation()
    const completed = await executeTodoComplete(
      { id: 1 },
      api({ env: environment([{ exitCode: 0, output: 'clean' }]), conversation: entries.handle }),
      { todos },
      CONTEXT,
    )

    expect(completed.isError).toBeUndefined()
    expect(entries.written).toEqual([])
    expect(completions[0]?.completion.verifiedEntry).toBeNull()
    expect(text(completed)).toContain('same as the last recorded run')
  })
})
