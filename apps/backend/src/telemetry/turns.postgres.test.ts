import { BACKGROUND_CONTEXT as CONTEXT } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai/models'
import { fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai/providers/faux'
import { Harness, MemoryStorage, createRegistry } from '@earendil-works/pi-durable'
import type { Conversation } from '@earendil-works/pi-durable'
import { describe, expect, it, vi } from 'vitest'

import { chatMessages } from '../agent.js'
import { silentLogger } from '../logger.js'
import { createSchema } from '../storage/postgres/schema.js'
import { withTestDatabase } from '../test/postgres/database.js'
import type { TestDatabase } from '../test/postgres/database.js'
import { createHarnessTelemetry } from './emitter.js'
import type { HarnessTelemetry } from './emitter.js'
import { hashOf } from './redact.js'
import { createTurnTelemetry } from './turns.js'

/**
 * The two turn events, on a real run: a faux model answers, so the run is durable's own, and the rows land in a real
 * `harness_events`. The observer reads `pi.live`, which is why the run's end is recorded whether or not a client is
 * watching it — the case does not open a watch at all.
 *
 * `DATABASE_URL` must point at a disposable database whose user may create databases; without it this file reports
 * nothing.
 */
const url = process.env['DATABASE_URL']

/** Text the row must not carry: the only places it exists are the arguments of the call and the prompt. */
const INSTRUCTIONS = 'be terse, and never explain the joke'
const USER_TEXT = 'do the thing, then say nothing at all'

const AGENT_ID = '00000000-0000-4000-8000-0000000000aa'

interface Row {
  readonly kind: string
  readonly conversation_id: string | null
  readonly agent_id: string | null
  readonly turn: number | null
  readonly model: string | null
  readonly outcome: string | null
  readonly duration_ms: number | null
  readonly payload: Record<string, unknown>
}

const rowsOf = async (opened: TestDatabase): Promise<readonly Row[]> => {
  const result = await opened.database.pool.query<Row>(
    `SELECT kind, conversation_id, agent_id, turn, model, outcome, duration_ms, payload
       FROM ${opened.database.schema.tables.harnessEvents} ORDER BY id`,
  )

  return result.rows
}

interface Fixture {
  readonly conversation: Conversation
  readonly telemetry: HarnessTelemetry
  /** The row `submit` writes before the run exists, with the values the real call site passes. */
  readonly start: () => void
  /** One answered turn on the faux model. */
  readonly answer: (text?: string) => Promise<void>
  readonly close: () => Promise<void>
}

if (url === undefined) {
  describe.skip('turn events (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  /** A real harness over memory with a faux model, and the real writer on the case's Postgres. */
  const fixture = async (
    opened: TestDatabase,
    /** A second case writes into a table that is not there, to watch a flush fail under a turn that still succeeds. */
    telemetryOf: HarnessTelemetry = createHarnessTelemetry({
      store: opened.database.pool,
      schema: opened.database.schema,
      log: silentLogger,
      flushMs: 3_600_000,
    }),
  ): Promise<Fixture> => {
    const faux = fauxProvider({ provider: 'faux', models: [{ id: 'cake' }] })
    const models = createModels()
    models.setProvider(faux.provider)
    const memory = new MemoryStorage()
    const harness = await Harness.open(memory, { models, registry: createRegistry() }, CONTEXT)
    const telemetry = telemetryOf
    const turns = createTurnTelemetry({ telemetry, log: silentLogger })
    turns.observe(harness)
    const conversation = await harness.createConversation(
      {
        ownership: { kind: 'ownerless' },
        agent: { model: { provider: 'faux', modelId: 'cake' }, thinkingLevel: 'low', tools: [] },
      },
      CONTEXT,
    )

    return {
      conversation,
      telemetry,
      start: () => {
        turns.started({
          conversationId: Number(conversation.id),
          projectId: null,
          agentId: AGENT_ID,
          model: 'cake',
          provider: 'faux',
          thinkingLevel: 'low',
          permissionMode: 'ask',
          instructions: INSTRUCTIONS,
          append: null,
          tools: ['read', 'bash'],
          features: ['todos'],
          reminderMode: 'full',
          isSteer: false,
          userChars: USER_TEXT.length,
        })
      },
      answer: async (text = 'the answer') => {
        faux.setResponses([() => fauxAssistantMessage(text)])
        const submission = await conversation.submit({ type: 'input', content: USER_TEXT }, CONTEXT)
        await submission.wait(CONTEXT)
      },
      close: async () => {
        await telemetry.close()
        await harness.close(CONTEXT)
        await memory.close(CONTEXT)
      },
    }
  }

  describe('turn events', () => {
    it('records the turn’s start and its end, each with the payload the doc says it carries', async () => {
      await withTestDatabase(async (opened) => {
        const ready = await fixture(opened)
        try {
          ready.start()
          await ready.answer()
          // The start waits for the stored turn ordinal, so both rows land a moment after the answer.
          await vi.waitFor(async () => {
            await ready.telemetry.flush()
            expect((await rowsOf(opened)).map((row) => row.kind)).toEqual(['turn.started', 'turn.finished'])
          })

          const rows = await rowsOf(opened)

          const [started, finished] = rows
          expect(started).toMatchObject({
            conversation_id: String(ready.conversation.id),
            agent_id: AGENT_ID,
            turn: 1,
            model: 'cake',
          })
          expect(started?.payload).toMatchObject({
            provider: 'faux',
            thinkingLevel: 'low',
            permissionMode: 'ask',
            // Digests and sizes, never the prompt: the same prompt is the same hash on the next turn.
            promptHash: hashOf(`${INSTRUCTIONS}\n`),
            appendHash: null,
            appendBytes: 0,
            toolSetHash: hashOf(['bash', 'read'].sort().join('\n')),
            featureSetHash: hashOf('todos'),
            reminderMode: 'full',
            isSteer: false,
            userChars: USER_TEXT.length,
          })

          expect(finished).toMatchObject({
            conversation_id: String(ready.conversation.id),
            agent_id: AGENT_ID,
            turn: 1,
            model: 'cake',
            // A run that answered is `completed`; durable names the failure reason otherwise.
            outcome: 'completed',
          })
          expect(finished?.duration_ms).toBeGreaterThanOrEqual(0)
          expect(finished?.payload).toMatchObject({
            steps: 0,
            toolCalls: 0,
            checksRun: 0,
            checksFailed: 0,
            stopReason: 'completed',
          })

          // Neither the instructions nor the message is anywhere in the table: only hashes, sizes and counts.
          const stored = JSON.stringify(rows)
          expect(stored).not.toContain(INSTRUCTIONS)
          expect(stored).not.toContain(USER_TEXT)
          expect(stored).not.toContain('the answer')
        } finally {
          await ready.close()
        }
      })
    }, 30_000)

    it('keeps counting a conversation’s turns after a restart', async () => {
      await withTestDatabase(async (opened) => {
        const telemetry = createHarnessTelemetry({
          store: opened.database.pool,
          schema: opened.database.schema,
          log: silentLogger,
          flushMs: 3_600_000,
        })
        const input = {
          conversationId: 4242,
          projectId: null,
          agentId: AGENT_ID,
          model: 'cake',
          provider: 'faux',
          thinkingLevel: 'low',
          permissionMode: 'ask',
          instructions: INSTRUCTIONS,
          append: null,
          tools: [],
          features: [],
          reminderMode: 'full',
          isSteer: false,
          userChars: 1,
        } as const
        const turnsOf = async (): Promise<readonly (number | null)[]> => (await rowsOf(opened)).map((row) => row.turn)
        try {
          // Two processes in a row: the second one has no memory of the first, only the table.
          createTurnTelemetry({ telemetry, log: silentLogger }).started(input)
          await vi.waitFor(async () => {
            await telemetry.flush()
            expect(await turnsOf()).toEqual([1])
          })
          createTurnTelemetry({ telemetry, log: silentLogger }).started(input)
          await vi.waitFor(async () => {
            await telemetry.flush()
            expect(await turnsOf()).toEqual([1, 2])
          })
        } finally {
          await telemetry.close()
        }
      })
    })

    it('leaves the turn successful and counts the rows it dropped when the flush fails', async () => {
      await withTestDatabase(async (opened) => {
        // A prefix no migration created: every INSERT is a real failure against a table that is not there.
        const broken = createHarnessTelemetry({
          store: opened.database.pool,
          schema: createSchema('absent_'),
          log: silentLogger,
          flushMs: 3_600_000,
        })
        const ready = await fixture(opened, broken)
        try {
          ready.start()
          // The run is what must not notice: the answer is committed and the submission settles.
          await ready.answer('the answer the flush could not prevent')

          await vi.waitFor(async () => {
            await expect(ready.telemetry.flush()).resolves.toBeUndefined()
            expect(ready.telemetry.dropped).toBeGreaterThanOrEqual(1)
          })

          const page = await ready.conversation.entries({ order: 'ascending' }, 20, undefined, CONTEXT)
          expect(chatMessages(page.items).map((line) => line.text))
            .toContain('the answer the flush could not prevent')
          // And the table that was never there holds nothing, which is the whole of what a failed flush costs.
          expect(await rowsOf(opened)).toEqual([])
        } finally {
          await ready.close()
        }
      })
    }, 30_000)
  })
}
