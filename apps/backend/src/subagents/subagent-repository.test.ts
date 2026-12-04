import { Client } from 'pg'
import { afterAll, describe, expect, it } from 'vitest'

import { AgentRepository } from '../agents/agent-repository.js'
import { createSchema, openCakeDatabase } from '../storage/postgres/index.js'
import { ensureLocalUser } from '../threads/local-user.js'
import { WorkspaceRepository } from '../workspaces/workspace-repository.js'
import { SubagentRepository } from './subagent-repository.js'

const url = process.env['DATABASE_URL']

if (url === undefined) {
  describe.skip('SubagentRepository (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const run = Math.random().toString(36).slice(2, 8)
  let caseIndex = 0
  const created: string[] = []

  const withSubagents = async (
    use: (repos: {
      readonly subagents: SubagentRepository
      readonly agents: AgentRepository
      readonly workspaces: WorkspaceRepository
      readonly ownerId: string
    }) => Promise<void>,
  ): Promise<void> => {
    const prefix = `sub${run}_${caseIndex++}_`
    const database = await openCakeDatabase(url, { prefix })
    const { schema } = database
    created.push(...Object.values(createSchema(prefix).tables))
    try {
      const ownerId = await ensureLocalUser(database.pool, schema)
      const agents = new AgentRepository(database.pool, schema)
      await use({
        subagents: new SubagentRepository(database.pool, schema, agents),
        agents,
        workspaces: new WorkspaceRepository(database.pool, schema),
        ownerId,
      })
    } finally {
      await database.close()
    }
  }

  describe('SubagentRepository', () => {
    it('creates, lists and edits a profile with model choices and callable parents', async () => {
      await withSubagents(async ({ subagents, agents, workspaces, ownerId }) => {
        const workspace = await workspaces.create(ownerId, { name: 'Platform' })
        const parent = await agents.create(workspace.id, { name: 'Parent' })
        const created = await subagents.create(workspace.id, {
          name: 'Reviewer',
          description: 'Reviews a narrow change',
          allowAll: false,
          systemPromptAppend: 'Review, do not edit.',
          instructions: 'Report file paths.',
          modelId: 'deepseek-v4.1-flash',
          thinkingLevel: 'medium',
          allowedModels: ['deepseek-v4.1-flash', 'kimi-k3'],
          callableBy: [parent.id],
        })

        expect(created).toMatchObject({
          workspaceId: workspace.id,
          name: 'Reviewer',
          modelId: 'deepseek-v4.1-flash',
          thinkingLevel: 'medium',
          allowedModels: ['deepseek-v4.1-flash', 'kimi-k3'],
          callableBy: [parent.id],
        })
        // Its own plus the global Explore: a workspace sees every global sub agent beside its own.
        expect((await subagents.list(workspace.id)).map((subagent) => subagent.name)).toEqual(['Explore', 'Reviewer'])
        // The workspace's own agent plus the global Build and Plan.
        await expect(agents.list(workspace.id)).resolves.toHaveLength(3)
        await expect(subagents.callableBy(parent.id, workspace.id)).resolves.toEqual([
          {
            id: expect.any(String),
            name: 'Explore',
            description: expect.any(String),
            modelId: 'deepseek:deepseek-v4.1-flash',
            thinkingLevel: 'low',
            allowedModels: ['deepseek:deepseek-v4.1-flash'],
          },
          {
            id: created.id,
            name: 'Reviewer',
            description: 'Reviews a narrow change',
            modelId: 'deepseek-v4.1-flash',
            thinkingLevel: 'medium',
            allowedModels: ['deepseek-v4.1-flash', 'kimi-k3'],
          },
        ])

        const updated = await subagents.update(created.id, {
          modelId: 'kimi-k3',
          thinkingLevel: 'high',
          callableBy: [],
        })
        expect(updated).toMatchObject({ modelId: 'kimi-k3', thinkingLevel: 'high', callableBy: [] })
        await expect(subagents.callableBy(parent.id, workspace.id)).resolves.toMatchObject([{ name: 'Explore' }])
      })
    })

    it('enforces same-workspace live ordinary callers and hides archived subagents', async () => {
      await withSubagents(async ({ subagents, agents, workspaces, ownerId }) => {
        const first = await workspaces.create(ownerId, { name: 'First' })
        const second = await workspaces.create(ownerId, { name: 'Second' })
        const parent = await agents.create(first.id, { name: 'First parent' })
        const otherParent = await agents.create(second.id, { name: 'Second parent' })
        const subagent = await subagents.create(first.id, {
          name: 'Explorer',
          modelId: 'deepseek-v4.1-flash',
          allowedModels: ['deepseek-v4.1-flash'],
          callableBy: [parent.id],
        })

        await expect(subagents.create(first.id, {
          name: 'Invalid',
          modelId: 'deepseek-v4.1-flash',
          allowedModels: ['deepseek-v4.1-flash'],
          callableBy: [otherParent.id],
        })).rejects.toMatchObject({ code: 'SUBAGENT_CALLER_INVALID', statusCode: 400 })
        await expect(subagents.create(first.id, {
          name: 'Also invalid',
          modelId: 'deepseek-v4.1-flash',
          allowedModels: ['deepseek-v4.1-flash'],
          callableBy: [subagent.id],
        })).rejects.toMatchObject({ code: 'SUBAGENT_CALLER_INVALID' })

        await subagents.archive(subagent.id)
        // Explore is global and still callable; only the archived Explorer drops out.
        await expect(subagents.callableBy(parent.id, first.id)).resolves.toMatchObject([{ name: 'Explore' }])
        await expect(subagents.list(first.id)).resolves.toMatchObject([{ name: 'Explore' }])
        await expect(subagents.list(first.id, { archived: true })).resolves.toMatchObject([{ id: subagent.id }])
        await subagents.restore(subagent.id)
        await expect(subagents.callableBy(parent.id, first.id)).resolves.toHaveLength(2)
        await subagents.archive(subagent.id)
        await expect(subagents.remove(subagent.id)).resolves.toBe(true)
        await expect(subagents.find(subagent.id)).resolves.toBeUndefined()
      })
    })

    it('lets a global sub agent name callers from any workspace, and a workspace sub agent name a global caller', async () => {
      await withSubagents(async ({ subagents, agents, workspaces, ownerId }) => {
        const first = await workspaces.create(ownerId, { name: 'First' })
        const second = await workspaces.create(ownerId, { name: 'Second' })
        const here = await agents.create(first.id, { name: 'Here' })
        const there = await agents.create(second.id, { name: 'There' })
        const globalAgent = await agents.createGlobal(ownerId, { name: 'Global reviewer' })

        // A global sub agent sees callers of every workspace, because it is visible in every workspace.
        const global = await subagents.createGlobal(ownerId, {
          name: 'Everywhere',
          modelId: 'deepseek-v4.1-flash',
          allowedModels: ['deepseek-v4.1-flash'],
          callableBy: [there.id, globalAgent.id],
        })
        await expect(subagents.find(global.id)).resolves.toMatchObject({
          workspaceId: null,
          callableBy: [globalAgent.id, there.id].sort(),
        })

        // A workspace sub agent may be callable by all inside its workspace, which a global caller reaches there only.
        await expect(subagents.create(first.id, {
          name: 'Local',
          modelId: 'deepseek-v4.1-flash',
          allowedModels: ['deepseek-v4.1-flash'],
          callableByAll: true,
        })).resolves.toMatchObject({ workspaceId: first.id, callableByAll: true, callableBy: [] })

        // Explicit caller rows hold everywhere; `callable_by_all` only inside reach. Local is filed in `first`, so a
        // global caller sees it there and not in `second`; Everywhere names that caller explicitly, so it is offered in
        // both. Explore rides along for being global and `callable_by_all` — the point of seeding it.
        expect((await subagents.callableBy(globalAgent.id, first.id)).map((subagent) => subagent.name))
          .toEqual(['Everywhere', 'Explore', 'Local'])
        expect((await subagents.callableBy(globalAgent.id, second.id)).map((subagent) => subagent.name))
          .toEqual(['Everywhere', 'Explore'])
        void here
      })
    })

    it('enforces the default-model membership invariant in Postgres', async () => {
      await withSubagents(async ({ subagents, workspaces, ownerId }) => {
        const workspace = await workspaces.create(ownerId, { name: 'Platform' })

        await expect(subagents.create(workspace.id, {
          name: 'Broken',
          modelId: 'kimi-k3',
          allowedModels: ['deepseek-v4.1-flash'],
        })).rejects.toThrow(/subagent_model_settings/)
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
