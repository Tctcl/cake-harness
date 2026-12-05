import type { Context } from '@earendil-works/chord/context'
import type { ToolExecutionApi, ToolExecutionResult } from '@earendil-works/pi-durable'
import { describe, expect, it } from 'vitest'

import type {
  ConversationTodosRepository,
  TodoCommandCheck,
  TodoCompletion,
  TodoItem,
  TodoItemDraft,
  TodoRepoCheck,
} from '../threads/conversation-todos.js'
import { executeTodoComplete, executeTodoUpdate } from './todos.js'
import type { CheckEnvironment } from './todo-checks.js'

const CONTEXT = undefined as unknown as Context
const NOW = 1_700_000_000_000

const erc: TodoCommandCheck = {
  kind: 'command',
  name: 'erc',
  command: 'kicad-cli pcb drc',
  expect: { kind: 'exit', code: 0 },
  timeoutSeconds: 60,
}

/** A stored check as `todo_update` takes it: the same fields, without the discriminator the row keeps. */
const submitted = (check: TodoCommandCheck): { readonly name: string; readonly command: string; readonly expect: TodoCommandCheck['expect']; readonly timeoutSeconds: number } => ({
  name: check.name,
  command: check.command,
  expect: check.expect,
  timeoutSeconds: check.timeoutSeconds,
})

const item = (overrides: Partial<TodoItem> & Pick<TodoItem, 'id' | 'title' | 'status'>): TodoItem => ({
  position: overrides.id,
  detail: '',
  checks: [],
  results: {},
  verifiedEntry: null,
  verifiedAt: null,
  delegationId: null,
  startedAt: null,
  finishedAt: null,
  outcome: '',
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
        delegationId: draft.delegationId ?? null,
        startedAt: null,
        finishedAt: null,
        outcome: '',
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
            ...(completion.outcome === undefined ? {} : { outcome: completion.outcome }),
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

/** The container a reference is resolved in: the checks file it carries, and the exit code its commands answer with. */
const repoEnvironment = (
  file: { readonly text: string } | { readonly error: { readonly code: string; readonly message: string } },
  exitCode = 0,
  commands: string[] = [],
): CheckEnvironment => ({
  cwd: '/home/dev/workspace',
  async exec(command: string) {
    commands.push(command)

    return { ok: true, value: { exitCode } }
  },
  async readTextFile() {
    return 'text' in file
      ? { ok: true, value: file.text }
      : { ok: false, error: { code: file.error.code, message: file.error.message } }
  },
}) as unknown as CheckEnvironment

const checksFile = (checks: unknown): { readonly text: string } => ({ text: JSON.stringify({ checks }) })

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

/** The delegations of one conversation, as `todo_update` reads them: only the state an item follows. */
const delegationsOf = (...entries: readonly { id: string; status: 'running' | 'done' | 'failed' }[]) => ({
  find: async (id: string) => {
    const found = entries.find((entry) => entry.id === id)

    return found === undefined ? undefined : { status: found.status, parentConversationId: 1 }
  },
})

describe('todo_update', () => {
  it('rejects done, naming todo_complete, so the model cannot claim the gate', async () => {    const { todos } = repository()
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

  it('takes several items in progress once a sub agent owns them', async () => {
    const { todos, state } = repository()
    const result = await executeTodoUpdate({
      items: [
        { title: 'Route the gate drivers', status: 'in_progress', delegationId: 'd-1' },
        { title: 'Fix ERC wiring', status: 'pending', delegationId: 'd-2' },
      ],
    }, api(), {
      todos,
      delegations: delegationsOf(
        { id: 'd-1', status: 'running' },
        { id: 'd-2', status: 'running' },
      ),
    })

    expect(result.isError).toBeUndefined()
    // Both follow their child, so both are in progress, and the second one's own status did not win.
    expect(state.items.map((item) => [item.title, item.status, item.delegationId])).toEqual([
      ['Route the gate drivers', 'in_progress', 'd-1'],
      ['Fix ERC wiring', 'in_progress', 'd-2'],
    ])
  })

  it('blocks an item whose sub agent failed, and leaves a done one alone', async () => {
    const { todos, state } = repository([item({ id: 1, title: 'BOM', status: 'done' })])
    const result = await executeTodoUpdate({
      items: [
        { id: 1, title: 'BOM', status: 'done', delegationId: 'd-1' },
        { title: 'Fix ERC wiring', status: 'in_progress', delegationId: 'd-2' },
      ],
    }, api(), { todos, delegations: delegationsOf({ id: 'd-1', status: 'failed' }, { id: 'd-2', status: 'failed' }) })

    expect(result.isError).toBeUndefined()
    expect(state.items.map((item) => [item.title, item.status])).toEqual([
      ['BOM', 'done'],
      ['Fix ERC wiring', 'blocked'],
    ])
  })

  it('refuses a delegation this conversation does not have, before writing anything', async () => {
    const { todos, state } = repository()
    const result = await executeTodoUpdate({
      items: [{ title: 'Fix ERC wiring', status: 'pending', delegationId: 'd-elsewhere' }],
    }, api(), { todos, delegations: delegationsOf({ id: 'd-1', status: 'running' }) })

    expect(result.isError).toBe(true)
    expect(text(result)).toContain('not a delegation of this conversation')
    expect(state.items).toEqual([])
  })

  it('keeps the assignee an item already has when the call does not name one', async () => {
    const { todos, state } = repository([
      item({ id: 1, title: 'Fix ERC wiring', status: 'in_progress', delegationId: 'd-1' }),
    ])
    await executeTodoUpdate({
      items: [{ id: 1, title: 'Fix ERC wiring', status: 'in_progress' }],
    }, api(), { todos, delegations: delegationsOf({ id: 'd-1', status: 'running' }) })

    expect(state.items[0]?.delegationId).toBe('d-1')
  })

  it('hands an item back to the agent when the assignee is cleared', async () => {
    const { todos, state } = repository([
      item({ id: 1, title: 'Fix ERC wiring', status: 'in_progress', delegationId: 'd-1' }),
    ])
    await executeTodoUpdate({
      items: [{ id: 1, title: 'Fix ERC wiring', status: 'pending', delegationId: null }],
    }, api(), { todos, delegations: delegationsOf({ id: 'd-1', status: 'running' }) })

    expect(state.items[0]).toMatchObject({ delegationId: null, status: 'pending' })
  })

  it('stores the list and answers with what it stored, not what was asked for', async () => {
    const { todos, state } = repository()
    const result = await executeTodoUpdate({
      items: [
        { title: 'BOM', status: 'pending' },
        { title: 'Fix ERC wiring', status: 'in_progress', checks: [submitted(erc)] },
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
        { id: 1, title: 'BOM', status: 'done', checks: [submitted(erc)] },
        { title: 'Fix ERC wiring', status: 'in_progress' },
      ],
    }, api(), { todos })

    expect(result.isError).toBeUndefined()
    expect(state.items.map((entry) => entry.id)).toEqual([1, 2])
  })

  it('rejects a done item whose checks changed, because its evidence no longer covers it', async () => {
    const { todos } = repository([item({ id: 1, title: 'BOM', status: 'done', checks: [erc] })])
    const result = await executeTodoUpdate({
      items: [{ id: 1, title: 'BOM', status: 'done', checks: [{ ...submitted(erc), command: 'other' }] }],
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

  it('records the outcome note with the completion', async () => {
    const { todos, completions } = repository([item({ id: 1, title: 'BOM', status: 'in_progress' })])
    const result = await executeTodoComplete(
      { id: 1, outcome: 'Everyone agreed on the alternates.' },
      api(),
      { todos },
      CONTEXT,
    )

    expect(result.isError).toBeUndefined()
    expect(completions[0]?.completion).toMatchObject({ status: 'done', outcome: 'Everyone agreed on the alternates.' })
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
    expect(text(result)).toContain('needs a project container')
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
    const checks: TodoCommandCheck[] = [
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
    const checks: TodoCommandCheck[] = [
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

describe('repository checks', () => {
  const typecheck = checksFile({
    typecheck: { command: 'pnpm typecheck', expect: { kind: 'exit', code: 0 }, timeoutSeconds: 300 },
  })

  it('takes a check by name, and stores the reference rather than a copy of the command', async () => {
    const { todos, state } = repository()
    const result = await executeTodoUpdate(
      { items: [{ title: 'Type the API', status: 'pending', checks: [{ use: 'typecheck' }] }] },
      api(),
      { todos },
    )

    expect(result.isError).toBeUndefined()
    expect(state.items[0]?.checks).toEqual([{ kind: 'repo', name: 'typecheck' }])
    expect(text(result)).toContain('Type the API')
  })

  it('refuses a check it cannot read, naming the item, instead of storing something it will not run', async () => {
    const { todos, state } = repository()
    const result = await executeTodoUpdate(
      {
        items: [{
          title: 'Type the API',
          status: 'pending',
          // The model was shown the schema, but a tool argument arrives as data: what it says is parsed, not trusted.
          checks: JSON.parse('[{"use": "typecheck", "command": "pnpm typecheck"}]'),
        }],
      },
      api(),
      { todos },
    )

    expect(result.isError).toBe(true)
    expect(text(result)).toContain('invalid check 0')
    expect(state.items).toEqual([])
  })

  it('refuses an empty name, which is not a reference to anything', async () => {
    const { todos, state } = repository()
    const result = await executeTodoUpdate(
      { items: [{ title: 'Type the API', status: 'pending', checks: [{ use: '' }] }] },
      api(),
      { todos },
    )

    expect(result.isError).toBe(true)
    expect(text(result)).toContain('invalid check 0')
    expect(state.items).toEqual([])
  })

  it('completes an item through the repository’s definition, resolved at completion time', async () => {
    const reference: TodoRepoCheck = { kind: 'repo', name: 'typecheck' }
    const { todos, completions } = repository([
      item({ id: 1, title: 'Type the API', status: 'in_progress', checks: [reference] }),
    ])
    const commands: string[] = []
    const result = await executeTodoComplete(
      { id: 1 },
      api({ env: repoEnvironment(typecheck, 0, commands) }),
      { todos },
      CONTEXT,
    )

    expect(result.isError).toBeUndefined()
    expect(commands).toEqual(['pnpm typecheck'])
    expect(completions[0]?.completion).toMatchObject({ status: 'done' })
    expect(text(result)).toContain('"Type the API" is done: typecheck passed')
  })

  it('fails the item when the file it references is not there, and says which file', async () => {
    const reference: TodoRepoCheck = { kind: 'repo', name: 'typecheck' }
    const { todos, completions } = repository([
      item({ id: 1, title: 'Type the API', status: 'in_progress', checks: [reference] }),
    ])
    const result = await executeTodoComplete(
      { id: 1 },
      api({ env: repoEnvironment({ error: { code: 'not_found', message: 'no such file' } }) }),
      { todos },
      CONTEXT,
    )

    expect(result.isError).toBe(true)
    expect(completions[0]?.completion.status).toBe('in_progress')
    expect(text(result)).toContain('is not done')
    expect(text(result)).toContain('there is no .cake/checks.json in this work tree')
  })

  it('fails the item when the name is not one the repository declares', async () => {
    const reference: TodoRepoCheck = { kind: 'repo', name: 'tests' }
    const { todos } = repository([
      item({ id: 1, title: 'Type the API', status: 'in_progress', checks: [reference] }),
    ])
    const result = await executeTodoComplete(
      { id: 1 },
      api({ env: repoEnvironment(typecheck) }),
      { todos },
      CONTEXT,
    )

    expect(result.isError).toBe(true)
    expect(text(result)).toContain('declares no check named "tests"')
    expect(text(result)).toContain('typecheck')
  })

  it('carries a completed item’s reference forward, so the evidence survives an unrelated edit', async () => {
    const reference: TodoRepoCheck = { kind: 'repo', name: 'typecheck' }
    const { todos } = repository([item({ id: 1, title: 'Type the API', status: 'done', checks: [reference] })])
    const result = await executeTodoUpdate({
      items: [
        { id: 1, title: 'Type the API', status: 'done', checks: [{ use: 'typecheck' }] },
        { title: 'Lint the API', status: 'in_progress' },
      ],
    }, api(), { todos })

    expect(result.isError).toBeUndefined()
  })
})
