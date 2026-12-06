import { BACKGROUND_CONTEXT as CONTEXT } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai/models'
import { fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai/providers/faux'
import { Harness, MemoryStorage, createRegistry } from '@earendil-works/pi-durable'
import type { Conversation } from '@earendil-works/pi-durable'
import { describe, expect, it, vi } from 'vitest'

import { chatMessages } from '../agent.js'
import { DEFAULT_AGENT_ID } from '../agents/defaults.js'
import type { BackgroundModelChain } from '../background/model-chain.js'
import { completeWithBackgroundChain } from '../background/model-chain.js'
import { createBackgroundRunLog } from '../background/run-log.js'
import { silentLogger } from '../logger.js'
import { createHarnessTelemetry } from '../telemetry/emitter.js'
import { createTurnTelemetry } from '../telemetry/turns.js'
import { openTestDatabase } from '../test/postgres/database.js'
import { AutoTitles, titleTranscript } from './auto-title.js'
import { ensureLocalUser } from './local-user.js'
import { ThreadRepository } from './thread-repository.js'
import { createTitleOnRunEnd } from './title-on-run-end.js'

/**
 * Automatic titles are started by the run's end, not by a stream watcher: `telemetry/turns.ts` already reads `pi.live`
 * for every harness, so a run that ends with nobody watching is titled too. Every case here answers on a faux model with
 * **no watch open at all**, which is what the old watcher-based trigger could not do.
 *
 * The conversation lives in durable's memory storage; the thread row and the run-end path are the real ones.
 * `DATABASE_URL` must point at a disposable database whose user may create databases; without it this file reports
 * nothing.
 */
const url = process.env['DATABASE_URL']

const MODEL_ID = 'faux-title-model'
const THREAD_TITLE = 'Run end titles'

interface Fixture {
  readonly conversation: Conversation
  readonly threadId: string
  /** How often the job asked for the install's settings: proof the job ran, whether or not it called a model. */
  readonly settingsReads: () => number
  /** Model calls the title job made, which must stay at zero when it has nothing to do. */
  readonly titleCalls: () => number
  /** One answered turn, the way the product's `submit` produces one. */
  readonly answer: (text?: string) => Promise<void>
  readonly title: () => Promise<string | null | undefined>
  readonly close: () => Promise<void>
}

if (url === undefined) {
  describe.skip('automatic titles from a run’s end (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const fixture = async (options: {
    /** A title the person typed, which automation must never replace. */
    readonly userTitle?: string
    readonly chain?: BackgroundModelChain
  } = {}): Promise<Fixture> => {
    const opened = await openTestDatabase({ max: 2 })
    const { pool, schema } = opened.database
    const ownerId = await ensureLocalUser(pool, schema)
    const threads = new ThreadRepository(pool, schema)

    // Two faux providers on purpose: the conversation's own answer and the title's completion are separate calls, and
    // sharing one queue would make the case depend on which of them is served first.
    const conversationModels = createModels()
    const faux = fauxProvider({ provider: 'router', models: [{ id: MODEL_ID }] })
    conversationModels.setProvider(faux.provider)
    const titleModels = createModels()
    const titleFaux = fauxProvider({ provider: 'router', models: [{ id: MODEL_ID }] })
    titleModels.setProvider(titleFaux.provider)
    titleFaux.setResponses([fauxAssistantMessage(THREAD_TITLE)])

    const memory = new MemoryStorage()
    const harness = await Harness.open(memory, { models: conversationModels, registry: createRegistry() }, CONTEXT)
    const telemetry = createHarnessTelemetry({
      store: pool,
      schema,
      log: silentLogger,
      flushMs: 3_600_000,
    })
    const runEnd = createTitleOnRunEnd(silentLogger)
    const turns = createTurnTelemetry({
      telemetry,
      log: silentLogger,
      onRunFinished: (conversationId) => runEnd.onRunFinished(conversationId),
    })
    turns.observe(harness)

    const conversation = await harness.createConversation(
      {
        ownership: { kind: 'ownerless' },
        agent: { model: { provider: 'router', modelId: MODEL_ID }, thinkingLevel: 'off', tools: [] },
      },
      CONTEXT,
    )
    const created = await threads.create(ownerId, Number(conversation.id), { projectId: null, agentId: DEFAULT_AGENT_ID })
    if (options.userTitle !== undefined) await threads.rename(created.id, options.userTitle)

    const chain = options.chain ?? [{ modelId: MODEL_ID, thinkingLevel: 'off' }]
    // The product's own wrapper, on the case's database: a job's outcome is a row, and the test reads the title it writes.
    const runs = createBackgroundRunLog({ store: pool, schema, log: silentLogger })
    let settingsReads = 0
    let titleCalls = 0
    const titles = new AutoTitles({
      threads,
      settings: {
        currentSettings: async () => {
          settingsReads += 1
          return { backgroundModel: chain }
        },
      },
      // The product's own reader: the newest text-bearing entries of the durable conversation.
      readTranscript: async () => {
        const page = await conversation.entries({ order: 'descending' }, 200, undefined, CONTEXT)

        return titleTranscript(chatMessages(page.items.toReversed()))
      },
      complete: async (modelChain, context, sessionId) => {
        titleCalls += 1
        return await completeWithBackgroundChain(titleModels, modelChain, context, sessionId)
      },
      runs,
    })
    runEnd.attach({ titles, threads })

    let closed: Promise<void> | undefined

    return {
      conversation,
      threadId: created.id,
      settingsReads: () => settingsReads,
      titleCalls: () => titleCalls,
      answer: async (text = 'write a haiku about the sea') => {
        faux.setResponses([fauxAssistantMessage('the sea at night, answered')])
        const submission = await conversation.submit({ type: 'input', content: text }, CONTEXT)
        await submission.wait(CONTEXT)
      },
      title: async () => (await threads.find(created.id))?.title,
      // Idempotent: one case closes the job before its last assertion, and every case closes again on the way out.
      close: async () => {
        closed ??= (async () => {
          await titles.close()
          await telemetry.close()
          await harness.close(CONTEXT)
          await memory.close(CONTEXT)
          await opened.dispose()
        })()
        await closed
      },
    }
  }

  describe('automatic titles from a run’s end', () => {
    it('titles a conversation whose run ended with no stream open', async () => {
      const ready = await fixture()
      try {
        await ready.answer()

        await vi.waitFor(async () => {
          expect(await ready.title()).toBe(THREAD_TITLE)
        })
        expect(ready.titleCalls()).toBe(1)
      } finally {
        await ready.close()
      }
    }, 30_000)

    it('never overwrites a title the person set', async () => {
      const ready = await fixture({ userTitle: 'Mine' })
      try {
        await ready.answer()

        // The job ran — it read the settings — and stopped there: no title, no model call.
        await vi.waitFor(() => {
          expect(ready.settingsReads()).toBeGreaterThan(0)
        })
        // Closing awaits every queued job, so nothing of this run is still on its way when the title is read.
        const title = await ready.title()
        await ready.close()
        expect(title).toBe('Mine')
        expect(ready.titleCalls()).toBe(0)
      } finally {
        await ready.close()
      }
    }, 30_000)

    it('does nothing with no background model configured', async () => {
      const ready = await fixture({ chain: [] })
      try {
        await ready.answer()

        await vi.waitFor(() => {
          expect(ready.settingsReads()).toBeGreaterThan(0)
        })
        expect(ready.titleCalls()).toBe(0)
        expect(await ready.title()).toBeNull()
      } finally {
        await ready.close()
      }
    }, 30_000)
  })
}
