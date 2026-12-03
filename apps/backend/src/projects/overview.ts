import type { LiveActivity } from '../live-activity.js'
import type { DelegationRecord } from '../delegations/delegation-repository.js'
import type { TodoItem } from '../threads/conversation-todos.js'
import type { ChatThread } from '../threads/thread-repository.js'
import type { ItemKind, ProjectItem } from './item-repository.js'
import type { ProjectArea } from './project-repository.js'

/**
 * The project page in one answer: what the project is, what is being worked on in it, and what it has tracked. It is a
 * read, not a subscription — the conversations' live status comes from the same live document the chat pane renders, read
 * once per request, so opening the page is one cheap query per conversation rather than a stream.
 */

/** Idle, working, or parked on a person: the three states a conversation can be in, as the chat pane shows them. */
export type ConversationStatus = 'idle' | 'running' | 'waiting'

/** One conversation of the project, as the overview list reads it. */
export interface OverviewConversation {
  readonly threadId: string
  readonly title: string | null
  readonly agentName: string
  readonly areaName: string | null
  readonly status: ConversationStatus
  /** ISO 8601: the thread's own `updated_at`, which moves with every turn. */
  readonly lastActivityAt: string
  readonly todos: { readonly done: number; readonly total: number }
  readonly subagents: { readonly running: number; readonly total: number }
}

/** One item, with the two names the overview shows beside it rather than two more lookups per row. */
export interface OverviewItem {
  readonly id: string
  readonly title: string
  readonly body: string
  readonly status: string
  readonly areaName: string | null
  readonly externalUrl: string | null
  /** The agent that wrote it, when an agent did; `null` for something a person added. */
  readonly createdBy: string | null
  readonly createdAt: string
  readonly metadata: Readonly<Record<string, unknown>>
}

/** The tracking lanes, each already a filtered list: the page renders them, it does not filter them. */
export interface OverviewLanes {
  readonly goals: readonly OverviewItem[]
  readonly backlog: readonly OverviewItem[]
  readonly ideas: readonly OverviewItem[]
  readonly notes: readonly OverviewItem[]
  readonly releases: readonly OverviewItem[]
  readonly tests: readonly OverviewItem[]
}

export interface ProjectOverview {
  readonly project: {
    readonly id: string
    readonly name: string
    readonly folder: string
    readonly remoteUrl: string | null
    readonly defaultBranch: string
    readonly areaCount: number
  }
  readonly conversations: readonly OverviewConversation[]
  readonly items: OverviewLanes
  readonly areas: readonly ProjectArea[]
}

/** Everything one project's overview needs, already read: the shaping is pure so it is testable without a database. */
export interface OverviewInput {
  readonly project: {
    readonly id: string
    readonly name: string
    readonly folder: string
    readonly remoteUrl: string | null
    readonly defaultBranch: string
  }
  readonly areas: readonly ProjectArea[]
  readonly threads: readonly ChatThread[]
  readonly items: readonly ProjectItem[]
  /** Names by id: the agent a conversation runs under, and the agent that wrote an item. */
  readonly agentNames: ReadonlyMap<string, string>
  readonly activity: ReadonlyMap<string, LiveActivity>
  readonly todos: ReadonlyMap<string, readonly TodoItem[]>
  readonly delegations: ReadonlyMap<string, readonly DelegationRecord[]>
}

const isRunning = (activity: LiveActivity | undefined): boolean =>
  activity !== undefined
  && (activity.turns > 0 || activity.compacting > 0 || activity.blocks.length > 0 || activity.tools.length > 0)

/**
 * A conversation parked on `ask_user` is neither working nor idle from a person's side: it is waiting for them, which is
 * the one state worth surfacing differently. Everything else that is running is `running`.
 */
export const conversationStatus = (activity: LiveActivity | undefined): ConversationStatus => {
  if (activity === undefined) return 'idle'
  if (activity.tools.some((tool) => tool.status === 'waiting' || tool.status === 'sleeping')) return 'waiting'

  return isRunning(activity) ? 'running' : 'idle'
}

const lane = (
  items: readonly ProjectItem[],
  kind: ItemKind,
  statuses: readonly string[],
  areaNames: ReadonlyMap<string, string>,
  agentNames: ReadonlyMap<string, string>,
): readonly OverviewItem[] =>
  items
    .filter((item) => item.kind === kind && statuses.includes(item.status))
    .map((item) => ({
      id: item.id,
      title: item.title,
      body: item.body,
      status: item.status,
      areaName: item.areaId === null ? null : areaNames.get(item.areaId) ?? null,
      externalUrl: item.externalUrl,
      createdBy: item.createdByAgentId === null ? null : agentNames.get(item.createdByAgentId) ?? null,
      createdAt: item.createdAt.toISOString(),
      metadata: item.metadata,
    }))

/** The page's answer, from rows that were already read. Order is the database's: newest first within a lane. */
export const buildOverview = (input: OverviewInput): ProjectOverview => {
  const areaNames = new Map(input.areas.map((area) => [area.id, area.name]))
  const open = ['open', 'active']

  return {
    project: {
      ...input.project,
      areaCount: input.areas.length,
    },
    conversations: input.threads.map((thread) => {
      const conversationId = String(thread.durableConversationId)
      const items = input.todos.get(conversationId) ?? []
      const delegations = input.delegations.get(thread.id) ?? []
      const done = items.filter((item) => item.status === 'done').length

      return {
        threadId: thread.id,
        title: thread.title,
        agentName: input.agentNames.get(thread.agentId) ?? 'unknown agent',
        areaName: thread.areaId === null ? null : areaNames.get(thread.areaId) ?? null,
        status: conversationStatus(input.activity.get(conversationId)),
        lastActivityAt: thread.updatedAt.toISOString(),
        todos: { done, total: items.length },
        subagents: {
          running: delegations.filter((record) => record.status === 'running').length,
          total: delegations.length,
        },
      }
    }),
    items: {
      goals: lane(input.items, 'goal', ['open', 'active'], areaNames, input.agentNames),
      backlog: lane(input.items, 'backlog', ['open', 'active'], areaNames, input.agentNames),
      ideas: lane(input.items, 'idea', ['open', 'active'], areaNames, input.agentNames),
      notes: lane(input.items, 'note', open, areaNames, input.agentNames),
      releases: lane(input.items, 'release', ['shipped'], areaNames, input.agentNames),
      tests: lane(input.items, 'test', ['ok', 'failing'], areaNames, input.agentNames),
    },
    areas: input.areas,
  }
}
