import fastify from 'fastify'
import type { FastifyInstance } from 'fastify'
import { describe, expect, it, vi } from 'vitest'

import type { Agent } from '../agent.js'
import { registerErrorHandling } from '../error-handler.js'
import type { UsageApi, WorkspaceUsage } from '../usage/api.js'
import { usageRoutes } from './usage.js'

const WORKSPACE_ID = '3b2c1d4e-5f6a-4b8c-9d0e-1f2a3b4c5d6e'

/**
 * The routes only read the api, so the ledger behind it is not part of this suite: it answers the numbers and records
 * what was asked for. What is checked here is the shape a serializer can silently change — a nullable budget, the
 * assessment's nulls, and a cap that is not a positive number.
 */
const usageOf = (overrides: Partial<WorkspaceUsage> = {}): WorkspaceUsage => ({
  workspaceId: WORKSPACE_ID,
  since: '2026-05-01T00:00:00.000Z',
  totals: {
    calls: 3,
    input: 1_000,
    output: 200,
    cacheRead: 0,
    cacheWrite: 0,
    billedTokens: 1_200,
    costUsd: 0.5,
    estimatedCostUsd: 0,
    pricedCalls: 3,
  },
  models: [
    {
      provider: 'opencode-go',
      model: 'deepseek-v4.1-flash',
      calls: 3,
      input: 1_000,
      output: 200,
      cacheRead: 0,
      cacheWrite: 0,
      billedTokens: 1_200,
      costUsd: 0.5,
      estimatedCostUsd: 0,
      pricedCalls: 3,
    },
  ],
  agents: [
    {
      agentId: null,
      name: null,
      calls: 3,
      input: 1_000,
      output: 200,
      cacheRead: 0,
      cacheWrite: 0,
      billedTokens: 1_200,
      costUsd: 0.5,
      estimatedCostUsd: 0,
      pricedCalls: 3,
    },
  ],
  budget: null,
  assessment: { level: 'none', kind: null, limit: null, used: 0, share: null },
  allowance: { credentials: [], unread: 0 },
  ...overrides,
})

const serve = async (usage: Partial<UsageApi>): Promise<FastifyInstance> => {
  const server = fastify()
  registerErrorHandling(server, { exposeDetails: false, sendIndex: undefined })
  await server.register(usageRoutes, { agent: { usage } as unknown as Agent })
  await server.ready()

  return server
}

describe('usage routes', () => {
  it('serves the month, a null cap and a null assessment unchanged', async () => {
    const server = await serve({ workspace: async () => usageOf() })

    try {
      const response = await server.inject({ method: 'GET', url: `/workspaces/${WORKSPACE_ID}/usage` })

      expect(response.statusCode).toBe(200)
      const body = response.json<WorkspaceUsage>()
      expect(body.budget).toBeNull()
      expect(body.assessment).toEqual({ level: 'none', kind: null, limit: null, used: 0, share: null })
      expect(body.totals.costUsd).toBe(0.5)
      expect(body.models[0]?.model).toBe('deepseek-v4.1-flash')
      // An unattributed call keeps its spend under a null agent rather than disappearing from the split.
      expect(body.agents[0]?.agentId).toBeNull()
    } finally {
      await server.close()
    }
  })

  it('writes a cap as it was given, and clears one with a null kind', async () => {
    const asked: ({ readonly kind: 'usd' | 'tokens'; readonly limit: number } | null)[] = []
    const server = await serve({
      workspace: async () => usageOf(),
      setBudget: async (_id, budget) => {
        asked.push(budget)

        return usageOf({
          budget,
          assessment: {
            level: budget === null ? 'none' : 'warn',
            kind: budget?.kind ?? null,
            limit: budget?.limit ?? null,
            used: budget === null ? 0 : 16,
            share: budget === null ? null : 0.8,
          },
        })
      },
    })

    try {
      const saved = await server.inject({
        method: 'PUT',
        url: `/workspaces/${WORKSPACE_ID}/usage/budget`,
        payload: { kind: 'usd', limit: 20 },
      })
      expect(saved.statusCode).toBe(200)
      expect(saved.json<WorkspaceUsage>().budget).toEqual({ kind: 'usd', limit: 20 })

      const cleared = await server.inject({
        method: 'PUT',
        url: `/workspaces/${WORKSPACE_ID}/usage/budget`,
        payload: { kind: null, limit: null },
      })
      expect(cleared.statusCode).toBe(200)
      expect(cleared.json<WorkspaceUsage>().budget).toBeNull()
      expect(asked).toEqual([{ kind: 'usd', limit: 20 }, null])
    } finally {
      await server.close()
    }
  })

  it('refuses a cap that is not a positive number in a known unit', async () => {
    const setBudget = vi.fn()
    const server = await serve({ workspace: async () => usageOf(), setBudget })

    try {
      const zero = await server.inject({
        method: 'PUT',
        url: `/workspaces/${WORKSPACE_ID}/usage/budget`,
        payload: { kind: 'usd', limit: 0 },
      })
      expect(zero.statusCode).toBe(400)
      expect(zero.json<{ error: { code: string } }>().error.code).toBe('BUDGET_LIMIT_INVALID')

      const unit = await server.inject({
        method: 'PUT',
        url: `/workspaces/${WORKSPACE_ID}/usage/budget`,
        payload: { kind: 'euros', limit: 20 },
      })
      expect(unit.statusCode).toBe(400)
      expect(setBudget).not.toHaveBeenCalled()
    } finally {
      await server.close()
    }
  })
})
