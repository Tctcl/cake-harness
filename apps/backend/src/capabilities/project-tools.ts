import { defineExtension, defineTool } from '@earendil-works/pi-durable'
import type { ToolExecutionResult } from '@earendil-works/pi-durable'

import type {
  ItemKind,
  ItemMetadata,
  ItemStatus,
  ProjectItem,
} from '../projects/item-repository.js'
import {
  ITEM_BODY_LIMIT,
  ITEM_KINDS,
  ITEM_LIST_LIMIT,
  ITEM_STATUSES,
  ITEM_TITLE_LIMIT,
  ITEM_URL_LIMIT,
  STATUSES_OF,
} from '../projects/item-repository.js'
import type { ProjectArea } from '../projects/project-repository.js'

/** An area as a tool names it: the slug is the argument, the path is what an agent recognizes from `ls`. */
export interface ProjectToolArea {
  readonly slug: string
  readonly name: string
  readonly path: string
}

/** What the conversation the tool runs in belongs to. Absent when the conversation has no project. */
export interface ProjectToolTarget {
  readonly projectId: string
  readonly projectName: string
  readonly folder: string
  /** Where the conversation's own directory sits inside the project: the area it named, or the project root. */
  readonly areaSlug: string | null
  readonly areas: readonly ProjectToolArea[]
  /** The thread carrying this conversation, so `project_link` can point an item at the work that produced it. */
  readonly threadId: string | null
}

export interface ProjectToolFilter {
  readonly kind?: ItemKind | undefined
  readonly status?: ItemStatus | undefined
  readonly area?: string | undefined
  readonly limit?: number | undefined
}

/**
 * What the project tools need, as one narrow port. Everything that reads a row lives behind it, so the tools themselves
 * are argument handling and one line of prose each — and testable without a database.
 */
export interface ProjectToolsPort {
  targetOf(conversationId: number): Promise<ProjectToolTarget | undefined>
  list(projectId: string, filter: ProjectToolFilter): Promise<readonly ProjectItem[]>
  areas(projectId: string): Promise<readonly ProjectArea[]>
  add(projectId: string, input: {
    readonly kind: ItemKind
    readonly title: string
    readonly body?: string | undefined
    readonly status?: ItemStatus | undefined
    readonly areaId?: string | null | undefined
    readonly externalUrl?: string | null | undefined
    readonly metadata?: ItemMetadata | undefined
  }): Promise<ProjectItem>
  update(projectId: string, itemId: string, patch: {
    readonly title?: string | undefined
    readonly body?: string | undefined
    readonly status?: ItemStatus | undefined
    readonly externalUrl?: string | null | undefined
  }): Promise<ProjectItem>
  link(projectId: string, itemId: string, threadId: string | null): Promise<ProjectItem>
  record(projectId: string, input: {
    readonly kind: 'release' | 'test'
    readonly title: string
    readonly status: ItemStatus
    readonly body?: string | undefined
    readonly areaId?: string | null | undefined
    readonly externalUrl?: string | null | undefined
    readonly metadata?: ItemMetadata | undefined
  }): Promise<ProjectItem>
}

const answer = (text: string, isError = false): ToolExecutionResult => ({
  output: [{ type: 'text', text }],
  ...(isError ? { isError: true } : {}),
})

/** The refusal a conversation without a project gets: a fact about where it runs, not a failure to retry. */
const noProject = (): ToolExecutionResult =>
  answer(
    'This conversation is not in a project, so it tracks nothing. A project is opened in the workspace window; a new'
      + ' conversation in one starts with its folder as the working directory.',
    true,
  )

const RESULT_LIMIT = 30

const itemLine = (item: ProjectItem, areaNames: ReadonlyMap<string, string>): string => {
  const suffix = [
    `#${item.id}`,
    item.status,
    item.areaId === null ? null : areaNames.get(item.areaId) ?? null,
    item.externalUrl === null ? null : item.externalUrl,
    item.threadId === null ? null : 'linked to a conversation',
  ].filter((part): part is string => part !== null)

  return `- ${item.title} (${suffix.join(', ')})`
}

const groupOf = (items: readonly ProjectItem[], areaNames: ReadonlyMap<string, string>): string =>
  items.length === 0
    ? 'empty'
    : `\n${items.slice(0, RESULT_LIMIT).map((item) => itemLine(item, areaNames)).join('\n')}`

/** The whole project in one read, because a model that has to ask three times will ask zero times. */
const renderProject = (
  target: ProjectToolTarget,
  areas: readonly ProjectArea[],
  items: readonly ProjectItem[],
): string => {
  const header = [
    `${target.projectName} (${target.folder}${target.areaSlug === null ? '' : `, working in ${target.areaSlug}`})`,
    areas.length === 0
      ? 'areas: none'
      : `areas: ${areas.map((area) => `${area.slug}${area.path === '' ? '' : ` → ${area.path}`}`).join(', ')}`,
  ]
  const kinds = items.length === 0 ? [] : ITEM_KINDS.filter((kind) => items.some((item) => item.kind === kind))
  if (kinds.length === 0) return [...header, 'Nothing tracked yet.'].join('\n')

  const areaNames = new Map(areas.map((area) => [area.id, area.slug]))

  return [
    ...header,
    ...kinds.map((kind) => `${kind}:${groupOf(items.filter((item) => item.kind === kind), areaNames)}`),
  ].join('\n')
}

/** The area a tool argument names, or `undefined` when the project has none by that slug. */
const areaIdOf = (areas: readonly ProjectArea[], slug: string | undefined): string | null | undefined => {
  if (slug === undefined || slug === '') return null
  const area = areas.find((candidate) => candidate.slug === slug || candidate.name === slug)
  if (area === undefined) {
    return undefined
  }

  return area.id
}

const parameters = {
  read: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: [...ITEM_KINDS] },
      status: { type: 'string', enum: [...ITEM_STATUSES] },
      area: { type: 'string', description: 'An area slug, to read only what belongs to it.' },
      limit: { type: 'integer', minimum: 1, maximum: ITEM_LIST_LIMIT },
    },
    additionalProperties: false,
  },
  add: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: [...ITEM_KINDS] },
      title: { type: 'string', minLength: 1, maxLength: ITEM_TITLE_LIMIT },
      body: { type: 'string', maxLength: ITEM_BODY_LIMIT, description: 'Markdown, when the title is not enough.' },
      status: { type: 'string', enum: [...ITEM_STATUSES] },
      area: { type: 'string', description: 'An area slug the item belongs to.' },
      url: { type: 'string', maxLength: ITEM_URL_LIMIT, description: 'The issue, pull request or CI run it is about.' },
    },
    required: ['kind', 'title'],
    additionalProperties: false,
  },
  update: {
    type: 'object',
    properties: {
      itemId: { type: 'string', minLength: 1 },
      title: { type: 'string', minLength: 1, maxLength: ITEM_TITLE_LIMIT },
      body: { type: 'string', maxLength: ITEM_BODY_LIMIT },
      status: { type: 'string', enum: [...ITEM_STATUSES] },
      url: { type: 'string', maxLength: ITEM_URL_LIMIT },
    },
    required: ['itemId'],
    additionalProperties: false,
  },
  link: {
    type: 'object',
    properties: {
      itemId: { type: 'string', minLength: 1 },
      threadId: {
        type: 'string',
        minLength: 1,
        description: 'Defaults to this conversation, which is what "where was this done" usually means.',
      },
    },
    required: ['itemId'],
    additionalProperties: false,
  },
  record: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: ['release', 'test'] },
      title: { type: 'string', minLength: 1, maxLength: ITEM_TITLE_LIMIT },
      status: {
        type: 'string',
        enum: ['shipped', 'ok', 'failing'],
        description: 'A release is always shipped; a test is ok or failing.',
      },
      body: { type: 'string', maxLength: ITEM_BODY_LIMIT },
      area: { type: 'string' },
      url: { type: 'string', maxLength: ITEM_URL_LIMIT },
      metadata: {
        type: 'object',
        description: 'A release: {tag, url, sha}. A test: {suite, passed, failed, durationMs, failing:[{name,url}]}.',
        additionalProperties: true,
      },
    },
    required: ['kind', 'title'],
    additionalProperties: false,
  },
} as const

interface ReadArguments {
  readonly kind?: ItemKind
  readonly status?: ItemStatus
  readonly area?: string
  readonly limit?: number
}

/**
 * The project tools: read what a project tracks, add to it, and close what was finished. None of them touches the
 * container, so they are grantable in General, exactly like `todo_update` — the tracking lives in the database, and the
 * work they describe happens wherever the conversation's own tools run.
 */
export const createProjectToolsExtension = (options: { readonly projects: ProjectToolsPort }) =>
  defineExtension({
    name: 'project-tools',
    tools: [
      defineTool({
        name: 'project_read',
        description: 'Read what this conversation\'s project tracks: its areas, goals, backlog, ideas, notes, releases'
          + ' and test results. Filter by kind, status or area.',
        parameters: parameters.read,
        async execute(args, api) {
          const target = await options.projects.targetOf(Number(api.conversationId))
          if (target === undefined) return noProject()
          const input = args as ReadArguments
          const [areas, items] = await Promise.all([
            options.projects.areas(target.projectId),
            options.projects.list(target.projectId, {
              ...(input.kind === undefined ? {} : { kind: input.kind }),
              ...(input.status === undefined ? {} : { status: input.status }),
              ...(input.area === undefined ? {} : { area: input.area }),
              ...(input.limit === undefined ? {} : { limit: input.limit }),
            }),
          ])

          return answer(renderProject(target, areas, items))
        },
      }),
      defineTool({
        name: 'project_item_add',
        description: 'Add a goal, backlog item, idea, note, release or test row to this conversation\'s project. Use it'
          + ' when the work needs tracking rather than just doing: a bug found, a decision made, an idea worth keeping.',
        parameters: parameters.add,
        async execute(args, api) {
          const target = await options.projects.targetOf(Number(api.conversationId))
          if (target === undefined) return noProject()
          const input = args as {
            readonly kind: ItemKind
            readonly title: string
            readonly body?: string
            readonly status?: ItemStatus
            readonly area?: string
            readonly url?: string
          }
          const areas = await options.projects.areas(target.projectId)
          const areaId = areaIdOf(areas, input.area)
          if (areaId === undefined) return unknownArea(areas, input.area)
          const item = await options.projects.add(target.projectId, {
            kind: input.kind,
            title: input.title,
            ...(input.body === undefined ? {} : { body: input.body }),
            ...(input.status === undefined ? {} : { status: input.status }),
            ...(input.url === undefined ? {} : { externalUrl: input.url }),
            ...(areaId === null ? {} : { areaId }),
          })

          return answer(`Added ${item.kind} #${item.id}: ${item.title} (${item.status}).`)
        },
      }),
      defineTool({
        name: 'project_item_update',
        description: 'Change one tracked item: its status, title, body, or the URL it is about. Closing an item marks'
          + ' when it was closed.',
        parameters: parameters.update,
        async execute(args, api) {
          const target = await options.projects.targetOf(Number(api.conversationId))
          if (target === undefined) return noProject()
          const input = args as {
            readonly itemId: string
            readonly title?: string
            readonly body?: string
            readonly status?: ItemStatus
            readonly url?: string
          }
          const item = await options.projects.update(target.projectId, input.itemId, {
            ...(input.title === undefined ? {} : { title: input.title }),
            ...(input.body === undefined ? {} : { body: input.body }),
            ...(input.status === undefined ? {} : { status: input.status }),
            ...(input.url === undefined ? {} : { externalUrl: input.url }),
          })

          return answer(`Updated ${item.kind} #${item.id}: ${item.title} (${item.status}).`)
        },
      }),
      defineTool({
        name: 'project_link',
        description: 'Point a tracked item at the conversation that did the work, so the overview can open the'
          + ' transcript from the item. Defaults to this conversation.',
        parameters: parameters.link,
        async execute(args, api) {
          const target = await options.projects.targetOf(Number(api.conversationId))
          if (target === undefined) return noProject()
          const input = args as { readonly itemId: string; readonly threadId?: string }
          const threadId = input.threadId ?? target.threadId
          if (threadId === null) return answer('This conversation has no thread to link to.', true)
          const item = await options.projects.link(target.projectId, input.itemId, threadId)

          return answer(`Linked ${item.kind} #${item.id} (${item.title}) to the conversation.`)
        },
      }),
      defineTool({
        name: 'project_record',
        description: 'Record a release that shipped, or the result of a test suite. A test row is replaced on the next'
          + ' run of the same suite, because the overview shows the latest result, not a history.',
        parameters: parameters.record,
        async execute(args, api) {
          const target = await options.projects.targetOf(Number(api.conversationId))
          if (target === undefined) return noProject()
          const input = args as {
            readonly kind: 'release' | 'test'
            readonly title: string
            readonly status?: ItemStatus
            readonly body?: string
            readonly area?: string
            readonly url?: string
            readonly metadata?: ItemMetadata
          }
          const status = input.status ?? (input.kind === 'release' ? 'shipped' : 'ok')
          if (!STATUSES_OF[input.kind].includes(status)) {
            return answer(`A ${input.kind} cannot be "${status}".`, true)
          }
          const areas = await options.projects.areas(target.projectId)
          const areaId = areaIdOf(areas, input.area)
          if (areaId === undefined) return unknownArea(areas, input.area)
          const item = await options.projects.record(target.projectId, {
            kind: input.kind,
            title: input.title,
            status,
            ...(input.body === undefined ? {} : { body: input.body }),
            ...(input.url === undefined ? {} : { externalUrl: input.url }),
            ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
            ...(areaId === null ? {} : { areaId }),
          })

          return answer(`Recorded ${item.kind} #${item.id}: ${item.title} (${item.status}).`)
        },
      }),
    ],
  })

const unknownArea = (areas: readonly ProjectArea[], slug: string | undefined): ToolExecutionResult =>
  answer(
    `This project has no area "${slug ?? ''}". Its areas are ${areas.length === 0
      ? 'none'
      : areas.map((area) => area.slug).join(', ')}.`,
    true,
  )
