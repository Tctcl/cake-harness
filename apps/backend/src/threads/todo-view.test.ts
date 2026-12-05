import { describe, expect, it } from 'vitest'

import type { TodoItem } from './conversation-todos.js'
import { todoViewOf } from './todo-view.js'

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

const items: readonly TodoItem[] = [
  item({
    id: 1,
    title: 'Fix ERC wiring',
    status: 'in_progress',
    checks: [{
      kind: 'command',
      name: 'erc',
      command: 'kicad-cli pcb drc',
      expect: { kind: 'exit', code: 0 },
      timeoutSeconds: 60,
    }],
    results: {
      erc: { passed: false, exitCode: 3, output: '3 unconnected pads', at: 1_000, durationMs: 200 },
    },
  }),
  item({ id: 2, title: 'BOM', status: 'done', verifiedAt: 2_000 }),
]

describe('todoViewOf', () => {
  it('carries status and evidence but no output or command in the stream frame', () => {
    const view = todoViewOf(items, { outputs: false, commands: false })

    expect(view).toMatchObject({ done: 1, total: 2, failingChecks: 1 })
    expect(view.items[0]?.checks[0]).toEqual({
      kind: 'command',
      name: 'erc',
      command: null,
      expect: { kind: 'exit', code: 0 },
      timeoutSeconds: 60,
    })
    expect(view.items[0]?.results['erc']).toEqual({
      passed: false,
      exitCode: 3,
      at: 1_000,
      durationMs: 200,
      output: null,
    })
  })

  it('carries the output and the command when a route asks for them', () => {
    const view = todoViewOf(items, { outputs: true, commands: true })

    expect(view.items[0]?.checks[0]?.command).toBe('kicad-cli pcb drc')
    expect(view.items[0]?.results['erc']?.output).toBe('3 unconnected pads')
  })
})

describe('a repository check', () => {
  it('carries its name and no command of its own: the file declares what to run', () => {
    const view = todoViewOf([
      item({
        id: 1,
        title: 'Type the API',
        status: 'in_progress',
        checks: [{ kind: 'repo', name: 'typecheck' }],
        results: { typecheck: { passed: true, exitCode: 0, output: 'clean', at: 1_000, durationMs: 2_000 } },
      }),
    ], { outputs: true, commands: true })

    expect(view.items[0]?.checks[0]).toEqual({
      kind: 'repo',
      name: 'typecheck',
      command: null,
      expect: null,
      timeoutSeconds: null,
    })
    expect(view.items[0]?.results['typecheck']?.passed).toBe(true)
  })
})
