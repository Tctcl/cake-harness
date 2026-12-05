import { describe, expect, it } from 'vitest'

import type { ChatThread, ThreadRepository } from '../threads/thread-repository.js'
import { switchPermissionMode } from './permission-mode-switch.js'
import type { PermissionModeStores } from './permission-mode-switch.js'

const thread = (overrides: Partial<ChatThread> = {}): ChatThread => ({
  id: 'thread-1',
  title: null,
  titleSource: 'auto',
  autoTitleEntryId: null,
  agentId: 'agent-1',
  projectId: null,
  areaId: null,
  environmentId: null,
  durableConversationId: 7,
  permissionMode: 'ask',
  overrides: { modelId: null, thinkingLevel: null },
  archivedAt: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  ...overrides,
})

interface Stores extends PermissionModeStores {
  readonly writes: string[]
  readonly entries: string[]
  readonly approvals: string[]
}

/** The three stores the switch writes through, recording each call so a case can assert what it did *not* write. */
const storesOf = (current: ChatThread | undefined, pending = 0): Stores => {
  const writes: string[] = []
  const entries: string[] = []
  const approvals: string[] = []
  let row = current

  return {
    writes,
    entries,
    approvals,
    threads: {
      find: async () => row,
      setPermissionMode: async (id: string, mode): Promise<ChatThread | undefined> => {
        writes.push(`${id}:${mode}`)
        row = row === undefined ? undefined : { ...row, permissionMode: mode }
        if (row !== undefined && current !== undefined) Object.assign(current, row)

        return row
      },
    } as Pick<ThreadRepository, 'find' | 'setPermissionMode'>,
    record: async (changed, mode) => {
      entries.push(`${changed.id}:${mode}`)
    },
    approvePending: async (changed) => {
      approvals.push(changed.id)

      return pending
    },
  }
}

describe('switching a conversation’s permission mode', () => {
  it('writes the row, then the transcript line, and only then answers what was waiting', async () => {
    const stores = storesOf(thread(), 2)

    await expect(switchPermissionMode(stores, 'thread-1', 'yolo')).resolves.toMatchObject({
      thread: { permissionMode: 'yolo' },
      autoApproved: 2,
    })
    expect(stores.writes).toEqual(['thread-1:yolo'])
    expect(stores.entries).toEqual(['thread-1:yolo'])
    // The calls already parked are approved, because leaving one waiting would be the prompt YOLO promised to skip.
    expect(stores.approvals).toEqual(['thread-1'])
  })

  it('writes nothing when the conversation is already in that mode', async () => {
    const stores = storesOf(thread({ permissionMode: 'yolo' }))

    await expect(switchPermissionMode(stores, 'thread-1', 'yolo')).resolves.toMatchObject({ autoApproved: 0 })
    // No divider for a click that changed nothing, and no second look at what is waiting.
    expect(stores.writes).toEqual([])
    expect(stores.entries).toEqual([])
    expect(stores.approvals).toEqual([])
  })

  it('asks again when it is turned off, without touching calls already answered', async () => {
    const stores = storesOf(thread({ permissionMode: 'yolo' }))

    await expect(switchPermissionMode(stores, 'thread-1', 'ask')).resolves.toMatchObject({
      thread: { permissionMode: 'ask' },
      autoApproved: 0,
    })
    expect(stores.entries).toEqual(['thread-1:ask'])
    expect(stores.approvals).toEqual([])
  })

  it('refuses an archived conversation, and knows nothing of one it cannot find', async () => {
    const archived = storesOf(thread({ archivedAt: new Date(1) }))
    await expect(switchPermissionMode(archived, 'thread-1', 'yolo'))
      .rejects.toMatchObject({ code: 'THREAD_ARCHIVED' })
    expect(archived.writes).toEqual([])

    await expect(switchPermissionMode(storesOf(undefined), 'thread-1', 'yolo')).resolves.toBeUndefined()
  })
})
