import type { FastifyPluginAsync } from 'fastify'

import type { Agent } from '../agent.js'
import { AppError } from '../errors.js'

const uuid = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'

const triggerParams = {
  type: 'object',
  properties: { id: { type: 'string', pattern: uuid } },
  required: ['id'],
  additionalProperties: false,
} as const

const configSchema = {
  type: 'object',
  additionalProperties: { type: 'string' },
} as const

const triggerSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    projectId: { type: ['string', 'null'] },
    environmentId: { type: ['string', 'null'] },
    agentId: { type: 'string' },
    agentName: { type: ['string', 'null'] },
    name: { type: 'string' },
    description: { type: 'string' },
    kind: { type: 'string', enum: ['webhook', 'schedule', 'poll'] },
    config: configSchema,
    messageTemplate: { type: 'string' },
    target: { type: 'string', enum: ['new', 'append'] },
    threadId: { type: ['string', 'null'] },
    enabled: { type: 'boolean' },
    createdByAgentId: { type: ['string', 'null'] },
    hasSecret: { type: 'boolean' },
    nextDueAt: { type: ['string', 'null'], format: 'date-time' },
    createdAt: { type: 'string', format: 'date-time' },
    updatedAt: { type: 'string', format: 'date-time' },
    // Present only on the answer that generated it: the secret is written once and never read back.
    secret: { type: 'string' },
  },
  required: ['id', 'projectId', 'environmentId', 'agentId', 'agentName', 'name', 'description', 'kind', 'config',
    'messageTemplate', 'target', 'threadId', 'enabled', 'createdByAgentId', 'hasSecret', 'nextDueAt', 'createdAt',
    'updatedAt'],
  additionalProperties: false,
} as const

const runSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    triggerId: { type: 'string' },
    status: { type: 'string', enum: ['queued', 'running', 'ok', 'failed', 'skipped'] },
    startedAt: { type: 'string', format: 'date-time' },
    finishedAt: { type: ['string', 'null'], format: 'date-time' },
    threadId: { type: ['string', 'null'] },
    message: { type: 'string' },
    error: { type: ['string', 'null'] },
    summary: { type: 'string' },
  },
  required: ['id', 'triggerId', 'status', 'startedAt', 'finishedAt', 'threadId', 'message', 'error', 'summary'],
  additionalProperties: false,
} as const

const triggerListSchema = {
  type: 'object',
  properties: { triggers: { type: 'array', items: triggerSchema } },
  required: ['triggers'],
  additionalProperties: false,
} as const

const writeBody = {
  type: 'object',
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 80 },
    description: { type: 'string', maxLength: 500 },
    kind: { type: 'string', enum: ['webhook', 'schedule', 'poll'] },
    config: configSchema,
    messageTemplate: { type: 'string', minLength: 1, maxLength: 8000 },
    target: { type: 'string', enum: ['new', 'append'] },
    threadId: { type: ['string', 'null'], pattern: uuid },
    projectId: { type: ['string', 'null'], pattern: uuid },
    environmentId: { type: ['string', 'null'], pattern: uuid },
    agentId: { type: 'string', pattern: uuid },
    enabled: { type: 'boolean' },
    /** Ask for a new webhook secret; without it an edit keeps the one the trigger already has. */
    rotateSecret: { type: 'boolean' },
  },
  required: ['name', 'kind', 'messageTemplate', 'agentId'],
  additionalProperties: false,
} as const

export type TriggerWriteBody = {
  name: string
  description?: string
  kind: 'webhook' | 'schedule' | 'poll'
  config?: Readonly<Record<string, string>>
  messageTemplate: string
  target?: 'new' | 'append'
  threadId?: string | null
  projectId?: string | null
  environmentId?: string | null
  agentId: string
  enabled?: boolean
  rotateSecret?: boolean
}

/**
 * The Triggers tab's API: the list, the editor's writes, and one trigger's run history.
 *
 * Nothing here says where a trigger's conversations go: the service resolves that from the trigger's project and
 * environment, exactly as a conversation's own binding does.
 */
export const triggerRoutes: FastifyPluginAsync<{ agent: Agent }> = async (server, options) => {
  server.get('/triggers', { schema: { response: { 200: triggerListSchema } } }, async () => ({
    triggers: await options.agent.triggers.list(),
  }))

  server.post<{ Body: TriggerWriteBody }>(
    '/triggers',
    { schema: { body: writeBody, response: { 201: triggerSchema } } },
    async (request, reply) => {
      const created = await options.agent.triggers.create(request.body)

      return reply.code(201).send(created)
    },
  )

  server.patch<{ Params: { id: string }; Body: TriggerWriteBody }>(
    '/triggers/:id',
    { schema: { params: triggerParams, body: writeBody, response: { 200: triggerSchema } } },
    async (request) => {
      const updated = await options.agent.triggers.update(request.params.id, request.body)
      if (updated === undefined) throw new AppError('the trigger does not exist', { statusCode: 404, code: 'TRIGGER_NOT_FOUND' })

      return updated
    },
  )

  server.delete<{ Params: { id: string } }>(
    '/triggers/:id',
    { schema: { params: triggerParams } },
    async (request, reply) => {
      const archived = await options.agent.triggers.archive(request.params.id)
      if (!archived) return reply.code(404).send()

      return reply.code(204).send()
    },
  )

  server.get<{ Params: { id: string } }>(
    '/triggers/:id/runs',
    { schema: { params: triggerParams, response: { 200: { type: 'object', properties: { runs: { type: 'array', items: runSchema } }, required: ['runs'], additionalProperties: false } } } },
    async (request) => ({ runs: await options.agent.triggers.runs(request.params.id) }),
  )
}
