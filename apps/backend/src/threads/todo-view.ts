import type { DelegationStatus } from '../delegations/delegation-repository.js'
import type { TodoCheck, TodoCheckResult, TodoExpectation, TodoItem, TodoStatus } from './conversation-todos.js'
import { TODO_OUTPUT_LIMIT } from './conversation-todos.js'

/** How much of a sub agent's own summary rides an item: enough to say why it failed, not a copy of its answer. */
export const TODO_ASSIGNEE_SUMMARY_LIMIT = 300

/** The sub agent an item belongs to, as the panel reads it: who, in what state, since when, and how it ended. */
export interface TodoAssigneeView {
  /** The delegation `delegate` returned, and the id that opens it in the Sub agents panel. */
  readonly delegationId: string
  readonly subagentId: string
  readonly name: string
  readonly status: DelegationStatus
  readonly startedAt: number
  readonly finishedAt: number | null
  /** The child's own summary of how it ended, clipped; null while it runs. */
  readonly summary: string | null
}

/** Everything `assigneesOf` needs from one delegation row. */
export interface TodoAssigneeSource {
  readonly id: string
  readonly subagentId: string
  readonly subagentName: string
  readonly status: DelegationStatus
  readonly startedAt: Date
  readonly finishedAt: Date | null
  readonly resultSummary: string | null
}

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
  /** The sub agent this item belongs to, or null when the agent works on it itself. */
  readonly assignee: TodoAssigneeView | null
  readonly startedAt: number | null
  readonly finishedAt: number | null
  /** The note `todo_complete` recorded, or the reason a failed sub agent blocked the item. */
  readonly outcome: string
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

/**
 * The sub agents a list may point at, by delegation id. Built from the thread's delegations so an item names a child
 * that exists here; an id nothing resolves to is simply an item with no assignee.
 */
export const assigneesOf = (
  records: readonly TodoAssigneeSource[],
): ReadonlyMap<string, TodoAssigneeView> => new Map(records.map((record) => [record.id, {
  delegationId: record.id,
  subagentId: record.subagentId,
  name: record.subagentName,
  status: record.status,
  startedAt: record.startedAt.getTime(),
  finishedAt: record.finishedAt === null ? null : record.finishedAt.getTime(),
  summary: record.resultSummary === null || record.resultSummary.trim() === ''
    ? null
    : record.resultSummary.slice(0, TODO_ASSIGNEE_SUMMARY_LIMIT),
}]))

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
  options: {
    readonly outputs: boolean
    readonly commands: boolean
    /** The thread's sub agents by delegation id; without it every item reads as the agent's own. */
    readonly assignees?: ReadonlyMap<string, TodoAssigneeView> | undefined
  },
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
    assignee: item.delegationId === null ? null : options.assignees?.get(item.delegationId) ?? null,
    startedAt: item.startedAt,
    finishedAt: item.finishedAt,
    outcome: item.outcome,
  })),
  done: items.filter((item) => item.status === 'done').length,
  total: items.length,
  failingChecks: failingChecksOf(items),
})

/** The empty list, so a caller that cannot read the row still sends a frame of the same shape. */
export const NO_TODOS: TodoView = { items: [], done: 0, total: 0, failingChecks: 0 }
