import type { FastifyPluginAsync } from 'fastify'

import type { Agent } from '../agent.js'
import type { WorkspaceProviders } from '../providers/provider-repository.js'

const uuid = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'

const workspaceIdParams = {
  type: 'object',
  properties: { workspaceId: { type: 'string', pattern: uuid } },
  required: ['workspaceId'],
  additionalProperties: false,
} as const

const loginSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    provider: { type: 'string' },
    label: { type: 'string' },
    config: { type: 'object', additionalProperties: { type: 'string' } },
    billing: { type: 'string', enum: ['metered', 'subscription'] },
    createdAt: { type: 'string' },
  },
  required: ['id', 'provider', 'label', 'config', 'billing', 'createdAt'],
} as const

const loginListSchema = {
  type: 'object',
  properties: { logins: { type: 'array', items: loginSchema } },
  required: ['logins'],
} as const

const modelSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    provider: { type: 'string' },
    name: { type: 'string' },
    contextWindow: { type: ['integer', 'null'] },
    maxOutput: { type: ['integer', 'null'] },
    inputUsdPerMillion: { type: ['number', 'null'] },
    outputUsdPerMillion: { type: ['number', 'null'] },
    supportsReasoning: { type: 'boolean' },
    supportsTools: { type: 'boolean' },
  },
  required: [
    'id',
    'provider',
    'name',
    'contextWindow',
    'maxOutput',
    'inputUsdPerMillion',
    'outputUsdPerMillion',
    'supportsReasoning',
    'supportsTools',
  ],
} as const

const modelListSchema = {
  type: 'object',
  properties: { models: { type: 'array', items: modelSchema } },
  required: ['models'],
} as const

const workspaceProvidersProperties = {
  loginIds: { type: 'array', items: { type: 'string', pattern: uuid } },
  allowedModels: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 200 } },
  allowAllModels: { type: 'boolean' },
} as const

const workspaceProvidersSchema = {
  type: 'object',
  properties: workspaceProvidersProperties,
  required: ['loginIds', 'allowedModels', 'allowAllModels'],
} as const

const workspaceProvidersBody = workspaceProvidersSchema

const usageSchema = {
  type: 'object',
  properties: {
    provider: { type: 'string' },
    billing: { type: 'string', enum: ['metered', 'subscription'] },
    loginCount: { type: 'integer' },
    requests: { type: 'integer' },
    inputTokens: { type: 'integer' },
    outputTokens: { type: 'integer' },
    costUsd: { type: 'number' },
  },
  required: ['provider', 'billing', 'loginCount', 'requests', 'inputTokens', 'outputTokens', 'costUsd'],
} as const

const usageListSchema = {
  type: 'object',
  properties: { usage: { type: 'array', items: usageSchema } },
  required: ['usage'],
} as const

/** The catalog page's view of one provider: what can be added, with which fields, and why not when it cannot. */
const descriptorSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    login: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['api-key', 'unsupported'] },
        keyLabel: { type: 'string' },
        reason: { type: 'string' },
      },
      required: ['kind'],
    },
    oauth: {
      type: ['object', 'null'],
      properties: {
        name: { type: 'string' },
        subscription: { type: 'boolean' },
        reason: { type: 'string' },
      },
      required: ['name', 'subscription', 'reason'],
    },
    billing: { type: 'string', enum: ['metered', 'subscription'] },
    fields: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          label: { type: 'string' },
          required: { type: 'boolean' },
          help: { type: 'string' },
          placeholder: { type: 'string' },
        },
        required: ['name', 'label', 'required', 'help'],
      },
    },
    modelCount: { type: 'integer' },
  },
  required: ['id', 'name', 'login', 'oauth', 'billing', 'fields', 'modelCount'],
} as const

const descriptorListSchema = {
  type: 'object',
  properties: { providers: { type: 'array', items: descriptorSchema } },
  required: ['providers'],
} as const

export const providerRoutes: FastifyPluginAsync<{ agent: Agent }> = async (server, options) => {
  const { providers } = options.agent

  server.get(
    '/providers',
    { schema: { response: { 200: descriptorListSchema } } },
    async () => ({ providers: providers.catalog() }),
  )

  server.post('/providers/refresh', async (_request, reply) => {
    await providers.refresh()

    return reply.code(204).send()
  })

  server.get(
    '/providers/logins',
    { schema: { response: { 200: loginListSchema } } },
    async () => ({ logins: await providers.logins() }),
  )

  server.get(
    '/providers/models',
    { schema: { response: { 200: modelListSchema } } },
    async () => ({ models: await providers.models() }),
  )

  server.get<{ Params: { workspaceId: string } }>(
    '/workspaces/:workspaceId/providers',
    { schema: { params: workspaceIdParams, response: { 200: workspaceProvidersSchema } } },
    async (request) => providers.workspaceProviders(request.params.workspaceId),
  )

  // A replace, not a patch: the body is the whole selection, so a client cannot half-apply one.
  server.put<{ Params: { workspaceId: string }; Body: WorkspaceProviders }>(
    '/workspaces/:workspaceId/providers',
    { schema: { params: workspaceIdParams, body: workspaceProvidersBody, response: { 200: workspaceProvidersSchema } } },
    async (request) => providers.setWorkspaceProviders(request.params.workspaceId, request.body),
  )

  server.get<{ Params: { workspaceId: string } }>(
    '/workspaces/:workspaceId/providers/usage',
    { schema: { params: workspaceIdParams, response: { 200: usageListSchema } } },
    async (request) => ({ usage: await providers.usage(request.params.workspaceId) }),
  )
}
