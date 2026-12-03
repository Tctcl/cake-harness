import { BACKGROUND_CONTEXT as CONTEXT } from '@earendil-works/chord/context'
import type { Conversation, ConversationId, Harness, HarnessInspection } from '@earendil-works/pi-durable'

import type { DelegationRecord } from '../delegations/delegation-repository.js'
import type { Logger } from '../logger.js'
import type { Workspace } from '../workspaces/workspace-repository.js'
import type { ChatThread } from './thread-repository.js'
import type { StopReasonRepository } from './stop-reason-repository.js'

/**
 * Continue the runs a restart cut off, and end the ones Cake cannot honestly continue.
 *
 * Durable keeps the work: every task a crash, an eviction or a close interrupted is still live after the storage is
 * reopened, and `Harness.resume()` picks it up. What durable cannot decide is whether Cake's side of that run still
 * exists — the thread row the workspace, the agent and the container are resolved through — so this pass decides per
 * conversation first, ends what cannot continue, and only then starts the scheduler.
 *
 * A tool call interrupted mid-flight is not a refusal: durable hands the model an `interrupted` result for a call it may
 * not replay, and abandons the nested calls of a tool that is not replay-safe. A parked call (an `ask_user` question, an
 * approval gate) survives a restart without being interrupted at all, so it is not a cut-off run either.
 */

/**
 * A conversation with work the last process did not finish. Tasks the scheduler already marked
 * `abortReason: "restart"` are someone else's cleanup — it aborts them itself, with everything they own, before any of
 * it runs again — so they are not a decision this pass has to make.
 */
export const interruptedConversations = (inspection: HarnessInspection): ConversationId[] => [
  ...new Set(
    inspection.tasks
      .filter((task) => task.state.kind === 'pending' && task.record.abortReason === undefined)
      .map((task) => task.record.conversationId),
  ),
]

/**
 * Why a cut-off run cannot be picked up again, in the words the banner shows, or null when it can. The run itself needs
 * nothing from the conversation's rows, but every tool call resolves its environment through them
 * (`HarnessOptions.env`: conversation → thread → workspace → container), and a thread nobody can open again has no
 * business running.
 *
 * `thread` is the thread that governs the conversation: its own, or, for a sub agent's child conversation, the one that
 * delegated to it — a child has no thread row of its own and must not be refused for it. A container is not a refusal
 * either: `EnvironmentApi.start()` brings a stopped or removed one back before the first tool call, and a tool that
 * cannot reach one answers with an error result the model reads.
 */
export const refusalOf = (
  thread: Pick<ChatThread, 'archivedAt'> | undefined,
  workspace: Pick<Workspace, 'archivedAt'> | undefined,
): string | null => {
  if (thread === undefined) return 'its thread is gone'
  if (thread.archivedAt !== null) return 'the thread was archived'
  if (workspace === undefined) return 'its workspace is gone'
  if (workspace.archivedAt !== null) return 'the workspace was archived'

  return null
}

/** What the pass did with one conversation, for the boot log and for the reason the pane reads. */
export interface ResumeOutcome {
  readonly conversationId: number
  readonly threadId: string | null
  readonly resumed: boolean
  /** Why it was not picked up again; null when it was. */
  readonly reason: string | null
}

export interface ResumeDeps {
  readonly harness: Pick<Harness, 'inspect' | 'conversation' | 'resume'>
  readonly threads: {
    find(id: string): Promise<ChatThread | undefined>
    findByConversation(durableConversationId: number): Promise<ChatThread | undefined>
  }
  readonly delegations: {
    findByChildConversation(conversationId: number): Promise<Pick<DelegationRecord, 'parentThreadId'> | undefined>
  }
  readonly workspaces: { find(id: string): Promise<Workspace | undefined> }
  readonly stopReasons: StopReasonRepository
  readonly log: Logger
}

/** The decision for one conversation, made before anything is written or resumed. */
interface Verdict {
  readonly outcome: ResumeOutcome
  readonly conversation: Conversation | undefined
}

export const resumeInterruptedRuns = async (deps: ResumeDeps): Promise<readonly ResumeOutcome[]> => {
  const inspection = await deps.harness.inspect(CONTEXT)
  const interrupted = interruptedConversations(inspection)
  if (interrupted.length === 0) {
    // Not a no-op: due sleeps and queued work of a process that is gone need the scheduler too.
    deps.harness.resume()

    return []
  }

  // Every verdict first, then the writes: `Conversation.abort()` enables scheduling, so deciding while it runs would let
  // a conversation this pass is about to end take a step first. Reads only, up to the first abort.
  const verdicts: Verdict[] = []
  for (const conversationId of interrupted) {
    const id = Number(conversationId)
    // A sub agent's conversation has no thread of its own: the delegation says which thread it belongs to, and that
    // thread's workspace is what its tool calls resolve. Nothing is recorded for it — its own pane reads the child's
    // live state, and the reason table is one row per thread.
    const own = await deps.threads.findByConversation(id)
    const delegation = own === undefined ? await deps.delegations.findByChildConversation(id) : undefined
    const governing = own ?? (delegation === undefined ? undefined : await deps.threads.find(delegation.parentThreadId))
    const workspace =
      governing === undefined ? undefined : await deps.workspaces.find(governing.workspaceId)
    const reason = refusalOf(governing, workspace)
    verdicts.push({
      conversation: await deps.harness.conversation(conversationId, CONTEXT),
      outcome: { conversationId: id, threadId: own?.id ?? null, resumed: reason === null, reason },
    })
  }

  const ending = verdicts.filter((verdict) => verdict.outcome.resumed === false)
  const continuing = verdicts.filter((verdict) => verdict.outcome.resumed)

  // Ended in one go, so no conversation waits a whole abort behind another. An abort withdraws the inputs still queued,
  // commits the answer written so far and leaves the conversation idle, which is what "ended cleanly" means here.
  await Promise.all(
    ending.map(async (verdict) => {
      const { conversationId, threadId, reason } = verdict.outcome
      try {
        await verdict.conversation?.abort(CONTEXT)
      } catch (error) {
        // One conversation that refuses to stop must not keep the others from being resumed.
        deps.log.error({ conversationId, err: error }, 'could not end a run a restart interrupted')

        return
      }
      if (threadId !== null) {
        await deps.stopReasons.record(threadId, { kind: 'restarted', resumed: false, detail: reason })
      }
    }),
  )

  for (const verdict of continuing) {
    const { threadId } = verdict.outcome
    if (threadId !== null) {
      await deps.stopReasons.record(threadId, { kind: 'restarted', resumed: true, detail: null })
    }
  }

  // Now that every run that may continue is the only one still live, let the scheduler pick them up.
  deps.harness.resume()

  return verdicts.map((verdict) => verdict.outcome)
}
