import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { Context } from '@earendil-works/chord/context'
import { ExecutionError } from '@earendil-works/pi-durable/env'
import type { Result, ShellExecOptions, ShellExecResult } from '@earendil-works/pi-durable/env'
import { describe, expect, it } from 'vitest'

import { SNAPSHOT_TIMEOUT_SECONDS } from './snapshot-commands.js'
import {
  createSnapshotReports,
  listSnapshots,
  readSnapshotReport,
  restoreSnapshot,
  takeSnapshot,
} from './snapshot-store.js'
import type { SnapshotEnvironment } from './snapshot-store.js'
import { idFromNumber } from '../storage/postgres/ids.js'

const CONTEXT: Context = BACKGROUND_CONTEXT

/** What a command printed and what it was given, so a test can say the timeout and the note were real. */
interface Call {
  readonly argv: readonly string[]
  readonly options: ShellExecOptions | undefined
}

/** An environment whose commands answer with what the test says, and which records what it was asked to run. */
const fakeEnv = (
  answer: (call: Call) => Result<ShellExecResult, ExecutionError>,
  print = '',
): SnapshotEnvironment & { readonly calls: Call[] } => {
  const calls: Call[] = []

  return {
    calls,
    async exec(command, options, context) {
      const call = { argv: typeof command === 'string' ? [command] : [...command], options }
      calls.push(call)
      for (const line of print.split('\n')) {
        if (line !== '') options?.onOutput?.(`${line}\n`, context, { stream: 'stdout' })
      }

      return answer(call)
    },
  }
}

const committed = (turn: number): SnapshotEnvironment =>
  fakeEnv(() => ({ ok: true, value: { exitCode: 0 } }), `cake-snapshot: committed ${String(turn)} abc1234`)

describe('takeSnapshot', () => {
  it('counts a commit as the turn it stored', async () => {
    await expect(takeSnapshot(committed(3), { conversationId: 12, at: 1_000 }, CONTEXT)).resolves.toEqual({
      status: 'committed',
      turn: 3,
    })
  })

  it('is bounded, and a timeout is a note rather than a failure of the turn', async () => {
    const env = fakeEnv(() => ({ ok: false, error: new ExecutionError('timeout', 'timeout:60') }))

    await expect(takeSnapshot(env, { conversationId: 12, at: 1_000 }, CONTEXT)).resolves.toEqual({
      status: 'failed',
      reason: `the snapshot did not finish within ${String(SNAPSHOT_TIMEOUT_SECONDS)} s`,
    })
    // The turn is never asked to wait longer than the budget, in the unit `exec` takes.
    expect(env.calls[0]?.options?.timeout).toBe(SNAPSHOT_TIMEOUT_SECONDS)
    // The next reminder reads the same reason back from the store.
    expect(env.calls.at(-1)?.argv.join(' ')).toContain('cake/failure')
  })

  it('records the reason a command reported instead of throwing it', async () => {
    const env = fakeEnv(() => ({ ok: true, value: { exitCode: 0 } }), 'cake-snapshot: failed git add failed')

    await expect(takeSnapshot(env, { conversationId: 12, at: 1_000 }, CONTEXT)).resolves.toEqual({
      status: 'failed',
      reason: 'git add failed',
    })
  })

  it('never throws, whatever the environment does', async () => {
    const env: SnapshotEnvironment = {
      exec: async () => {
        throw new Error('the container is gone')
      },
    }

    await expect(takeSnapshot(env, { conversationId: 12, at: 1_000 }, CONTEXT)).resolves.toEqual({
      status: 'failed',
      reason: 'the container is gone',
    })
  })
})

describe('readSnapshotReport', () => {
  it('reads a report the script printed', async () => {
    const env = fakeEnv(() => ({ ok: true, value: { exitCode: 0 } }), 'cake-head: abc123\ncake-large:\ncake-failure:\ncake-end\n')

    await expect(readSnapshotReport(env, null, CONTEXT)).resolves.toEqual({
      head: 'abc123',
      diff: { changed: 0, added: 0, deleted: 0 },
      largeFiles: [],
      failure: null,
    })
  })

  it('answers nothing for a conversation with no container, and nothing when the read fails', async () => {
    const reports = createSnapshotReports({ open: async () => undefined })
    await expect(reports.of(idFromNumber(1), null, CONTEXT)).resolves.toBeUndefined()

    const broken = fakeEnv(() => ({ ok: false, error: new ExecutionError('unknown', 'gone') }))
    await expect(readSnapshotReport(broken, null, CONTEXT)).resolves.toBeUndefined()
  })
})

describe('listSnapshots', () => {
  it('answers an empty list rather than an error when the store cannot be read', async () => {
    const env = fakeEnv(() => ({ ok: false, error: new ExecutionError('timeout', 'timeout:10') }))

    await expect(listSnapshots(env, 12, CONTEXT)).resolves.toEqual([])
  })
})

describe('restoreSnapshot', () => {
  it('refuses a path outside the work tree before running anything', async () => {
    const env = fakeEnv(() => ({ ok: true, value: { exitCode: 0 } }))

    await expect(restoreSnapshot(env, { conversationId: 12, turn: 1, paths: ['../.ssh/id_ed25519'] }, CONTEXT))
      .rejects.toThrow(/may not leave/u)
    expect(env.calls).toHaveLength(0)
  })

  it('reports the turn it could not find', async () => {
    const env = fakeEnv(() => ({ ok: true, value: { exitCode: 0 } }), 'cake-restore: missing')

    await expect(restoreSnapshot(env, { conversationId: 12, turn: 9 }, CONTEXT)).resolves.toEqual({
      status: 'missing',
    })
  })
})
