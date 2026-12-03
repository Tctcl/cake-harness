import type { FastifyPluginAsync } from 'fastify'

import type { Agent } from '../agent.js'
import { parseBudget } from '../usage/api.js'

const uuid = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'

const workspaceIdParams = {
  type: 'object',
  properties: { workspaceId: { type: 'string', pattern: uuid } },
  required: ['workspaceId'],
  additionalProperties: false,
} as const

const totalsSchema = {
  type: 'object',
  properties: {
    calls: { type: 'integer' },
    input: { type: 'integer' },
    output: { type: 'integer' },
    cacheRead: { type: 'integer' },
    cacheWrite: { type: 'integer' },
    billedTokens: { type: 'integer' },
    costUsd: { type: 'number' },
    pricedCalls: { type: 'integer' },
  },
  required: ['calls', 'input', 'output', 'cacheRead', 'cacheWrite', 'billedTokens', 'costUsd', 'pricedCalls'],
} as const

const modelSchema = {
  type: 'object',
  properties: { provider: { type: 'string' }, model: { type: 'string' }, ...totalsSchema.properties },
  required: ['provider', 'model', ...totalsSchema.required],
} as const

const agentSchema = {
  type: 'object',
  properties: {
    agentId: { type: ['string', 'null'] },
    name: { type: ['string', 'null'] },
    ...totalsSchema.properties,
  },
  required: ['agentId', 'name', ...totalsSchema.required],
} as const

const assessmentSchema = {
  type: 'object',
  properties: {
    level: { type: 'string', enum: ['none', 'ok', 'warn', 'exceeded'] },
    kind: { anyOf: [{ type: 'string', enum: ['usd', 'tokens'] }, { type: 'null' }] },
    limit: { type: ['number', 'null'] },
    used: { type: 'number' },
    share: { type: ['number', 'null'] },
  },
  required: ['level', 'kind', 'limit', 'used', 'share'],
} as const

const budgetSchema = {
  type: ['object', 'null'],
  properties: { kind: { type: 'string', enum: ['usd', 'tokens'] }, limit: { type: 'number' } },
  required: ['kind', 'limit'],
  additionalProperties: false,
} as const

const meterSchema = {
  type: 'object',
  properties: {
    meter: { type: 'string' },
    percent: { type: 'number' },
    status: { type: 'string' },
    resetsAt: { type: ['string', 'null'] },
  },
  required: ['meter', 'percent', 'status', 'resetsAt'],
} as const

/** The plan's windows behind the workspace's keys, read now. A key that could not be read is counted, not drawn. */
const allowanceSchema = {
  type: 'object',
  properties: {
    credentials: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          loginId: { type: 'string' },
          label: { type: 'string' },
          meters: { type: 'array', items: meterSchema },
        },
        required: ['loginId', 'label', 'meters'],
      },
    },
    unread: { type: 'integer' },
  },
  required: ['credentials', 'unread'],
} as const

const workspaceUsageSchema = {
  type: 'object',
  properties: {
    workspaceId: { type: 'string' },
    since: { type: 'string' },
    totals: totalsSchema,
    models: { type: 'array', items: modelSchema },
    agents: { type: 'array', items: agentSchema },
    budget: budgetSchema,
    assessment: assessmentSchema,
    allowance: allowanceSchema,
  },
  required: ['workspaceId', 'since', 'totals', 'models', 'agents', 'budget', 'assessment', 'allowance'],
} as const

/** A replace, not a patch: `null` clears the cap, and a body without one is the clearing. */
const budgetBody = {
  type: 'object',
  properties: {
    kind: { anyOf: [{ type: 'string', enum: ['usd', 'tokens'] }, { type: 'null' }] },
    limit: { type: ['number', 'null'] },
  },
  required: ['kind', 'limit'],
  additionalProperties: false,
} as const

export const usageRoutes: FastifyPluginAsync<{ agent: Agent }> = async (server, options) => {
  const { usage } = options.agent

  server.get<{ Params: { workspaceId: string } }>(
    '/workspaces/:workspaceId/usage',
    { schema: { params: workspaceIdParams, response: { 200: workspaceUsageSchema } } },
    async (request) => usage.workspace(request.params.workspaceId),
  )

  server.put<{ Params: { workspaceId: string }; Body: { kind: string | null; limit: number | null } }>(
    '/workspaces/:workspaceId/usage/budget',
    { schema: { params: workspaceIdParams, body: budgetBody, response: { 200: workspaceUsageSchema } } },
    async (request) =>
      usage.setBudget(request.params.workspaceId, parseBudget(request.body.kind, request.body.limit)),
  )
}
