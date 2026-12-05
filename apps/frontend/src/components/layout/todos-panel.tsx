import { useState } from 'react'

import type {
  ChatDelegation,
  ChatThread,
  ChatTodoAssignee,
  ChatTodoCheck,
  ChatTodoItem,
  ChatTodoResult,
} from '../../lib/chat-api.ts'
import { readThreadTodoItem } from '../../lib/chat-api.ts'
import { elapsedLabel } from '../../lib/elapsed.ts'
import { useNow } from '../../lib/use-now.ts'
import { useThreadSnapshot } from '../../lib/use-thread-snapshot.ts'
import { usePanelIntent } from '../layout/panel-intent.tsx'

/** The mark an item wears: filled for done, half for the work in hand, a warning for blocked, hollow for pending. */
const GLYPH: Readonly<Record<ChatTodoItem['status'], string>> = {
  pending: '○',
  in_progress: '◐',
  blocked: '⚠',
  done: '✓',
}

const label = (status: ChatTodoItem['status']): string => status.replace('_', ' ')

const exitLabel = (exitCode: number | null): string => exitCode === null ? 'no exit code' : `exit ${String(exitCode)}`

/** "started 4m 12s ago": an age, because a wall clock says nothing about a run that began a minute ago. */
const ageLabel = (at: number, now: number): string => `${elapsedLabel(Math.max(0, now - at))} ago`

/** How long the sub agent has been working, or how long it took once it is finished. */
const assigneeElapsed = (assignee: ChatTodoAssignee, now: number): number => {
  const end = assignee.finishedAt ?? now

  return Math.max(0, end - assignee.startedAt)
}

/** One check's verdict as a line: the name, whether it passed, and the evidence the stream frame carries. */
function checkLine(check: ChatTodoCheck, result: ChatTodoResult | undefined, now: number): string {
  if (result === undefined) return `${check.name} · not run`
  if (result.passed) return `${check.name} · passed · ${ageLabel(result.at, now)}`

  return `${check.name} · failed · ${exitLabel(result.exitCode)} · ${elapsedLabel(result.durationMs)}`
}

/**
 * The sub agent working on an item: who it is, whether it is still working and for how long, and the way into its own
 * panel. The status comes from the delegation the item names, so this row is the child's live state and not a copy.
 */
function Assignee({
  assignee,
  now,
  onOpen,
}: {
  readonly assignee: ChatTodoAssignee
  readonly now: number
  readonly onOpen: (() => void) | undefined
}) {
  return (
    <p className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-[11px] text-muted-foreground">
      <span className="text-foreground">
        {onOpen === undefined ? assignee.name : (
          <button
            type="button"
            className="underline decoration-dotted underline-offset-2 hover:text-foreground"
            aria-label={`Open sub agent ${assignee.name} in the Sub agents panel`}
            onClick={onOpen}
          >
            {assignee.name}
          </button>
        )}
      </span>
      <span aria-label="Sub agent status">
        {assignee.status} · {elapsedLabel(assigneeElapsed(assignee, now))}
      </span>
      {assignee.summary === null ? null : <span className="min-w-0 truncate">{assignee.summary}</span>}
    </p>
  )
}

/** The indented list of a linked sub agent: counts and glyphs, never the child's check output. */
function LinkedDelegation({ delegation }: { readonly delegation: ChatDelegation }) {
  return (
    <section
      aria-label={`Sub agent ${delegation.subagentName}`}
      className="ml-4 flex flex-col gap-1 border-l border-border/60 pl-3"
    >
      <p className="text-[11px] text-muted-foreground">
        {delegation.subagentName} · {delegation.status}
        {delegation.todos.total === 0 ? '' : ` · ${String(delegation.todos.done)}/${String(delegation.todos.total)} done`}
      </p>
      {delegation.todos.items.map((item) => (
        <p key={item.id} className="flex min-w-0 items-baseline gap-1.5 text-[11px] text-muted-foreground">
          <span aria-hidden>{GLYPH[item.status]}</span>
          <span className={item.status === 'done' ? 'truncate line-through' : 'truncate'}>{item.title}</span>
        </p>
      ))}
    </section>
  )
}

/**
 * One item, its assignee, its checks and the sub agents started for it. Output is fetched the first time the row is
 * opened, because the stream frame carries verdicts and not four kilobytes of log per check.
 */
function TodoRow({
  item,
  outputs,
  delegations,
  now,
  onExpand,
  onOpenAssignee,
}: {
  readonly item: ChatTodoItem
  readonly outputs: Readonly<Record<string, string>> | undefined
  readonly delegations: readonly ChatDelegation[]
  readonly now: number
  readonly onExpand: () => void
  /** Opens the Sub agents panel, where the child this item belongs to has its own row. */
  readonly onOpenAssignee: (() => void) | undefined
}) {
  const checks = item.checks.map((check) => ({
    check,
    result: item.results[check.name],
  }))

  return (
    <section aria-label={`Todo ${item.title}`} className="flex flex-col gap-1 rounded-md border border-border/60 p-2.5">
      <details
        // Done items open collapsed: their evidence matters when questioned, not while scanning.
        open={item.status !== 'done'}
        onToggle={(event) => {
          if (event.currentTarget.open) onExpand()
        }}
      >
        <summary className="flex min-w-0 cursor-pointer items-baseline gap-2">
          <span
            aria-hidden
            className={item.status === 'in_progress'
              ? 'text-ring'
              : item.status === 'blocked' ? 'text-destructive' : 'text-muted-foreground'}
          >
            {GLYPH[item.status]}
          </span>
          <span className="min-w-0 flex-1 truncate text-sm font-medium" title={item.title}>{item.title}</span>
          <span className="shrink-0 text-[11px] text-muted-foreground">
            {label(item.status)}{item.assignee === null ? '' : ` · ${item.assignee.name}`}
            {checks.length === 0 ? '' : ` · ${String(checks.length)} check${checks.length === 1 ? '' : 's'}`}
          </span>
        </summary>
        <div className="mt-2 flex flex-col gap-1.5 text-[11px] text-muted-foreground">
          {item.assignee === null ? null : (
            <Assignee assignee={item.assignee} now={now} onOpen={onOpenAssignee} />
          )}
          {item.detail === '' ? null : <p className="whitespace-pre-wrap break-words">{item.detail}</p>}
          {item.startedAt === null ? null : <p>Started {ageLabel(item.startedAt, now)}</p>}
          {item.finishedAt === null ? null : <p>Finished {ageLabel(item.finishedAt, now)}</p>}
          {item.outcome === '' ? null : (
            <p className="whitespace-pre-wrap break-words">Outcome: {item.outcome}</p>
          )}
          {checks.map(({ check, result }) => (
            <div key={check.name} className="flex min-w-0 flex-col gap-1">
              <p className={result !== undefined && !result.passed ? 'text-destructive' : undefined}>
                {checkLine(check, result, now)}
              </p>
              {outputs?.[check.name] === undefined || outputs[check.name] === '' ? null : (
                <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded-sm bg-muted p-2 font-mono">
                  {outputs[check.name]}
                </pre>
              )}
            </div>
          ))}
          {outputs === undefined && checks.some(({ result }) => result !== undefined) ? (
            <p>Open the row for the check output.</p>
          ) : null}
        </div>
      </details>
      {delegations.map((delegation) => (
        <LinkedDelegation key={delegation.id} delegation={delegation} />
      ))}
    </section>
  )
}

/**
 * The conversation's task list, as the agent keeps it. Read-only in this version: the agent is the only writer, because
 * ticking an item by hand needs authorship the model should see and an answer to what a checked item means without a run.
 */
export function TodosPanel({ thread }: { readonly thread: ChatThread | null }) {
  const state = useThreadSnapshot(thread?.id ?? null)
  const intent = usePanelIntent()
  const [outputs, setOutputs] = useState<Readonly<Record<number, Readonly<Record<string, string>>>>>({})
  const [error, setError] = useState<{ readonly threadId: string; readonly message: string } | null>(null)
  const threadId = thread?.id ?? null

  const load = (itemId: number): void => {
    if (threadId === null || outputs[itemId] !== undefined) return
    void readThreadTodoItem(threadId, itemId).then(
      (item) => {
        setOutputs((current) => ({
          ...current,
          [itemId]: Object.fromEntries(
            Object.entries(item.results).map(([name, result]) => [name, result.output ?? '']),
          ),
        }))
        setError(null)
      },
      (failure: unknown) => {
        setError({
          threadId,
          message: failure instanceof Error ? failure.message : 'the check output failed to load',
        })
      },
    )
  }

  // A running sub agent's clock has to move; half a minute is enough for "2m 03s" to stay honest without a re-render
  // per second, and the check ages come from the same clock.
  const now = useNow(true, 30_000)
  const todos = state.todos
  const visibleError = error !== null && error.threadId === threadId ? error.message : null
  // The list is the one place it is read, so the child working under an item is one click away in its own panel.
  const openAssignee = intent === null ? undefined : () => intent.openPanel('subagents')

  return (
    <div className="flex flex-col gap-2">
      <div>
        <h2 className="text-sm font-medium">Todos</h2>
        <p className="text-xs text-muted-foreground">
          {todos.total === 0
            ? 'The agent keeps its list here while it works.'
            : `${String(todos.done)}/${String(todos.total)} done`
              + (todos.failingChecks === 0 ? '' : ` · ${String(todos.failingChecks)} failing check`) }
        </p>
      </div>
      {visibleError === null ? null : <p role="alert" className="text-xs text-destructive">{visibleError}</p>}
      {thread === null ? (
        <p className="text-xs text-muted-foreground">Open a conversation to see its tasks.</p>
      ) : todos.total === 0 ? (
        <p className="text-xs text-muted-foreground">No tasks yet. The agent keeps its list here while it works.</p>
      ) : (
        todos.items.map((item) => (
          <TodoRow
            key={item.id}
            item={item}
            outputs={outputs[item.id]}
            delegations={state.delegations.filter((delegation) => delegation.todoItemId === item.id)}
            now={now}
            onExpand={() => load(item.id)}
            onOpenAssignee={openAssignee}
          />
        ))
      )}
    </div>
  )
}
