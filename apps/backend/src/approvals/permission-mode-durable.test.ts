import { BACKGROUND_CONTEXT as CONTEXT } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai/models'
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux'
import type { FauxResponseFactory } from '@earendil-works/pi-ai/providers/faux'
import { Harness, LiveDoc, createRegistry, defineExtension, defineTool } from '@earendil-works/pi-durable'
import type { ConversationId, ToolRegistration } from '@earendil-works/pi-durable'
import { postgresStorage } from 'chord-postgres/pi-durable'
import { Client } from 'pg'
import { afterAll, describe, expect, it } from 'vitest'

import { AgentRepository } from '../agents/agent-repository.js'
import { approvalOf, gateTool } from './approval-gate.js'
import { ApprovalRepository } from './approval-repository.js'
import { PermissionModeEntry } from './permission-mode.js'
import { switchPermissionMode } from './permission-mode-switch.js'
import { autoApprovePending } from './pending-approvals.js'
import { DEFAULT_APPROVAL_POLICY } from './policy.js'
import type { ApprovalPolicy } from './policy.js'
import { openCakeDatabase } from '../storage/postgres/index.js'
import type { CakeDatabase } from '../storage/postgres/index.js'
import { idFromNumber } from '../storage/postgres/ids.js'
import { createSchema } from '../storage/postgres/schema.js'
import { LOCAL_USER_ID } from '../threads/local-user.js'
import { ThreadRepository } from '../threads/thread-repository.js'
import type { ChatThread } from '../threads/thread-repository.js'

/**
 * The permission mode end to end, on a real server: the row says how much the conversation asks, `ApprovalRepository`
 * reads it for the gate, and the gate decides the call. The durable log and Cake's own tables are both in Postgres, so
 * the mode a person switched, the park it skipped and the audit line it left are what a restarted process finds.
 *
 * `DATABASE_URL` must point at a disposable database. The log gets a Postgres schema of its own and the application
 * tables a prefix of theirs, because `chord-postgres` writes into a schema rather than a prefix.
 */
const url = process.env['DATABASE_URL']

const sleep = async (ms: number): Promise<void> => await new Promise((resolve) => setTimeout(resolve, ms))

interface BashInput {
  readonly command: string
}

/** Whatever ran, in order: how a case tells "it ran unasked" from "it was refused" from "it never existed here". */
const ran: string[] = []

const bash = defineTool({
  name: 'bash',
  description: 'Run a shell command in the project.',
  parameters: {
    type: 'object',
    properties: { command: { type: 'string' } },
    required: ['command'],
    additionalProperties: false,
  },
  async execute(args) {
    const input = args as BashInput
    ran.push(`bash: ${input.command}`)

    return { output: [{ type: 'text' as const, text: `ran: ${input.command}` }] }
  },
})

/** Installed but never selected by these conversations: YOLO must not put it in the model's list either. */
const read = defineTool({
  name: 'read',
  description: 'Read the contents of a file.',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string' } },
    required: ['path'],
    additionalProperties: false,
  },
  async execute(args) {
    const input = args as { path: string }
    ran.push(`read: ${input.path}`)

    return { output: [{ type: 'text' as const, text: 'the file' }] }
  },
})

const pushTurn = (): FauxResponseFactory[] => [
  () => fauxAssistantMessage(
    [fauxToolCall('bash', { command: 'git push origin main' }, { id: 'call-1' })],
    { stopReason: 'toolUse' },
  ),
  () => fauxAssistantMessage('done'),
]

const denyAndUnknownTurn = (): FauxResponseFactory[] => [
  () => fauxAssistantMessage(
    [fauxToolCall('bash', { command: 'git push origin main' }, { id: 'call-1' })],
    { stopReason: 'toolUse' },
  ),
  () => fauxAssistantMessage(
    [fauxToolCall('read', { path: 'README.md' }, { id: 'call-2' })],
    { stopReason: 'toolUse' },
  ),
  () => fauxAssistantMessage('done'),
]

if (url === undefined) {
  describe.skip('the permission mode on Postgres (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const run = Math.random().toString(36).slice(2, 8)
  const durableSchema = `cake_permission_mode_${run}`
  const prefix = `permission${run}_`

  /** The parts of an entry an assertion reads: what it is, its own data, and the messages the model got. */
  interface EntryOf {
    readonly kind: string
    readonly data: unknown
    readonly model: unknown
  }

  interface Fixture {
    readonly database: CakeDatabase
    readonly harness: Harness
    readonly threads: ThreadRepository
    /** Answer the next turn with these responses; the faux provider is scripted per case. */
    readonly respond: (responses: readonly FauxResponseFactory[]) => void
    /** One conversation of its own: offered the gated `bash`, in a thread whose mode starts at `ask`. */
    readonly conversationOf: (
      policy: ApprovalPolicy,
    ) => Promise<{ readonly thread: ChatThread; readonly id: ConversationId }>
    readonly conversation: (id: ConversationId) => Promise<NonNullable<Awaited<ReturnType<Harness['conversation']>>>>
    readonly entriesOf: (id: ConversationId) => Promise<readonly EntryOf[]>
    /** The mode the gate would read for one conversation, which is the row the switch wrote. */
    readonly modeOf: (id: ConversationId) => Promise<string>
    /** Wait until the turn's first call is parked at its gate. */
    readonly waitForPark: (id: ConversationId) => Promise<void>
    /** Switch the thread's mode the way the composer does, through the same module the service uses. */
    readonly switchTo: (
      thread: ChatThread,
      mode: 'ask' | 'yolo',
      /** The child conversations a sub agent's calls wait in, which the switch answers as well. */
      children?: readonly ConversationId[],
    ) => Promise<number>
  }

  let shared: Promise<Fixture> | undefined

  const setup = async (): Promise<Fixture> => {
    const database = await openCakeDatabase(url, { prefix })
    const storage = await postgresStorage({ connection: url, schema: durableSchema, owner: 'cake' }, CONTEXT)
    const faux = fauxProvider({ provider: 'faux', models: [{ id: 'cake' }] })
    const models = createModels()
    models.setProvider(faux.provider)
    const profiles = new AgentRepository(database.pool, database.schema)
    const profile = await profiles.default(LOCAL_USER_ID)
    if (profile === undefined) throw new Error('the schema seeded no default agent')
    const threads = new ThreadRepository(database.pool, database.schema)
    const approvals = new ApprovalRepository(database.pool, database.schema)
    const registry = createRegistry()
    // The gate the real registry builds, reading the decisions the real repository reads. The one thing wired by hand
    // here is the pass `createToolRegistry` makes over every installed tool.
    const extension = defineExtension({
      name: 'gated-tools',
      tools: [
        gateTool(bash as ToolRegistration, { decisions: (id) => approvals.decisionsFor(id) }),
        gateTool(read as ToolRegistration, { decisions: (id) => approvals.decisionsFor(id) }),
      ],
    })
    registry.install(extension)
    const harness = await Harness.open(storage, { models, registry }, CONTEXT)
    const bashTool = extension.tools?.[0] as ToolRegistration

    return {
      database,
      harness,
      threads,
      respond: (responses) => {
        faux.setResponses([...responses])
      },
      conversationOf: async (nextPolicy) => {
        // The repository resolves the agent's layer and the project's; these conversations have no project, so what a
        // case needs beyond the built-in defaults goes on the agent's own policy.
        await profiles.update(profile.id, {
          approvalPolicy: {
            tools: nextPolicy.tools,
            commands: [...nextPolicy.commands],
            outsideWorkspace: nextPolicy.outsideWorkspace,
          },
        })
        const conversation = await harness.createConversation(
          {
            ownership: { kind: 'ownerless' },
            agent: {
              model: { provider: 'faux', modelId: 'cake' },
              thinkingLevel: 'low',
              extensions: [extension],
              // Only `bash`: `read` is installed in the registry but not offered, which is the grant YOLO must not widen.
              tools: [bashTool],
            },
          },
          CONTEXT,
        )
        const thread = await threads.create(LOCAL_USER_ID, Number(conversation.id), { agentId: profile.id })

        return { thread, id: conversation.id }
      },
      conversation: async (id) => {
        const conversation = await harness.conversation(id, CONTEXT)
        if (conversation === undefined) throw new Error('the conversation is gone')

        return conversation
      },
      entriesOf: async (id) => {
        const conversation = await harness.conversation(id, CONTEXT)
        if (conversation === undefined) throw new Error('the conversation is gone')
        const page = await conversation.entries({ order: 'ascending' }, 100, undefined, CONTEXT)

        return page.items.map((entry) => ({ kind: entry.kind, data: entry.data, model: entry.model }))
      },
      modeOf: async (id) => (await approvals.decisionsFor(Number(id))).mode,
      waitForPark: async (id) => {
        for (let attempt = 0; attempt < 900; attempt += 1) {
          const live = await harness.snapshot(LiveDoc, id, CONTEXT)
          if (live?.tools?.some((slot) => slot.status === 'sleeping')) return
          await sleep(20)
        }

        throw new Error('the call never parked at its gate')
      },
      switchTo: async (thread, mode, children = []) => {
        const switched = await switchPermissionMode(
          {
            threads,
            record: async (changed, next) => {
              await harness.commit(
                (tx) => tx.appendEntry(
                  PermissionModeEntry,
                  idFromNumber<ConversationId>(changed.durableConversationId),
                  { data: { mode: next } },
                ),
                CONTEXT,
              )
            },
            approvePending: async (changed) =>
              await autoApprovePending(
                harness,
                [idFromNumber<ConversationId>(changed.durableConversationId), ...children],
                CONTEXT,
              ),
          },
          thread.id,
          mode,
        )
        if (switched === undefined) throw new Error('the thread is gone')

        return switched.autoApproved
      },
    }
  }

  const fixture = async (): Promise<Fixture> => {
    shared ??= setup()

    return await shared
  }

  afterAll(async () => {
    const ready = await shared
    if (ready !== undefined) await ready.harness.close(CONTEXT)

    const client = new Client({ connectionString: url })
    await client.connect()
    try {
      await client.query(`DROP SCHEMA IF EXISTS "${durableSchema}" CASCADE`)
      for (const table of Object.values(createSchema(prefix).tables)) {
        await client.query(`DROP TABLE IF EXISTS ${table} CASCADE`)
      }
    } finally {
      await client.end()
      if (ready !== undefined) await ready.database.close()
    }
  })

  describe('a conversation running under YOLO', () => {
    it('runs a call that would have prompted, and records it as auto-approved', async () => {
      const ready = await fixture()
      const { thread, id } = await ready.conversationOf(DEFAULT_APPROVAL_POLICY)
      const conversation = await ready.conversation(id)
      expect(await ready.switchTo(thread, 'yolo')).toBe(0)
      ran.length = 0

      ready.respond(pushTurn())
      await conversation.submit({ type: 'input', content: 'push it' }, CONTEXT).then(
        async (submission) => await submission.wait(CONTEXT),
      )

      // It ran without asking, and no card was ever published for the slot.
      expect(ran).toEqual(['bash: git push origin main'])
      const live = await ready.harness.snapshot(LiveDoc, id, CONTEXT)
      expect(approvalOf(live?.tools?.[0]?.details)).toBeUndefined()
      const entries = await ready.entriesOf(id)
      expect(entries.filter((entry) => entry.kind === PermissionModeEntry.kind)).toEqual([
        { kind: PermissionModeEntry.kind, data: { mode: 'yolo' } },
      ])
      expect(entries.filter((entry) => entry.kind === 'cake.tool-approval').map((entry) => entry.data)).toEqual([
        { callId: 'call-1', tool: 'bash', decision: 'yolo' },
      ])
      // The row and the gate agree: the next call of this conversation reads the same mode.
      await expect(ready.modeOf(id)).resolves.toBe('yolo')
    }, 120_000)

    it('answers the calls already waiting when a conversation is switched to it', async () => {
      const ready = await fixture()
      const { thread, id } = await ready.conversationOf(DEFAULT_APPROVAL_POLICY)
      const conversation = await ready.conversation(id)
      ran.length = 0

      ready.respond(pushTurn())
      const submitted = conversation.submit({ type: 'input', content: 'push it' }, CONTEXT)
      await ready.waitForPark(id)
      // Under `ask` it is really waiting for a person, which is what the switch has to clear.
      expect(ran).toEqual([])

      expect(await ready.switchTo(thread, 'yolo')).toBe(1)
      await submitted.then(async (submission) => await submission.wait(CONTEXT))
      expect(ran).toEqual(['bash: git push origin main'])
      const entries = await ready.entriesOf(id)
      expect(entries.filter((entry) => entry.kind === 'cake.tool-approval').map((entry) => entry.data)).toEqual([
        { callId: 'call-1', tool: 'bash', decision: 'yolo' },
      ])
    }, 120_000)

    it('answers a sub agent’s waiting call too, which is the rest of the conversation tree', async () => {
      const ready = await fixture()
      const { thread } = await ready.conversationOf(DEFAULT_APPROVAL_POLICY)
      // A sub agent's call waits in a child conversation, whose own row nothing carries: the switch is handed both.
      const child = await ready.conversationOf(DEFAULT_APPROVAL_POLICY)
      const childConversation = await ready.conversation(child.id)
      ran.length = 0

      ready.respond(pushTurn())
      const submitted = childConversation.submit({ type: 'input', content: 'push it' }, CONTEXT)
      await ready.waitForPark(child.id)
      expect(ran).toEqual([])

      expect(await ready.switchTo(thread, 'yolo', [child.id])).toBe(1)
      await submitted.then(async (submission) => await submission.wait(CONTEXT))
      expect(ran).toEqual(['bash: git push origin main'])
      const entries = await ready.entriesOf(child.id)
      expect(entries.filter((entry) => entry.kind === 'cake.tool-approval').map((entry) => entry.data)).toEqual([
        { callId: 'call-1', tool: 'bash', decision: 'yolo' },
      ])
    }, 120_000)

    it('neither widens the tools the agent has nor overrides a deny', async () => {
      const ready = await fixture()
      const { thread, id } = await ready.conversationOf({
        ...DEFAULT_APPROVAL_POLICY,
        tools: { ...DEFAULT_APPROVAL_POLICY.tools, bash: 'deny' },
      })
      const conversation = await ready.conversation(id)
      await ready.switchTo(thread, 'yolo')

      ran.length = 0
      ready.respond(denyAndUnknownTurn())
      await conversation.submit({ type: 'input', content: 'push it and read the readme' }, CONTEXT).then(
        async (submission) => await submission.wait(CONTEXT),
      )

      // `deny` is a decision, not a prompt; and `read` was never granted, so it is still not offered.
      expect(ran).toEqual([])
      const results = JSON.stringify((await ready.entriesOf(id)).filter((entry) => entry.kind === 'pi.tool-result'))
      expect(results).toContain('the approval policy denies this call')
      expect(results).toContain('Tool read is not available')
    }, 120_000)
  })
}
