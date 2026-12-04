import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { Context } from '@earendil-works/chord/context'
import { ExecutionError } from '@earendil-works/pi-durable/env'
import type { Result, ShellExecOptions, ShellExecResult } from '@earendil-works/pi-durable/env'
import { describe, expect, it } from 'vitest'

import { SNAPSHOT_DIFF_MAX_BYTES } from './snapshot-diff-commands.js'
import { readTurnDiff, revertSnapshotPath } from './snapshot-diff-store.js'
import type { SnapshotEnvironment } from './snapshot-store.js'

const CONTEXT: Context = BACKGROUND_CONTEXT

/** The diff one file's change prints, small enough to read here and shaped like git's. */
const FILE_DIFF = [
  'diff --git a/answer.txt b/answer.txt',
  'index 1111111..2222222 100644',
  '--- a/answer.txt',
  '+++ b/answer.txt',
  '@@ -1,2 +1,2 @@',
  ' one',
  '-two',
  '+TWO',
  ' three',
].join('\n')

const turnOutput = (diff: string, bytes = diff.length): string => [
  'cake-sha: abc1234',
  'cake-base: def5678',
  `cake-bytes: ${String(bytes)}`,
  'cake-diff:',
  diff,
  '',
  'cake-end',
  '',
].join('\n')

interface Call {
  readonly argv: readonly string[]
  readonly options: ShellExecOptions | undefined
}

/** An environment whose commands answer, in order, with what the test says; it records what it was asked to run. */
const fakeEnv = (
  answer: (call: Call, index: number) => Result<ShellExecResult, ExecutionError>,
  print: (call: Call, index: number) => string,
): SnapshotEnvironment & { readonly calls: Call[] } => {
  const calls: Call[] = []

  return {
    calls,
    async exec(command, options, context) {
      const call = { argv: typeof command === 'string' ? [command] : [...command], options }
      calls.push(call)
      const index = calls.length - 1
      for (const line of print(call, index).split('\n')) {
        if (line !== '') options?.onOutput?.(`${line}\n`, context, { stream: 'stdout' })
      }

      return answer(call, index)
    },
  }
}

const ok = (): Result<ShellExecResult, ExecutionError> => ({ ok: true, value: { exitCode: 0 } })

const answering = (output: (call: Call, index: number) => string): SnapshotEnvironment & { readonly calls: Call[] } =>
  fakeEnv(ok, output)

describe('readTurnDiff', () => {
  it('parses the turn into its files, with the commit and the state before it', async () => {
    const env = answering(() => turnOutput(FILE_DIFF))

    await expect(readTurnDiff(env, 12, 2, CONTEXT)).resolves.toMatchObject({
      status: 'ok',
      diff: {
        turn: 2,
        sha: 'abc1234',
        base: 'def5678',
        truncated: false,
        files: [{
          path: 'answer.txt',
          status: 'modified',
          added: 1,
          deleted: 1,
          binary: false,
          hunks: [{ header: '@@ -1,2 +1,2 @@' }],
        }],
      },
    })
  })

  it('says so when the store capped the diff rather than pretending it is the whole turn', async () => {
    const env = answering(() => turnOutput(FILE_DIFF, SNAPSHOT_DIFF_MAX_BYTES + 1))

    await expect(readTurnDiff(env, 12, 2, CONTEXT)).resolves.toMatchObject({
      status: 'ok',
      diff: { truncated: true },
    })
  })

  it('tells a store with nothing in it from a turn it does not hold', async () => {
    await expect(readTurnDiff(answering(() => 'cake-diff: none\n'), 12, 2, CONTEXT))
      .resolves.toEqual({ status: 'none' })
    await expect(readTurnDiff(answering(() => 'cake-diff: missing\n'), 12, 2, CONTEXT))
      .resolves.toEqual({ status: 'missing' })
  })

  it('answers a timeout with a reason instead of throwing', async () => {
    const env = fakeEnv(() => ({ ok: false, error: new ExecutionError('timeout', 'timeout:20') }), () => '')

    await expect(readTurnDiff(env, 12, 2, CONTEXT)).resolves.toMatchObject({ status: 'failed' })
  })

  it('reads the turn with the same script the snapshot store keeps, and never a longer timeout than a read', async () => {
    const env = answering(() => turnOutput(FILE_DIFF))
    await readTurnDiff(env, 12, 2, CONTEXT)

    expect(env.calls[0]?.argv[0]).toBe('sh')
    expect(env.calls[0]?.argv[2]).toContain("want='turn 2 · 12 · '")
    expect(env.calls[0]?.options?.timeout).toBeLessThan(60)
  })
})

describe('revertSnapshotPath', () => {
  it('puts the whole path back when no hunk is named', async () => {
    const env = answering(() => 'cake-revert: reverted answer.txt\n')

    await expect(revertSnapshotPath(env, { conversationId: 12, turn: 2, path: 'answer.txt' }, CONTEXT))
      .resolves.toEqual({ status: 'reverted', path: 'answer.txt', hunk: null })
    expect(env.calls[0]?.argv[2]).toContain('git checkout "$base" -- "$path"')
  })

  it('rebuilds one hunk from the file diff and applies exactly that', async () => {
    const env = answering((_call, index) => index === 0
      ? turnOutput(FILE_DIFF)
      : 'cake-revert: reverted answer.txt\n')

    await expect(revertSnapshotPath(env, { conversationId: 12, turn: 2, path: 'answer.txt', hunk: 0 }, CONTEXT))
      .resolves.toEqual({ status: 'reverted', path: 'answer.txt', hunk: 0 })
    expect(env.calls).toHaveLength(2)
    const applied = env.calls[1]?.argv[2] ?? ''
    expect(applied).toContain('git apply -R -p1')
    expect(applied).toContain('+TWO')
    // The patch never carries the whole turn's diff: only the header and the hunk that was asked for.
    expect(applied).not.toContain('diff --git a/gerbers.zip')
  })

  it('answers a hunk the file does not have without touching the work tree', async () => {
    const env = answering(() => turnOutput(FILE_DIFF))

    await expect(revertSnapshotPath(env, { conversationId: 12, turn: 2, path: 'answer.txt', hunk: 7 }, CONTEXT))
      .resolves.toEqual({ status: 'missing-hunk' })
    expect(env.calls).toHaveLength(1)
  })

  it('answers a binary file it cannot revert as a hunk that is not there', async () => {
    const env = answering(() => turnOutput([
      'diff --git a/gerbers.zip b/gerbers.zip',
      'new file mode 100644',
      'index 0000000..3333333',
      'Binary files /dev/null and b/gerbers.zip differ',
    ].join('\n')))

    await expect(revertSnapshotPath(env, { conversationId: 12, turn: 2, path: 'gerbers.zip', hunk: 0 }, CONTEXT))
      .resolves.toEqual({ status: 'missing-hunk' })
  })

  it('carries what git said about a hunk that no longer applies', async () => {
    const env = answering((_call, index) => index === 0
      ? turnOutput(FILE_DIFF)
      : 'cake-revert: failed error: patch does not apply\n')

    await expect(revertSnapshotPath(env, { conversationId: 12, turn: 2, path: 'answer.txt', hunk: 0 }, CONTEXT))
      .resolves.toEqual({ status: 'failed', reason: 'error: patch does not apply' })
  })

  it('refuses a path that could leave the work tree before any command runs', async () => {
    const env = answering(() => '')

    await expect(revertSnapshotPath(env, { conversationId: 12, turn: 2, path: '../.ssh/id_ed25519' }, CONTEXT))
      .rejects.toThrow(/may not leave/u)
    expect(env.calls).toHaveLength(0)
  })
})
