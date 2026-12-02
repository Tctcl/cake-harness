import { randomUUID } from 'node:crypto'

import type { Context } from '@earendil-works/chord/context'
import type { JsonValue } from '@earendil-works/chord/json'
import {
  SubmissionSettled,
  configure,
  defineExtension,
  defineTask,
  defineTool,
} from '@earendil-works/pi-durable'
import type {
  AgentChange,
  ConversationId,
  EntryRecord,
  RunningTask,
  TaskRuntime,
  ToolExecutionApi,
  ToolExecutionResult,
  ToolPark,
} from '@earendil-works/pi-durable'

import type { AgentRepository, ThinkingLevel } from '../agents/agent-repository.js'
import type { RunSettings } from '../agents/run-settings.js'
import type { ToolSelection } from '../agents/tool-selection.js'
import { composeSystemAppend } from '../agents/base-prompt.js'
import { createSnapshotVerifyExtension } from '../capabilities/snapshots.js'
import { renderReminder, turnSubmission } from '../agents/turn-reminder.js'
import type { ChatThread, ThreadRepository } from '../threads/thread-repository.js'
import type { ConversationTodosRepository } from '../threads/conversation-todos.js'
import { idFromNumber } from '../storage/postgres/ids.js'
import type { CallableSubagent, SubagentRepository } from '../subagents/subagent-repository.js'
import { DelegationRepository } from './delegation-repository.js'
import { createWorktree, worktreePlan } from './worktree.js'

export const DELEGATION_TIMEOUT_MS = 30 * 60 * 1000

/**
 * The tools a verify delegation may keep: what can only look. An allowlist rather than a list of writes, because a tool
 * added upstream, to an extension, or to a sub agent's grants has to be judged read-only before a verify child gets it.
 * `state` is absent on purpose: it replaces the conversation's pinned block, so it is a write like any other.
 */
const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'read',
  'grep',
  'find',
  'ls',
  'git',
  'web_fetch',
  // Reading the store is listing what changed, so a verification keeps it — through a wrapper that refuses `restore`.
  'snapshots',
])

const readOnlySelection = (selection: ToolSelection): ToolSelection => ({
  ...selection,
  extensions: [...selection.extensions, createSnapshotVerifyExtension()],
  tools: selection.tools.filter((tool) => READ_ONLY_TOOLS.has(tool.name)),
})

/** What a verify child is told, on top of its own instructions: the tools it lacks already say most of it. */
const VERIFY_INSTRUCTION = 'Verify only: examine what exists, report what is wrong with evidence, and change nothing.'
  + ' You have no tool that can write, edit or run a shell, and no way to restore a snapshot.'

export interface DelegateInput {
  readonly subagentId: string
  readonly task: string
  /** `verify` gives the child no tool that can change anything: read-only is a grant, not a request. */
  readonly mode?: 'work' | 'verify' | undefined
  readonly model?: string | undefined
  readonly thinkingLevel?: ThinkingLevel | undefined
  readonly worktree?: boolean | undefined
  readonly repoPath?: string | undefined
  /** One of the calling conversation's todo items, so the child's progress shows under it. */
  readonly todoId?: number | undefined
}

interface DelegationTaskInput {
  readonly id: string
  readonly mode: 'work' | 'verify'
  readonly parentThreadId: string
  readonly parentConversationId: number
  readonly parentTaskId: number
  readonly parentCallId: string
  readonly subagentId: string
  readonly task: string
  readonly modelId: string
  readonly thinkingLevel: ThinkingLevel
  readonly worktree: boolean
  readonly repoPath?: string
  readonly todoItemId: number | null
  readonly deadlineAt: number
}

interface ChildCheckpoint {
  readonly childConversationId: number
  readonly worktreePath: string | null
  readonly worktreeBranch: string | null
}

type DelegationCheckpoint =
  | { readonly phase: 'create' }
  | ({ readonly phase: 'submit' } & ChildCheckpoint)
  | ({ readonly phase: 'wait' } & ChildCheckpoint)

export interface DelegationResult {
  readonly [key: string]: JsonValue
  readonly text: string
  readonly worktreePath: string | null
  readonly worktreeBranch: string | null
}

export interface DelegateExtensionOptions {
  readonly threads: Pick<ThreadRepository, 'findByConversation'>
  readonly agents: Pick<AgentRepository, 'find'>
  readonly subagents: Pick<SubagentRepository, 'callableBy' | 'find'>
  /** The calling conversation's todo list, used to refuse a link to an item that does not exist. */
  readonly todos: Pick<ConversationTodosRepository, 'read'>
  readonly delegations: Pick<DelegationRepository, 'start' | 'finish'>
  readonly toolSelection: (profile: NonNullable<Awaited<ReturnType<AgentRepository['find']>>>) => Promise<ToolSelection>
  readonly runSettings: (
    profile: NonNullable<Awaited<ReturnType<AgentRepository['find']>>>,
    modelId: string,
    thinkingLevel: ThinkingLevel,
  ) => Promise<RunSettings>
  /** The sub agent's append as frozen by the delegation's first message, rather than today's setting. */
  readonly promptAppend: (
    conversationId: number,
    agentId: string,
    live: () => Promise<string>,
  ) => Promise<string>
}

const parameters = {
  type: 'object',
  properties: {
    mode: {
      type: 'string',
      enum: ['work', 'verify'],
      description: 'verify gives the sub agent read-only tools and asks it to report, never repair. Default work.',
    },
    subagentId: {
      type: 'string',
      minLength: 1,
      description: 'The id of a sub agent listed in the reminder after the user message.',
    },
    task: { type: 'string', minLength: 1, description: 'A complete, self-contained task for the sub agent.' },
    model: {
      type: 'string',
      minLength: 1,
      description: 'Optional allowed model override. Omit to use the sub agent default; override only for good reason.',
    },
    thinkingLevel: {
      type: 'string',
      enum: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
      description: 'Optional thinking-level override. Omit to use the sub agent default.',
    },
    worktree: { type: 'boolean', default: false, description: 'Run in a new git worktree; requires a container.' },
    repoPath: { type: 'string', minLength: 1, description: 'Repository path relative to /home/dev/workspace.' },
    todoId: {
      type: 'integer',
      minimum: 1,
      description: 'Optional id of one of this conversation\'s todo items; the sub agent\'s progress then shows under it.',
    },
  },
  required: ['subagentId', 'task'],
  additionalProperties: false,
} as const

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error)

const answerText = (entry: EntryRecord | undefined): string => {
  const message = entry?.model?.find((candidate) => candidate.role === 'assistant')
  if (message?.role !== 'assistant') return ''
  if (typeof message.content === 'string') return message.content

  return message.content.flatMap((block) => block.type === 'text' ? [block.text] : []).join('')
}

const childId = (checkpoint: DelegationCheckpoint): ConversationId | undefined =>
  checkpoint.phase === 'create' ? undefined : idFromNumber<ConversationId>(checkpoint.childConversationId)

type Runtime = TaskRuntime<DelegationTaskInput, DelegationCheckpoint, DelegationResult, object>
type Task = RunningTask<DelegationTaskInput, DelegationCheckpoint, DelegationResult>

const fail = async (
  options: DelegateExtensionOptions,
  task: Task,
  runtime: Runtime,
  error: unknown,
  context: Context,
): Promise<void> => {
  const message = errorText(error)
  await options.delegations.finish(task.input.id, 'failed', message)
  await runtime.commit(() => ({
    status: 'terminal',
    outcome: { status: 'failed', error: { message } },
  }), context)
}

const registration = (input: DelegationTaskInput, checkpoint: ChildCheckpoint) => ({
  id: input.id,
  parentThreadId: input.parentThreadId,
  parentConversationId: input.parentConversationId,
  parentTaskId: input.parentTaskId,
  parentCallId: input.parentCallId,
  subagentId: input.subagentId,
  childConversationId: checkpoint.childConversationId,
  worktreePath: checkpoint.worktreePath,
  worktreeBranch: checkpoint.worktreeBranch,
  todoItemId: input.todoItemId,
})

/** The durable child task is the restart anchor: Harness.open resumes it and wakes the parent's parked tool wait. */
export const createDelegationTask = (options: DelegateExtensionOptions) =>
  defineTask<DelegationTaskInput, DelegationCheckpoint, DelegationResult, object>({
    name: 'cake-delegation',
    version: 1,
    initial: () => ({ phase: 'create' }),
    phases: {
      async create(task, runtime, context) {
        try {
          await runtime.commit(async (tx) => {
            const child = await tx.createConversation({ ownership: { kind: 'task', taskId: runtime.taskId } })

            return {
              status: 'running' as const,
              checkpoint: {
                phase: 'submit',
                childConversationId: Number(child.id),
                worktreePath: null,
                worktreeBranch: null,
              } satisfies DelegationCheckpoint,
            }
          }, context)
        } catch (error) {
          await fail(options, task, runtime, error, context)
        }
      },

      async submit(task, runtime, context) {
        const checkpoint = task.state.checkpoint
        const conversationId = idFromNumber<ConversationId>(checkpoint.childConversationId)
        try {
          // Register before setup so a bad repo, archived profile or missing key still leaves a visible failed row.
          await options.delegations.start(registration(task.input, checkpoint))
          const [profile, parent, child] = await Promise.all([
            options.agents.find(task.input.subagentId),
            runtime.agent(context),
            runtime.conversation(conversationId, context),
          ])
          if (profile?.kind !== 'subagent' || profile.archivedAt !== null) {
            throw new Error('the sub agent is no longer available')
          }
          if (child === undefined) throw new Error('the child conversation is missing')

          let worktreePath: string | null = null
          let worktreeBranch: string | null = null
          if (task.input.worktree) {
            const env = await runtime.env(context)
            if (env === undefined) throw new Error('worktree delegation requires a workspace container')
            const plan = worktreePlan(task.input.id, parent.cwd, task.input.repoPath)
            await createWorktree(env, plan, context)
            worktreePath = plan.path
            worktreeBranch = plan.branch
            await options.delegations.start(registration(task.input, {
              ...checkpoint,
              worktreePath,
              worktreeBranch,
            }))
          }

          const [granted, settings] = await Promise.all([
            options.toolSelection(profile),
            options.runSettings(profile, task.input.modelId, task.input.thinkingLevel),
          ])
          const selection = task.input.mode === 'verify' ? readOnlySelection(granted) : granted
          // Frozen on the child's first message: editing the sub agent's append steers later delegations only.
          const append = composeSystemAppend(
            await options.promptAppend(Number(conversationId), profile.id, async () => profile.systemPromptAppend),
          )
          const change: AgentChange = {
            model: settings.model,
            thinkingLevel: settings.thinkingLevel,
            ...selection,
            // `null` clears an instructions section a delegation started under the old prompt may have left behind.
            instructions: append ?? null,
            cwd: worktreePath ?? parent.cwd ?? null,
          }
          // The child is a sub agent, so its reminder carries its instructions and its own tools: never ask_user or
          // delegate, which tool selection has already dropped for it.
          const reminder = renderReminder({
            instructions: task.input.mode === 'verify'
              ? `${profile.instructions}\n\n${VERIFY_INSTRUCTION}`.trim()
              : profile.instructions,
            tools: selection.tools,
            subagents: [],
            skills: [],
          })

          await runtime.commit(async (tx) => {
            await configure(tx, conversationId, change)
            await child.admit(tx, {
              ...turnSubmission(task.input.task, reminder),
              notify: { taskId: runtime.taskId, key: task.input.id },
            })

            return {
              status: 'sleeping',
              until: task.input.deadlineAt,
              signals: [SubmissionSettled.key(task.input.id)],
              checkpoint: { ...checkpoint, phase: 'wait', worktreePath, worktreeBranch } satisfies DelegationCheckpoint,
            }
          }, context)
        } catch (error) {
          await fail(options, task, runtime, error, context)
        }
      },

      async wait(task, runtime, context) {
        const checkpoint = task.state.checkpoint
        try {
          const settled = await runtime.readSignal(SubmissionSettled, task.input.id, context)
          if (settled?.kind !== 'value') {
            if (runtime.now() < task.input.deadlineAt) {
              await runtime.sleepUntil(task.input.deadlineAt, checkpoint, context)
              return
            }
            const child = await runtime.conversation(idFromNumber<ConversationId>(checkpoint.childConversationId), context)
            await child?.abort(context)
            throw new Error('the delegation timed out after 30 minutes')
          }

          const submission = settled.value
          if (submission.status !== 'done') {
            throw new Error(`the sub agent run ended without an answer: ${submission.reason}`)
          }
          if (submission.answer === undefined) throw new Error('the sub agent run settled without a final answer')
          const childContext = await runtime.context(
            idFromNumber<ConversationId>(checkpoint.childConversationId),
            context,
          )
          const result: DelegationResult = {
            text: answerText(childContext.entries.find((entry) => entry.id === submission.answer)),
            worktreePath: checkpoint.worktreePath,
            worktreeBranch: checkpoint.worktreeBranch,
          }
          await options.delegations.finish(task.input.id, 'done', result.text)
          await runtime.commit(() => ({
            status: 'terminal',
            outcome: { status: 'completed', result },
          }), context)
        } catch (error) {
          await fail(options, task, runtime, error, context)
        }
      },
    },

    async abort(task, runtime, context) {
      const conversationId = childId(task.state.checkpoint)
      if (conversationId !== undefined) {
        const child = await runtime.conversation(conversationId, context)
        await child?.abort(context)
      }
      await options.delegations.finish(task.input.id, 'failed', 'the delegation was aborted')
      await runtime.commit(() => ({
        status: 'terminal',
        outcome: { status: 'aborted', reason: 'the delegation was aborted' },
      }), context)
    },
  })

const checkpointOf = (
  checkpoint: JsonValue | undefined,
): { id: string; taskId: number; deadlineAt: number } | undefined => {
  if (typeof checkpoint !== 'object' || checkpoint === null || Array.isArray(checkpoint)) return undefined
  const id = checkpoint['id']
  const taskId = checkpoint['taskId']
  const deadlineAt = checkpoint['deadlineAt']

  return typeof id === 'string' && typeof taskId === 'number' && typeof deadlineAt === 'number'
    ? { id, taskId, deadlineAt }
    : undefined
}

const withWorktree = (result: DelegationResult): string => {
  if (result.worktreePath === null || result.worktreeBranch === null) return result.text

  return `${result.text}\n\nWorktree: ${result.worktreePath}\nBranch: ${result.worktreeBranch}`
}

const failedResult = (message: string, details?: { readonly [key: string]: JsonValue }): ToolExecutionResult => ({
  output: [{ type: 'text', text: message }],
  isError: true,
  ...(details === undefined ? {} : { details }),
})

/**
 * `agents.id` is a `uuid` column, so a lookup with anything else is a driver error rather than a missing row. A model that
 * answers with a name or a truncated id is exactly the mistake this message exists for, so the shape is checked before the
 * query: a malformed id is an id no sub agent has, and never a failed tool call.
 */
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Why `delegate` refused an id, in words the model can act on, plus the sub agents it may call right now. Every reminder in
 * the context names ids, and an older turn's list is still readable there, so a wrong id is a mistake worth answering
 * rather than a wall: the reply has to say which list is current.
 */
const refusalReason = async (
  subagentId: string,
  thread: Pick<ChatThread, 'agentId' | 'workspaceId'>,
  available: readonly CallableSubagent[],
  options: DelegateExtensionOptions,
): Promise<string> => {
  const callable = available.length === 0
    ? 'this agent has no sub agents assigned to it'
    : `callable now: ${available.map((candidate) => `${candidate.name} (${candidate.id})`).join(', ')}`
  const found = uuidPattern.test(subagentId) ? await options.subagents.find(subagentId) : undefined
  // A sub agent of another workspace is one this agent can never call, and naming it would confirm that an id the model
  // guessed exists somewhere in the installation. It reads as an id nobody has.
  const known = found !== undefined && found.workspaceId === thread.workspaceId ? found : undefined
  const why = known === undefined
    ? `no sub agent has the id ${subagentId}`
    : known.archivedAt !== null
      ? `sub agent ${known.name} was archived`
      : known.callableBy.includes(thread.agentId)
        ? `sub agent ${known.name} is listed for this agent but is not callable in this turn`
        : `sub agent ${known.name} is not assigned to this agent`

  return `${why}; ${callable}`
}

/** Exported for focused replay tests; pi-durable invokes the same function through the registered tool. */
export const executeDelegate = async (
  args: DelegateInput,
  api: ToolExecutionApi,
  options: DelegateExtensionOptions,
  taskDefinition: ReturnType<typeof createDelegationTask>,
  context: Context,
): Promise<ToolExecutionResult | ToolPark> => {
  const thread = await options.threads.findByConversation(Number(api.conversationId))
  if (thread === undefined) return failedResult('the parent conversation is not a chat thread')
  const available = await options.subagents.callableBy(thread.agentId)
  const subagent = available.find((candidate) => candidate.id === args.subagentId)
  if (subagent === undefined) return failedResult(await refusalReason(args.subagentId, thread, available, options))
  if (args.task.trim() === '') return failedResult('task must not be empty')
  const modelId = args.model ?? subagent.modelId
  if (!subagent.allowedModels.includes(modelId)) {
    return failedResult(
      `model ${modelId} is not allowed for sub agent ${subagent.name}. Allowed models: ${subagent.allowedModels.join(', ')}`,
    )
  }
  // Checked before the child exists: a link to an item that is not in this conversation's list is a mistake the model
  // can fix while it still has the list in front of it.
  if (args.todoId !== undefined) {
    const items = await options.todos.read(Number(api.conversationId))
    if (!items.some((item) => item.id === args.todoId)) {
      const known = items.length === 0
        ? 'this conversation has no todo items'
        : `this conversation's items are ${items.map((item) => `${String(item.id)} (${item.title})`).join(', ')}`

      return failedResult(`there is no todo item ${String(args.todoId)}: ${known}`)
    }
  }

  const previous = checkpointOf(api.checkpoint)
  // A replay before the first park has no checkpoint. The memo makes the external child task idempotent even then.
  const identity = previous ?? await api.memo<{ id: string; deadlineAt: number }>('cake-delegation', {
    id: randomUUID(),
    deadlineAt: api.now() + DELEGATION_TIMEOUT_MS,
  }, context)
  const id = identity.id
  const input: DelegationTaskInput = {
    id,
    parentThreadId: thread.id,
    parentConversationId: Number(api.conversationId),
    parentTaskId: Number(api.taskId),
    parentCallId: api.callId,
    subagentId: args.subagentId,
    mode: args.mode ?? 'work',
    task: args.task,
    modelId,
    thinkingLevel: args.thinkingLevel ?? subagent.thinkingLevel,
    worktree: args.worktree ?? false,
    ...(args.repoPath === undefined ? {} : { repoPath: args.repoPath }),
    todoItemId: args.todoId ?? null,
    deadlineAt: identity.deadlineAt,
  }
  const taskId = await api.createTask(taskDefinition, input, {
    ownership: { kind: 'task', taskId: api.taskId },
    key: 'delegation',
  }, context)
  const checkpoint = { id, taskId: Number(taskId), deadlineAt: input.deadlineAt }
  await api.details({
    delegationId: id,
    subagentId: args.subagentId,
    modelId,
    thinkingLevel: input.thinkingLevel,
    status: 'running',
  }, context)

  const settled = api.wake === undefined ? undefined : await api.getTask(taskId, context)
  if (settled?.state.status !== 'terminal') {
    return { kind: 'wait', on: [taskId], policy: 'allSettled', checkpoint }
  }

  const outcome = settled.state.outcome
  if (outcome.status === 'completed') {
    await api.details({
      delegationId: id,
      subagentId: args.subagentId,
      status: 'done',
      worktreePath: outcome.result.worktreePath,
      worktreeBranch: outcome.result.worktreeBranch,
    }, context)

    return {
      output: [{ type: 'text', text: withWorktree(outcome.result) }],
      details: { delegationId: id, status: 'done', ...outcome.result },
    }
  }

  const message = outcome.status === 'failed' || outcome.status === 'faulted'
    ? outcome.error.message
    : outcome.status === 'aborted'
      ? outcome.reason ?? 'the delegation was aborted'
      : `the delegation could not resume: ${outcome.reason}`
  await options.delegations.finish(id, 'failed', message)

  return failedResult(message, { delegationId: id, subagentId: args.subagentId, status: 'failed' })
}

export const createDelegateExtension = (options: DelegateExtensionOptions) => {
  const task = createDelegationTask(options)
  const delegate = defineTool({
    name: 'delegate',
    description: 'Run one listed sub agent on a self-contained task and wait for its final result. Calls in one round run in parallel. The reminder after the user message lists the sub agents, their default and allowed models.',
    parameters,
    replay: 'safe',
    executionMode: 'parallel',
    async execute(args, api, context) {
      return executeDelegate(args as DelegateInput, api, options, task, context)
    },
  })

  // No section: the callable list belongs to the turn's reminder, rebuilt from live rows on every submission. A
  // section would be a second copy of the list in the system message, which is the copy that went stale.
  return defineExtension({
    name: 'delegate',
    tools: [delegate],
    tasks: [task],
  })
}
