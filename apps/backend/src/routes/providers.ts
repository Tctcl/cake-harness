import type { FastifyPluginAsync } from 'fastify'

import type { Agent } from '../agent.js'
import type { ProviderApi } from '../providers/api.js'

const uuid = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'

const idParams = (name: string): object => ({
  type: 'object',
  properties: { [name]: { type: 'string', pattern: uuid } },
  required: [name],
  additionalProperties: false,
})

const accountSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    provider: { type: 'string' },
    providerName: { type: 'string' },
    label: { type: 'string' },
    authMethod: { type: 'string', enum: ['api-key', 'oauth', 'token'] },
    billing: { type: 'string', enum: ['metered', 'subscription', 'personal'] },
    status: { type: 'string', enum: ['ok', 'unverified', 'needs-reauth'] },
    statusReason: { type: ['string', 'null'] },
    config: { type: 'object', additionalProperties: { type: 'string' } },
    expiresAt: { type: ['string', 'null'] },
    createdAt: { type: 'string' },
    modelCount: { type: 'integer' },
    costClass: { type: 'string', enum: ['exact', 'estimated'] },
    quota: {
      type: ['object', 'null'],
      properties: {
        accountId: { type: 'string' },
        modelKey: { type: 'string' },
        state: { type: 'string', enum: ['ok', 'exhausted', 'unknown'] },
        window: { type: ['string', 'null'] },
        resetsAt: { type: ['string', 'null'] },
        source: { type: 'string', enum: ['meter', 'header', 'error', 'manual'] },
        detail: { type: ['string', 'null'] },
      },
      required: ['accountId', 'modelKey', 'state', 'window', 'resetsAt', 'source', 'detail'],
    },
  },
  required: [
    'id',
    'provider',
    'providerName',
    'label',
    'authMethod',
    'billing',
    'status',
    'statusReason',
    'config',
    'expiresAt',
    'createdAt',
    'modelCount',
    'costClass',
    'quota',
  ],
} as const

const costSchema = {
  type: 'object',
  properties: {
    input: { type: 'number' },
    output: { type: 'number' },
    cacheRead: { type: 'number' },
    cacheWrite: { type: 'number' },
  },
  required: ['input', 'output', 'cacheRead', 'cacheWrite'],
} as const

const tierSchema = {
  type: 'object',
  properties: {
    strategy: { type: 'string', enum: ['single', 'failover', 'round-robin'] },
    accounts: {
      type: 'array',
      items: {
        type: 'object',
        properties: { accountId: { type: 'string' }, label: { type: 'string' } },
        required: ['accountId', 'label'],
      },
    },
  },
  required: ['strategy', 'accounts'],
} as const

const modelSchema = {
  type: 'object',
  properties: {
    key: { type: 'string' },
    name: { type: 'string' },
    vendor: { type: 'string' },
    active: { type: 'boolean' },
    contextWindow: { type: ['integer', 'null'] },
    maxOutput: { type: ['integer', 'null'] },
    costClass: { type: 'string', enum: ['exact', 'estimated'] },
    offerings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          accountId: { type: 'string' },
          label: { type: 'string' },
          provider: { type: 'string' },
          billing: { type: 'string', enum: ['metered', 'subscription', 'personal'] },
          costClass: { type: 'string', enum: ['exact', 'estimated'] },
          cost: costSchema,
        },
        required: ['accountId', 'label', 'provider', 'billing', 'costClass', 'cost'],
      },
    },
    route: {
      type: 'object',
      properties: {
        tiers: { type: 'array', items: tierSchema },
        isDefault: { type: 'boolean' },
      },
      required: ['tiers', 'isDefault'],
    },
  },
  required: ['key', 'name', 'vendor', 'active', 'contextWindow', 'maxOutput', 'costClass', 'offerings', 'route'],
} as const

const accountListSchema = {
  type: 'object',
  properties: { accounts: { type: 'array', items: accountSchema } },
  required: ['accounts'],
} as const

const modelListSchema = {
  type: 'object',
  properties: { models: { type: 'array', items: modelSchema } },
  required: ['models'],
} as const

const flowSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    provider: { type: 'string' },
    kind: { type: 'string', enum: ['paste', 'device'] },
    status: { type: 'string', enum: ['pending', 'complete', 'failed'] },
    url: { type: 'string' },
    userCode: { type: ['string', 'null'] },
    verificationUri: { type: ['string', 'null'] },
    expiresAt: { type: 'string' },
    detail: { type: ['string', 'null'] },
    accountId: { type: ['string', 'null'] },
  },
  required: ['id', 'provider', 'kind', 'status', 'url', 'userCode', 'verificationUri', 'expiresAt', 'detail', 'accountId'],
} as const

const addKeyBody = {
  type: 'object',
  properties: {
    provider: { type: 'string', minLength: 1, maxLength: 60 },
    label: { type: 'string', minLength: 1, maxLength: 120 },
    key: { type: 'string', minLength: 1, maxLength: 4096 },
    config: { type: 'object', additionalProperties: { type: 'string' } },
  },
  required: ['provider', 'label', 'key'],
  additionalProperties: false,
} as const

const routeBody = {
  type: 'object',
  properties: {
    tiers: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        properties: {
          strategy: { type: 'string', enum: ['single', 'failover', 'round-robin'] },
          accountIds: { type: 'array', minItems: 1, items: { type: 'string', pattern: uuid } },
        },
        required: ['strategy', 'accountIds'],
        additionalProperties: false,
      },
    },
  },
  required: ['tiers'],
  additionalProperties: false,
} as const

const modelKeyParams = {
  type: 'object',
  properties: { key: { type: 'string', minLength: 1, maxLength: 200 } },
  required: ['key'],
  additionalProperties: false,
} as const

/** The provider ids pi-ai ships, with what Cake can do with each: what the add dialog lists and refuses. */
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
      properties: { name: { type: 'string' }, subscription: { type: 'boolean' }, reason: { type: 'string' } },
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

export const providerRoutes: FastifyPluginAsync<{ agent: Agent }> = async (server, options) => {
  const providers: ProviderApi = options.agent.providers

  server.get(
    '/providers',
    { schema: { response: { 200: { type: 'object', properties: { providers: { type: 'array', items: descriptorSchema } }, required: ['providers'] } } } },
    async () => ({ providers: providers.catalog() }),
  )

  /** The providers Cake can start a sign-in for, and which shape each one is. */
  server.get(
    '/providers/logins',
    {
      schema: {
        response: {
          200: {
            type: 'object',
            properties: {
              methods: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: { provider: { type: 'string' }, shape: { type: 'string', enum: ['paste', 'device'] } },
                  required: ['provider', 'shape'],
                },
              },
            },
            required: ['methods'],
          },
        },
      },
    },
    async () => ({ methods: providers.loginMethods() }),
  )

  server.get('/provider-accounts', { schema: { response: { 200: accountListSchema } } }, async () => ({
    accounts: await providers.accounts(),
  }))

  server.post<{ Body: Parameters<ProviderApi['addKey']>[0] }>(
    '/provider-accounts',
    { schema: { body: addKeyBody, response: { 201: accountSchema } } },
    async (request, reply) => {
      const account = await providers.addKey({ ...request.body, config: request.body.config ?? {} })

      return reply.code(201).send(account)
    },
  )

  server.put<{ Params: { accountId: string }; Body: { label?: string } }>(
    '/provider-accounts/:accountId',
    {
      schema: {
        params: idParams('accountId'),
        body: {
          type: 'object',
          properties: { label: { type: 'string', minLength: 1, maxLength: 120 } },
          additionalProperties: false,
        },
        response: { 200: accountSchema },
      },
    },
    async (request) => await providers.updateAccount(request.params.accountId, request.body),
  )

  server.delete<{ Params: { accountId: string } }>(
    '/provider-accounts/:accountId',
    { schema: { params: idParams('accountId') } },
    async (request, reply) => {
      await providers.removeAccount(request.params.accountId)

      return reply.code(204).send()
    },
  )

  /** Starts a sign-in. The answer carries the URL to open, and for a device flow the code to enter there. */
  server.post<{ Body: { provider: string; label?: string } }>(
    '/provider-accounts/login',
    {
      schema: {
        body: {
          type: 'object',
          properties: { provider: { type: 'string', minLength: 1, maxLength: 60 }, label: { type: 'string', maxLength: 120 } },
          required: ['provider'],
          additionalProperties: false,
        },
        response: { 201: flowSchema },
      },
    },
    async (request, reply) => {
      const flow = await providers.beginLogin(request.body)

      return reply.code(201).send(flow)
    },
  )

  /** Polls a device flow; `pending` while the person has not finished in the provider's page. */
  server.get<{ Params: { flowId: string }; Querystring: { label?: string } }>(
    '/provider-accounts/login/:flowId',
    { schema: { params: idParams('flowId'), response: { 200: flowSchema } } },
    async (request) => await providers.pollLogin(request.params.flowId, request.query.label),
  )

  /** Finishes a paste flow with the code the provider showed. */
  server.post<{ Params: { flowId: string }; Body: { code: string; label?: string } }>(
    '/provider-accounts/login/:flowId',
    {
      schema: {
        params: idParams('flowId'),
        body: {
          type: 'object',
          properties: { code: { type: 'string', minLength: 1, maxLength: 4096 }, label: { type: 'string', maxLength: 120 } },
          required: ['code'],
          additionalProperties: false,
        },
        response: { 200: flowSchema },
      },
    },
    async (request) => await providers.finishLogin(request.params.flowId, request.body.code, request.body.label),
  )

  server.delete<{ Params: { flowId: string } }>(
    '/provider-accounts/login/:flowId',
    { schema: { params: idParams('flowId') } },
    async (request, reply) => {
      await providers.cancelLogin(request.params.flowId)

      return reply.code(204).send()
    },
  )

  server.get('/models', { schema: { response: { 200: modelListSchema } } }, async () => ({ models: await providers.models() }))

  /** Re-reads every account's catalog, so a price or a model change lands without a restart. */
  server.post('/models/refresh', async (_request, reply) => {
    await providers.refresh()

    return reply.code(204).send()
  })

  server.put<{ Params: { key: string }; Body: { active: boolean } }>(
    '/models/:key',
    {
      schema: {
        params: modelKeyParams,
        body: {
          type: 'object',
          properties: { active: { type: 'boolean' } },
          required: ['active'],
          additionalProperties: false,
        },
      },
    },
    async (request, reply) => {
      await providers.setActive(request.params.key, request.body.active)

      return reply.code(204).send()
    },
  )

  server.put<{ Params: { key: string }; Body: { tiers: readonly { strategy: 'single' | 'failover' | 'round-robin'; accountIds: readonly string[] }[] } }>(
    '/models/:key/route',
    { schema: { params: modelKeyParams, body: routeBody } },
    async (request, reply) => {
      await providers.setRoute(request.params.key, request.body)

      return reply.code(204).send()
    },
  )

  /** "Reset to default": the rows go, and the model routes over every offering account again. */
  server.delete<{ Params: { key: string } }>(
    '/models/:key/route',
    { schema: { params: modelKeyParams } },
    async (request, reply) => {
      await providers.resetRoute(request.params.key)

      return reply.code(204).send()
    },
  )
}
