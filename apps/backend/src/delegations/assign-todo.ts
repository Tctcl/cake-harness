import type { ConversationTodosRepository, TodoStatus } from '../threads/conversation-todos.js'
import { TODO_OUTCOME_LIMIT } from '../threads/conversation-todos.js'
import type { DelegationRepository, DelegationStatus, StartDelegation } from './delegation-repository.js'

/**
 * What a sub agent's state says about the item it owns, or undefined when it says nothing: a child that finished its
 * task has not produced the evidence `todo_complete` looks for, so completion is never the delegation's to give.
 */
export const todoStatusOf = (status: DelegationStatus): 'in_progress' | 'blocked' | undefined => {
  switch (status) {
    case 'running':
      return 'in_progress'
    case 'failed':
      return 'blocked'
    case 'done':
      return undefined
  }
}

/**
 * The item's status once its assignee is taken into account. A done item stays done: nothing a sub agent does un-finishes
 * work the harness has already verified.
 */
export const statusWithAssignee = (current: TodoStatus, status: DelegationStatus | undefined): TodoStatus => {
  if (current === 'done') return current

  return status === undefined ? current : todoStatusOf(status) ?? current
}

/** Why an item is blocked, in the words the panel and the reminder show: the child failed and this is what it said. */
const failureNote = (name: string, reason: string): string => {
  const text = `Sub agent ${name} failed: ${reason.trim()}`

  return text.length <= TODO_OUTCOME_LIMIT ? text : `${text.slice(0, TODO_OUTCOME_LIMIT - 1).trimEnd()}…`
}

export interface AssigningDelegationsOptions {
  readonly delegations: Pick<DelegationRepository, 'start' | 'finish' | 'find'>
  readonly todos: Pick<ConversationTodosRepository, 'assign'>
  /** A failure to write the item must not fail the delegation it describes, so it is logged and dropped. */
  readonly report?: ((error: unknown) => void) | undefined
}

/**
 * The delegation lifecycle as a todo item feels it. A delegation started for an item puts that item under the child and
 * in progress; one that fails blocks it with the reason; one that finishes leaves it in progress, because the evidence
 * `todo_complete` looks for is the agent's to produce. The write is a no-op for a delegation without an item, and for an
 * item that is already done, which is what lets this wrap the repository without a second reader of the list.
 *
 * Installed where the delegate tool's repository is built, so `delegate` itself only ever sees a `DelegationRepository`.
 */
export const assigningDelegations = (
  options: AssigningDelegationsOptions,
): Pick<DelegationRepository, 'start' | 'finish' | 'find'> => {
  const report = options.report ?? (() => {})
  const settle = async (work: () => Promise<unknown>): Promise<void> => {
    try {
      await work()
    } catch (error) {
      report(error)
    }
  }

  return {
    find: async (id) => await options.delegations.find(id),

    async start(input: StartDelegation): Promise<void> {
      await options.delegations.start(input)
      const itemId = input.todoItemId
      // Checked here rather than in `delegate`: an item that vanished between the tool's check and the child's start is
      // the same missing link the reminder already shows, not a reason to refuse a delegation that is under way.
      if (itemId === null) return
      await settle(async () => {
        await options.todos.assign(input.parentConversationId, itemId, {
          delegationId: input.id,
          status: 'in_progress',
        })
      })
    },

    async finish(id: string, status: Exclude<DelegationStatus, 'running'>, resultSummary: string): Promise<void> {
      await options.delegations.finish(id, status, resultSummary)
      const next = todoStatusOf(status)
      if (next === undefined) return
      await settle(async () => {
        const record = await options.delegations.find(id)
        if (record === undefined || record.todoItemId === null) return
        await options.todos.assign(record.parentConversationId, record.todoItemId, {
          delegationId: id,
          status: next,
          ...(status === 'failed' ? { outcome: failureNote(record.subagentName, resultSummary) } : {}),
        })
      })
    },
  }
}
