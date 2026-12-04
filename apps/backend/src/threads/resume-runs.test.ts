import { BACKGROUND_CONTEXT as CONTEXT } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai/models'
import { fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai/providers/faux'
import type { FauxResponseFactory } from '@earendil-works/pi-ai/providers/faux'
import { Harness, LiveDoc, MemoryStorage, createRegistry } from '@earendil-works/pi-durable'
import type { Conversation, Storage, Submission } from '@earendil-works/pi-durable'
import { describe, expect, it } from 'vitest'

import { EMPTY_APPROVAL_POLICY } from '../approvals/policy.js'
import { silentLogger } from '../logger.js'
import type { Workspace } from '../workspaces/workspace-repository.js'
import { resumeInterruptedRuns } from './resume-runs.js'
import type { StopRecord } from './stop-reason.js'
import type { StopReasonRepository } from './stop-reason-repository.js'
import type { ChatThread } from './thread-repository.js'

const THREAD_ID = '2f1c1f9e-3f6d-4b0a-9d1e-1a2b3c4d5e6f'
const WORKSPACE_ID = '3b2c1d4e-5f6a-4b8c-9d0e-1f2a3b4c5d6e'

/**
 * Whether a run a restart cut off is picked up again, over a real pi-durable Harness: the run is started against a model
 * that holds its request open, the harness is closed mid-request, and the reopened one is handed to the pass. Nothing is
 * mocked inside durable, because "the run was in flight" is durable's own task state and not something a double could
 * say honestly.
 */

/** `MemoryStorage` outlives a `Harness.close()`; only the storage's own close is intercepted, so a reopen finds the log. */
const persistentMemory = (): { storage: Storage; close: () => Promise<void> } => {
  const memory = new MemoryStorage()
  const storage = new Proxy(memory, {
    get(target, property, receiver) {
      if (property === 'close') return async () => undefined
      const value: unknown = Reflect.get(target, property, receiver)

      return typeof value === 'function' ? value.bind(target) : value
    },
  })

  return { storage, close: async () => memory.close(CONTEXT) }
}

/** Holds the first request until the harness that made it is closed, which is what a restart does to a run. */
const heldRequest = (onStart: () => void): FauxResponseFactory =>
  async (_context, options) => {
    onStart()
    await new Promise<void>((resolve) => {
      if (options?.signal?.aborted === true) {
        resolve()

        return
      }
      options?.signal?.addEventListener('abort', () => resolve(), { once: true })
    })

    return fauxAssistantMessage('the request the restart cut off')
  }

const thread = (conversationId: number): ChatThread => ({
  id: THREAD_ID,
  title: null,
  titleSource: 'auto',
  autoTitleEntryId: null,
  workspaceId: WORKSPACE_ID,
  agentId: '4c3d2e5f-6a7b-4c9d-8e1f-2a3b4c5d6e7f',
  durableConversationId: conversationId,
  overrides: { credentialId: null, modelId: null, thinkingLevel: null },
  projectId: null,
  areaId: null,
  environmentId: null,
  archivedAt: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
})

const workspace = (): Workspace => ({
  id: WORKSPACE_ID,
  name: 'Default',
  description: '',
  isDefault: true,
  allowAll: false,
  archivedAt: null,
  position: 0,
  approvalPolicy: EMPTY_APPROVAL_POLICY,
  createdAt: new Date(0),
  updatedAt: new Date(0),
})

const memoryOf = (records: { threadId: string; record: StopRecord }[]): StopReasonRepository => ({
  read: async () => undefined,
  record: async (threadId, record) => {
    records.push({ threadId, record })
  },
  clear: async () => undefined,
})

interface Fixture {
  readonly faux: ReturnType<typeof fauxProvider>
  readonly conversation: Conversation
  /** The handle the cut-off run was started with: a submission is reacquired by its id after a reopen. */
  readonly submission: Submission
  readonly records: { threadId: string; record: StopRecord }[]
  readonly harness: () => Harness
  readonly close: () => Promise<void>
}

/** Start a run and cut it off by closing the harness under it, so the reopened log holds an interrupted run. */
const interrupted = async (): Promise<Fixture> => {
  const faux = fauxProvider({ provider: 'faux', models: [{ id: 'worker' }] })
  const models = createModels()
  models.setProvider(faux.provider)
  const registry = createRegistry()
  const persisted = persistentMemory()
  const open = (): Promise<Harness> => Harness.open(persisted.storage, { models, registry }, CONTEXT)

  let harness = await open()
  const conversation = await harness.createConversation(
    { ownership: { kind: 'ownerless' }, agent: { model: { provider: 'faux', modelId: 'worker' }, thinkingLevel: 'off' } },
    CONTEXT,
  )
  let announce = (): void => {}
  const started = new Promise<void>((resolve) => {
    announce = resolve
  })
  faux.setResponses([
    heldRequest(announce),
    () => fauxAssistantMessage('the answer after the restart'),
  ])
  const submission = await conversation.submit({ type: 'input', content: 'start' }, CONTEXT)
  await started
  await harness.close(CONTEXT)

  const records: { threadId: string; record: StopRecord }[] = []
  harness = await open()

  return {
    faux,
    conversation,
    submission,
    records,
    harness: () => harness,
    close: async () => {
      await harness.close(CONTEXT)
      await persisted.close()
    },
  }
}

describe('resumeInterruptedRuns', () => {
  it('picks up a run a restart cut off, and says so', async () => {
    const fixture = await interrupted()
    try {
      const conversationId = Number(fixture.conversation.id)
      const harness = fixture.harness()
      const outcomes = await resumeInterruptedRuns({
        harness,
        threads: {
          find: async () => thread(conversationId),
          findByConversation: async (id) => (id === conversationId ? thread(conversationId) : undefined),
        },
        delegations: { findByChildConversation: async () => undefined },
        workspaces: { find: async () => workspace() },
        stopReasons: memoryOf(fixture.records),
        log: silentLogger,
      })

      expect(outcomes).toEqual([{ conversationId, threadId: THREAD_ID, resumed: true, reason: null }])
      expect(fixture.records).toEqual([
        { threadId: THREAD_ID, record: { kind: 'restarted', resumed: true, detail: null } },
      ])

      // Resumed means the run actually finishes: durable sent the request again and the model answered it.
      const resumed = await harness.submission(fixture.submission.id, CONTEXT)
      await expect(resumed?.wait(CONTEXT)).resolves.toMatchObject({ status: 'done' })
      const live = await harness.snapshot(LiveDoc, fixture.conversation.id, CONTEXT)
      expect(live?.run).toBeUndefined()
      expect(live?.runFailure).toBeUndefined()
    } finally {
      await fixture.close()
    }
  }, 20_000)

  it('ends a run whose thread is gone instead of leaving it hanging', async () => {
    const fixture = await interrupted()
    try {
      const conversationId = Number(fixture.conversation.id)
      const harness = fixture.harness()
      const outcomes = await resumeInterruptedRuns({
        harness,
        threads: { find: async () => undefined, findByConversation: async () => undefined },
        delegations: { findByChildConversation: async () => undefined },
        workspaces: { find: async () => workspace() },
        stopReasons: memoryOf(fixture.records),
        log: silentLogger,
      })

      expect(outcomes).toEqual([
        { conversationId, threadId: null, resumed: false, reason: 'its thread is gone' },
      ])
      // Nothing to attach the reason to: there is no thread for the pane to show it under.
      expect(fixture.records).toEqual([])

      // Ended cleanly: the run is durable's `aborted`, which is how a stop Cake performed reads, and its input settled.
      const resumed = await harness.submission(fixture.submission.id, CONTEXT)
      await expect(resumed?.wait(CONTEXT)).resolves.toMatchObject({ status: 'unanswered' })
      const live = await harness.snapshot(LiveDoc, fixture.conversation.id, CONTEXT)
      expect(live?.run).toBeUndefined()
      expect(live?.runFailure).toMatchObject({ reason: 'aborted' })
    } finally {
      await fixture.close()
    }
  }, 20_000)

  it('records why an archived thread’s run could not go on', async () => {
    const fixture = await interrupted()
    try {
      const conversationId = Number(fixture.conversation.id)
      const outcomes = await resumeInterruptedRuns({
        harness: fixture.harness(),
        threads: {
          find: async () => ({ ...thread(conversationId), archivedAt: new Date(0) }),
          findByConversation: async () => ({ ...thread(conversationId), archivedAt: new Date(0) }),
        },
        delegations: { findByChildConversation: async () => undefined },
        workspaces: { find: async () => workspace() },
        stopReasons: memoryOf(fixture.records),
        log: silentLogger,
      })

      expect(outcomes).toEqual([
        { conversationId, threadId: THREAD_ID, resumed: false, reason: 'the thread was archived' },
      ])
      expect(fixture.records).toEqual([
        { threadId: THREAD_ID, record: { kind: 'restarted', resumed: false, detail: 'the thread was archived' } },
      ])
    } finally {
      await fixture.close()
    }
  }, 20_000)

  it('resumes a sub agent’s conversation through the thread that delegated to it', async () => {
    const fixture = await interrupted()
    try {
      const conversationId = Number(fixture.conversation.id)
      const outcomes = await resumeInterruptedRuns({
        harness: fixture.harness(),
        // A child conversation has no thread row: only the delegation names the thread it belongs to.
        threads: { find: async () => thread(conversationId), findByConversation: async () => undefined },
        delegations: { findByChildConversation: async () => ({ parentThreadId: THREAD_ID }) },
        workspaces: { find: async () => workspace() },
        stopReasons: memoryOf(fixture.records),
        log: silentLogger,
      })

      expect(outcomes).toEqual([{ conversationId, threadId: null, resumed: true, reason: null }])
      // One reason per thread, and this conversation has none of its own: its pane shows the child's live state.
      expect(fixture.records).toEqual([])
    } finally {
      await fixture.close()
    }
  }, 20_000)

  it('finds nothing to do in a log no restart interrupted, and starts the scheduler anyway', async () => {
    const faux = fauxProvider({ provider: 'faux', models: [{ id: 'worker' }] })
    const models = createModels()
    models.setProvider(faux.provider)
    const memory = new MemoryStorage()
    const harness = await Harness.open(memory, { models, registry: createRegistry() }, CONTEXT)
    try {
      let resumes = 0
      const counting: Pick<Harness, 'inspect' | 'conversation' | 'resume'> = {
        inspect: (context) => harness.inspect(context),
        conversation: (id, context) => harness.conversation(id, context),
        resume: () => {
          resumes += 1
        },
      }
      const outcomes = await resumeInterruptedRuns({
        harness: counting,
        threads: { find: async () => undefined, findByConversation: async () => undefined },
        delegations: { findByChildConversation: async () => undefined },
        workspaces: { find: async () => undefined },
        stopReasons: memoryOf([]),
        log: silentLogger,
      })

      expect(outcomes).toEqual([])
      // Due sleeps and queued work of a process that is gone need the scheduler too, so an empty pass still starts it.
      expect(resumes).toBe(1)
    } finally {
      await harness.close(CONTEXT)
      await memory.close(CONTEXT)
    }
  })
})
