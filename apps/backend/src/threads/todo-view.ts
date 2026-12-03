import type { TodoCheck, TodoCheckResult, TodoExpectation, TodoItem, TodoStatus } from './conversation-todos.js'
import { TODO_OUTPUT_LIMIT } from './conversation-todos.js'

/** One check result as a frame or a route carries it. Output is only there when the reader asked for it. */
export interface TodoResultView {
  readonly passed: boolean
  readonly exitCode: number | null
  readonly at: number
  readonly durationMs: number
  /** The clipped output, on the routes that fetch an item; null in the stream frame, which carries status only. */
  readonly output: string | null
}

/**
 * A check as a client reads it. A repository reference has no command of its own — the file declares it — and is null
 * where the command, its expectation and its timeout would be; the stream frame is null in `command` for its own reason.
 */
export interface TodoCheckView {
  readonly kind: TodoCheck['kind']
  readonly name: string
  readonly command: string | null
  readonly expect: TodoExpectation | null
  readonly timeoutSeconds: number | null
}

export interface TodoItemView {
  readonly id: number
  readonly position: number
  readonly title: string
  readonly detail: string
  readonly status: TodoStatus
  readonly checks: readonly TodoCheckView[]
  readonly results: Readonly<Record<string, TodoResultView>>
  readonly verifiedAt: number | null
}

/** The whole list as a frame or a route carries it, with the three sums the tab and the composer line read. */
export interface TodoView {
  readonly items: readonly TodoItemView[]
  readonly done: number
  readonly total: number
  /** Check runs whose last result failed; the composer line's "1 failing check". */
  readonly failingChecks: number
}

/** How many checks last ran and failed: the one number that makes a list look like it needs attention. */
export const failingChecksOf = (items: readonly TodoItem[]): number =>
  items.reduce(
    (total, item) => total + Object.values(item.results).filter((result) => !result.passed).length,
    0,
  )

const resultView = (result: TodoCheckResult, outputs: boolean): TodoResultView => ({
  passed: result.passed,
  exitCode: result.exitCode,
  at: result.at,
  durationMs: result.durationMs,
  output: outputs ? result.output.slice(0, TODO_OUTPUT_LIMIT) : null,
})

/**
 * The list as a client reads it. The stream frame asks for no outputs: forty items at four kilobytes each would ride
 * every frame, so the output is fetched from the routes when a reader expands an item.
 */
export const todoViewOf = (
  items: readonly TodoItem[],
  options: { readonly outputs: boolean; readonly commands: boolean },
): TodoView => ({
  items: items.map((item) => ({
    id: item.id,
    position: item.position,
    title: item.title,
    detail: item.detail,
    status: item.status,
    checks: item.checks.map((check): TodoCheckView => check.kind === 'repo'
      ? { kind: 'repo', name: check.name, command: null, expect: null, timeoutSeconds: null }
      : {
        kind: 'command',
        name: check.name,
        // A forty-item list of thousand-character commands would ride every frame; the routes carry them.
        command: options.commands ? check.command : null,
        expect: check.expect,
        timeoutSeconds: check.timeoutSeconds,
      }),
    results: Object.fromEntries(
      Object.entries(item.results).map(([name, result]) => [name, resultView(result, options.outputs)]),
    ),
    verifiedAt: item.verifiedAt,
  })),
  done: items.filter((item) => item.status === 'done').length,
  total: items.length,
  failingChecks: failingChecksOf(items),
})

/** The empty list, so a caller that cannot read the row still sends a frame of the same shape. */
export const NO_TODOS: TodoView = { items: [], done: 0, total: 0, failingChecks: 0 }
