import type { TodoItem } from './conversation-todos.js'
import { failingChecksOf } from './todo-view.js'

/** How many items the reminder names before it stops; the tab and the routes carry the rest. */
export const TODO_SECTION_ITEMS = 12
/** How much text the section may take: a reminder, not a copy of the list. */
export const TODO_SECTION_CHARS = 1_200

/** One sub agent linked to an item, as counts: the parent knows the state without the child's detail. */
export interface TodoLinkSummary {
  readonly name: string
  readonly done: number
  readonly total: number
}

/** "45s", "12m", "3h 05m": how old evidence is, short enough to sit in a sentence. */
const ageLabel = (milliseconds: number): string => {
  const seconds = Math.max(0, Math.round(milliseconds / 1_000))
  if (seconds < 60) return `${String(seconds)}s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${String(minutes)}m`

  return `${String(Math.floor(minutes / 60))}h ${String(minutes % 60).padStart(2, '0')}m`
}

const checkSummary = (item: TodoItem, now: number): string[] => {
  const runs = item.checks.flatMap((check) => {
    const result = item.results[check.name]

    return result === undefined ? [] : [{ name: check.name, result }]
  })
  if (runs.length === 0) return []

  const failed = runs.filter(({ result }) => !result.passed)
  const newest = runs.reduce((latest, { result }) => Math.max(latest, result.at), 0)

  return [
    failed.length === 0
      ? `${String(runs.length)} ${runs.length === 1 ? 'check' : 'checks'} passed`
      : failed
        .map(({ name, result }) =>
          `${name} FAILED (${result.exitCode === null ? 'no exit code' : `exit ${String(result.exitCode)}`})`)
        .join(', '),
    `${ageLabel(now - newest)} ago`,
  ]
}

const label = (item: TodoItem): string => `[${item.status.replace('_', ' ')}] ${item.title}`

/**
 * The list as the reminder and the `todo_update` answer state it: in-progress and blocked items first, then pending, with
 * done items collapsed to their names. Both readers see the same text, so the model is told what the harness stored
 * rather than what it hoped, and a list that has not changed costs the same either way.
 */
export const renderTodoSection = (
  items: readonly TodoItem[],
  options: {
    readonly now: number
    /** Linked sub agents by parent item id, as counts only. */
    readonly links?: ReadonlyMap<number, readonly TodoLinkSummary[]> | undefined
    readonly itemLimit?: number | undefined
    readonly charLimit?: number | undefined
  },
): string | undefined => {
  if (items.length === 0) return undefined
  const done = items.filter((item) => item.status === 'done')
  const failing = failingChecksOf(items)
  const active = items
    .filter((item) => item.status !== 'done')
    .sort((left, right) => {
      const rank = (item: TodoItem): number => item.status === 'in_progress' ? 0 : item.status === 'blocked' ? 1 : 2

      return rank(left) - rank(right) || left.position - right.position
    })
  const shown = active.slice(0, options.itemLimit ?? TODO_SECTION_ITEMS)
  const lines = [active.length === 0
    ? `Todos: ${String(done.length)}/${String(items.length)} done`
    : `Todos: ${String(done.length)}/${String(items.length)} done${failing === 0 ? '' : `, ${String(failing)} failing ${failing === 1 ? 'check' : 'checks'}`}`]

  for (const [index, item] of shown.entries()) {
    const parts = checkSummary(item, options.now)
    const linked = options.links?.get(item.id) ?? []
    const subagents = linked.map((link) => `sub agent ${link.name}: ${String(link.done)}/${String(link.total)} done`)
    const details = [...parts, ...subagents]
    // The one accented row is the work in hand; the rest are a numbered queue.
    const marker = item.status === 'in_progress' ? '> ' : `  ${String(index + 1)}. `

    lines.push(`${marker}${label(item)}${details.length === 0 ? '' : ` — ${details.join(', ')}`}`)
  }
  if (active.length > shown.length) lines.push(`  … ${String(active.length - shown.length)} more not shown`)
  if (done.length > 0) {
    const names = done.map((item) => item.title).join(', ')
    lines.push(`✓ ${String(done.length)} done: ${names}`)
  }

  const text = lines.join('\n')
  const limit = options.charLimit ?? TODO_SECTION_CHARS

  return text.length <= limit ? text : `${text.slice(0, limit - 1).trimEnd()}…`
}
