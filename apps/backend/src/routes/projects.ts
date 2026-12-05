import type { FastifyPluginAsync } from 'fastify'

import type { Agent } from '../agent.js'
import { cakeEvents } from '../events/bus.js'
import { approvalPolicyBody } from './agent-schemas.js'
import { AppError } from '../errors.js'
import type { ProjectItem } from '../projects/item-repository.js'
import { ITEM_BODY_LIMIT, ITEM_KINDS, ITEM_STATUSES, ITEM_TITLE_LIMIT, ITEM_URL_LIMIT } from '../projects/item-repository.js'
import type { ProjectOverview } from '../projects/overview.js'
import type { Project, ProjectArea } from '../projects/project-repository.js'
import { AREA_NAME_LIMIT, PROJECT_NAME_LIMIT } from '../projects/project-repository.js'
import { PROVISION_MODES } from '../projects/provision.js'
import { withPolicy } from './agent-schemas.js'

const uuid = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'

const projectParams = {
  type: 'object',
  properties: { projectId: { type: 'string', pattern: uuid } },
  required: ['projectId'],
  additionalProperties: false,
} as const

const areaParams = {
  type: 'object',
  properties: { projectId: { type: 'string', pattern: uuid }, areaId: { type: 'string', pattern: uuid } },
  required: ['projectId', 'areaId'],
  additionalProperties: false,
} as const

const itemParams = {
  type: 'object',
  properties: { projectId: { type: 'string', pattern: uuid }, itemId: { type: 'string', pattern: uuid } },
  required: ['projectId', 'itemId'],
  additionalProperties: false,
} as const

const archivedQuery = {
  type: 'object',
  properties: { archived: { type: 'string', enum: ['true', 'false'] } },
  additionalProperties: false,
} as const

const itemQuery = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: [...ITEM_KINDS] },
    status: { type: 'string', enum: [...ITEM_STATUSES] },
    area: { type: 'string', minLength: 1 },
    limit: { type: 'integer', minimum: 1 },
  },
  additionalProperties: false,
} as const

const projectProperties = {
  id: { type: 'string' },
  environmentId: { type: ['string', 'null'] },
  name: { type: 'string' },
  slug: { type: 'string' },
  folder: { type: 'string' },
  /** Where the sidebar lists it: the position a reorder writes, so the client can draw the order it just asked for. */
  position: { type: 'integer' },
  remoteUrl: { type: ['string', 'null'] },
  defaultBranch: { type: 'string' },
  archivedAt: { type: ['string', 'null'] },
  createdAt: { type: 'string' },
  updatedAt: { type: 'string' },
} as const

const projectRequired = [
  'id',
  'environmentId',
  'name',
  'slug',
  'folder',
  'position',
  'remoteUrl',
  'defaultBranch',
  'archivedAt',
  'createdAt',
  'updatedAt',
] as const

const projectSchema = {
  type: 'object',
  properties: projectProperties,
  required: projectRequired,
} as const

const projectListSchema = {
  type: 'object',
  properties: { projects: { type: 'array', items: projectSchema } },
  required: ['projects'],
} as const

const areaProperties = {
  id: { type: 'string' },
  projectId: { type: 'string' },
  name: { type: 'string' },
  slug: { type: 'string' },
  path: { type: 'string' },
  createdAt: { type: 'string' },
} as const

const areaRequired = ['id', 'projectId', 'name', 'slug', 'path', 'createdAt'] as const

const areaSchema = {
  type: 'object',
  properties: areaProperties,
  required: areaRequired,
} as const

const areaListSchema = {
  type: 'object',
  properties: { areas: { type: 'array', items: areaSchema } },
  required: ['areas'],
} as const

const itemProperties = {
  id: { type: 'string' },
  projectId: { type: 'string' },
  areaId: { type: ['string', 'null'] },
  kind: { type: 'string', enum: [...ITEM_KINDS] },
  status: { type: 'string', enum: [...ITEM_STATUSES] },
  title: { type: 'string' },
  body: { type: 'string' },
  threadId: { type: ['string', 'null'] },
  externalUrl: { type: ['string', 'null'] },
  metadata: { type: 'object', additionalProperties: true },
  createdByAgentId: { type: ['string', 'null'] },
  createdAt: { type: 'string' },
  updatedAt: { type: 'string' },
  closedAt: { type: ['string', 'null'] },
} as const

const itemRequired = [
  'id',
  'projectId',
  'areaId',
  'kind',
  'status',
  'title',
  'body',
  'threadId',
  'externalUrl',
  'metadata',
  'createdByAgentId',
  'createdAt',
  'updatedAt',
  'closedAt',
] as const

const itemSchema = {
  type: 'object',
  properties: itemProperties,
  required: itemRequired,
} as const

const itemListSchema = {
  type: 'object',
  properties: { items: { type: 'array', items: itemSchema } },
  required: ['items'],
} as const

const overviewItemProperties = {
  id: { type: 'string' },
  title: { type: 'string' },
  body: { type: 'string' },
  status: { type: 'string' },
  areaName: { type: ['string', 'null'] },
  externalUrl: { type: ['string', 'null'] },
  createdBy: { type: ['string', 'null'] },
  createdAt: { type: 'string' },
  metadata: { type: 'object', additionalProperties: true },
} as const

const overviewItemRequired = [
  'id',
  'title',
  'body',
  'status',
  'areaName',
  'externalUrl',
  'createdBy',
  'createdAt',
  'metadata',
] as const

const overviewItemSchema = {
  type: 'object',
  properties: overviewItemProperties,
  required: overviewItemRequired,
} as const

const lanes = (['goals', 'backlog', 'ideas', 'notes', 'releases', 'tests'] as const)

const overviewSchema = {
  type: 'object',
  properties: {
    project: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        folder: { type: 'string' },
        remoteUrl: { type: ['string', 'null'] },
        defaultBranch: { type: 'string' },
        areaCount: { type: 'integer' },
      },
      required: ['id', 'name', 'folder', 'remoteUrl', 'defaultBranch', 'areaCount'],
    },
    conversations: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          threadId: { type: 'string' },
          title: { type: ['string', 'null'] },
          agentName: { type: 'string' },
          areaName: { type: ['string', 'null'] },
          status: { type: 'string', enum: ['idle', 'running', 'waiting'] },
          lastActivityAt: { type: 'string' },
          todos: {
            type: 'object',
            properties: { done: { type: 'integer' }, total: { type: 'integer' } },
            required: ['done', 'total'],
          },
          subagents: {
            type: 'object',
            properties: { running: { type: 'integer' }, total: { type: 'integer' } },
            required: ['running', 'total'],
          },
        },
        required: ['threadId', 'title', 'agentName', 'areaName', 'status', 'lastActivityAt', 'todos', 'subagents'],
      },
    },
    items: {
      type: 'object',
      properties: Object.fromEntries(lanes.map((lane) => [lane, { type: 'array', items: overviewItemSchema }])),
      required: [...lanes],
    },
    areas: { type: 'array', items: areaSchema },
  },
  required: ['project', 'conversations', 'items', 'areas'],
} as const

const createProjectBody = {
  type: 'object',
  properties: {
    name: { type: 'string', minLength: 1, maxLength: PROJECT_NAME_LIMIT },
    slug: { type: 'string', minLength: 1, maxLength: 60 },
    remoteUrl: { type: 'string', maxLength: ITEM_URL_LIMIT },
    defaultBranch: { type: 'string', maxLength: 200 },
    mode: { type: 'string', enum: [...PROVISION_MODES] },
    areaHint: { type: 'string', maxLength: 300 },
    // A project is created inside a place: there is nowhere to clone into without one.
    environmentId: { type: 'string', pattern: uuid },
  },
  required: ['name', 'mode', 'environmentId'],
  additionalProperties: false,
} as const

const updateProjectBody = {
  type: 'object',
  properties: {
    name: { type: 'string', minLength: 1, maxLength: PROJECT_NAME_LIMIT },
    remoteUrl: { type: 'string', maxLength: ITEM_URL_LIMIT },
    defaultBranch: { type: 'string', maxLength: 200 },
    environmentId: { anyOf: [{ type: 'string', pattern: uuid }, { type: 'null' }] },
    approvalPolicy: approvalPolicyBody,
  },
  additionalProperties: false,
} as const

const createAreaBody = {
  type: 'object',
  properties: {
    name: { type: 'string', minLength: 1, maxLength: AREA_NAME_LIMIT },
    slug: { type: 'string', minLength: 1, maxLength: 60 },
    path: { type: 'string', maxLength: 300 },
  },
  required: ['name'],
  additionalProperties: false,
} as const

const createItemBody = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: [...ITEM_KINDS] },
    title: { type: 'string', minLength: 1, maxLength: ITEM_TITLE_LIMIT },
    status: { type: 'string', enum: [...ITEM_STATUSES] },
    body: { type: 'string', maxLength: ITEM_BODY_LIMIT },
    areaId: { anyOf: [{ type: 'string', pattern: uuid }, { type: 'null' }] },
    externalUrl: { anyOf: [{ type: 'string', maxLength: ITEM_URL_LIMIT }, { type: 'null' }] },
    metadata: { type: 'object', additionalProperties: true },
  },
  required: ['kind', 'title'],
  additionalProperties: false,
} as const

const updateItemBody = {
  type: 'object',
  properties: {
    title: { type: 'string', minLength: 1, maxLength: ITEM_TITLE_LIMIT },
    status: { type: 'string', enum: [...ITEM_STATUSES] },
    body: { type: 'string', maxLength: ITEM_BODY_LIMIT },
    areaId: { anyOf: [{ type: 'string', pattern: uuid }, { type: 'null' }] },
    threadId: { anyOf: [{ type: 'string', pattern: uuid }, { type: 'null' }] },
    externalUrl: { anyOf: [{ type: 'string', maxLength: ITEM_URL_LIMIT }, { type: 'null' }] },
    metadata: { type: 'object', additionalProperties: true },
  },
  additionalProperties: false,
} as const

interface ProjectParams {
  readonly projectId: string
}
interface AreaParams extends ProjectParams {
  readonly areaId: string
}
interface ItemParams extends ProjectParams {
  readonly itemId: string
}
interface ItemQuery {
  readonly kind?: (typeof ITEM_KINDS)[number]
  readonly status?: (typeof ITEM_STATUSES)[number]
  readonly area?: string
  readonly limit?: number
}
interface CreateProjectBody {
  readonly name: string
  readonly slug?: string
  readonly remoteUrl?: string
  readonly defaultBranch?: string
  readonly mode: (typeof PROVISION_MODES)[number]
  readonly areaHint?: string
  /** The environment the project is created in: a project has nowhere to clone into without one. */
  readonly environmentId: string
}
interface UpdateProjectBody {
  readonly name?: string
  readonly remoteUrl?: string
  readonly defaultBranch?: string
  /** The place its conversations run in, or `null` for none: the project stays readable but runs nowhere. */
  readonly environmentId?: string | null
  readonly approvalPolicy?: unknown
}
interface CreateAreaBody {
  readonly name: string
  readonly slug?: string
  readonly path?: string
}
interface CreateItemBody {
  readonly kind: ProjectItem['kind']
  readonly title: string
  readonly status?: ProjectItem['status']
  readonly body?: string
  readonly areaId?: string | null
  readonly externalUrl?: string | null
  readonly metadata?: Readonly<Record<string, unknown>>
}
type UpdateItemBody = Partial<Omit<CreateItemBody, 'kind'>> & { readonly threadId?: string | null }

const orderBody = {
  type: 'object',
  // A repeated id would put one heading in two places, so the order is a set as much as a sequence.
  properties: { order: { type: 'array', items: { type: 'string', pattern: uuid }, minItems: 1, uniqueItems: true } },
  required: ['order'],
  additionalProperties: false,
} as const

const notFound = (message: string, code: string): AppError =>
  new AppError(message, { statusCode: 404, code })

/** Dates are numbers to a client; the routes format them once, so every payload agrees about the shape. */
const toProject = (project: Project) => ({
  id: project.id,
  environmentId: project.environmentId,
  name: project.name,
  slug: project.slug,
  folder: project.folder,
  position: project.position,
  remoteUrl: project.remoteUrl,
  defaultBranch: project.defaultBranch,
  archivedAt: project.archivedAt === null ? null : project.archivedAt.toISOString(),
  createdAt: project.createdAt.toISOString(),
  updatedAt: project.updatedAt.toISOString(),
})

const toArea = (area: ProjectArea) => ({
  id: area.id,
  projectId: area.projectId,
  name: area.name,
  slug: area.slug,
  path: area.path,
  createdAt: area.createdAt.toISOString(),
})

const toItem = (item: ProjectItem) => ({
  id: item.id,
  projectId: item.projectId,
  areaId: item.areaId,
  kind: item.kind,
  status: item.status,
  title: item.title,
  body: item.body,
  threadId: item.threadId,
  externalUrl: item.externalUrl,
  metadata: item.metadata,
  createdByAgentId: item.createdByAgentId,
  createdAt: item.createdAt.toISOString(),
  updatedAt: item.updatedAt.toISOString(),
  closedAt: item.closedAt === null ? null : item.closedAt.toISOString(),
})

/** The page's dates go through the same mapping as every other payload, so the schema's `string` is what it gets. */
const toOverview = (overview: ProjectOverview) => ({ ...overview, areas: overview.areas.map(toArea) })

/**
 * The project's state over HTTP: its row, its areas, the items tracked against it, and the overview page in one read.
 * Nothing here opens a container except `POST /projects`, which provisions the folder through the environment the
 * project names — see `projects/provision.ts`.
 */
export const projectRoutes: FastifyPluginAsync<{ agent: Agent }> = async (server, options) => {
  // The sidebar draws a heading per project and lists the conversations under it, so every change to a project's row or
  // to where it sits is announced. Archiving one hides its conversations too, which is the second event.
  const projectListChanged = (): void => cakeEvents.publish({ type: 'projects' })
  const threadListChanged = (): void => cakeEvents.publish({ type: 'threads' })

  server.get<{ Querystring: { archived?: string } }>(
    '/projects',
    { schema: { querystring: archivedQuery, response: { 200: projectListSchema } } },
    async (request) => {
      const projects = await options.agent.projects.list({ archived: request.query.archived === 'true' })

      return { projects: projects.map(toProject) }
    },
  )

  server.post<{ Body: CreateProjectBody }>(
    '/projects',
    { schema: { body: createProjectBody, response: { 201: projectSchema } } },
    async (request, reply) => {
      const created = await options.agent.projects.create(request.body)
      projectListChanged()

      return reply.code(201).send(toProject(created))
    },
  )

  // The sidebar's order is the owner's arrangement: the ids it is given are the order it shows, top first.
  server.put<{ Body: { order: string[] } }>(
    '/projects/order',
    { schema: { body: orderBody, response: { 200: projectListSchema } } },
    async (request) => {
      const projects = await options.agent.projects.reorder(request.body.order)
      projectListChanged()

      return { projects: projects.map(toProject) }
    },
  )

  server.get<{ Params: ProjectParams }>(
    '/projects/:projectId',
    { schema: { params: projectParams, response: { 200: projectSchema } } },
    async (request) => {
      const project = await options.agent.projects.find(request.params.projectId)
      if (project === undefined) throw notFound('the project does not exist', 'PROJECT_NOT_FOUND')

      return toProject(project)
    },
  )

  server.patch<{ Params: ProjectParams; Body: UpdateProjectBody }>(
    '/projects/:projectId',
    { schema: { params: projectParams, body: updateProjectBody, response: { 200: projectSchema } } },
    async (request) => {
      const project = await options.agent.projects.update(request.params.projectId, withPolicy(request.body))
      if (project === undefined) throw notFound('the project does not exist', 'PROJECT_NOT_FOUND')
      projectListChanged()

      return toProject(project)
    },
  )

  server.post<{ Params: ProjectParams }>(
    '/projects/:projectId/archive',
    { schema: { params: projectParams, response: { 200: projectSchema } } },
    async (request) => {
      const project = await options.agent.projects.archive(request.params.projectId)
      if (project === undefined) throw notFound('the project does not exist', 'PROJECT_NOT_FOUND')
      projectListChanged()
      threadListChanged()

      return toProject(project)
    },
  )

  server.post<{ Params: ProjectParams }>(
    '/projects/:projectId/restore',
    { schema: { params: projectParams, response: { 200: projectSchema } } },
    async (request) => {
      const project = await options.agent.projects.restore(request.params.projectId)
      if (project === undefined) throw notFound('the project does not exist', 'PROJECT_NOT_FOUND')
      projectListChanged()
      threadListChanged()

      return toProject(project)
    },
  )

  server.get<{ Params: ProjectParams }>(
    '/projects/:projectId/overview',
    { schema: { params: projectParams, response: { 200: overviewSchema } } },
    async (request) => {
      const overview = await options.agent.projects.overview(request.params.projectId)
      if (overview === undefined) throw notFound('the project does not exist', 'PROJECT_NOT_FOUND')

      return toOverview(overview)
    },
  )

  server.get<{ Params: ProjectParams }>(
    '/projects/:projectId/areas',
    { schema: { params: projectParams, response: { 200: areaListSchema } } },
    async (request) => ({ areas: (await options.agent.projects.areas(request.params.projectId)).map(toArea) }),
  )

  server.post<{ Params: ProjectParams; Body: CreateAreaBody }>(
    '/projects/:projectId/areas',
    { schema: { params: projectParams, body: createAreaBody, response: { 201: areaSchema } } },
    async (request, reply) => {
      const area = await options.agent.projects.createArea(request.params.projectId, request.body)

      return reply.code(201).send(toArea(area))
    },
  )

  server.patch<{ Params: AreaParams; Body: CreateAreaBody }>(
    '/projects/:projectId/areas/:areaId',
    { schema: { params: areaParams, body: createAreaBody, response: { 200: areaSchema } } },
    async (request) => {
      const area = await options.agent.projects.updateArea(
        request.params.projectId,
        request.params.areaId,
        request.body,
      )
      if (area === undefined) throw notFound('the area does not exist', 'PROJECT_AREA_NOT_FOUND')

      return toArea(area)
    },
  )

  server.delete<{ Params: AreaParams }>(
    '/projects/:projectId/areas/:areaId',
    { schema: { params: areaParams } },
    async (request, reply) => {
      const removed = await options.agent.projects.removeArea(request.params.projectId, request.params.areaId)
      if (!removed) throw notFound('the area does not exist', 'PROJECT_AREA_NOT_FOUND')

      return reply.code(204).send()
    },
  )

  server.get<{ Params: ProjectParams; Querystring: ItemQuery }>(
    '/projects/:projectId/items',
    { schema: { params: projectParams, querystring: itemQuery, response: { 200: itemListSchema } } },
    async (request) => ({
      items: (await options.agent.projects.items(request.params.projectId, request.query)).map(toItem),
    }),
  )

  server.post<{ Params: ProjectParams; Body: CreateItemBody }>(
    '/projects/:projectId/items',
    { schema: { params: projectParams, body: createItemBody, response: { 201: itemSchema } } },
    async (request, reply) => {
      const created = await options.agent.projects.addItem(request.params.projectId, request.body)

      return reply.code(201).send(toItem(created))
    },
  )

  server.patch<{ Params: ItemParams; Body: UpdateItemBody }>(
    '/projects/:projectId/items/:itemId',
    { schema: { params: itemParams, body: updateItemBody, response: { 200: itemSchema } } },
    async (request) => {
      const item = await options.agent.projects.updateItem(
        request.params.projectId,
        request.params.itemId,
        request.body,
      )
      if (item === undefined) throw notFound('the item does not exist', 'PROJECT_ITEM_NOT_FOUND')

      return toItem(item)
    },
  )

  server.delete<{ Params: ItemParams }>(
    '/projects/:projectId/items/:itemId',
    { schema: { params: itemParams } },
    async (request, reply) => {
      const removed = await options.agent.projects.removeItem(request.params.projectId, request.params.itemId)
      if (!removed) throw notFound('the item does not exist', 'PROJECT_ITEM_NOT_FOUND')

      return reply.code(204).send()
    },
  )
}
