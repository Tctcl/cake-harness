import { useState } from 'react'

import type { ChatDelegation, ChatThread, ChatTodoCheck, ChatTodoItem, ChatTodoResult } from '../../lib/chat-api.ts'
import { readThreadTodoItem } from '../../lib/chat-api.ts'
import { elapsedLabel } from '../../lib/elapsed.ts'
import { useNow } from '../../lib/use-now.ts'
import { useThreadSnapshot } from '../../lib/use-thread-snapshot.ts'

/** The mark an item wears: filled for done, half for the work in hand, a warning for blocked, hollow for pending. */
const GLYPH: Readonly<Record<ChatTodoItem['status'], string>> = {
  pending: '○',
  in_progress: '◐',
  blocked: '⚠',
  done: '✓',
}

const label = (status: ChatTodoItem['status']): string => status.replace('_', ' ')

const exitLabel = (exitCode: number | null): string => exitCode === null ? 'no exit code' : `exit ${String(exitCode)}`

/** One check's verdict as a line: the name, whether it passed, and the evidence the stream frame carries. */
function checkLine(check: ChatTodoCheck, result: ChatTodoResult | undefined, now: number): string {
  if (result === undefined) return `${check.name} · not run`
  if (result.passed) return `${check.name} · passed · ${elapsedLabel(now - result.at)} ago`

  return `${check.name} · failed · ${exitLabel(result.exitCode)} · ${elapsedLabel(result.durationMs)}`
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

/** One item, its checks, and the sub agents started for it. Output is fetched the first time the row is opened. */
function TodoRow({
  item,
  outputs,
  delegations,
  now,
  onExpand,
}: {
  readonly item: ChatTodoItem
  readonly outputs: Readonly<Record<string, string>> | undefined
  readonly delegations: readonly ChatDelegation[]
  readonly now: number
  readonly onExpand: () => void
}) {
  const checks = item.checks.map((check) => ({
    check,
    result: item.results[check.name],
  }))
  const failed = checks.filter(({ result }) => result !== undefined && !result.passed)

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
            {label(item.status)}{checks.length === 0 ? '' : ` · ${String(checks.length)} check${checks.length === 1 ? '' : 's'}`}
          </span>
        </summary>
        <div className="mt-2 flex flex-col gap-1.5 text-[11px] text-muted-foreground">
          {item.detail === '' ? null : <p className="whitespace-pre-wrap break-words">{item.detail}</p>}
          {checks.map(({ check, result }) => (
            <div key={check.name} className="flex min-w-0 flex-col gap-1">
              <p className={result !== undefined && !result.passed ? 'text-destructive' : undefined}>
                {checkLine(check, result, now)}
              </p>
              {result !== undefined && !result.passed && outputs?.[check.name] !== undefined ? (
                <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded-sm bg-muted p-2 font-mono">
                  {outputs[check.name]}
                </pre>
              ) : null}
            </div>
          ))}
          {failed.length > 0 && outputs === undefined ? (
            <p>Open the row for the failing output.</p>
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

  // Check ages move on their own; half a minute is enough for "2m ago" to stay honest without a re-render per second.
  const now = useNow(true, 30_000)
  const todos = state.todos
  const visibleError = error !== null && error.threadId === threadId ? error.message : null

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
          />
        ))
      )}
    </div>
  )
}
