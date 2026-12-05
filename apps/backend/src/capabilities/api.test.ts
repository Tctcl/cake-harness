import { Client } from 'pg'
import { afterAll, describe, expect, it } from 'vitest'

import { createSchema, openCakeDatabase } from '../storage/postgres/index.js'
import { ensureLocalUser } from '../threads/local-user.js'
import { AgentRepository } from '../agents/agent-repository.js'
import { ProjectRepository } from '../projects/project-repository.js'
import { createCapabilityApi } from './api.js'
import type { CapabilityApi } from './api.js'
import { CapabilityLinks } from './capability-links.js'
import { SkillRepository } from './text-repository.js'
import { ToolRepository } from './tool-repository.js'

const url = process.env['DATABASE_URL']

if (url === undefined) {
  describe.skip('CapabilityApi (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const run = Math.random().toString(36).slice(2, 8)
  let caseIndex = 0
  const created: string[] = []

  const withApi = async (
    use: (world: {
      api: CapabilityApi
      tools: ToolRepository
      projects: ProjectRepository
      agents: AgentRepository
      ownerId: string
      toolId: (name: string) => Promise<string>
    }) => Promise<void>,
  ): Promise<void> => {
    const prefix = `a${run}_${caseIndex++}_`
    const database = await openCakeDatabase(url, { prefix })
    created.push(...Object.values(createSchema(prefix).tables))
    try {
      const ownerId = await ensureLocalUser(database.pool, database.schema)
      const schema = database.schema
      const tools = new ToolRepository(database.pool, schema)
      const projects = new ProjectRepository(database.pool, schema)
      const agents = new AgentRepository(database.pool, schema)
      const api = createCapabilityApi({
        ownerId,
        tools,
        skills: new SkillRepository(database.pool, schema),
        links: new CapabilityLinks(database.pool, schema),
        readAgent: async (id) => {
          const agent = await agents.find(id)
          return agent === undefined
            ? undefined
            : { projectId: agent.projectId, archivedAt: agent.archivedAt }
        },
      })
      await tools.sync(ownerId, [{ name: 'bash' }, { name: 'read' }])

      await use({
        api,
        tools,
        projects,
        agents,
        ownerId,
        toolId: async (name) => {
          const found = (await tools.list(ownerId)).find((tool) => tool.name === name)
          if (found === undefined) throw new Error(`no tool named ${name}`)
          return found.id
        },
      })
    } finally {
      await database.close()
    }
  }

  describe('CapabilityApi', () => {
    it('lists the synchronized tool catalog', async () => {
      await withApi(async ({ api }) => {
        expect((await api.tools.list()).map((tool) => tool.name)).toEqual(['bash', 'read'])
      })
    })

    it('stores a project-owned profile’s grants as written and reads them back', async () => {
      await withApi(async ({ api, projects, agents, ownerId, toolId }) => {
        const project = await projects.create(ownerId, { name: 'Platform', slug: 'platform' })
        const agent = await agents.createForProject(project.id, { name: 'Reviewer' })
        const bash = await toolId('bash')
        const read = await toolId('read')

        await expect(api.setAgentGrants(agent.id, { tools: [bash], skills: [] })).resolves.toMatchObject({
          tools: [bash],
        })
        await expect(api.setAgentGrants(agent.id, { tools: [read], skills: [] })).resolves.toMatchObject({
          tools: [read],
        })
      })
    })

    it('stores a global profile’s grants: what a project links is applied per run, not at edit time', async () => {
      await withApi(async ({ api, agents, ownerId }) => {
        const skill = await api.skills.create({ name: 'deploy', description: 'How to deploy', body: 'Run it.' })
        const global = await agents.createGlobal(ownerId, { name: 'Global' })

        await expect(api.setAgentGrants(global.id, { tools: [], skills: [skill.id] })).resolves.toMatchObject({
          skills: [skill.id],
        })
      })
    })

    it('answers 404 for a profile that does not exist', async () => {
      await withApi(async ({ api }) => {
        await expect(
          api.setAgentGrants('00000000-0000-4000-8000-0000000000ff', { tools: [], skills: [] }),
        ).rejects.toMatchObject({ code: 'AGENT_NOT_FOUND', statusCode: 404 })
      })
    })
  })

  afterAll(async () => {
    if (created.length === 0) return
    const client = new Client({ connectionString: url })
    await client.connect()
    try {
      for (const table of created) {
        await client.query(`DROP TABLE IF EXISTS ${table} CASCADE`)
      }
    } finally {
      await client.end()
    }
  })
}
