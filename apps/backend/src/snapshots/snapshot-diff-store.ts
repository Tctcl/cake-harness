/**
 * A turn's diff and the revert of one path or one hunk of it, run in the workspace container.
 *
 * Reading is one command: the turn's commit against its parent, capped and parsed. A revert is two when it names a hunk
 * — the file's own diff, so the hunk can be rebuilt from what git printed, then the reverse patch — and one when the
 * whole path goes back. Nothing here writes the store; the caller takes the undo snapshot first, as `restore` does.
 */

import type { Context } from '@earendil-works/chord/context'

import { SNAPSHOT_DIFF_MAX_BYTES, SNAPSHOT_DIFF_TIMEOUT_SECONDS } from './snapshot-diff-commands.js'
import { applyPatchCommand, fileDiffCommand, revertFileCommand, turnDiffCommand } from './snapshot-diff-commands.js'
import { hunkPatch, parseDiffOutput, parseRevertOutcome, parseUnifiedDiff } from './snapshot-diff.js'
import type { SnapshotDiffView } from './snapshot-diff.js'
import { SNAPSHOT_TIMEOUT_SECONDS, checkedSnapshotPaths } from './snapshot-commands.js'
import type { SnapshotEnvironment } from './snapshot-store.js'

interface RunResult {
  readonly output: string
  readonly exitCode: number
}

/**
 * Run one script in the container and collect its output. A failure (a timeout, a dead connection) is `undefined`, never
 * an exception: a diff the store did not answer is a message, not a failed request.
 */
const run = async (
  env: SnapshotEnvironment,
  script: string,
  timeoutSeconds: number,
  context: Context,
): Promise<RunResult | undefined> => {
  let output = ''
  const result = await env.exec(['sh', '-c', script], {
    timeout: timeoutSeconds,
    onOutput: (text: string) => {
      output += text
    },
  }, context)

  return result.ok ? { output, exitCode: result.value.exitCode } : undefined
}

const timeoutReason = (what: string): string =>
  `the ${what} did not finish within ${String(SNAPSHOT_DIFF_TIMEOUT_SECONDS)} s`

/** What reading one turn gave: the diff, the two states that are not a diff, or a store that did not answer. */
export type TurnDiffOutcome =
  | { readonly status: 'ok'; readonly diff: SnapshotDiffView }
  /** The workspace has no store yet. */
  | { readonly status: 'none' }
  /** The conversation has no such turn in the store. */
  | { readonly status: 'missing' }
  | { readonly status: 'failed'; readonly reason: string }

/** One turn's diff: the files it changed, with a unified diff of each, capped. */
export const readTurnDiff = async (
  env: SnapshotEnvironment,
  conversationId: number,
  turn: number,
  context: Context,
): Promise<TurnDiffOutcome> => {
  const result = await run(env, turnDiffCommand(conversationId, turn), SNAPSHOT_DIFF_TIMEOUT_SECONDS, context)
  if (result === undefined) return { status: 'failed', reason: timeoutReason('diff') }

  const output = parseDiffOutput(result.output)
  if (output.none) return { status: 'none' }
  if (output.missing || output.sha === null) return { status: 'missing' }

  return {
    status: 'ok',
    diff: {
      turn,
      sha: output.sha,
      base: output.base,
      // The count is of the whole diff, so a clipped tail is stated rather than mistaken for the turn's whole change.
      truncated: output.bytes > SNAPSHOT_DIFF_MAX_BYTES,
      files: parseUnifiedDiff(output.diff),
    },
  }
}

export interface RevertInput {
  readonly conversationId: number
  readonly turn: number
  readonly path: string
  /** The hunk to put back, by its order in that file's diff; absent or `null` reverts the whole path. */
  readonly hunk?: number | null | undefined
}

/** What one revert did. `missing` is a turn the store does not hold; `missing-hunk` a hunk its diff does not hold. */
export type RevertResult =
  | { readonly status: 'reverted'; readonly path: string; readonly hunk: number | null }
  | { readonly status: 'missing' }
  | { readonly status: 'missing-hunk' }
  | { readonly status: 'failed'; readonly reason: string }

/** What a revert script answered, as the caller reads it. */
const outcomeOf = (output: string, path: string, hunk: number | null): RevertResult => {
  const outcome = parseRevertOutcome(output)

  return outcome.status === 'reverted' ? { status: 'reverted', path, hunk } : outcome
}

/**
 * Put one path back the way the snapshot before this turn had it, or one hunk of it only.
 *
 * A hunk is applied by `git apply -R` against the work tree, so a file that moved on since the turn makes the apply
 * fail rather than silently overwrite the newer lines; that failure is the answer, and nothing was changed.
 */
export const revertSnapshotPath = async (
  env: SnapshotEnvironment,
  input: RevertInput,
  context: Context,
): Promise<RevertResult> => {
  const [path] = checkedSnapshotPaths([input.path])
  if (path === undefined) return { status: 'missing-hunk' }
  const hunk = typeof input.hunk === 'number' ? input.hunk : null

  if (hunk === null) {
    const result = await run(env, revertFileCommand(input.conversationId, input.turn, path), SNAPSHOT_TIMEOUT_SECONDS, context)
    if (result === undefined) return { status: 'failed', reason: timeoutReason('revert') }

    return outcomeOf(result.output, path, null)
  }

  const file = await run(env, fileDiffCommand(input.conversationId, input.turn, path), SNAPSHOT_DIFF_TIMEOUT_SECONDS, context)
  if (file === undefined) return { status: 'failed', reason: timeoutReason('diff') }
  const output = parseDiffOutput(file.output)
  if (output.missing) return { status: 'missing' }
  const diff = parseUnifiedDiff(output.diff).find((candidate) => candidate.path === path)
  const patch = diff === undefined ? undefined : hunkPatch(diff, hunk)
  // A binary file, a line the diff does not hold, or a body the cap clipped: there is nothing exact to apply.
  if (patch === undefined) return { status: 'missing-hunk' }

  const applied = await run(env, applyPatchCommand(patch), SNAPSHOT_TIMEOUT_SECONDS, context)
  if (applied === undefined) return { status: 'failed', reason: timeoutReason('revert') }

  return outcomeOf(applied.output, path, hunk)
}
