import type { Context } from '@earendil-works/chord/context'
import { defineExtension, defineTool } from '@earendil-works/pi-durable'
import type { ToolExecutionApi, ToolExecutionResult } from '@earendil-works/pi-durable'
import { z } from 'zod'

import { submitNotice } from '../agents/steering.js'
import { statusWithAssignee } from '../delegations/assign-todo.js'
import type { DelegationStatus } from '../delegations/delegation-repository.js'
import type {
  ConversationTodosRepository,
  TodoCheck,
  TodoCheckResult,
  TodoExpectation,
  TodoItemDraft,
  TodoStatus,
} from '../threads/conversation-todos.js'
import {
  checksMatch,
  TODO_CHECK_LIMIT,
  TODO_CHECK_NAME_LIMIT,
  TODO_CHECK_TIMEOUT_MAX_SECONDS,
  TODO_CHECK_TIMEOUT_SECONDS,
  TODO_COMMAND_LIMIT,
  TODO_COMPLETE_BUDGET_MS,
  TODO_DETAIL_LIMIT,
  TODO_ITEM_LIMIT,
  TODO_OUTCOME_LIMIT,
  TODO_TITLE_LIMIT,
} from '../threads/conversation-todos.js'
import { renderTodoSection } from '../threads/todo-render.js'
import { todoExpectationSchema } from './repo-checks.js'
import { TodoCheckEntry, todoCheckEntryData, todoCheckMessage } from './todo-entry.js'
import type { TodoCheckLine } from './todo-entry.js'
import { resolveTodoChecks, runTodoChecks } from './todo-checks.js'
import type { CheckEnvironment } from './todo-checks.js'
import type { HarnessTelemetry } from '../telemetry/emitter.js'

const expectationParameters = {
  oneOf: [
    {
      type: 'object',
      properties: { kind: { type: 'string', const: 'exit' }, code: { type: 'integer' } },
      required: ['kind', 'code'],
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: { kind: { type: 'string', const: 'contains' }, text: { type: 'string', minLength: 1 } },
      required: ['kind', 'text'],
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: {
        kind: { type: 'string', const: 'regex' },
        pattern: { type: 'string', minLength: 1 },
        flags: { type: 'string' },
      },
      required: ['kind', 'pattern', 'flags'],
      additionalProperties: false,
    },
  ],
} as const

const checkParameters = {
  oneOf: [
    {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          minLength: 1,
          maxLength: TODO_CHECK_NAME_LIMIT,
          description: 'A short name for the check, unique within the item; results are recorded under it.',
        },
        command: {
          type: 'string',
          minLength: 1,
          maxLength: TODO_COMMAND_LIMIT,
          description: 'The command the harness runs in the workspace container.',
        },
        expect: {
          ...expectationParameters,
          description: 'exit: the exit code must equal it. contains: the output must contain the text. regex: the output must match.',
        },
        timeoutSeconds: {
          type: 'integer',
          minimum: 1,
          maximum: TODO_CHECK_TIMEOUT_MAX_SECONDS,
          default: TODO_CHECK_TIMEOUT_SECONDS,
          description: 'How long the command may run. Default 60, maximum 600.',
        },
      },
      required: ['name', 'command', 'expect'],
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: {
        use: {
          type: 'string',
          minLength: 1,
          maxLength: TODO_CHECK_NAME_LIMIT,
          description: 'The name of a check the repository declares in .cake/checks.json, as the reminder lists it.',
        },
      },
      required: ['use'],
      additionalProperties: false,
    },
  ],
} as const

const itemParameters = {
  type: 'object',
  properties: {
    id: { type: 'integer', minimum: 1, description: 'Omit to add an item; an existing id edits it in place.' },
    title: { type: 'string', minLength: 1, maxLength: TODO_TITLE_LIMIT },
    detail: { type: 'string', maxLength: TODO_DETAIL_LIMIT },
    status: {
      type: 'string',
      enum: ['pending', 'in_progress', 'blocked', 'done'],
      description: 'done cannot be set here: todo_complete runs the item\'s checks and is the only way to done.',
    },
    checks: {
      type: 'array',
      maxItems: TODO_CHECK_LIMIT,
      items: checkParameters,
      description: 'Acceptance checks the harness runs before the item may become done. Either spell one out with'
        + ' name, command and expect, or name a check the repository declares in .cake/checks.json as {"use": "name"}.',
    },
    delegationId: {
      type: ['string', 'null'],
      description: 'The delegation id delegate returned, when a sub agent owns this item. Omit to keep the assignee the'
        + ' item has; null hands it back to your own list. An assigned item follows its sub agent.'
        + ' Assigned items may run in parallel.',
    },
  },
  required: ['title', 'status'],
  additionalProperties: false,
} as const

const updateParameters = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      maxItems: TODO_ITEM_LIMIT,
      items: itemParameters,
      description: 'The whole list, in order. Items omitted here are deleted.',
    },
  },
  required: ['items'],
  additionalProperties: false,
} as const

const completeParameters = {
  type: 'object',
  properties: {
    id: { type: 'integer', minimum: 1, description: 'The item id, as the reminder lists it.' },
    outcome: {
      type: 'string',
      maxLength: TODO_OUTCOME_LIMIT,
      description: 'One or two sentences on how it ended, which the person reads in the Todos panel.',
    },
  },
  required: ['id'],
  additionalProperties: false,
} as const

/**
 * One check as `todo_update` takes it: a reference to a check the repository declares, or a command spelled out. The
 * discriminator the stored form carries is written here, so the model never has to say it.
 */
type TodoCheckInput =
  | { readonly use: string }
  | {
    readonly name: string
    readonly command: string
    readonly expect: TodoExpectation
    readonly timeoutSeconds?: number | undefined
  }

interface TodoUpdateInput {
  readonly items: readonly {
    readonly id?: number | undefined
    readonly title: string
    readonly detail?: string | undefined
    readonly status: TodoStatus
    readonly checks?: readonly TodoCheckInput[] | undefined
    readonly delegationId?: string | null | undefined
  }[]
}

interface TodoCompleteInput {
  readonly id: number
  readonly outcome?: string | undefined
}

/**
 * The shape of one submitted check, validated at the edge. The JSON Schema above is what the model is shown; this is what
 * the process believes, because a tool argument arrives as untrusted data like any other input.
 */
const checkInputSchema = z.union([
  z.strictObject({ use: z.string().min(1).max(TODO_CHECK_NAME_LIMIT) }),
  z.strictObject({
    name: z.string().min(1).max(TODO_CHECK_NAME_LIMIT),
    command: z.string().min(1).max(TODO_COMMAND_LIMIT),
    expect: todoExpectationSchema,
    timeoutSeconds: z.int().min(1).max(TODO_CHECK_TIMEOUT_MAX_SECONDS).optional(),
  }),
])

/** Why one item's submitted checks cannot be read, naming the item and the position — or undefined when they can. */
const checkProblem = (item: TodoUpdateInput['items'][number]): string | undefined => {
  for (const [index, check] of (item.checks ?? []).entries()) {
    const outcome = checkInputSchema.safeParse(check)
    if (outcome.success) continue
    const [issue] = outcome.error.issues

    return `Item "${item.title}" has an invalid check ${String(index)}: ${issue?.message ?? 'it is not a check'}.`
  }

  return undefined
}

/** What an assigned item needs from the delegation it names: that it exists here, and what state its child is in. */
export interface TodoDelegationLink {
  readonly status: DelegationStatus
  readonly parentConversationId: number
}

/**
 * The status an item will be stored with: its own, unless a sub agent owns it, in which case the child's state decides —
 * running is in progress and a failed child blocks the item. A done item is never moved by its assignee.
 */
const draftsStatus = (
  item: TodoUpdateInput['items'][number],
  link: { readonly link: string | null; readonly delegation: TodoDelegationLink | undefined } | undefined,
): TodoStatus => link === undefined || link.link === null
  ? item.status
  : statusWithAssignee(item.status, link.delegation?.status)

export interface TodosExtensionOptions {
  readonly todos: Pick<ConversationTodosRepository, 'read' | 'replace' | 'record'>
  /**
   * The conversation's delegations, so an item may be put under a sub agent by the id `delegate` returned. Optional: a
   * repository built without it refuses every assignment rather than storing a link nothing resolves.
   */
  readonly delegations?: { find(id: string): Promise<TodoDelegationLink | undefined> } | undefined
  /** The harness event stream, so a run of an item's checks is a `check.run` row. Absent where nothing observes. */
  readonly telemetry?: HarnessTelemetry | undefined
}

const answer = (text: string, isError = false): ToolExecutionResult => ({
  output: [{ type: 'text', text }],
  ...(isError ? { isError: true } : {}),
})

/** A result the model reads as the harness's, keyed by name so a rerun can tell whether anything changed. */
const outcomeOf = (results: Readonly<Record<string, TodoCheckResult>>): Map<string, string> =>
  new Map(Object.entries(results).map(([name, result]) => [name, `${String(result.passed)}:${String(result.exitCode)}`]))

/** Whether this run says something the last recorded one did not. */
const outcomeChanged = (
  previous: Readonly<Record<string, TodoCheckResult>>,
  results: Readonly<Record<string, TodoCheckResult>>,
): boolean => {
  const before = outcomeOf(previous)
  const after = outcomeOf(results)
  if (before.size !== after.size) return true

  return [...after].some(([name, value]) => before.get(name) !== value)
}

/** The stored form of one submitted check: limits applied, and the discriminator the item rows carry. */
const normalizeCheck = (check: TodoCheckInput): TodoCheck => 'use' in check
  ? { kind: 'repo', name: check.use.slice(0, TODO_CHECK_NAME_LIMIT) }
  : {
    kind: 'command',
    name: check.name.slice(0, TODO_CHECK_NAME_LIMIT),
    command: check.command.slice(0, TODO_COMMAND_LIMIT),
    expect: check.expect,
    timeoutSeconds: Math.min(
      check.timeoutSeconds !== undefined && check.timeoutSeconds > 0
        ? check.timeoutSeconds
        : TODO_CHECK_TIMEOUT_SECONDS,
      TODO_CHECK_TIMEOUT_MAX_SECONDS,
    ),
  }

const normalizeChecks = (checks: readonly TodoCheckInput[] | undefined): TodoCheck[] =>
  (checks ?? []).map(normalizeCheck)

/** The name a submitted check answers to: the repository's, or the one it was given. */
const checkName = (check: TodoCheckInput): string => 'use' in check ? check.use : check.name

const countsLine = (items: readonly TodoItemDraft[]): string => {
  const count = (status: TodoStatus): number => items.filter((item) => item.status === status).length

  return `Saved ${String(items.length)} ${items.length === 1 ? 'item' : 'items'}: `
    + `${String(count('in_progress'))} in progress, ${String(count('pending'))} pending, `
    + `${String(count('blocked'))} blocked, ${String(count('done'))} done.`
}

/**
 * `todo_update`: the agent's whole list, written atomically. It cannot set `done` — that is the gate `todo_complete`
 * owns — and it cannot mark two items in progress at once, because parallel work goes through sub agents, each with its
 * own list.
 */
export const executeTodoUpdate = async (
  input: TodoUpdateInput,
  api: Pick<ToolExecutionApi, 'conversationId' | 'now'>,
  options: TodosExtensionOptions,
): Promise<ToolExecutionResult> => {
  if (input.items.length > TODO_ITEM_LIMIT) {
    return answer(`A list holds at most ${String(TODO_ITEM_LIMIT)} items; this one has ${String(input.items.length)}.`, true)
  }
  // Before anything is read or run: a check the harness cannot read is the model's mistake to fix, said so plainly.
  for (const item of input.items) {
    const problem = checkProblem(item)
    if (problem !== undefined) return answer(problem, true)
  }
  const existingItems = await options.todos.read(Number(api.conversationId))
  const byId = new Map(existingItems.map((item) => [item.id, item]))
  const known = new Set(byId.keys())
  const unknown = input.items.flatMap((item) => item.id !== undefined && !known.has(item.id) ? [item.id] : [])
  if (unknown.length > 0) {
    return answer(
      `This conversation has no todo item ${unknown.map(String).join(', ')}. Omit the id to add a new item; the ids of`
        + ` this list are ${existingItems.length === 0 ? 'none' : existingItems.map((item) => `${String(item.id)} (${item.title})`).join(', ')}.`,
      true,
    )
  }
  // The link each item is given: the one this call names, or the one it already has when the call names none. A
  // delegation the harness cannot find in this conversation is refused here, before anything is written: an item must
  // not point at a child that never ran, and the model still has the id it was handed in front of it.
  const links: { readonly link: string | null; readonly delegation: TodoDelegationLink | undefined }[] = []
  for (const item of input.items) {
    const previous = item.id === undefined ? undefined : byId.get(item.id)
    const link = item.delegationId === undefined ? previous?.delegationId ?? null : item.delegationId
    const delegation = link === null ? undefined : await options.delegations?.find(link)
    if (link !== null && (delegation === undefined || delegation.parentConversationId !== Number(api.conversationId))) {
      return answer(
        `Item "${item.title}" names delegation ${link}, which is not a delegation of this conversation. Assign an item`
          + ' only to an id delegate returned here, or omit the field to keep the assignee it has.',
        true,
      )
    }
    links.push({ link, delegation })
  }
  // An item that is already done may be carried along with the same checks — dropping it would delete the evidence the
  // harness paid for. Any other `done` is the claim `todo_complete` exists to test.
  const claimed = input.items.filter((item, index) => {
    if (draftsStatus(item, links[index]) !== 'done') return false
    const existing = item.id === undefined ? undefined : byId.get(item.id)

    return existing === undefined || !checksMatch(existing.checks, normalizeChecks(item.checks))
  })
  if (claimed.length > 0) {
    return answer(
      `todo_update cannot set "done" (${claimed.map((item) => `"${item.title}"`).join(', ')}). Call todo_complete with`
        + ' the item id: the harness runs its checks first, and only a passing run marks it done.',
      true,
    )
  }
  // One item in progress for the work the agent does itself. An item a sub agent owns follows that child, and several
  // children run at once, so those are not counted — which is the point of assigning one.
  const running = input.items.filter((item, index) =>
    links[index]?.link === null && draftsStatus(item, links[index]) === 'in_progress')
  if (running.length > 1) {
    return answer(
      `At most one item can be in progress at a time; this list marks ${String(running.length)} `
        + `(${running.map((item) => `"${item.title}"`).join(', ')}). Give the parallel work to sub agents: call delegate`
        + ' and assign each item to the delegation it returns. The rest stay pending or blocked.',
      true,
    )
  }
  for (const item of input.items) {
    const names = (item.checks ?? []).map(checkName)
    const duplicate = names.find((name, index) => names.indexOf(name) !== index)
    if (duplicate !== undefined) {
      return answer(
        `Item "${item.title}" has two checks named "${duplicate}"; results are recorded under the name, so each must be`
          + ' unique within an item.',
        true,
      )
    }
  }

  const drafts: TodoItemDraft[] = input.items.map((item, index) => {
    const link = links[index]

    return {
      ...(item.id === undefined ? {} : { id: item.id }),
      title: item.title,
      ...(item.detail === undefined ? {} : { detail: item.detail }),
      // An assigned item is where its sub agent is: a running child means in progress, a failed one blocks the item.
      // Done stays unreachable either way, because only todo_complete's run may say it.
      status: draftsStatus(item, link),
      checks: normalizeChecks(item.checks),
      delegationId: link?.link ?? null,
    }
  })
  const stored = await options.todos.replace(Number(api.conversationId), drafts)

  return answer([
    countsLine(drafts),
    renderTodoSection(stored, { now: api.now(), itemLimit: TODO_ITEM_LIMIT, charLimit: TODO_DETAIL_LIMIT * 2 }),
  ].filter((part): part is string => part !== undefined).join('\n\n'))
}

/** Write the run's line where the model reads it next, and answer the entry id when durable can name one. */
const writeEntry = async (
  line: TodoCheckLine,
  results: Readonly<Record<string, TodoCheckResult>>,
  api: Pick<ToolExecutionApi, 'conversationId' | 'conversation'>,
  context: Context,
): Promise<number | null> => {
  try {
    const conversation = await api.conversation(api.conversationId, context)
    if (conversation === undefined) return null
    const submission = await submitNotice(
      conversation,
      todoCheckMessage(line, results),
      { kind: TodoCheckEntry.kind, data: todoCheckEntryData(line) },
      context,
    )
    const status = await submission.status(context)

    return 'entry' in status && status.entry !== undefined ? Number(status.entry) : null
  } catch {
    // The checks already ran; a notice that could not be placed must not turn a passing run into a failed tool call.
    return null
  }
}

/** The failing checks and their output, which is the part the model needs to fix them. */
const failureText = (
  results: Readonly<Record<string, TodoCheckResult>>,
  checks: readonly TodoCheck[],
): string => checks.flatMap((check) => {
  const result = results[check.name]
  if (result === undefined || result.passed) return []
  const exit = result.exitCode === null ? 'no exit code' : `exit ${String(result.exitCode)}`

  return [`${check.name} (${exit}):\n${result.output === '' ? '[no output]' : result.output}`]
}).join('\n\n')

/**
 * `todo_complete`: the only way an item becomes done. A completion without checks is taken at the agent's word; an item
 * with checks is done only when every one of them passes, and a failing run leaves it in progress with the evidence.
 */
export const executeTodoComplete = async (
  input: TodoCompleteInput,
  api: Pick<ToolExecutionApi, 'conversationId' | 'conversation' | 'now' | 'env'>,
  options: TodosExtensionOptions,
  context: Context,
): Promise<ToolExecutionResult> => {
  const conversationId = Number(api.conversationId)
  const items = await options.todos.read(conversationId)
  const item = items.find((candidate) => candidate.id === input.id)
  if (item === undefined) {
    const known = items.length === 0
      ? 'this conversation has no todo items'
      : `this conversation's items are ${items.map((candidate) => `${String(candidate.id)} (${candidate.title})`).join(', ')}`

    return answer(`There is no todo item ${String(input.id)}: ${known}.`, true)
  }

  if (item.checks.length === 0) {
    await options.todos.record(conversationId, item.id, {
      status: 'done',
      results: item.results,
      verifiedEntry: null,
      verifiedAt: api.now(),
      ...(input.outcome === undefined ? {} : { outcome: input.outcome }),
    })

    return answer(
      `"${item.title}" is done. It has no checks, so the harness verified nothing and wrote no check entry.`,
    )
  }

  const env = api.env
  if (env === undefined) {
    return answer(
      '`todo_complete` needs a project container to run its checks, and this conversation has none. The item is'
        + ' unchanged.',
      true,
    )
  }

  // A reference is read from the repository now, not when the item was written: the file is the definition, and an item
  // that went stale against it must fail rather than pass on the copy it was created from.
  const resolved = await resolveTodoChecks(item.checks, env, context, () => api.now())
  const { ran, results: runResults } = await runTodoChecks(resolved.runnable, env as CheckEnvironment, context, {
    now: () => api.now(),
    deadline: api.now() + TODO_COMPLETE_BUDGET_MS,
    // What a row needs to say which item's check ran, and whether it was spelled out or named from the repository.
    ...(options.telemetry === undefined
      ? {}
      : {
          telemetry: {
            telemetry: options.telemetry,
            conversationId,
            todoId: item.id,
            trigger: 'todo_complete',
            sources: new Map(item.checks.map((check) => [check.name, check.kind === 'repo' ? 'repo' : 'command'])),
          },
        }),
  })
  // A reference that did not resolve has a result of its own: the run never saw it, but the item has to answer for it.
  const results: Readonly<Record<string, TodoCheckResult>> = { ...resolved.failed, ...runResults }
  const passed = ran && item.checks.every((check) => results[check.name]?.passed === true)
  const line: TodoCheckLine = {
    itemId: item.id,
    title: item.title,
    passed,
    checks: item.checks.map((check) => ({
      name: check.name,
      passed: results[check.name]?.passed ?? false,
      exitCode: results[check.name]?.exitCode ?? null,
    })),
  }
  // An entry per tick would bury the transcript: one is written only when checks actually ran and their outcome
  // differs from the last recorded run.
  const entry = ran && outcomeChanged(item.results, results)
    ? await writeEntry(line, results, api, context)
    : null
  const entryNote = entry !== null
    ? ' The harness wrote the result to the transcript.'
    : ran
      ? ' The result is the same as the last recorded run, so no new check entry was written.'
      : ' No new check entry was written because no check could run.'

  if (passed) {
    await options.todos.record(conversationId, item.id, {
      status: 'done',
      results,
      verifiedEntry: entry,
      verifiedAt: api.now(),
      ...(input.outcome === undefined ? {} : { outcome: input.outcome }),
    })

    return answer(
      `"${item.title}" is done: ${item.checks.map((check) => check.name).join(', ')} `
        + `${item.checks.length === 1 ? 'passed' : 'all passed'}.${entryNote}`,
    )
  }

  await options.todos.record(conversationId, item.id, {
    status: 'in_progress',
    results,
    verifiedEntry: null,
    verifiedAt: null,
  })

  return answer(
    `"${item.title}" is not done: ${item.checks.filter((check) => results[check.name]?.passed !== true).length} of `
      + `${String(item.checks.length)} checks failed. It stays in progress.${entryNote}\n\n`
      + failureText(results, item.checks),
    true,
  )
}

/**
 * The agent's own task list: the model writes it, the harness verifies it. Two tools rather than one, because the gate is
 * the difference between a claim and evidence — `todo_update` stores what the agent says, `todo_complete` runs the
 * checks in the container and is the only path to `done`.
 */
export const createTodosExtension = (options: TodosExtensionOptions) =>
  defineExtension({
    name: 'todos',
    tools: [
      defineTool({
        name: 'todo_update',
        description: 'Write this conversation\'s whole task list, in order; items omitted are deleted. Each item can carry'
          + ' checks that the harness runs before it may become done, either spelled out or ({"use": "name"}) named from'
          + ' the repository\'s .cake/checks.json. It cannot set done: use todo_complete.',
        parameters: updateParameters,
        async execute(args, api) {
          return await executeTodoUpdate(args as unknown as TodoUpdateInput, api, options)
        },
      }),
      defineTool({
        name: 'todo_complete',
        description: 'Mark one item done, with a short note on the outcome. An item with checks is only done when every'
          + ' check passes; the harness runs them in the workspace container and a failing run leaves the item in'
          + ' progress with the output.',
        parameters: completeParameters,
        async execute(args, api, context) {
          return await executeTodoComplete(args as unknown as TodoCompleteInput, api, options, context)
        },
      }),
    ],
  })
