import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai/models'
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux'
import type { FauxResponseFactory } from '@earendil-works/pi-ai/providers/faux'
import { Harness, MemoryStorage, createRegistry, defineExtension, defineTool } from '@earendil-works/pi-durable'
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { chatMessages } from '../agent.js'
import { turnSubmission } from '../agents/turn-reminder.js'
import { createBashTool } from '../capabilities/bash.js'
import { JobEntry } from './job-entry.js'
import { BackgroundJob } from './job-task.js'

const CONTEXT = BACKGROUND_CONTEXT

/** The shell the process builds, with no co-author: this suite is about the job, not the trailer. */
const bashTool = createBashTool({ coAuthor: async () => undefined })

/** The reminder the backend rides on every turn the person starts, so a test can prove a job's wake-up carries none. */
const REMINDER = 'Cake appends this to every message you answer. The user did not write it.'

const deferred = (): { promise: Promise<void>; open: () => void } => {
  const { promise, resolve } = Promise.withResolvers<void>()

  return { promise, open: () => { resolve() } }
}

/** The text blocks of one request's newest user message, exactly as the model reads them. */
const lastUserText = (context: Parameters<FauxResponseFactory>[0]): string => {
  const last = context.messages.findLast((message) => message.role === 'user')
  if (last === undefined || last.role !== 'user') return ''

  return typeof last.content === 'string'
    ? last.content
    : last.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
}

/** Poll a condition a background job reaches on its own, so no test depends on a fixed delay. */
const waitUntil = async (condition: () => Promise<boolean>, what: string): Promise<void> => {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    if (await condition()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`timed out waiting until ${what}`)
}

let workspace = ''

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'cake-job-'))
})

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true })
})

type Conversation = Awaited<ReturnType<typeof conversationOn>>['conversation']

/**
 * One conversation with Cake's backgrounded `bash` and a real environment: the tool answers at once, the job runs the
 * command, and its output reaches the model as a message.
 */
const conversationOn = async (faux: ReturnType<typeof fauxProvider>, gate?: () => Promise<void>) => {
  const models = createModels()
  models.setProvider(faux.provider)
  const holds = defineTool({
    name: 'hold',
    description: 'Holds the tool round open until the test lets go.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    replay: 'safe',
    async execute() {
      await gate?.()

      return { output: [{ type: 'text' as const, text: 'held' }] }
    },
  })
  const registry = createRegistry()
  registry.install(defineExtension({
    name: 'test-tools',
    tools: [bashTool, holds],
    tasks: [BackgroundJob],
  }))
  const memory = new MemoryStorage()
  const env = new NodeExecutionEnv({ cwd: workspace })
  const harness = await Harness.open(memory, { models, registry, env: () => env }, CONTEXT)
  const conversation = await harness.createConversation(
    {
      ownership: { kind: 'ownerless' },
      agent: { model: { provider: 'faux', modelId: 'parent' }, thinkingLevel: 'low' },
    },
    CONTEXT,
  )

  return {
    harness,
    conversation,
    close: async () => {
      await harness.close(CONTEXT)
      await memory.close(CONTEXT)
    },
  }
}

const jobIsLive = async (harness: Harness): Promise<boolean> =>
  (await harness.inspect(CONTEXT)).tasks.some((task) => task.record.kind === BackgroundJob.definition.name)

/**
 * A command that runs until the test says so: the job is then genuinely still working while the test decides, instead of
 * racing a sleep. `release` creates the file the shell waits for.
 */
const HELD_COMMAND = 'while [ ! -f go ]; do sleep 0.01; done; printf steered-output'
const release = async (): Promise<void> => {
  await writeFile(join(workspace, 'go'), '')
}

/** The transcript as the chat renders it, plus the raw entries for the kind that carries the job. */
const transcript = async (conversation: Conversation) => {
  const page = await conversation.entries({ order: 'ascending' }, 100, undefined, CONTEXT)

  return { entries: page.items, lines: chatMessages(page.items) }
}

describe('a tool that runs its work in the background', () => {
  it('answers at once, and the outcome comes back as a job line that starts a run when the agent is idle', async () => {
    const faux = fauxProvider({ provider: 'faux', models: [{ id: 'parent' }] })
    const seen: string[] = []
    const capture = (context: Parameters<FauxResponseFactory>[0]) => {
      seen.push(lastUserText(context))

      return fauxAssistantMessage('done')
    }
    faux.setResponses([
      () => fauxAssistantMessage(
        fauxToolCall('bash', { command: HELD_COMMAND, background: true }),
        { stopReason: 'toolUse' },
      ),
      capture,
      capture,
    ])
    const { conversation, harness, close } = await conversationOn(faux)
    try {
      const first = await conversation.submit(turnSubmission('run it', REMINDER), CONTEXT)
      await first.wait(CONTEXT)

      // The run answered while the command was still running: the tool handed it a job instead of waiting.
      expect(await jobIsLive(harness)).toBe(true)
      expect(seen).toHaveLength(1)
      expect(seen[0]).toContain('run it')
      expect(seen[0]).toContain(REMINDER)
      expect((await transcript(conversation)).lines.some((line) => line.role === 'job')).toBe(false)

      await release()
      await waitUntil(async () => seen.length === 2, 'the job result starts a run')

      const finished = await transcript(conversation)
      expect(finished.entries.some((entry) => entry.kind === JobEntry.kind)).toBe(true)
      const job = finished.lines.find((line) => line.role === 'job')
      expect(job?.text).toContain('Background job')
      expect(job?.text).toContain('steered-output')
      expect(job?.job).toMatchObject({ tool: 'bash', failed: false })
      // The person's own line stays the only user line: the job result is not something they typed.
      expect(finished.lines.filter((line) => line.role === 'user').map((line) => line.text)).toEqual(['run it'])
      // ...and the run it started read it, without the reminder: that belongs to a turn the person starts.
      expect(seen[1]).toContain('steered-output')
      expect(seen[1]).not.toContain(REMINDER)
    } finally {
      await close()
    }
  }, 30_000)

  it('leaves a call without background inline, so the output is in the tool result and no job exists', async () => {
    const faux = fauxProvider({ provider: 'faux', models: [{ id: 'parent' }] })
    const results: string[] = []
    faux.setResponses([
      () => fauxAssistantMessage(fauxToolCall('bash', { command: 'printf quick-output' }), { stopReason: 'toolUse' }),
      (context: Parameters<FauxResponseFactory>[0]) => {
        const last = context.messages.findLast((message) => message.role === 'toolResult')
        results.push(JSON.stringify(last?.role === 'toolResult' ? last.content : null))

        return fauxAssistantMessage('done')
      },
    ])
    const { conversation, harness, close } = await conversationOn(faux)
    try {
      const submitted = await conversation.submit({ type: 'input', content: 'quick one' }, CONTEXT)
      await submitted.wait(CONTEXT)

      // The run read the command's output in the tool result, as it did before jobs existed.
      expect(results).toHaveLength(1)
      expect(results[0]).toContain('quick-output')
      expect(results[0]).not.toContain('Started background job')
      expect(await jobIsLive(harness)).toBe(false)
      expect((await transcript(conversation)).lines.some((line) => line.role === 'job')).toBe(false)
    } finally {
      await close()
    }
  }, 30_000)

  it('steers the outcome into the run that is still working', async () => {
    const faux = fauxProvider({ provider: 'faux', models: [{ id: 'parent' }] })
    const seen: string[] = []
    const capture = (context: Parameters<FauxResponseFactory>[0]) => {
      seen.push(lastUserText(context))

      return fauxAssistantMessage('done')
    }
    faux.setResponses([
      // One round with two calls: the job starts while `hold` keeps the run busy, so the result has a run to join.
      () => fauxAssistantMessage(
        [fauxToolCall('bash', { command: HELD_COMMAND, background: true }), fauxToolCall('hold', {})],
        { stopReason: 'toolUse' },
      ),
      capture,
    ])
    const hold = deferred()
    const { conversation, harness, close } = await conversationOn(faux, () => hold.promise)
    try {
      const submitted = await conversation.submit({ type: 'input', content: 'go' }, CONTEXT)
      // The job finishes while the round is still open, so its result is queued as a steer rather than a new run.
      await waitUntil(async () => await jobIsLive(harness), 'the background job starts')
      await release()
      await waitUntil(async () => !(await jobIsLive(harness)), 'the background job settles')
      hold.open()
      await submitted.wait(CONTEXT)

      // The run read it at the boundary after its tool round, so one request carried it: no second run was needed.
      expect(seen).toHaveLength(1)
      expect(seen[0]).toContain('steered-output')
      expect((await transcript(conversation)).lines.filter((line) => line.role === 'job')).toHaveLength(1)
    } finally {
      await close()
    }
  }, 30_000)
})

describe('a tool calling another tool', () => {
  it('gets the real result instead of a job id, because a program cannot wait for a message', async () => {
    const faux = fauxProvider({ provider: 'faux', models: [{ id: 'parent' }] })
    const seen: string[] = []
    faux.setResponses([
      () => fauxAssistantMessage(fauxToolCall('host', {}), { stopReason: 'toolUse' }),
      (context: Parameters<FauxResponseFactory>[0]) => {
        const last = context.messages.findLast((message) => message.role === 'toolResult')
        seen.push(JSON.stringify(last?.role === 'toolResult' ? last.content : null))

        return fauxAssistantMessage('done')
      },
    ])
    const models = createModels()
    models.setProvider(faux.provider)
    // The program: it calls `bash` the way a code mode script does, and needs the output in its own result.
    const host = defineTool({
      name: 'host',
      description: 'Calls bash as a program would.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      replay: 'safe',
      async execute(_args, api, context) {
        const nested = await api.executeTool('bash', { command: 'printf nested-output', background: true }, context)

        // A schema-less tool hands a program its output text as `structuredOutput`.
        return { output: [{ type: 'text' as const, text: String(nested.structuredOutput) }] }
      },
    })
    const registry = createRegistry()
    registry.install(defineExtension({ name: 'test-tools', tools: [bashTool, host], tasks: [BackgroundJob] }))
    const memory = new MemoryStorage()
    const env = new NodeExecutionEnv({ cwd: workspace })
    const harness = await Harness.open(memory, { models, registry, env: () => env }, CONTEXT)
    try {
      const conversation = await harness.createConversation(
        {
          ownership: { kind: 'ownerless' },
          agent: { model: { provider: 'faux', modelId: 'parent' }, thinkingLevel: 'low' },
        },
        CONTEXT,
      )
      const submitted = await conversation.submit({ type: 'input', content: 'call it' }, CONTEXT)
      await submitted.wait(CONTEXT)

      expect(seen).toHaveLength(1)
      expect(seen[0]).toContain('nested-output')
      expect(seen[0]).not.toContain('Started background job')
    } finally {
      await harness.close(CONTEXT)
      await memory.close(CONTEXT)
    }
  }, 30_000)
})
