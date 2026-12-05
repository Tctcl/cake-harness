import { BACKGROUND_CONTEXT as CONTEXT } from '@earendil-works/chord/context'
import type { JsonValue } from '@earendil-works/chord/json'
import { createModels } from '@earendil-works/pi-ai/models'
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux'
import {
  Harness,
  LiveDoc,
  MemoryStorage,
  createRegistry,
  defineExtension,
  defineTool,
} from '@earendil-works/pi-durable'
import type { ConversationId, Storage, TaskId, ToolRegistration } from '@earendil-works/pi-durable'
import { describe, expect, it } from 'vitest'

import { APPROVAL_DECISION, approvalOf, approvalSummary, decideApproval, gateTool } from './approval-gate.js'
import { ApprovedToolsDoc } from './approval-gate.js'
import type { PermissionMode } from './permission-mode.js'
import { DEFAULT_APPROVAL_POLICY } from './policy.js'
import type { ApprovalPolicy } from './policy.js'

/**
 * The gate against a real pi-durable Harness: a turn parks at the gate, the decision wakes it, and the tool runs — or
 * refuses — with the person's answer in front of the model. MemoryStorage stands in for Postgres, and the model is a
 * stub, because what is under test is the pause, not the provider.
 */

interface BashInput {
  readonly command: string
}

/** The tool the policy stops: the real `bash` gate's shape, with nothing to run. */
const gatedBash = (ran: string[]): ToolRegistration =>
  defineTool({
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
      ran.push(input.command)

      return { output: [{ type: 'text' as const, text: `ran: ${input.command}` }] }
    },
  })

/** A storage that survives the harness closing it: what a database does across a process restart. */
const survivesClose = (memory: MemoryStorage): Storage =>
  new Proxy(memory, {
    get(target, property, receiver) {
      if (property === 'close') return async () => undefined
      const value: unknown = Reflect.get(target, property, receiver)

      return typeof value === 'function' ? value.bind(target) : value
    },
  })

const sleep = async (ms: number): Promise<void> => await new Promise((resolve) => setTimeout(resolve, ms))

const setup = async (
  policy: ApprovalPolicy = DEFAULT_APPROVAL_POLICY,
  mode: PermissionMode = 'ask',
) => {
  const faux = fauxProvider({ provider: 'faux', models: [{ id: 'cake' }] })
  const models = createModels()
  models.setProvider(faux.provider)
  const ran: string[] = []
  const registry = createRegistry()
  // The gate the registry builds: the same `gateTool` pass `createToolRegistry` makes over every installed tool.
  const extension = defineExtension({
    name: 'gated-tools',
    tools: [gateTool(gatedBash(ran), { decisions: async () => ({ policy, mode }) })],
  })
  registry.install(extension)
  const storage = survivesClose(new MemoryStorage())
  const open = (): Promise<Harness> => Harness.open(storage, { models, registry }, CONTEXT)
  const harness = await open()
  // Another conversation of the same thread's tree, which is what a sub agent's call waits in.
  const anotherConversation = async (): Promise<Awaited<ReturnType<Harness['createConversation']>>> =>
    await harness.createConversation(
      {
        ownership: { kind: 'ownerless' },
        agent: {
          model: { provider: 'faux', modelId: 'cake' },
          thinkingLevel: 'low',
          extensions: [extension],
          tools: extension.tools ?? [],
        },
      },
      CONTEXT,
    )
  const conversation = await anotherConversation()

  return { faux, ran, open, harness, conversation, anotherConversation }
}

interface Slot {
  readonly callId: string
  readonly status: string
  readonly taskId: TaskId | undefined
  readonly details: JsonValue | undefined
}

const slotOf = async (harness: Harness, conversationId: ConversationId, callId: string): Promise<Slot | undefined> => {
  const live = await harness.snapshot(LiveDoc, conversationId, CONTEXT)
  const slot = live?.tools?.find((candidate) => candidate.callId === callId)
  if (slot === undefined) return undefined

  return { callId: slot.callId, status: slot.status, taskId: slot.taskId, details: slot.details }
}

/** Wait until the call is parked at its gate, which is the state every case here starts from. */
const parkedCall = async (harness: Harness, conversationId: ConversationId, callId: string): Promise<Slot> => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const slot = await slotOf(harness, conversationId, callId)
    if (slot?.status === 'sleeping') return slot
    await sleep(10)
  }

  throw new Error(`the call ${callId} never parked at its gate`)
}

const toolResultText = async (harness: Harness, conversationId: ConversationId): Promise<string> => {
  const conversation = await harness.conversation(conversationId, CONTEXT)
  if (conversation === undefined) throw new Error('the conversation did not survive the reopen')
  const page = await conversation.entries({ order: 'ascending' }, 50, undefined, CONTEXT)
  return page.items
    .flatMap((entry) => entry.model ?? [])
    .filter((message) => message.role === 'toolResult')
    .flatMap((message) => (typeof message.content === 'string' ? [message.content] : message.content))
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n')
}

const pushTurn = () => [
  () => fauxAssistantMessage(
    [fauxToolCall('bash', { command: 'git push origin main' }, { id: 'call-1' })],
    { stopReason: 'toolUse' },
  ),
  () => fauxAssistantMessage('the branch is pushed'),
]

describe('a tool call at the approval gate, on a real harness', () => {
  it('parks, publishes the card, and runs once the person approves it', async () => {
    const fixture = await setup()
    try {
      fixture.faux.setResponses(pushTurn())
      const submission = await fixture.conversation.submit({ type: 'input', content: 'push it' }, CONTEXT)

      const slot = await parkedCall(fixture.harness, fixture.conversation.id, 'call-1')
      // Nothing ran while the call waited: the park is in front of the tool, not around it.
      expect(fixture.ran).toEqual([])
      expect(approvalOf(slot.details)).toMatchObject({ tool: 'bash', reason: 'pushes to a remote' })

      if (slot.taskId === undefined) throw new Error('the parked call has no task')
      const delivered = await fixture.harness.signal(
        slot.taskId,
        APPROVAL_DECISION,
        'call-1',
        { decision: 'once' },
        CONTEXT,
      )
      expect(delivered).toBe('delivered')

      await expect(submission.wait(CONTEXT)).resolves.toMatchObject({ status: 'done' })
      expect(fixture.ran).toEqual(['git push origin main'])
      await expect(toolResultText(fixture.harness, fixture.conversation.id))
        .resolves.toContain('ran: git push origin main')
    } finally {
      await fixture.harness.close(CONTEXT)
    }
  }, 30_000)

  it('refuses with the reason the person gave, and the model reads it', async () => {
    const fixture = await setup()
    try {
      fixture.faux.setResponses(pushTurn())
      const submission = await fixture.conversation.submit({ type: 'input', content: 'push it' }, CONTEXT)
      const slot = await parkedCall(fixture.harness, fixture.conversation.id, 'call-1')

      if (slot.taskId === undefined) throw new Error('the parked call has no task')
      await fixture.harness.signal(
        slot.taskId,
        APPROVAL_DECISION,
        'call-1',
        { decision: 'deny', reason: 'that remote is a mirror' },
        CONTEXT,
      )

      await expect(submission.wait(CONTEXT)).resolves.toMatchObject({ status: 'done' })
      // A deny is a refusal the model can act on, not a dropped call: the reason is in the tool's own result.
      expect(fixture.ran).toEqual([])
      await expect(toolResultText(fixture.harness, fixture.conversation.id))
        .resolves.toContain('the user denied this call — that remote is a mirror')
    } finally {
      await fixture.harness.close(CONTEXT)
    }
  }, 30_000)

  it('is still waiting after a restart, and the decision given to the reopened harness finishes the call', async () => {
    const fixture = await setup()
    try {
      fixture.faux.setResponses(pushTurn())
      void fixture.conversation.submit({ type: 'input', content: 'push it' }, CONTEXT)
      const parked = await parkedCall(fixture.harness, fixture.conversation.id, 'call-1')
      await fixture.harness.close(CONTEXT)

      // A new process over the same storage: no memory of the call, only what was committed.
      const reopened = await fixture.open()
      try {
        const slot = await slotOf(reopened, fixture.conversation.id, 'call-1')
        expect(slot?.status).toBe('sleeping')
        expect(approvalOf(slot?.details)).toMatchObject({ reason: 'pushes to a remote' })

        if (parked.taskId === undefined) throw new Error('the parked call has no task')
        await reopened.signal(
          parked.taskId,
          APPROVAL_DECISION,
          'call-1',
          { decision: 'once' },
          CONTEXT,
        )

        // The wait outlived the process, so the answer reaches a call that is still there to take it.
        for (let attempt = 0; attempt < 200 && fixture.ran.length === 0; attempt += 1) await sleep(10)
        expect(fixture.ran).toEqual(['git push origin main'])
        await expect(toolResultText(reopened, fixture.conversation.id))
          .resolves.toContain('ran: git push origin main')
      } finally {
        await reopened.close(CONTEXT)
      }
    } finally {
      await fixture.harness.close(CONTEXT)
    }
  }, 30_000)

  it('runs without asking when the policy names the tool, and refuses when it denies it', async () => {
    const allowed = await setup({
      ...DEFAULT_APPROVAL_POLICY,
      tools: { bash: 'allow' },
    })
    try {
      allowed.faux.setResponses(pushTurn())
      await expect(allowed.conversation.submit({ type: 'input', content: 'push it' }, CONTEXT).then((submission) =>
        submission.wait(CONTEXT)))
        .resolves.toMatchObject({ status: 'done' })
      expect(allowed.ran).toEqual(['git push origin main'])
    } finally {
      await allowed.harness.close(CONTEXT)
    }

    const denied = await setup({ ...DEFAULT_APPROVAL_POLICY, tools: { bash: 'deny' } })
    try {
      denied.faux.setResponses(pushTurn())
      await denied.conversation.submit({ type: 'input', content: 'push it' }, CONTEXT).then((submission) =>
        submission.wait(CONTEXT))
      expect(denied.ran).toEqual([])
      await expect(toolResultText(denied.harness, denied.conversation.id))
        .resolves.toContain('the approval policy denies this call')
    } finally {
      await denied.harness.close(CONTEXT)
    }
  }, 30_000)
})

describe('answering a waiting call', () => {
  it('records the decision, approves the tool for the conversation, and lets the call run', async () => {
    const fixture = await setup()
    try {
      fixture.faux.setResponses(pushTurn())
      const submission = await fixture.conversation.submit({ type: 'input', content: 'push it' }, CONTEXT)
      await parkedCall(fixture.harness, fixture.conversation.id, 'call-1')

      await expect(
        decideApproval(fixture.harness, [fixture.conversation.id], 'call-1', { decision: 'conversation' }, CONTEXT),
      ).resolves.toBe('approved')
      await expect(submission.wait(CONTEXT)).resolves.toMatchObject({ status: 'done' })
      expect(fixture.ran).toEqual(['git push origin main'])

      // The audit entry is in the transcript, and the conversation document means the next call does not ask.
      const conversation = await fixture.harness.conversation(fixture.conversation.id, CONTEXT)
      if (conversation === undefined) throw new Error('the conversation is gone')
      const page = await conversation.entries({ order: 'ascending' }, 50, undefined, CONTEXT)
      const recorded = page.items.filter((entry) => entry.kind === 'cake.tool-approval')
      expect(recorded).toHaveLength(1)
      await expect(fixture.harness.snapshot(ApprovedToolsDoc, fixture.conversation.id, CONTEXT))
        .resolves.toEqual({ tools: ['bash'] })
      expect(approvalSummary({ callId: 'call-1', tool: 'bash', decision: 'conversation' }))
        .toBe('Approved bash for this conversation')
    } finally {
      await fixture.harness.close(CONTEXT)
    }
  }, 30_000)

  it('answers a call waiting in another conversation of the thread, which is how a sub agent’s card is answered', async () => {
    const fixture = await setup()
    try {
      // The route searches the thread's own conversation first and its delegations after, so the call is parked in the
      // second of the two: only a search that walks the whole list reaches it.
      const child = await fixture.anotherConversation()
      fixture.faux.setResponses(pushTurn())
      const submission = await child.submit({ type: 'input', content: 'push it' }, CONTEXT)
      await parkedCall(fixture.harness, child.id, 'call-1')

      await expect(
        decideApproval(fixture.harness, [fixture.conversation.id, child.id], 'call-1', { decision: 'once' }, CONTEXT),
      ).resolves.toBe('approved')
      await expect(submission.wait(CONTEXT)).resolves.toMatchObject({ status: 'done' })
      expect(fixture.ran).toEqual(['git push origin main'])

      // The record follows the call: it is in the child's transcript, which is the one its card belongs to.
      const waiting = await fixture.harness.conversation(child.id, CONTEXT)
      if (waiting === undefined) throw new Error('the child conversation is gone')
      const page = await waiting.entries({ order: 'ascending' }, 50, undefined, CONTEXT)
      expect(page.items.filter((entry) => entry.kind === 'cake.tool-approval')).toHaveLength(1)
    } finally {
      await fixture.harness.close(CONTEXT)
    }
  }, 30_000)

  it('answers a second call of an approved tool without asking again, and refuses one nobody waits on', async () => {
    const fixture = await setup()
    try {
      fixture.faux.setResponses(pushTurn())
      const submission = await fixture.conversation.submit({ type: 'input', content: 'push it' }, CONTEXT)
      await parkedCall(fixture.harness, fixture.conversation.id, 'call-1')
      await decideApproval(fixture.harness, [fixture.conversation.id], 'call-1', { decision: 'conversation' }, CONTEXT)
      await submission.wait(CONTEXT)

      // A call that is not waiting at a gate is not answerable, and the round is over: neither the settled call nor
      // one that never existed leaves anything to answer, so nothing is recorded for either.
      await expect(
        decideApproval(fixture.harness, [fixture.conversation.id], 'call-1', { decision: 'once' }, CONTEXT),
      ).resolves.toBe('not-found')
      await expect(
        decideApproval(fixture.harness, [fixture.conversation.id], 'call-nope', { decision: 'once' }, CONTEXT),
      ).resolves.toBe('not-found')
    } finally {
      await fixture.harness.close(CONTEXT)
    }
  }, 30_000)
})
