import type { Context } from '@earendil-works/chord/context'
import type { ConversationId } from '@earendil-works/pi-durable'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'

import {
  SNAPSHOT_GIT_DIR,
  SNAPSHOT_REPORT_TIMEOUT_SECONDS,
  SNAPSHOT_TIMEOUT_SECONDS,
  checkedSnapshotPaths,
  listCommand,
  reportCommand,
  restoreCommand,
  snapshotCommand,
} from './snapshot-commands.js'
import {
  parseRestoreOutcome,
  parseSnapshotList,
  parseSnapshotOutcome,
  parseSnapshotReport,
} from './snapshot-report.js'
import type { RestoreOutcome, SnapshotEntry, SnapshotOutcome, SnapshotReport } from './snapshot-report.js'

/** The part of an environment these operations need: a shell in the container. */
export type SnapshotEnvironment = Pick<ExecutionEnv, 'exec'>

interface RunResult {
  readonly output: string
  readonly exitCode: number
}

/**
 * Run one script in the container and collect its output. The shell is argv, not a string, so the script reaches `sh`
 * unparsed. A failure (a timeout, a dead connection) is a `Result`, never an exception: nothing here may fail a turn.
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

/** One shell word, quoted: the failure note is the one place a path is written by hand here. */
const quoteForShell = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`

/**
 * Tell the next reminder that a snapshot did not happen. Written by a second, tiny command because the reason usually is
 * that the first one never answered: a timeout cannot report itself from inside the command it timed out.
 */
const recordFailure = async (
  env: SnapshotEnvironment,
  reason: string,
  context: Context,
): Promise<void> => {
  const note = reason.replace(/[\r\n]+/g, ' ').slice(0, 200).replaceAll("'", `'\\''`)
  const failureFile = `${SNAPSHOT_GIT_DIR}/cake/failure`
  try {
    await run(
      env,
      `mkdir -p ${quoteForShell(`${SNAPSHOT_GIT_DIR}/cake`)} 2>/dev/null;`
        + ` printf '%s\\n' '${note}' > ${quoteForShell(failureFile)} 2>/dev/null`,
      5,
      context,
    )
  } catch {
    // The note is a courtesy to the next reminder. Writing it must not be the thing that fails the turn.
  }
}

/** The one failure shape the callers act on: a note, never a thrown error. */
type SnapshotFailure = { readonly status: 'failed'; readonly reason: string }

/**
 * Store the turn's work as one commit in the shadow store, if anything changed. Never throws and never waits longer than
 * the timeout: a failed snapshot is a note in the next reminder, not a failed turn.
 */
export const takeSnapshot = async (
  env: SnapshotEnvironment,
  input: { readonly conversationId: number; readonly at: number; readonly answer?: number | null | undefined },
  context: Context,
): Promise<SnapshotOutcome> => {
  try {
    const result = await run(env, snapshotCommand(input), SNAPSHOT_TIMEOUT_SECONDS, context)
    if (result === undefined) {
      const failure: SnapshotFailure = {
        status: 'failed',
        reason: `the snapshot did not finish within ${String(SNAPSHOT_TIMEOUT_SECONDS)} s`,
      }
      await recordFailure(env, failure.reason, context)

      return failure
    }
    const outcome = parseSnapshotOutcome(result.output)
    if (outcome.status === 'failed') await recordFailure(env, outcome.reason, context)

    return outcome
  } catch (error) {
    const failure = { status: 'failed', reason: error instanceof Error ? error.message : String(error) } as const
    await recordFailure(env, failure.reason, context)

    return failure
  }
}

/** What one conversation's store changed since the snapshot its last reminder named. */
export const readSnapshotReport = async (
  env: SnapshotEnvironment,
  base: string | null,
  context: Context,
): Promise<SnapshotReport | undefined> => {
  try {
    const result = await run(env, reportCommand(base), SNAPSHOT_REPORT_TIMEOUT_SECONDS, context)
    if (result === undefined || result.exitCode !== 0) return undefined

    return parseSnapshotReport(result.output)
  } catch {
    // A reminder without the line is the same turn minus a sentence; a thrown read would cost the message.
    return undefined
  }
}

/** The conversation's recent snapshots, newest first. Unreadable store, empty list. */
export const listSnapshots = async (
  env: SnapshotEnvironment,
  conversationId: number,
  context: Context,
): Promise<readonly SnapshotEntry[]> => {
  const result = await run(env, listCommand(conversationId), SNAPSHOT_REPORT_TIMEOUT_SECONDS, context)

  return result === undefined ? [] : parseSnapshotList(result.output)
}

/**
 * Put one snapshot back. The caller takes a snapshot first, in a commit of its own, so a restore is itself undoable.
 */
export const restoreSnapshot = async (
  env: SnapshotEnvironment,
  input: {
    readonly conversationId: number
    readonly turn: number
    readonly paths?: readonly string[] | undefined
  },
  context: Context,
): Promise<RestoreOutcome> => {
  const paths = checkedSnapshotPaths(input.paths ?? [])
  const result = await run(env, restoreCommand(input.conversationId, input.turn, paths), SNAPSHOT_TIMEOUT_SECONDS, context)
  if (result === undefined) {
    return { status: 'failed', reason: `the restore did not finish within ${String(SNAPSHOT_TIMEOUT_SECONDS)} s` }
  }

  return parseRestoreOutcome(result.output)
}

/** How a turn reads the store before its reminder: one conversation, opened through the same provider tools use. */
export interface SnapshotReports {
  of(
    conversationId: ConversationId,
    base: string | null,
    context: Context,
  ): Promise<SnapshotReport | undefined>
}

export interface SnapshotReportOptions {
  readonly open: (
    target: { readonly conversationId: ConversationId },
    context: Context,
  ) => Promise<ExecutionEnv | undefined>
}

/**
 * Reports for the reminder, resolved per turn. General and a conversation without a container have none, which is why
 * the line is simply absent there rather than saying it could not be read.
 */
export const createSnapshotReports = (options: SnapshotReportOptions): SnapshotReports => ({
  of: async (conversationId, base, context) => {
    const env = await options.open({ conversationId }, context)
    if (env === undefined) return undefined

    return readSnapshotReport(env, base, context)
  },
})
