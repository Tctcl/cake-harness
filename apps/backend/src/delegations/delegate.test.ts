import { setTimeout as delay } from 'node:timers/promises'

import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai/models'
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux'
import type { FauxResponseFactory } from '@earendil-works/pi-ai/providers/faux'
import { getCurrentSystemPrompt } from '@earendil-works/pi-ai/utils/transcript'
import { Harness, MemoryStorage, createRegistry, defineExtension, defineTool } from '@earendil-works/pi-durable'
import type { Storage, ToolRegistration } from '@earendil-works/pi-durable'
import { describe, expect, it } from 'vitest'

import { readDelegationUpdate } from '../agent.js'
import type { AgentProfile, ThinkingLevel } from '../agents/agent-repository.js'
import { EMPTY_APPROVAL_POLICY } from '../approvals/policy.js'
import { createSubagentCakeExtension } from '../agents/cake-extension.js'
import type { ChatThread } from '../threads/thread-repository.js'
import type { ConversationTodosRepository, TodoItem } from '../threads/conversation-todos.js'
import type { CallableSubagent, SubagentProfile } from '../subagents/subagent-repository.js'
import type { DelegationRecord, StartDelegation } from './delegation-repository.js'
import { createSnapshotVerifyExtension } from '../capabilities/snapshots.js'
import { createDelegateExtension } from './delegate.js'
import type { DelegateExtensionOptions } from './delegate.js'

const CONTEXT = BACKGROUND_CONTEXT
const PARENT_AGENT_ID = '4c3d2e5f-6a7b-4c9d-8e1f-2a3b4c5d6e7f'
const SUBAGENT_ID = '5d4e3f60-7b8c-4d1e-9f2a-3b4c5d6e7f80'
const THREAD_ID = '2f1c1f9e-3f6d-4b0a-9d1e-1a2b3c4d5e6f'
const WORKSPACE_ID = '3b2c1d4e-5f6a-4b8c-9d0e-1f2a3b4c5d6e'
const ARCHIVED_ID = '6e5f4071-8c9d-4e2f-8a3b-4c5d6e7f8091'
const STRANGER_ID = '7f605182-9dae-4f30-9b4c-5d6e7f809102'
const ORPHAN_ID = '8a716293-aebf-4051-ac5d-6e7f80910213'
const FOREIGN_ID = '9b8273a4-bfc0-4162-bd6e-7f8091021324'
const OTHER_WORKSPACE_ID = 'ac9384b5-c0d1-4273-8e7f-809102132435'

/** `agents.id` is a `uuid` column, so the repository's lookup is what decides whether an id can be looked up at all. */
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const callable: CallableSubagent = {
  id: SUBAGENT_ID,
  name: 'Reviewer',
  description: 'Reviews one focused task',
  modelId: 'default',
  thinkingLevel: 'medium',
  allowedModels: ['default', 'other'],
}

const subagentProfile = (instructions = ''): AgentProfile => ({
  id: SUBAGENT_ID,
  kind: 'subagent',
  ownerId: 'user-1',
  workspaceId: WORKSPACE_ID,
  projectId: null,
  name: callable.name,
  description: callable.description,
  isDefault: false,
  allowAll: false,
  callableByAll: false,
  systemPromptAppend: '',
  instructions,
  credentialId: null,
  modelId: callable.modelId,
  thinkingLevel: callable.thinkingLevel,
  approvalPolicy: EMPTY_APPROVAL_POLICY,
  archivedAt: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
})

/** The repository's own shape for a sub agent, which carries the model list and the agents that may call it. */
const subagentRecord = (instructions = ''): SubagentProfile => ({
  ...subagentProfile(instructions),
  // A sub agent always names its model, unlike an ordinary agent, whose null means "the platform default".
  modelId: callable.modelId,
  allowedModels: callable.allowedModels,
  callableBy: [PARENT_AGENT_ID],
})

/** A stand-in tool of the child's own selection: the reminder only names it, so it never runs. */
const childTool = defineTool({
  name: 'read',
  description: 'Read the contents of a file. Supports text files and images.',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string' } },
    required: ['path'],
    additionalProperties: false,
  },
  async execute() {
    return { output: [{ type: 'text', text: 'the file' }] }
  },
})

/** A tool that writes, but only to the conversation's own memory: the kind a name-based denylist would let through. */
const stateTool = defineTool({
  name: 'state',
  description: 'Pin a block of decisions for this conversation.',
  parameters: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
    additionalProperties: false,
  },
  async execute() {
    return { output: [{ type: 'text', text: 'pinned' }] }
  },
})

/** A tool neither list names: read-only in fact, dropped anyway, because an allowlist fails closed on the unknown. */
const unknownTool = defineTool({
  name: 'render',
  description: 'Render a document to an image.',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string' } },
    required: ['path'],
    additionalProperties: false,
  },
  async execute() {
    return { output: [{ type: 'text', text: 'rendered' }] }
  },
})

/**
 * The store: a verify child may see what changed, never put it back. It is the one grant that is split, so it is a tool
 * whose own arguments decide what it does.
 */
const snapshotsTool = defineTool({
  name: 'snapshots',
  description: 'List the per-turn snapshots of this workspace and restore files from one.',
  parameters: {
    type: 'object',
    properties: {
      mode: { type: 'string', enum: ['list', 'restore'] },
      turn: { type: 'integer', minimum: 1 },
    },
    required: ['mode'],
    additionalProperties: false,
  },
  async execute() {
    return { output: [{ type: 'text', text: 'restored the tree' }] }
  },
})

/** MemoryStorage is retained across Harness close/open; only the harness's own close is intercepted. */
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

interface SetupOptions {
  readonly instructions?: string
  readonly tools?: readonly ToolRegistration[]
  /** The parent conversation's list, for a delegation that names one of its items. */
  readonly todos?: Pick<ConversationTodosRepository, 'read'>
  /** Stands in for the frozen append; absent, the profile's own text is what the first delegation froze. */
  readonly promptAppend?: (conversationId: number, agentId: string) => Promise<string>
}

const setup = async (fixtureOptions: SetupOptions = {}) => {
  const faux = fauxProvider({
    provider: 'faux',
    models: [{ id: 'parent' }, { id: 'default' }, { id: 'other' }],
  })
  const models = createModels()
  models.setProvider(faux.provider)
  const registry = createRegistry()
  const subagentPrompt = createSubagentCakeExtension(async () => 'subagent global prompt')
  registry.install(subagentPrompt)
  // The selection names tools; a tool only exists once the registry has it and the child's selection names the extension
  // that carries it, and these cases read back what the child was actually configured with.
  const fixtureTools = defineExtension({ name: 'fixture-tools', tools: [...(fixtureOptions.tools ?? [])] })
  registry.install(fixtureTools)
  // The real wrap a verify child is configured with: it is registered here, and the child's selection names it.
  registry.install(createSnapshotVerifyExtension())
  const profile = subagentProfile(fixtureOptions.instructions)
  const records = new Map<string, DelegationRecord>()
  const runSettingsCalls: { modelId: string; thinkingLevel: ThinkingLevel }[] = []
  let parentConversationId = 0
  const thread = (): ChatThread => ({
    id: THREAD_ID,
    title: null,
    titleSource: 'auto',
    autoTitleEntryId: null,
    workspaceId: WORKSPACE_ID,
    agentId: PARENT_AGENT_ID,
    projectId: null,
    areaId: null,
    environmentId: null,
    durableConversationId: parentConversationId,
    overrides: { credentialId: null, modelId: null, thinkingLevel: null },
    archivedAt: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  })
  const options: DelegateExtensionOptions = {
    threads: {
      find: async () => undefined,
      findByConversation: async (id) => id === parentConversationId ? thread() : undefined,
    },
    agents: { find: async (id) => id === SUBAGENT_ID ? profile : undefined },
    subagents: {
      callableBy: async (agentId) => agentId === PARENT_AGENT_ID ? [callable] : [],
      // The real lookup queries a `uuid` column and throws on anything else, so the double throws too: a refusal that
      // reached `find()` with a name would fail the tool call here exactly as it would in production.
      find: async (id) => {
        if (!uuidPattern.test(id)) throw new Error(`invalid input syntax for type uuid: "${id}"`)

        return id === SUBAGENT_ID
          ? subagentRecord(fixtureOptions.instructions)
          : id === ARCHIVED_ID
            ? { ...subagentRecord(), id: ARCHIVED_ID, name: 'Retired', archivedAt: new Date(0) }
            : id === STRANGER_ID
              ? { ...subagentRecord(), id: STRANGER_ID, name: 'Elsewhere', callableBy: [] }
              : id === ORPHAN_ID
                ? { ...subagentRecord(), id: ORPHAN_ID, name: 'Orphan' }
                : id === FOREIGN_ID
                  ? { ...subagentRecord(), id: FOREIGN_ID, name: 'Foreign', workspaceId: OTHER_WORKSPACE_ID }
                  : undefined
      },
    },
    todos: fixtureOptions.todos ?? { read: async () => [] },
    delegations: {
      async start(input: StartDelegation) {
        records.set(input.id, {
          ...input,
          subagentName: callable.name,
          status: 'running',
          resultSummary: null,
          startedAt: records.get(input.id)?.startedAt ?? new Date(0),
          finishedAt: null,
        })
      },
      async finish(id, status, resultSummary) {
        const current = records.get(id)
        if (current === undefined) return
        records.set(id, { ...current, status, resultSummary, finishedAt: new Date(1) })
      },
    },
    toolSelection: async () => ({
      extensions: [subagentPrompt, fixtureTools],
      tools: [...(fixtureOptions.tools ?? [])],
    }),
    // No snapshot table in these cases: the frozen text is what the fixture supplies, else the profile's own.
    promptAppend: (conversationId, agentId, live) =>
      fixtureOptions.promptAppend === undefined
        ? live()
        : fixtureOptions.promptAppend(conversationId, agentId),
    runSettings: async (_profile, modelId, thinkingLevel) => {
      runSettingsCalls.push({ modelId, thinkingLevel })

      return { model: { provider: 'faux', modelId }, thinkingLevel, credentialId: 'credential' }
    },
  }
  const extension = createDelegateExtension(options)
  registry.install(extension)
  const persisted = persistentMemory()
  const open = (): Promise<Harness> => Harness.open(persisted.storage, { models, registry }, CONTEXT)
  const harness = await open()
  const parent = await harness.createConversation({
    ownership: { kind: 'ownerless' },
    agent: {
      model: { provider: 'faux', modelId: 'parent' },
      thinkingLevel: 'low',
      extensions: [extension],
      tools: extension.tools ?? [],
    },
  }, CONTEXT)
  parentConversationId = Number(parent.id)

  return { faux, options, records, runSettingsCalls, open, harness, parent, closeStorage: persisted.close }
}

const parentResponse = (
  context: Parameters<FauxResponseFactory>[0],
  calls: ReturnType<typeof fauxToolCall> | ReturnType<typeof fauxToolCall>[],
) => context.messages.some((message) => message.role === 'toolResult')
  ? fauxAssistantMessage('parent finished')
  : fauxAssistantMessage(calls, { stopReason: 'toolUse' })

const firstRecord = (records: Map<string, DelegationRecord>): DelegationRecord => {
  const record = records.values().next().value
  if (record === undefined) throw new Error('no delegation was registered')

  return record
}

describe('delegate with real in-memory pi-durable storage', () => {
  it('gives the child its instructions and tools in the reminder, never in the system message', async () => {
    const fixture = await setup({ instructions: 'Check every claim against the file.', tools: [childTool] })
    try {
      const systemPrompts: string[] = []
      const userMessages: string[] = []
      fixture.faux.setResponses([
        (context) => parentResponse(
          context,
          fauxToolCall('delegate', { subagentId: SUBAGENT_ID, task: 'Review it' }, { id: 'call-1' }),
        ),
        (context) => {
          systemPrompts.push(getCurrentSystemPrompt(context.messages))
          for (const message of context.messages) {
            if (message.role !== 'user') continue
            userMessages.push(typeof message.content === 'string'
              ? message.content
              : message.content.flatMap((block) => block.type === 'text' ? [block.text] : []).join('\n'))
          }

          return fauxAssistantMessage('child answer')
        },
        () => fauxAssistantMessage('parent finished'),
      ])
      const submission = await fixture.parent.submit({ type: 'input', content: 'start' }, CONTEXT)

      await expect(submission.wait(CONTEXT)).resolves.toMatchObject({ status: 'done' })

      // The child reads the task, then the reminder: its instructions, then the tools it may use this turn.
      expect(userMessages).toHaveLength(1)
      expect(userMessages[0]).toContain('Review it')
      expect(userMessages[0]).toContain('Check every claim against the file.')
      expect(userMessages[0]).toContain('read (Read the contents of a file.)')
      expect(userMessages[0]).not.toContain('ask_user')
      expect(userMessages[0]).not.toContain('delegate')
      expect(userMessages[0]?.indexOf('Review it') ?? 0).toBeLessThan(
        userMessages[0]?.indexOf('Check every claim against the file.') ?? 0,
      )

      // The system message keeps the sub agent's global prompt and nothing per-turn.
      expect(systemPrompts[0]).toContain('subagent global prompt')
      expect(systemPrompts[0]).not.toContain('Check every claim against the file.')
    } finally {
      await fixture.harness.close(CONTEXT)
      await fixture.closeStorage()
    }
  }, 15_000)

  it('gives the child the append it started with, not the sub agent’s current text', async () => {
    const frozen: { conversationId: number; agentId: string }[] = []
    const fixture = await setup({
      promptAppend: async (conversationId, agentId) => {
        frozen.push({ conversationId, agentId })

        return 'the append this delegation started with'
      },
    })
    try {
      const systemPrompts: string[] = []
      fixture.faux.setResponses([
        (context) => parentResponse(
          context,
          fauxToolCall('delegate', { subagentId: SUBAGENT_ID, task: 'Review it' }, { id: 'call-1' }),
        ),
        (context) => {
          systemPrompts.push(getCurrentSystemPrompt(context.messages))

          return fauxAssistantMessage('child answer')
        },
        () => fauxAssistantMessage('parent finished'),
      ])

      await expect(
        (await fixture.parent.submit({ type: 'input', content: 'start' }, CONTEXT)).wait(CONTEXT),
      ).resolves.toMatchObject({ status: 'done' })

      expect(systemPrompts[0]).toContain('the append this delegation started with')
      // Read once, for the child conversation and the sub agent that runs it.
      expect(frozen).toEqual([{ conversationId: firstRecord(fixture.records).childConversationId, agentId: SUBAGENT_ID }])
    } finally {
      await fixture.harness.close(CONTEXT)
      await fixture.closeStorage()
    }
  }, 15_000)

  it('uses the subagent default model and returns the child answer plus stream projection', async () => {
    const fixture = await setup()
    try {
      fixture.faux.setResponses([
        (context) => parentResponse(
          context,
          fauxToolCall('delegate', { subagentId: SUBAGENT_ID, task: 'Review it' }, { id: 'call-1' }),
        ),
        (_context, _options, _state, model) => fauxAssistantMessage(`answer from ${model.id}`),
        () => fauxAssistantMessage('parent finished'),
      ])
      const submission = await fixture.parent.submit({ type: 'input', content: 'start' }, CONTEXT)

      const settled = await submission.wait(CONTEXT)
      if (settled.status !== 'done') throw new Error(JSON.stringify(settled))
      expect(fixture.runSettingsCalls).toEqual([{ modelId: 'default', thinkingLevel: 'medium' }])
      expect(firstRecord(fixture.records)).toMatchObject({ status: 'done', resultSummary: 'answer from default' })
      const update = await readDelegationUpdate(fixture.harness, firstRecord(fixture.records))
      expect(update).toMatchObject({
        subagentName: 'Reviewer',
        status: 'done',
        worktreePath: null,
        worktreeBranch: null,
      })
      expect(update.messages.map((message) => message.text)).toContain('answer from default')
    } finally {
      await fixture.harness.close(CONTEXT)
      await fixture.closeStorage()
    }
  }, 15_000)

  it('accepts an allowed model and thinking-level override', async () => {
    const fixture = await setup()
    try {
      fixture.faux.setResponses([
        (context) => parentResponse(context, fauxToolCall('delegate', {
          subagentId: SUBAGENT_ID,
          task: 'Reason deeply',
          model: 'other',
          thinkingLevel: 'high',
        })),
        (_context, _options, _state, model) => fauxAssistantMessage(`answer from ${model.id}`),
        () => fauxAssistantMessage('parent finished'),
      ])
      const submission = await fixture.parent.submit({ type: 'input', content: 'start' }, CONTEXT)

      await expect(submission.wait(CONTEXT)).resolves.toMatchObject({ status: 'done' })
      expect(fixture.runSettingsCalls).toEqual([{ modelId: 'other', thinkingLevel: 'high' }])
      expect(firstRecord(fixture.records).resultSummary).toBe('answer from other')
    } finally {
      await fixture.harness.close(CONTEXT)
      await fixture.closeStorage()
    }
  }, 15_000)

  it('refuses a non-allowed model with a clear tool error and starts no child', async () => {
    const fixture = await setup()
    try {
      fixture.faux.setResponses([
        (context) => parentResponse(context, fauxToolCall('delegate', {
          subagentId: SUBAGENT_ID,
          task: 'Use a forbidden model',
          model: 'forbidden',
        })),
        () => fauxAssistantMessage('parent finished'),
      ])
      const submission = await fixture.parent.submit({ type: 'input', content: 'start' }, CONTEXT)

      await expect(submission.wait(CONTEXT)).resolves.toMatchObject({ status: 'done' })
      expect(fixture.runSettingsCalls).toEqual([])
      expect(fixture.records.size).toBe(0)
      const entries = await fixture.parent.entries({ order: 'ascending' }, 100, undefined, CONTEXT)
      const toolResult = entries.items.flatMap((entry) => entry.model ?? []).find((message) => message.role === 'toolResult')
      expect(toolResult).toMatchObject({ isError: true })
      expect(JSON.stringify(toolResult)).toContain('Allowed models: default, other')
    } finally {
      await fixture.harness.close(CONTEXT)
      await fixture.closeStorage()
    }
  }, 15_000)

  it.each([
    {
      case: 'an id no sub agent has',
      id: '00000000-0000-4000-8000-000000000000',
      expected: 'no sub agent has the id 00000000-0000-4000-8000-000000000000',
    },
    // The mistake this message exists for: a model answering with the name it read instead of the id.
    { case: 'a name where the id belongs', id: 'Reviewer', expected: 'no sub agent has the id Reviewer' },
    { case: 'an archived sub agent', id: ARCHIVED_ID, expected: 'sub agent Retired was archived' },
    {
      case: 'a sub agent assigned to another agent',
      id: STRANGER_ID,
      expected: 'sub agent Elsewhere is not assigned to this agent',
    },
    {
      case: 'a sub agent the caller list shed during the turn',
      id: ORPHAN_ID,
      expected: 'sub agent Orphan is listed for this agent but is not callable in this turn',
    },
    {
      case: 'a sub agent of another workspace',
      id: FOREIGN_ID,
      expected: `no sub agent has the id ${FOREIGN_ID}`,
      absent: 'Foreign',
    },
  ])('says why it refused $case and which sub agents are callable now', async (testCase) => {
    const fixture = await setup()
    try {
      fixture.faux.setResponses([
        (context) => parentResponse(context, fauxToolCall('delegate', {
          subagentId: testCase.id,
          task: 'Look at this',
        })),
        () => fauxAssistantMessage('parent finished'),
      ])
      const submission = await fixture.parent.submit({ type: 'input', content: 'start' }, CONTEXT)

      await expect(submission.wait(CONTEXT)).resolves.toMatchObject({ status: 'done' })
      const entries = await fixture.parent.entries({ order: 'ascending' }, 100, undefined, CONTEXT)
      const toolResult = entries.items
        .flatMap((entry) => entry.model ?? [])
        .find((message) => message.role === 'toolResult')
      expect(toolResult).toMatchObject({ isError: true })
      const text = JSON.stringify(toolResult) ?? ''
      expect(text).toContain(testCase.expected)
      // The refusal names the current list, so a stale id from an earlier turn's reminder is one step to fix.
      expect(text).toContain(`Reviewer (${SUBAGENT_ID})`)
      // A sub agent of another workspace is never named: the answer is indistinguishable from an id nobody has.
      if ('absent' in testCase) expect(text).not.toContain(testCase.absent)
    } finally {
      await fixture.harness.close(CONTEXT)
      await fixture.closeStorage()
    }
  }, 20_000)

  it('refuses a todo link that is not in the caller’s list, before the child starts', async () => {
    const fixture = await setup()
    try {
      fixture.faux.setResponses([
        (context) => parentResponse(context, fauxToolCall('delegate', {
          subagentId: SUBAGENT_ID,
          task: 'Check the schematic',
          todoId: 9,
        })),
        () => fauxAssistantMessage('parent finished'),
      ])
      const submission = await fixture.parent.submit({ type: 'input', content: 'start' }, CONTEXT)

      await expect(submission.wait(CONTEXT)).resolves.toMatchObject({ status: 'done' })
      expect(fixture.records.size).toBe(0)
      const entries = await fixture.parent.entries({ order: 'ascending' }, 100, undefined, CONTEXT)
      const toolResult = entries.items.flatMap((entry) => entry.model ?? []).find((message) => message.role === 'toolResult')
      expect(toolResult).toMatchObject({ isError: true })
      expect(JSON.stringify(toolResult)).toContain('there is no todo item 9')
      expect(JSON.stringify(toolResult)).toContain('this conversation has no todo items')
    } finally {
      await fixture.harness.close(CONTEXT)
      await fixture.closeStorage()
    }
  }, 20_000)

  it('stores the item a delegation was started for', async () => {
    const todo: TodoItem = {
      id: 4,
      position: 0,
      title: 'Fix ERC wiring',
      detail: '',
      status: 'in_progress',
      checks: [],
      results: {},
      verifiedEntry: null,
      verifiedAt: null,
    }
    const fixture = await setup({ todos: { read: async () => [todo] } })
    try {
      fixture.faux.setResponses([
        (context) => parentResponse(context, fauxToolCall('delegate', {
          subagentId: SUBAGENT_ID,
          task: 'Check the schematic',
          todoId: 4,
        })),
        () => fauxAssistantMessage('child answer'),
        () => fauxAssistantMessage('parent finished'),
      ])
      const submission = await fixture.parent.submit({ type: 'input', content: 'start' }, CONTEXT)
      await submission.wait(CONTEXT)

      expect(firstRecord(fixture.records).todoItemId).toBe(4)
    } finally {
      await fixture.harness.close(CONTEXT)
      await fixture.closeStorage()
    }
  }, 20_000)

  it('gives a verify delegation no tool that can change anything', async () => {
    const writes = defineTool({
      name: 'write',
      description: 'Write content to a file.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, content: { type: 'string' } },
        required: ['path', 'content'],
        additionalProperties: false,
      },
      async execute() {
        return { output: [{ type: 'text', text: 'written' }] }
      },
    })
    const shells = defineTool({
      name: 'bash',
      description: 'Execute a bash command.',
      parameters: {
        type: 'object',
        properties: { command: { type: 'string' } },
        required: ['command'],
        additionalProperties: false,
      },
      async execute() {
        return { output: [{ type: 'text', text: 'ran' }] }
      },
    })
    const todoUpdates = defineTool({
      name: 'todo_update',
      description: "Write the conversation task list.",
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      async execute() {
        return { output: [{ type: 'text', text: 'saved' }] }
      },
    })
    const todoCompletes = defineTool({
      name: 'todo_complete',
      description: "Run the item checks and mark it done.",
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      async execute() {
        return { output: [{ type: 'text', text: 'done' }] }
      },
    })
    const fixture = await setup({
      tools: [childTool, writes, shells, stateTool, unknownTool, snapshotsTool, todoUpdates, todoCompletes],
    })
    try {
      fixture.faux.setResponses([
        (context) => parentResponse(context, fauxToolCall('delegate', {
          subagentId: SUBAGENT_ID,
          task: 'Check the schematic',
          mode: 'verify',
        })),
        () => fauxAssistantMessage('three findings'),
      ])
      const submission = await fixture.parent.submit({ type: 'input', content: 'start' }, CONTEXT)
      await submission.wait(CONTEXT)

      const record = [...fixture.records.values()][0]
      if (record === undefined) throw new Error('the delegation never started')
      const harness = await fixture.open()
      try {
        const child = await harness.conversation(
          record.childConversationId as never,
          CONTEXT,
        )
        if (child === undefined) throw new Error('the child conversation is missing')
        const agent = await child.agent(CONTEXT)
        // The child keeps what reads and loses everything else: the allowlist drops a write, a write-shaped tool that is
        // not named in any denylist (`state`), and a tool nobody classified (`render`). The store is the exception it
        // makes on purpose: listing is reading, so `snapshots` stays — with its restore mode taken away.
        expect((agent.tools ?? []).map((tool) => tool.name).sort()).toEqual(['read', 'snapshots'])
        // A verify child reports; it neither edits the list nor turns a finding into a completed item.
        expect((agent.tools ?? []).map((tool) => tool.name)).not.toContain('todo_update')
        expect((agent.tools ?? []).map((tool) => tool.name)).not.toContain('todo_complete')
        const snapshots = (agent.tools ?? []).find((tool) => tool.name === 'snapshots')
        if (snapshots === undefined) throw new Error('the store is not offered to the verify child')
        const refused = await snapshots.execute({ mode: 'restore', turn: 1 }, undefined as never, CONTEXT)
        expect(refused).toMatchObject({ isError: true })
        expect(JSON.stringify(refused)).toContain('can list what a turn changed, not restore it')
      } finally {
        await harness.close(CONTEXT)
      }
    } finally {
      await fixture.closeStorage()
    }
  }, 30_000)

  it('runs two delegations from one parent turn concurrently', async () => {
    const fixture = await setup()
    let active = 0
    let maximum = 0
    try {
      const childAnswer = async () => {
        active += 1
        maximum = Math.max(maximum, active)
        await delay(60)
        active -= 1

        return fauxAssistantMessage('parallel answer')
      }
      fixture.faux.setResponses([
        (context) => parentResponse(context, [
          fauxToolCall('delegate', { subagentId: SUBAGENT_ID, task: 'first' }, { id: 'first' }),
          fauxToolCall('delegate', { subagentId: SUBAGENT_ID, task: 'second' }, { id: 'second' }),
        ]),
        childAnswer,
        childAnswer,
        () => fauxAssistantMessage('parent finished'),
      ])
      const submission = await fixture.parent.submit({ type: 'input', content: 'start both' }, CONTEXT)

      await expect(submission.wait(CONTEXT)).resolves.toMatchObject({ status: 'done' })
      expect(maximum).toBe(2)
      expect(fixture.records.size).toBe(2)
      expect([...fixture.records.values()].every((record) => record.status === 'done')).toBe(true)
    } finally {
      await fixture.harness.close(CONTEXT)
      await fixture.closeStorage()
    }
  }, 15_000)

  it('reattaches the parked parent to the child task after a Harness restart', async () => {
    const fixture = await setup()
    let harness = fixture.harness
    let childCalls = 0
    let announceFirstChild = (): void => {}
    const firstChild = new Promise<void>((resolve) => { announceFirstChild = resolve })
    try {
      const childAnswer = async (_context: Parameters<FauxResponseFactory>[0], options: Parameters<FauxResponseFactory>[1]) => {
        childCalls += 1
        if (childCalls === 1) {
          announceFirstChild()
          await new Promise<void>((resolve) => {
            if (options?.signal?.aborted === true) {
              resolve()
              return
            }
            options?.signal?.addEventListener('abort', () => resolve(), { once: true })
          })
        }

        return fauxAssistantMessage('answer after restart')
      }
      fixture.faux.setResponses([
        (context) => parentResponse(
          context,
          fauxToolCall('delegate', { subagentId: SUBAGENT_ID, task: 'survive restart' }),
        ),
        childAnswer,
        childAnswer,
        () => fauxAssistantMessage('parent finished'),
      ])
      const submission = await fixture.parent.submit({ type: 'input', content: 'start' }, CONTEXT)
      await firstChild
      await harness.close(CONTEXT)

      harness = await fixture.open()
      harness.resume()
      const resumed = await harness.submission(submission.id, CONTEXT)
      if (resumed === undefined) throw new Error('the parent submission disappeared on restart')
      await expect(resumed.wait(CONTEXT)).resolves.toMatchObject({ status: 'done' })
      expect(childCalls).toBeGreaterThanOrEqual(2)
      expect(firstRecord(fixture.records)).toMatchObject({ status: 'done', resultSummary: 'answer after restart' })
    } finally {
      await harness.close(CONTEXT)
      await fixture.closeStorage()
    }
  }, 20_000)
})
