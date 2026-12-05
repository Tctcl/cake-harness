import type { ChatThread, ThreadRepository } from '../threads/thread-repository.js'
import { AppError } from '../errors.js'
import type { PermissionMode } from './permission-mode.js'

/**
 * Switch one conversation between asking and not asking. The row is written first and the transcript line after it, for
 * the same reason an agent switch writes its divider once the row already names the new agent: the row is the state,
 * the entry its history. Turning YOLO on then answers whatever the conversation and its sub agents were already waiting
 * on, because leaving a call parked would be the one prompt the mode promised not to show.
 */
export interface PermissionModeStores {
  readonly threads: Pick<ThreadRepository, 'find' | 'setPermissionMode'>
  /** Write the context line, once the row already names the new mode. */
  readonly record: (thread: ChatThread, mode: PermissionMode) => Promise<void>
  /** Approve everything waiting in this conversation and its children; answers how many calls ran unasked. */
  readonly approvePending: (thread: ChatThread) => Promise<number>
}

export interface PermissionModeSwitch {
  readonly thread: ChatThread
  /** How many calls waiting at a gate the switch let through, for a UI that says so. */
  readonly autoApproved: number
}

/**
 * Set the mode of one conversation. `undefined` only when the id is unknown; switching to the mode it already has
 * writes nothing at all, so a repeat of the same click leaves no divider behind.
 */
export const switchPermissionMode = async (
  stores: PermissionModeStores,
  id: string,
  mode: PermissionMode,
): Promise<PermissionModeSwitch | undefined> => {
  const thread = await stores.threads.find(id)
  if (thread === undefined) return undefined
  if (thread.archivedAt !== null) {
    throw new AppError('the thread is archived', { statusCode: 409, code: 'THREAD_ARCHIVED' })
  }
  if (thread.permissionMode === mode) return { thread, autoApproved: 0 }

  const switched = await stores.threads.setPermissionMode(id, mode)
  if (switched === undefined) return undefined
  await stores.record(switched, mode)

  // Turning it off asks again from the next call; the calls already answered stay answered, which is the record's point.
  const autoApproved = mode === 'yolo' ? await stores.approvePending(switched) : 0

  return { thread: switched, autoApproved }
}
