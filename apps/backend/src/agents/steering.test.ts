import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai/models'
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux'
import type { FauxResponseFactory } from '@earendil-works/pi-ai/providers/faux'
import { Harness, MemoryStorage, createRegistry, defineExtension, defineTool } from '@earendil-works/pi-durable'
import { describe, expect, it } from 'vitest'

import { chatMessages } from '../agent.js'
import { submitOrSteer, steerSubmission } from './steering.js'
import { reminderOf, turnSubmission } from './turn-reminder.js'

const CONTEXT = BACKGROUND_CONTEXT

/** The reminder of the turn being steered: a steer carries none, so it is never sent twice. */
const REMINDER = 'Cake appends this to every message you answer. The user did not write it.\n\nYou are terse.'

/** A promise the test opens by hand, so a tool can hold a round open until the steer has been admitted. */
const deferred = (): { promise: Promise<void>; open: () => void } => {
  const { promise, resolve } = Promise.withResolvers<void>()

  return { promise, open: () => { resolve() } }
}

/** The text blocks of one request's newest user message: the words the model reads, and any reminder after them. */
const lastUserText = (context: Parameters<FauxResponseFactory>[0]): string[] => {
  const last = context.messages.findLast((message) => message.role === 'user')
  if (last === undefined || last.role !== 'user') return []

  return typeof last.content === 'string'
    ? [last.content]
    : last.content.flatMap((block) => (block.type === 'text' ? [block.text] : []))
}

describe('steerSubmission', () => {
  it('carries the words alone, and lets durable refuse it when no run is in flight', () => {
    expect(steerSubmission('look at the other file')).toEqual({
      type: 'input',
      content: 'look at the other file',
      whenBusy: 'steer',
      whenIdle: 'reject',
    })
  })
})

describe('submitOrSteer', () => {
  it('propagates a failure that is not the conversation being idle', async () => {
    const failed = new Error('the log is gone')

    await expect(
      submitOrSteer({ submit: async () => { throw failed } }, 'hello', REMINDER, CONTEXT),
    ).rejects.toThrow(failed)
  })
})

/** A real harness over memory: what a steer does to a run in flight is durable's behaviour, not a Cake stub's. */
describe('a message sent while the agent is working', () => {
  it('steers the run in flight instead of waiting for its answer', async () => {
    const faux = fauxProvider({ provider: 'faux', models: [{ id: 'parent' }] })
    const models = createModels()
    models.setProvider(faux.provider)

    // A tool holds the first round open, which is the window a person typing would be in: the run is working, so the
    // message has somewhere to steer into.
    const started = deferred()
    const gate = deferred()
    const holding = defineTool({
      name: 'hold',
      description: 'Holds the round open until the test lets go.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      replay: 'safe',
      async execute() {
        started.open()
        await gate.promise

        return { output: [{ type: 'text', text: 'held' }] }
      },
    })
    const registry = createRegistry()
    registry.install(defineExtension({ name: 'test-tools', tools: [holding] }))

    const memory = new MemoryStorage()
    const harness = await Harness.open(memory, { models, registry }, CONTEXT)
    try {
      const conversation = await harness.createConversation(
        {
          ownership: { kind: 'ownerless' },
          agent: { model: { provider: 'faux', modelId: 'parent' }, thinkingLevel: 'low' },
        },
        CONTEXT,
      )

      const requests: string[][] = []
      const capture = (context: Parameters<FauxResponseFactory>[0]) => {
        requests.push(lastUserText(context))

        return fauxAssistantMessage('done')
      }
      faux.setResponses([
        () => fauxAssistantMessage(fauxToolCall('hold', {}), { stopReason: 'toolUse' }),
        capture,
      ])

      const run = await conversation.submit(turnSubmission('first', REMINDER), CONTEXT)
      // The tool round has started; a message typed now arrives while the run is working.
      await started.promise
      // Admitted while the round is still open: that is the whole point of the steer.
      const steered = await submitOrSteer(conversation, 'look at the other file', REMINDER, CONTEXT)
      expect(steered.steered).toBe(true)
      gate.open()
      await run.wait(CONTEXT)

      // One request after the tool round, and the steer is already its input: the run in flight read it before it
      // answered. A follow-up instead lands only at the answer, which would take a third request (and a second run).
      expect(requests).toEqual([['look at the other file']])

      // The transcript shows the steer as an ordinary user line with no reminder row: the model already has the turn's.
      const page = await conversation.entries({ order: 'ascending' }, 50, undefined, CONTEXT)
      const lines = chatMessages(page.items)
      expect(lines.find((line) => line.text === 'look at the other file')).toMatchObject({
        role: 'user',
        blocks: [{ type: 'text', text: 'look at the other file' }],
      })
      expect(lines.filter((line) => line.role === 'user').map((line) => line.reminder ?? null))
        .toEqual([REMINDER, null])
    } finally {
      await harness.close(CONTEXT)
      await memory.close(CONTEXT)
    }
  }, 20_000)

  it('is an ordinary turn with its reminder when no run is in flight', async () => {
    const faux = fauxProvider({ provider: 'faux', models: [{ id: 'parent' }] })
    const models = createModels()
    models.setProvider(faux.provider)

    const memory = new MemoryStorage()
    const harness = await Harness.open(memory, { models, registry: createRegistry() }, CONTEXT)
    try {
      const conversation = await harness.createConversation(
        {
          ownership: { kind: 'ownerless' },
          agent: { model: { provider: 'faux', modelId: 'parent' }, thinkingLevel: 'low', tools: [] },
        },
        CONTEXT,
      )
      const requests: string[][] = []
      const capture = (context: Parameters<FauxResponseFactory>[0]) => {
        requests.push(lastUserText(context))

        return fauxAssistantMessage('done')
      }
      faux.setResponses([capture])

      const { submission, steered } = await submitOrSteer(conversation, 'hello', REMINDER, CONTEXT)
      expect(steered).toBe(false)
      await submission.wait(CONTEXT)

      // The steer was refused with `ConversationIdle` and written nowhere, so the turn still carries its reminder.
      expect(requests).toEqual([['hello', REMINDER]])

      const page = await conversation.entries({ order: 'ascending' }, 50, undefined, CONTEXT)
      const user = page.items.find((entry) => entry.kind === 'cake.turn')
      expect(reminderOf(user?.data)).toBe(REMINDER)
    } finally {
      await harness.close(CONTEXT)
      await memory.close(CONTEXT)
    }
  }, 20_000)
})
