import { BACKGROUND_CONTEXT as CONTEXT } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai/models'
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux'
import {
  Harness,
  LiveDoc,
  createRegistry,
  defineExtension,
  defineTask,
  defineTool,
} from '@earendil-works/pi-durable'
import type { LiveState, Storage } from '@earendil-works/pi-durable'
import { postgresStorage } from 'chord-postgres/pi-durable'
import { afterAll, describe, expect, it } from 'vitest'

import { liveActivity } from '../live-activity.js'
import { stopReasonOf } from './stop-reason.js'

/**
 * Why a conversation is not moving, read from durable's own state on a real server.
 *
 * The bug this file was written for: a sub agent's `delegate` call parks with `{ kind: "wait", on: [childTask] }`, so the
 * parent's slot is `waiting` — durable's word for "parked on a child task" — for the whole delegation. The chat called
 * that an approval and said "waiting for your approval" with no card anywhere. The regression is reproduced here with
 * the real park: a real `pi.live` slot in Postgres, a real child task, and the reason the frame would carry.
 *
 * `DATABASE_URL` must point at a disposable database; each case gets a Postgres schema of its own for the log.
 */
const url = process.env['DATABASE_URL']

const sleep = async (ms: number): Promise<void> => await new Promise((resolve) => setTimeout(resolve, ms))

/** A child task that only holds: a stand-in for a sub agent's run, which keeps `delegate` waiting on it. */
interface HoldInput {
  readonly until: number
}

const HoldingTask = defineTask<HoldInput, { phase: 'hold' }, null>({
  name: 'test-holding-task',
  version: 1,
  initial: () => ({ phase: 'hold' }),
  phases: {
    hold: async (task, runtime, context) => {
      await runtime.sleepUntil(task.input.until, { phase: 'hold' }, context)
    },
  },
  abort: (_task, runtime, context) =>
    runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), context),
})

/** `delegate`'s own park, in the shape the real tool uses: a child task, then a `wait` on it. */
const delegateTool = defineTool({
  name: 'delegate',
  description: 'Hand a task to a sub agent and wait for its answer.',
  parameters: {
    type: 'object',
    properties: { task: { type: 'string' } },
    required: ['task'],
    additionalProperties: false,
  },
  async execute(_args, api, context) {
    const child = await api.createTask(
      HoldingTask,
      { until: api.now() + 600_000 },
      { ownership: { kind: 'task', taskId: api.taskId }, key: 'delegation' },
      context,
    )
    await api.details({ delegationId: 'delegation-1', subagentId: 'subagent-1', status: 'running' }, context)

    return { kind: 'wait', on: [child], policy: 'allSettled', checkpoint: { id: 'delegation-1' } }
  },
})

if (url === undefined) {
  describe.skip('the stop reason of a delegating conversation (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const run = Math.random().toString(36).slice(2, 8)
  let caseIndex = 0
  const schemas: string[] = []
  const open: Storage[] = []

  afterAll(async () => {
    await Promise.all(open.map(async (storage) => await storage.close(CONTEXT)))
    const { Client } = await import('pg')
    const client = new Client({ connectionString: url })
    await client.connect()
    try {
      // The schema names are this file's own literals, never a caller's.
      for (const schema of schemas) await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
    } finally {
      await client.end()
    }
  })

  /** A harness over chord-postgres, with one conversation whose only tool is the delegating one. */
  interface Fixture {
    readonly harness: Harness
    /** Wait until a task of `kind` is in `state`, answering whether it got there inside the budget. */
    readonly waitForTaskState: (kind: string, state: string) => Promise<boolean>
    readonly live: () => Promise<Readonly<LiveState> | undefined>
  }

  const serve = async (): Promise<Fixture> => {
    const schema = `cake_stop_reason_${run}_${caseIndex++}`
    schemas.push(schema)
    const storage = await postgresStorage({ connection: url, schema, owner: 'cake' }, CONTEXT)
    open.push(storage)
    const faux = fauxProvider({ provider: 'faux', models: [{ id: 'cake' }] })
    const models = createModels()
    models.setProvider(faux.provider)
    const registry = createRegistry()
    const extension = defineExtension({
      name: 'delegating-tools',
      tools: [delegateTool],
      tasks: [HoldingTask],
    })
    registry.install(extension)
    const harness = await Harness.open(storage, { models, registry }, CONTEXT)
    faux.setResponses([
      () => fauxAssistantMessage(
        [fauxToolCall('delegate', { task: 'review the diff' }, { id: 'call-1' })],
        { stopReason: 'toolUse' },
      ),
      () => fauxAssistantMessage('the reviewer agreed'),
    ])
    const conversation = await harness.createConversation(
      {
        ownership: { kind: 'ownerless' },
        agent: {
          model: { provider: 'faux', modelId: 'cake' },
          thinkingLevel: 'low',
          extensions: [extension],
          tools: [delegateTool],
        },
      },
      CONTEXT,
    )
    void conversation.submit({ type: 'input', content: 'review it' }, CONTEXT)

    return {
      harness,
      waitForTaskState: async (kind, state) => {
        for (let attempt = 0; attempt < 600; attempt += 1) {
          const inspection = await harness.inspect(CONTEXT)
          if (inspection.tasks.some((task) => task.record.kind === kind && task.state.kind === state)) return true
          await sleep(20)
        }

        return false
      },
      live: async () => await harness.snapshot(LiveDoc, conversation.id, CONTEXT),
    }
  }

  describe('a conversation whose sub agent is working', () => {
    it('is not waiting for an approval, and publishes no card to answer', async () => {
      const fixture = await serve()
      try {
        // `pi.live` is read once, at the end: a document read taken while the run commits holds the session up on this
        // storage, so the wait watches the task graph instead — the tool call parks on its child task, which is the state
        // under test — and only then reads the frame the pane would have been handed.
        const parked = await fixture.waitForTaskState('pi.tool', 'waiting')
        expect(parked).toBe(true)

        const live = await fixture.live()
        const slot = live?.tools?.find((candidate) => candidate.name === 'delegate')
        // The park is real: durable calls a call waiting on a child task `waiting`, and its details are the delegation's.
        expect(slot?.status).toBe('waiting')
        expect(slot?.details).toEqual({ delegationId: 'delegation-1', subagentId: 'subagent-1', status: 'running' })

        // Neither surface calls that a question: no card in the live view, and no "waiting for your approval" banner.
        expect(liveActivity(live).tools.find((tool) => tool.id === slot?.callId)?.approval).toBeNull()
        expect(stopReasonOf({ live, todos: [], recorded: undefined })).toBeNull()
      } finally {
        await fixture.harness.close(CONTEXT)
      }
    }, 60_000)
  })
}
