import type { JsonValue } from '@earendil-works/chord/json'
import { defineEntry } from '@earendil-works/pi-durable'

import type { TodoCheckResult } from '../threads/conversation-todos.js'
import { TODO_OUTPUT_LIMIT } from '../threads/conversation-todos.js'

/** One check as the transcript line names it: the verdict and the exit code, never the command or its output. */
export type TodoCheckLineCheck = {
  readonly name: string
  readonly passed: boolean
  readonly exitCode: number | null
}

/**
 * The line a finished `todo_complete` run leaves in the transcript. Durable delivers the notice as an input, so the kind
 * is what tells the chat that Cake wrote these words: the model reads the entry it did not author, and compaction keeps
 * the evidence rather than the tool result that carried it.
 */
export type TodoCheckLine = {
  readonly itemId: number
  readonly title: string
  readonly passed: boolean
  // Mutable arrays on purpose: this is entry data, and durable's JSON type does not take a readonly array.
  readonly checks: TodoCheckLineCheck[]
}

export const TodoCheckEntry = defineEntry<TodoCheckLine>('cake.todo-check')

/** The check run a `cake.todo-check` entry records, if it carries one. */
export const todoCheckLineOf = (data: JsonValue | undefined): TodoCheckLine | undefined => {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return undefined
  const itemId = data['itemId']
  const title = data['title']
  const passed = data['passed']
  const checks = data['checks']
  if (typeof itemId !== 'number' || typeof title !== 'string' || typeof passed !== 'boolean') return undefined
  if (!Array.isArray(checks)) return undefined
  const lines = checks.flatMap((check): TodoCheckLineCheck[] => {
    if (typeof check !== 'object' || check === null || Array.isArray(check)) return []
    const name = check['name']
    const checkPassed = check['passed']
    const exitCode = check['exitCode']
    if (typeof name !== 'string' || typeof checkPassed !== 'boolean') return []
    if (exitCode !== null && typeof exitCode !== 'number') return []

    return [{ name, passed: checkPassed, exitCode }]
  })

  return { itemId, title, passed, checks: lines }
}

/** The `data` a check entry carries: the line itself, which is what the transcript renders. */
export const todoCheckEntryData = (line: TodoCheckLine): TodoCheckLine => line

const exitLabel = (exitCode: number | null): string => exitCode === null ? 'no exit code' : `exit ${String(exitCode)}`

/**
 * The words the model reads at its next boundary. It names the item and the checks, and carries the output of the ones
 * that failed: a passing run needs no evidence beyond the way its name reads, a failing one is useless without the text.
 */
export const todoCheckMessage = (
  line: TodoCheckLine,
  results: Readonly<Record<string, TodoCheckResult>>,
): string => {
  const failed = line.checks.filter((check) => !check.passed)
  const heading = line.passed
    ? `Checks passed for "${line.title}": ${line.checks.map((check) => check.name).join(', ')}. The item is done.`
    : `Checks failed for "${line.title}": ${failed.map((check) => `${check.name} (${exitLabel(check.exitCode)})`).join(', ')}.`
  const bodies = failed.flatMap((check) => {
    const output = results[check.name]?.output ?? ''
    if (output === '') return []

    return [`${check.name}:\n${output.slice(0, TODO_OUTPUT_LIMIT)}`]
  })

  return [heading, ...bodies].join('\n\n')
}
