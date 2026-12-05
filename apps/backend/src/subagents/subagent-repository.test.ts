import { Client } from 'pg'
import { afterAll, describe, expect, it } from 'vitest'

import { AgentRepository } from '../agents/agent-repository.js'
import { createSchema, openCakeDatabase } from '../storage/postgres/index.js'
import { ensureLocalUser } from '../threads/local-user.js'
import { ProjectRepository } from '../projects/project-repository.js'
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
      readonly projects: ProjectRepository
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
        projects: new ProjectRepository(database.pool, schema),
        ownerId,
      })
    } finally {
      await database.close()
    }
  }

  describe('SubagentRepository', () => {
    it('creates, lists and edits a profile with model choices and callable parents', async () => {
      await withSubagents(async ({ subagents, agents, projects, ownerId }) => {
        const project = await projects.create(ownerId, { name: 'Platform', slug: 'platform' })
        const parent = await agents.createForProject(project.id, { name: 'Parent' })
        const created = await subagents.createForProject(project.id, {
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
          projectId: project.id,
          name: 'Reviewer',
          modelId: 'deepseek-v4.1-flash',
          thinkingLevel: 'medium',
          allowedModels: ['deepseek-v4.1-flash', 'kimi-k3'],
          callableBy: [parent.id],
        })
        // Its own plus the global Explore: a project sees every global sub agent beside its own.
        expect((await subagents.listForProject(ownerId, project.id)).map((subagent) => subagent.name)).toEqual(['Explore', 'Reviewer'])
        // The project's own agent plus the global Build, General and Plan.
        await expect(agents.listForProject(ownerId, project.id)).resolves.toHaveLength(4)
        await expect(subagents.callableBy(parent.id, project.id)).resolves.toEqual([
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
        await expect(subagents.callableBy(parent.id, project.id)).resolves.toMatchObject([{ name: 'Explore' }])
      })
    })

    it('enforces same-project live ordinary callers and hides archived subagents', async () => {
      await withSubagents(async ({ subagents, agents, projects, ownerId }) => {
        const first = await projects.create(ownerId, { name: 'First', slug: 'first' })
        const second = await projects.create(ownerId, { name: 'Second', slug: 'second' })
        const parent = await agents.createForProject(first.id, { name: 'First parent' })
        const otherParent = await agents.createForProject(second.id, { name: 'Second parent' })
        const subagent = await subagents.createForProject(first.id, {
          name: 'Explorer',
          modelId: 'deepseek-v4.1-flash',
          allowedModels: ['deepseek-v4.1-flash'],
          callableBy: [parent.id],
        })

        await expect(subagents.createForProject(first.id, {
          name: 'Invalid',
          modelId: 'deepseek-v4.1-flash',
          allowedModels: ['deepseek-v4.1-flash'],
          callableBy: [otherParent.id],
        })).rejects.toMatchObject({ code: 'SUBAGENT_CALLER_INVALID', statusCode: 400 })
        await expect(subagents.createForProject(first.id, {
          name: 'Also invalid',
          modelId: 'deepseek-v4.1-flash',
          allowedModels: ['deepseek-v4.1-flash'],
          callableBy: [subagent.id],
        })).rejects.toMatchObject({ code: 'SUBAGENT_CALLER_INVALID' })

        await subagents.archive(subagent.id)
        // Explore is global and still callable; only the archived Explorer drops out.
        await expect(subagents.callableBy(parent.id, first.id)).resolves.toMatchObject([{ name: 'Explore' }])
        await expect(subagents.listForProject(ownerId, first.id)).resolves.toMatchObject([{ name: 'Explore' }])
        await expect(subagents.listForProject(ownerId, first.id, { archived: true })).resolves.toMatchObject([{ id: subagent.id }])
        await subagents.restore(subagent.id)
        await expect(subagents.callableBy(parent.id, first.id)).resolves.toHaveLength(2)
        await subagents.archive(subagent.id)
        await expect(subagents.remove(subagent.id)).resolves.toBe(true)
        await expect(subagents.find(subagent.id)).resolves.toBeUndefined()
      })
    })

    it('lets a global sub agent name callers from any project, and a project sub agent name a global caller', async () => {
      await withSubagents(async ({ subagents, agents, projects, ownerId }) => {
        const first = await projects.create(ownerId, { name: 'First', slug: 'first' })
        const second = await projects.create(ownerId, { name: 'Second', slug: 'second' })
        const here = await agents.createForProject(first.id, { name: 'Here' })
        const there = await agents.createForProject(second.id, { name: 'There' })
        const globalAgent = await agents.createGlobal(ownerId, { name: 'Global reviewer' })

        // A global sub agent sees callers of every project, because it is visible in every project.
        const global = await subagents.createGlobal(ownerId, {
          name: 'Everywhere',
          modelId: 'deepseek-v4.1-flash',
          allowedModels: ['deepseek-v4.1-flash'],
          callableBy: [there.id, globalAgent.id],
        })
        await expect(subagents.find(global.id)).resolves.toMatchObject({
          projectId: null,
          callableBy: [globalAgent.id, there.id].sort(),
        })

        // A project sub agent may be callable by all inside its project, which a global caller reaches there only.
        await expect(subagents.createForProject(first.id, {
          name: 'Local',
          modelId: 'deepseek-v4.1-flash',
          allowedModels: ['deepseek-v4.1-flash'],
          callableByAll: true,
        })).resolves.toMatchObject({ projectId: first.id, callableByAll: true, callableBy: [] })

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
      await withSubagents(async ({ subagents, projects, ownerId }) => {
        const project = await projects.create(ownerId, { name: 'Platform', slug: 'platform' })

        await expect(subagents.createForProject(project.id, {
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
