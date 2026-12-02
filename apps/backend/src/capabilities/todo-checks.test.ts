import type { Context } from '@earendil-works/chord/context'
import { describe, expect, it } from 'vitest'

import type { TodoCheck } from '../threads/conversation-todos.js'
import { expectationHolds, runTodoChecks } from './todo-checks.js'
import type { CheckEnvironment } from './todo-checks.js'

/** The tools run one command at a time and never read the context themselves; a stub stands in for the real one. */
const CONTEXT = undefined as unknown as Context

type Outcome =
  | { readonly exitCode: number; readonly output?: string }
  | { readonly error: { readonly code: string; readonly message: string } }
  | { readonly throw: string }

const environment = (
  outcomes: readonly Outcome[],
  commands: string[] = [],
): CheckEnvironment => {
  let index = 0

  return {
    cwd: '/home/dev/workspace',
    async exec(command: string | readonly string[], options: { onOutput?: (text: string) => void } | undefined) {
      commands.push(typeof command === 'string' ? command : command.join(' '))
      const outcome = outcomes[Math.min(index, outcomes.length - 1)]
      index += 1
      if (outcome === undefined) throw new Error('no outcome was queued for this command')
      if ('throw' in outcome) throw new Error(outcome.throw)
      if ('error' in outcome) return { ok: false, error: outcome.error }
      options?.onOutput?.(outcome.output ?? '')

      return { ok: true, value: { exitCode: outcome.exitCode } }
    },
  } as unknown as CheckEnvironment
}

const check = (overrides: Partial<TodoCheck> & Pick<TodoCheck, 'name' | 'command'>): TodoCheck => ({
  expect: { kind: 'exit', code: 0 },
  timeoutSeconds: 60,
  ...overrides,
})

const NOW = 1_700_000_000_000
const budget = { now: () => NOW, deadline: NOW + 60_000 }

describe('expectationHolds', () => {
  it('reads the exit code and the clipped output, so one check can want either', () => {
    expect(expectationHolds({ kind: 'exit', code: 0 }, 0, 'anything')).toBe(true)
    expect(expectationHolds({ kind: 'exit', code: 0 }, 3, 'anything')).toBe(false)
    expect(expectationHolds({ kind: 'contains', text: '0 violations' }, 0, 'DRC: 0 violations')).toBe(true)
    expect(expectationHolds({ kind: 'contains', text: '0 violations' }, 0, 'DRC: 2 violations')).toBe(false)
    expect(expectationHolds({ kind: 'regex', pattern: '0\\s+unconnected', flags: 'i' }, 0, '0   UNCONNECTED')).toBe(true)
    // An invalid pattern can never pass; it must not throw out of the gate.
    expect(expectationHolds({ kind: 'regex', pattern: '(', flags: '' }, 0, '(')).toBe(false)
  })
})

describe('runTodoChecks', () => {
  it('runs the checks sequentially in list order', async () => {
    const commands: string[] = []
    const env = environment([{ exitCode: 0 }, { exitCode: 0, output: '0 violations' }], commands)

    const { results, ran } = await runTodoChecks([
      check({ name: 'build', command: 'pnpm build' }),
      check({ name: 'drc', command: 'kicad-cli pcb drc', expect: { kind: 'contains', text: '0 violations' } }),
    ], env, CONTEXT, budget)

    expect(commands).toEqual(['pnpm build', 'kicad-cli pcb drc'])
    expect(ran).toBe(true)
    expect(results['build']?.passed).toBe(true)
    expect(results['build']?.exitCode).toBe(0)
    expect(results['drc']?.passed).toBe(true)
  })

  it('records a failure when the output misses what the check expects', async () => {
    const env = environment([{ exitCode: 0, output: 'DRC: 2 violations' }])

    const { results } = await runTodoChecks([
      check({ name: 'drc', command: 'kicad-cli pcb drc', expect: { kind: 'contains', text: '0 violations' } }),
    ], env, CONTEXT, budget)

    expect(results['drc']).toMatchObject({ passed: false, exitCode: 0, output: 'DRC: 2 violations' })
  })

  it('records a timeout as a failed check with no exit code', async () => {
    const env = environment([{ error: { code: 'timeout', message: 'the command timed out after 12s' } }])

    const { results, ran } = await runTodoChecks([
      check({ name: 'test', command: 'pnpm test', timeoutSeconds: 12 }),
    ], env, CONTEXT, budget)

    expect(ran).toBe(true)
    expect(results['test']).toMatchObject({ passed: false, exitCode: null })
    expect(results['test']?.output).toBe('the command timed out after 12s')
  })

  it('records exit 127 as the answer it is: an exit check fails, a contains check may still pass', async () => {
    const env = environment([
      { exitCode: 127, output: 'sh: kicad-cli: not found' },
      { exitCode: 127, output: 'sh: kicad-cli: not found' },
    ])

    const { results } = await runTodoChecks([
      check({ name: 'exist', command: 'kicad-cli --version' }),
      check({ name: 'message', command: 'kicad-cli --version', expect: { kind: 'contains', text: 'not found' } }),
    ], env, CONTEXT, budget)

    expect(results['exist']).toMatchObject({ passed: false, exitCode: 127 })
    expect(results['message']?.passed).toBe(true)
  })

  it('records a rejected exec as a failed check rather than losing the run', async () => {
    const env = environment([{ throw: 'workspace container stopped responding' }])

    const { results } = await runTodoChecks([
      check({ name: 'build', command: 'pnpm build' }),
    ], env, CONTEXT, budget)

    expect(results['build']).toMatchObject({ passed: false, exitCode: null })
    expect(results['build']?.output).toContain('workspace container stopped responding')
  })

  it('marks the remaining checks unrun once the call’s budget is spent', async () => {
    const env = environment([{ exitCode: 0 }])

    const { results, ran } = await runTodoChecks([
      check({ name: 'first', command: 'true' }),
      check({ name: 'second', command: 'true' }),
    ], env, CONTEXT, { now: () => NOW, deadline: NOW - 1 })

    expect(ran).toBe(false)
    expect(results['first']?.output).toContain('not run')
    expect(results['second']?.passed).toBe(false)
  })
})
