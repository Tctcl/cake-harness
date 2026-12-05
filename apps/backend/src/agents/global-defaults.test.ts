import { Client } from 'pg'
import { afterAll, describe, expect, it } from 'vitest'

import { CapabilityLinks } from '../capabilities/capability-links.js'
import { ToolRepository } from '../capabilities/tool-repository.js'
import { createSchema, openCakeDatabase } from '../storage/postgres/index.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'
import { ensureLocalUser } from '../threads/local-user.js'
import { AgentRepository } from './agent-repository.js'
import { GLOBAL_EXPLORE_NAME, GLOBAL_PLAN_TOOL_NAMES, seedGlobalAgents } from './global-defaults.js'
import { SubagentRepository } from '../subagents/subagent-repository.js'

const url = process.env['DATABASE_URL']

if (url === undefined) {
  describe.skip('Global agent seed (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const run = Math.random().toString(36).slice(2, 8)
  let caseIndex = 0
  const created: string[] = []

  interface World {
    readonly agents: AgentRepository
    readonly subagents: SubagentRepository
    readonly links: CapabilityLinks
    readonly tools: ToolRepository
    readonly schema: PostgresSchema
    readonly ownerId: string
    readonly pool: Awaited<ReturnType<typeof openCakeDatabase>>['pool']
  }

  const withWorld = async (use: (world: World) => Promise<void>): Promise<void> => {
    const prefix = `g${run}_${caseIndex++}_`
    const database = await openCakeDatabase(url, { prefix })
    const { schema } = database
    created.push(...Object.values(createSchema(prefix).tables))
    try {
      const ownerId = await ensureLocalUser(database.pool, schema)
      await use({
        agents: new AgentRepository(database.pool, schema),
        subagents: new SubagentRepository(database.pool, schema),
        links: new CapabilityLinks(database.pool, schema),
        tools: new ToolRepository(database.pool, schema),
        schema,
        ownerId,
        pool: database.pool,
      })
    } finally {
      await database.close()
    }
  }

  describe('global agent seed', () => {
    it('seeds Build, Plan and Explore once per owner and keeps one global default', async () => {
      await withWorld(async ({ agents, subagents, ownerId, pool, schema }) => {
        const first = await agents.listGlobal(ownerId, 'agent')
        // General is the default workspace's own profile, which migration 47 leaves in place as a global row.
        expect(first.map((agent) => agent.name)).toEqual(['Build', 'General', 'Plan'])
        expect(first.find((agent) => agent.name === 'Build')).toMatchObject({ isDefault: true, allowAll: true })
        expect(first.find((agent) => agent.name === 'Plan')).toMatchObject({ isDefault: false, allowAll: false })

        await expect(subagents.listGlobal(ownerId)).resolves.toMatchObject([
          { name: GLOBAL_EXPLORE_NAME, projectId: null, callableByAll: true, allowAll: false },
        ])

        // Booting again is a no-op: the same ids, no second copy.
        await seedGlobalAgents(pool, schema)
        const second = await agents.listGlobal(ownerId, 'agent')
        expect(second.map((agent) => agent.id)).toEqual(first.map((agent) => agent.id))

        const defaults = await pool.query<{ count: string }>(
          `SELECT count(*) FROM ${schema.tables.agents}
            WHERE owner_id = $1 AND project_id IS NULL AND is_default`,
          [ownerId],
        )
        expect(defaults.rows[0]?.count).toBe('1')
      })
    })

    it('grants the seeded tools once the catalog exists, and never overwrites an edit', async () => {
      await withWorld(async ({ agents, subagents, links, tools, ownerId, pool, schema }) => {
        const plan = (await agents.listGlobal(ownerId, 'agent')).find((agent) => agent.name === 'Plan')
        const explore = (await subagents.listGlobal(ownerId))[0]
        if (plan === undefined || explore === undefined) throw new Error('the seed is missing')
        // A boot syncs the registry before seeding; here the catalog is written directly in the same order.
        await tools.sync(ownerId, [...GLOBAL_PLAN_TOOL_NAMES].map((name) => ({ name })))

        await seedGlobalAgents(pool, schema)
        const catalog = await tools.list(ownerId)
        const namesOf = (ids: readonly string[]): readonly string[] =>
          ids.map((id) => catalog.find((tool) => tool.id === id)?.name ?? id).sort()
        expect(namesOf((await links.readAgent(plan.id)).tools)).toEqual([...GLOBAL_PLAN_TOOL_NAMES].sort())
        expect(namesOf((await links.readAgent(explore.id)).tools)).toEqual(
          ['find', 'git', 'grep', 'ls', 'project_read', 'read', 'web_fetch'],
        )

        // One grant removed by hand is not restored: the seed only fills a profile that carries no grant at all.
        const kept = (await links.readAgent(plan.id)).tools.slice(1)
        await links.replaceAgent(plan.id, { tools: kept, skills: [] })
        await seedGlobalAgents(pool, schema)

        expect((await links.readAgent(plan.id)).tools).toEqual(kept)
      })
    })
  })

  afterAll(async () => {
    if (created.length === 0) return
    const client = new Client({ connectionString: url })
    await client.connect()
    try {
      for (const table of created) await client.query(`DROP TABLE IF EXISTS ${table} CASCADE`)
    } finally {
      await client.end()
    }
  })
}
