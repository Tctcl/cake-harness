import type { ChatTodoList } from '../../lib/chat-api.ts'
import { useThreadSnapshot } from '../../lib/use-thread-snapshot.ts'

/** `3/7 done · 1 failing check · Fix ERC wiring`: the one line a conversation's list gets above the composer. */
const todoProgressLine = (todos: ChatTodoList): string => {
  const current = todos.items.find((item) => item.status === 'in_progress')
  const parts = [`${String(todos.done)}/${String(todos.total)} done`]
  if (todos.failingChecks > 0) {
    parts.push(`${String(todos.failingChecks)} failing ${todos.failingChecks === 1 ? 'check' : 'checks'}`)
  }
  if (current !== undefined) parts.push(current.title)

  return parts.join(' · ')
}

/**
 * The list's summary above the composer, right-aligned in the row the pane already reserves. It renders nothing for an
 * empty list, so a conversation that never uses todos reads exactly as it did before, and it never shifts the textarea.
 */
export function TodoProgress({
  threadId,
  onOpen,
}: {
  readonly threadId: string | null
  readonly onOpen?: (() => void) | undefined
}) {
  const state = useThreadSnapshot(threadId)
  if (state.todos.total === 0) return null
  const line = todoProgressLine(state.todos)

  return (
    <div className="flex justify-end px-4">
      <button
        type="button"
        className="max-w-full truncate text-xs text-muted-foreground hover:text-foreground"
        title="Open the Todos tab"
        onClick={onOpen}
      >
        {line}
      </button>
    </div>
  )
}
