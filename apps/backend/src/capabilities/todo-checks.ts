import type { Context } from '@earendil-works/chord/context'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'

import type { RepoChecks, RepoCheckEnvironment } from './repo-checks.js'
import { readRepoChecks, REPO_CHECKS_PATH } from './repo-checks.js'
import type { TodoCheck, TodoCheckResult, TodoCommandCheck, TodoExpectation } from '../threads/conversation-todos.js'
import {
  TODO_CHECK_TIMEOUT_MAX_SECONDS,
  TODO_CHECK_TIMEOUT_SECONDS,
  TODO_OUTPUT_LIMIT,
} from '../threads/conversation-todos.js'
import type { HarnessTelemetry } from '../telemetry/emitter.js'
import { harnessEvent } from '../telemetry/events.js'

/** Only what a check needs from the environment, so a test runs the gate with a fake shell. */
export type CheckEnvironment = Pick<ExecutionEnv, 'cwd' | 'exec'>

/** How much output a run keeps while the command is still talking; the stored result is clipped below this. */
const COLLECT_LIMIT_BYTES = TODO_OUTPUT_LIMIT * 2
/** The end of the output within the limit, and whether anything before it was dropped. */
const tailOf = (text: string): { readonly text: string; readonly dropped: boolean } => {
  if (Buffer.byteLength(text) <= COLLECT_LIMIT_BYTES) return { text, dropped: false }
  let kept = text.slice(text.length - COLLECT_LIMIT_BYTES)
  // A cut can land inside a surrogate pair, which would leave half a character at the front.
  if (/^[\uDC00-\uDFFF]/.test(kept)) kept = kept.slice(1)

  return { text: kept, dropped: true }
}

const clip = (text: string): string =>
  text.length <= TODO_OUTPUT_LIMIT
    ? text
    : `${text.slice(0, TODO_OUTPUT_LIMIT - 1).trimEnd()}…`

/** Whether the run satisfies what the check expects. Evaluated against the clipped output and the real exit code. */
export const expectationHolds = (
  expect: TodoExpectation,
  exitCode: number | null,
  output: string,
): boolean => {
  switch (expect.kind) {
    case 'exit':
      return exitCode === expect.code
    case 'contains':
      return output.includes(expect.text)
    case 'regex':
      try {
        return new RegExp(expect.pattern, expect.flags).test(output)
      } catch {
        // An invalid pattern is a check that can never pass; the failure message names it rather than pretending.
        return false
      }
  }
}

const timeoutOf = (check: TodoCommandCheck, remainingMs: number): number =>
  Math.max(
    1,
    Math.min(
      check.timeoutSeconds > 0 ? check.timeoutSeconds : TODO_CHECK_TIMEOUT_SECONDS,
      TODO_CHECK_TIMEOUT_MAX_SECONDS,
      Math.ceil(remainingMs / 1_000),
    ),
  )

/** The part of an exec result a check reads, so a thrown rejection can stand in for a failed one. */
type CheckExec =
  | { readonly ok: true; readonly value: { readonly exitCode: number } }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } }

/**
 * Run one check in the workspace container. Every failure mode is a recorded failed check rather than a thrown error:
 * a timed-out command, a dead container and an exit code the check did not expect are all answers the model must read.
 */
export const runTodoCheck = async (
  check: TodoCommandCheck,
  env: CheckEnvironment,
  context: Context,
  options: { readonly now: () => number; readonly deadline: number },
): Promise<TodoCheckResult> => {
  const started = options.now()
  const remaining = options.deadline - started
  if (remaining <= 0) {
    return {
      passed: false,
      exitCode: null,
      output: 'not run: the todo_complete call ran out of its 10 minute budget',
      at: options.now(),
      durationMs: 0,
    }
  }
  const timeout = timeoutOf(check, remaining)
  let collected = ''
  let outcome: CheckExec

  try {
    outcome = await env.exec(check.command, {
      cwd: env.cwd,
      timeout,
      onOutput(text) {
        collected += text
        if (Buffer.byteLength(collected) > COLLECT_LIMIT_BYTES * 2) collected = tailOf(collected).text
      },
    }, context)
  } catch (error) {
    outcome = {
      ok: false,
      error: { code: 'unknown', message: error instanceof Error ? error.message : String(error) },
    }
  }

  const kept = tailOf(collected)
  const notes = kept.dropped ? [`[output truncated: showing the last ${String(TODO_OUTPUT_LIMIT / 1024)}KB]`] : []

  if (!outcome.ok) {
    const code = outcome.error.code
    const message = code === 'timeout'
      ? `the command timed out after ${String(timeout)}s`
      : code === 'aborted'
        ? 'the command was aborted'
        : outcome.error.message

    return {
      passed: false,
      exitCode: null,
      output: clip([message, ...notes].join('\n')),
      at: options.now(),
      durationMs: options.now() - started,
    }
  }

  const output = clip([kept.text.replace(/\n+$/, ''), ...notes].filter((part) => part !== '').join('\n'))

  return {
    passed: expectationHolds(check.expect, outcome.value.exitCode, output),
    exitCode: outcome.value.exitCode,
    output,
    at: options.now(),
    durationMs: options.now() - started,
  }
}

/** Where a check's row goes, and what the row says about the run it belongs to. */
export interface CheckRunTelemetry {
  readonly telemetry: HarnessTelemetry
  readonly conversationId: number
  /** The item whose completion ran these checks. */
  readonly todoId: number
  /** What asked for the run: today only `todo_complete`. */
  readonly trigger: string
  /** Whether each check was spelled out on the item or named from the repository's `.cake/checks.json`. */
  readonly sources: ReadonlyMap<string, 'command' | 'repo'>
}

/**
 * Run an item's checks sequentially, in list order, inside the call's budget. Sequential because a build usually has to
 * finish before the test after it means anything, and because one shared container makes parallel runs flaky for no gain.
 */
export const runTodoChecks = async (
  checks: readonly TodoCommandCheck[],
  env: CheckEnvironment,
  context: Context,
  options: {
    readonly now: () => number
    readonly deadline: number
    /** Absent where nothing observes the harness: then no row is written and the run is what it always was. */
    readonly telemetry?: CheckRunTelemetry | undefined
  },
): Promise<{ readonly results: Readonly<Record<string, TodoCheckResult>>; readonly ran: boolean }> => {
  const results: Record<string, TodoCheckResult> = {}
  let ran = false

  for (const check of checks) {
    const result = await runTodoCheck(check, env, context, options)
    // A check skipped for budget never touched the container; a timeout or a failed exit did.
    const executed = !result.output.startsWith('not run:')
    if (executed) ran = true
    results[check.name] = result
    if (!executed || options.telemetry === undefined) continue

    // One row per check that ran: the item, the exit code and the outcome, with `phase: after` because a check is the
    // evidence a completion is judged on — it runs once the work is claimed done.
    const { telemetry: events } = options.telemetry
    events.emit(harnessEvent({
      kind: 'check.run',
      conversationId: options.telemetry.conversationId,
      outcome: result.passed ? 'passed' : 'failed',
      durationMs: result.durationMs,
      payload: {
        source: options.telemetry.sources.get(check.name) ?? 'command',
        name: check.name,
        exitCode: result.exitCode,
        phase: 'after',
        todoId: options.telemetry.todoId,
        trigger: options.telemetry.trigger,
      },
    }))
  }

  return { results, ran }
}

/** A check that cannot run, recorded the way an unrun one is: no exit code, and the reason in its output. */
const unresolved = (reason: string, now: number): TodoCheckResult => ({
  passed: false,
  exitCode: null,
  output: reason,
  at: now,
  durationMs: 0,
})

/** The names a repository does declare, for the message that says a reference is not one of them. */
const declaredNames = (repo: RepoChecks): string => repo.kind === 'declared' && repo.checks.length > 0
  ? `it declares ${repo.checks.map((check) => check.name).join(', ')}`
  : 'it declares none'

/** Why one reference did not resolve to something Cake can run. */
const reasonOf = (repo: RepoChecks, name: string): string => {
  switch (repo.kind) {
    case 'absent':
      return `there is no ${REPO_CHECKS_PATH} in this work tree, so there is no check named "${name}" to run`
    case 'invalid':
      return `${REPO_CHECKS_PATH} cannot be used (${repo.problem}), so the check "${name}" cannot be resolved`
    case 'declared':
      return `the repository declares no check named "${name}"; ${declaredNames(repo)}`
  }
}

/**
 * Turn an item's checks into what the harness can run. A spelled-out command is already runnable; a reference is looked up
 * in the repository's file, read here rather than at `todo_update` time so an item is held to the file as it is when it is
 * completed. A reference that resolves to nothing is a failed check with the reason, never a pass and never a thrown
 * error: the model has to read what went wrong and fix the file or the item.
 */
export const resolveTodoChecks = async (
  checks: readonly TodoCheck[],
  env: RepoCheckEnvironment,
  context: Context,
  now: () => number,
): Promise<{
  readonly runnable: readonly TodoCommandCheck[]
  readonly failed: Readonly<Record<string, TodoCheckResult>>
}> => {
  // Most items spell their checks out; a container round trip for a file nothing references would be a per-completion tax.
  const repo: RepoChecks = checks.some((check) => check.kind === 'repo')
    ? await readRepoChecks(env, context)
    : { kind: 'absent' }
  const runnable: TodoCommandCheck[] = []
  const failed: Record<string, TodoCheckResult> = {}

  for (const check of checks) {
    if (check.kind === 'command') {
      runnable.push(check)
      continue
    }
    const declared = repo.kind === 'declared' ? repo.checks.find((entry) => entry.name === check.name) : undefined
    if (declared === undefined) {
      failed[check.name] = unresolved(reasonOf(repo, check.name), now())
      continue
    }
    runnable.push(declared)
  }

  return { runnable, failed }
}
