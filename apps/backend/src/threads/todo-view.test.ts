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
  ...overrides,
})

const items: readonly TodoItem[] = [
  item({
    id: 1,
    title: 'Fix ERC wiring',
    status: 'in_progress',
    checks: [{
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
