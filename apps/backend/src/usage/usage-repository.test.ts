import { Client } from 'pg'
import { afterAll, describe, expect, it } from 'vitest'

import { AppError } from '../errors.js'
import { ProjectRepository } from '../projects/project-repository.js'
import { createSchema, openCakeDatabase } from '../storage/postgres/index.js'
import { ensureLocalUser } from '../threads/local-user.js'
import { ThreadRepository } from '../threads/thread-repository.js'
import type { UsageCall } from './accounting.js'
import { admitTurn } from './admission.js'
import { createUsageApi } from './api.js'
import { UsageRepository } from './usage-repository.js'

/** Live-server suite like its neighbours: `DATABASE_URL` names a disposable database, and every case gets a prefix. */
const url = process.env['DATABASE_URL']

if (url === undefined) {
  describe.skip('UsageRepository (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const run = Math.random().toString(36).slice(2, 8)
  let caseIndex = 0
  const created: string[] = []

  /** One disposable schema per case: a project with its default agent, and a thread whose conversation is 1. */
  const withLedger = async (
    use: (world: {
      usage: UsageRepository
      api: ReturnType<typeof createUsageApi>
      projectId: string
      agentId: string
      conversationId: number
    }) => Promise<void>,
  ): Promise<void> => {
    const prefix = `u${run}_${caseIndex++}_`
    const database = await openCakeDatabase(url, { prefix })
    created.push(...Object.values(createSchema(prefix).tables))
    try {
      const schema = database.schema
      const ownerId = await ensureLocalUser(database.pool, schema)
      const projects = new ProjectRepository(database.pool, schema)
      const threads = new ThreadRepository(database.pool, schema)
      const project = await projects.create(ownerId, { name: 'Platform', slug: 'platform' })
      // A new project has no agent of its own; the seeded global Build is the one a conversation answers with.
      const agents = await database.pool.query<{ id: string }>(
        `SELECT id FROM ${schema.tables.agents} WHERE project_id IS NULL AND is_default`,
      )
      const agentId = agents.rows[0]?.id ?? ''
      if (agentId === '') throw new Error('the global default agent is missing')
      const thread = await threads.create(ownerId, 1, { projectId: project.id, agentId }, 'First')
      const usage = new UsageRepository(database.pool, schema)
      const api = createUsageApi({ ownerId, usage, now: () => new Date('2026-05-20T10:00:00.000Z') })

      await use({ usage, api, projectId: project.id, agentId, conversationId: thread.durableConversationId })
    } finally {
      await database.close()
    }
  }

  const callOf = (overrides: Partial<UsageCall> = {}): UsageCall => ({
    conversationId: 1,
    entryId: 10,
    callIndex: 1,
    provider: 'opencode-go',
    model: 'deepseek-v4.1-flash',
    input: 1_000,
    output: 200,
    cacheRead: 4_000,
    cacheWrite: 100,
    tokens: 5_100,
    billedTokens: 5_300,
    reasoning: null,
    costUsd: 0.006,
    at: new Date('2026-05-12T09:30:00.000Z'),
    projectId: null,
    agentId: null,
    accountId: null,
    estimated: false,
    failovers: 0,
    attempts: [],
    ...overrides,
  })

  describe('UsageRepository', () => {
    it('attributes a conversation to its thread’s project and agent', async () => {
      await withLedger(async ({ usage, projectId, agentId, conversationId }) => {
        await expect(usage.attributionOf(conversationId)).resolves.toEqual({ projectId, agentId })
        await expect(usage.attributionOf(999)).resolves.toBeUndefined()
      })
    })

    it('records a call once, and a replay writes nothing', async () => {
      await withLedger(async ({ usage, projectId, agentId }) => {
        const call = callOf({ projectId, agentId })

        await expect(usage.record([call])).resolves.toBe(1)
        await expect(usage.record([call])).resolves.toBe(0)

        // A call with no project is not stored: recording it would have to invent one.
        await expect(usage.record([callOf({ entryId: 99 })])).resolves.toBe(0)
      })
    })

    it('groups the month by model and by agent, and leaves the month before out', async () => {
      await withLedger(async ({ usage, api, projectId, agentId }) => {
        await usage.record([
          callOf({ projectId, agentId, entryId: 10, model: 'kimi-k3', billedTokens: 1_000, costUsd: 0.5 }),
          callOf({ projectId, agentId, entryId: 11, model: 'kimi-k3', billedTokens: 2_000, costUsd: 1.5 }),
          callOf({ projectId, agentId, entryId: 12, model: 'deepseek-v4.1-flash', billedTokens: 3_000, costUsd: null }),
          // Last month: it belongs to a bill that is not this one.
          callOf({ projectId, agentId, entryId: 13, at: new Date('2026-04-02T00:00:00.000Z'), costUsd: 9 }),
        ])

        const read = await api.project(projectId)

        expect(read.since).toBe('2026-05-01T00:00:00.000Z')
        expect(read.models.map((model) => [model.model, model.calls])).toEqual([
          ['kimi-k3', 2],
          ['deepseek-v4.1-flash', 1],
        ])
        expect(read.totals).toMatchObject({ calls: 3, billedTokens: 6_000, costUsd: 2, pricedCalls: 2 })
        expect(read.agents).toHaveLength(1)
        expect(read.agents[0]).toMatchObject({ agentId, calls: 3, billedTokens: 6_000 })
      })
    })

    it('reads back a cap, clears it, and refuses a project that is not this owner’s', async () => {
      await withLedger(async ({ api, projectId }) => {
        await expect(api.project(projectId)).resolves.toMatchObject({ budget: null })
        await expect(api.setBudget(projectId, { kind: 'usd', limit: 20 })).resolves.toMatchObject({
          budget: { kind: 'usd', limit: 20 },
        })
        await expect(api.setBudget(projectId, null)).resolves.toMatchObject({ budget: null })
        await expect(api.setBudget('00000000-0000-4000-8000-000000000000', null)).rejects.toBeInstanceOf(AppError)
      })
    })

    it('refuses a turn at the cap it reports, and admits one the caller overrides', async () => {
      await withLedger(async ({ usage, api, projectId, agentId }) => {
        await usage.record([callOf({ projectId, agentId, costUsd: 12.5 })])
        await api.setBudget(projectId, { kind: 'usd', limit: 10 })

        const read = await api.project(projectId)
        expect(read.assessment).toMatchObject({ level: 'exceeded', used: 12.5, limit: 10 })

        await expect(admitTurn(api, projectId, false)).rejects.toMatchObject({
          code: 'BUDGET_EXCEEDED',
          statusCode: 409,
        })
        await expect(admitTurn(api, projectId, true)).resolves.toBeUndefined()
      })
    })
  })

  afterAll(async () => {
    if (created.length === 0) return
    const client = new Client({ connectionString: url })
    await client.connect()
    try {
      for (const table of created) {
        const drop = `DROP TABLE IF EXISTS ${table} CASCADE`
        await client.query(drop)
      }
    } finally {
      await client.end()
    }
  }, 60_000)
}
