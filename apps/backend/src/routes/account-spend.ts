import type { FastifyPluginAsync } from 'fastify'

import type { Agent } from '../agent.js'

const accountSpendSchema = {
  type: 'object',
  properties: {
    accountId: { type: 'string' },
    provider: { type: 'string' },
    label: { type: 'string' },
    calls: { type: 'integer' },
    costUsd: { type: 'number' },
    /** How much of `costUsd` is an equivalent API price rather than a bill; the rest is exact. */
    estimatedCostUsd: { type: 'number' },
    pricedCalls: { type: 'integer' },
  },
  required: ['accountId', 'provider', 'label', 'calls', 'costUsd', 'estimatedCostUsd', 'pricedCalls'],
} as const

const accountSpendListSchema = {
  type: 'object',
  properties: { accounts: { type: 'array', items: accountSpendSchema } },
  required: ['accounts'],
} as const

/**
 * What the accounts in Settings → Providers have been charged this month.
 *
 * It lives beside the project usage routes because it is the same ledger read along a different column: a project asks
 * "what did this cost me", this asks "which key paid for it".
 */
export const accountSpendRoutes: FastifyPluginAsync<{ agent: Agent }> = async (server, options) => {
  // Read at request time rather than at registration: the route is one query over the ledger, and a suite that never
  // asks for it does not have to stand up the api.
  server.get(
    '/provider-accounts/spend',
    { schema: { response: { 200: accountSpendListSchema } } },
    async () => ({ accounts: await options.agent.accountSpend.accounts() }),
  )
}
