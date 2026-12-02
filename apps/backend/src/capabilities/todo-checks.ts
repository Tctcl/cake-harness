import type { Context } from '@earendil-works/chord/context'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'

import type { TodoCheck, TodoCheckResult, TodoExpectation } from '../threads/conversation-todos.js'
import {
  TODO_CHECK_TIMEOUT_MAX_SECONDS,
  TODO_CHECK_TIMEOUT_SECONDS,
  TODO_OUTPUT_LIMIT,
} from '../threads/conversation-todos.js'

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

const timeoutOf = (check: TodoCheck, remainingMs: number): number =>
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
  check: TodoCheck,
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

/**
 * Run an item's checks sequentially, in list order, inside the call's budget. Sequential because a build usually has to
 * finish before the test after it means anything, and because one shared container makes parallel runs flaky for no gain.
 */
export const runTodoChecks = async (
  checks: readonly TodoCheck[],
  env: CheckEnvironment,
  context: Context,
  options: { readonly now: () => number; readonly deadline: number },
): Promise<{ readonly results: Readonly<Record<string, TodoCheckResult>>; readonly ran: boolean }> => {
  const results: Record<string, TodoCheckResult> = {}
  let ran = false

  for (const check of checks) {
    const result = await runTodoCheck(check, env, context, options)
    // A check skipped for budget never touched the container; a timeout or a failed exit did.
    if (!result.output.startsWith('not run:')) ran = true
    results[check.name] = result
  }

  return { results, ran }
}
