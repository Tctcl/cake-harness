import fastify from 'fastify'
import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { afterAll, describe, expect, it } from 'vitest'

import type { Agent } from '../agent.js'
import { registerErrorHandling } from '../error-handler.js'
import { createSchema, openCakeDatabase } from '../storage/postgres/index.js'
import { ensureLocalUser } from '../threads/local-user.js'
import { createAccountSpendApi } from '../usage/account-spend.js'
import { UsageRepository } from '../usage/usage-repository.js'
import { accountSpendRoutes } from './account-spend.js'

/**
 * Runs against a real server: `DATABASE_URL` must point at a disposable database, and each case gets its own table
 * prefix. The route is a query over the ledger, so what an api-level double would hide — the join to the account, the
 * month boundary, and the estimated/exact split — is the part worth checking.
 */
const url = process.env['DATABASE_URL']

if (url === undefined) {
  describe.skip('account spend route (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const run = Math.random().toString(36).slice(2, 8)
  let caseIndex = 0
  const created: string[] = []

  interface Case {
    readonly server: FastifyInstance
    readonly pool: Pool
    readonly ownerId: string
    readonly schema: ReturnType<typeof createSchema>
    /** Inserts one ledger row; only the columns this route reads are given values. */
    readonly recordCall: (input: {
      conversationId: number
      accountId: string | null
      costUsd: number | null
      estimated: boolean
      at: Date
      provider?: string
    }) => Promise<void>
  }

  const withRoute = async (
    use: (testCase: Case) => Promise<void>,
    options: { readonly now?: () => Date } = {},
  ): Promise<void> => {
    const prefix = `s${run}_${caseIndex++}_`
    const database = await openCakeDatabase(url, { prefix })
    const { schema } = database
    created.push(...Object.values(createSchema(prefix).tables))
    try {
      const ownerId = await ensureLocalUser(database.pool, schema)
      const usage = new UsageRepository(database.pool, schema)
      const spend = createAccountSpendApi({
        ownerId,
        usage,
        now: options.now ?? ((): Date => new Date('2026-05-20T12:00:00.000Z')),
      })
      const server = fastify()
      registerErrorHandling(server, { exposeDetails: false, sendIndex: undefined })
      await server.register(accountSpendRoutes, { agent: { accountSpend: spend } as unknown as Agent })
      await server.ready()

      const recordCall: Case['recordCall'] = async (input) => {
        await database.pool.query(
          `INSERT INTO ${schema.tables.usageCalls}
            (conversation_id, entry_id, call_index, provider, model, input, output, cache_read, cache_write,
             billed_tokens, cost_usd, recorded_at, account_id, estimated)
            VALUES ($1, $2, 1, $3, 'test-model', 10, 5, 0, 0, 15, $4, $5, $6, $7)`,
          [
            input.conversationId,
            input.conversationId,
            input.provider ?? 'anthropic',
            input.costUsd,
            input.at.toISOString(),
            input.accountId,
            input.estimated,
          ],
        )
      }

      await use({ server, pool: database.pool, ownerId, schema, recordCall })
      await server.close()
    } finally {
      await database.pool.end()
    }
  }

  /** One connected account, which is all the join needs: an id its owner recognises and a label to show. */
  const addAccount = async (testCase: Case, label: string): Promise<string> => {
    const id = crypto.randomUUID()
    await testCase.pool.query(
      `INSERT INTO ${testCase.schema.tables.providerAccounts}
        (id, owner_id, provider, label, auth_method, billing, secret)
        VALUES ($1, $2, 'anthropic', $3, 'api-key', 'metered', 'sealed')`,
      [id, testCase.ownerId, label],
    )

    return id
  }

  afterAll(async () => {
    if (created.length === 0) return
    const { pool } = await openCakeDatabase(url, { prefix: `d${run}_` })
    try {
      for (const table of created) await pool.query(`DROP TABLE IF EXISTS ${table} CASCADE`)
    } finally {
      await pool.end()
    }
  })

  describe('account spend route', () => {
    it('serves what each account was charged this month, splitting the estimated part', async () => {
      await withRoute(async (testCase) => {
        const klaus = await addAccount(testCase, 'personal')
        const billed = await addAccount(testCase, 'team')
        const thisMonth = new Date('2026-05-04T09:00:00.000Z')
        const lastMonth = new Date('2026-04-30T09:00:00.000Z')

        await testCase.recordCall({ conversationId: 1, accountId: klaus, costUsd: 0.25, estimated: false, at: thisMonth })
        await testCase.recordCall({ conversationId: 2, accountId: billed, costUsd: 0.75, estimated: true, at: thisMonth })
        // Last month's bill is not this month's spend, and an unpriced call is a call without a cost.
        await testCase.recordCall({ conversationId: 3, accountId: billed, costUsd: 9, estimated: false, at: lastMonth })
        await testCase.recordCall({ conversationId: 4, accountId: billed, costUsd: null, estimated: false, at: thisMonth })

        const response = await testCase.server.inject({ method: 'GET', url: '/provider-accounts/spend' })

        expect(response.statusCode).toBe(200)
        const body = response.json<{ accounts: Record<string, unknown>[] }>()
        expect(body.accounts).toHaveLength(2)
        expect(body.accounts).toContainEqual({
          accountId: klaus,
          provider: 'anthropic',
          label: 'personal',
          calls: 1,
          costUsd: 0.25,
          estimatedCostUsd: 0,
          pricedCalls: 1,
        })
        expect(body.accounts).toContainEqual({
          accountId: billed,
          provider: 'anthropic',
          label: 'team',
          calls: 2,
          costUsd: 0.75,
          estimatedCostUsd: 0.75,
          pricedCalls: 1,
        })
      })
    })

    it('answers an install that has spent nothing with an empty list', async () => {
      await withRoute(async (testCase) => {
        const response = await testCase.server.inject({ method: 'GET', url: '/provider-accounts/spend' })

        expect(response.statusCode).toBe(200)
        expect(response.json()).toEqual({ accounts: [] })
      })
    })

    it('keeps a call whose account was removed out of the accounts it could be confused with', async () => {
      await withRoute(async (testCase) => {
        const added = await addAccount(testCase, 'gone')
        await testCase.recordCall({
          conversationId: 7,
          accountId: added,
          costUsd: 1.5,
          estimated: false,
          at: new Date('2026-05-02T09:00:00.000Z'),
        })
        await testCase.pool.query(`DELETE FROM ${testCase.schema.tables.providerAccounts} WHERE id = $1`, [added])

        const response = await testCase.server.inject({ method: 'GET', url: '/provider-accounts/spend' })

        // The account row is gone, so its spend is no longer any account's; it is neither dropped silently into the
        // remaining ones nor shown under a name that no longer exists.
        expect(response.json()).toEqual({ accounts: [] })
      })
    })
  })
}
