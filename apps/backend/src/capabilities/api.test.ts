import { Client } from 'pg'
import { afterAll, describe, expect, it } from 'vitest'

import { createSchema, openCakeDatabase } from '../storage/postgres/index.js'
import { ensureLocalUser } from '../threads/local-user.js'
import { AgentRepository } from '../agents/agent-repository.js'
import { WorkspaceRepository } from '../workspaces/workspace-repository.js'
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
      workspaces: WorkspaceRepository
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
      const workspaces = new WorkspaceRepository(database.pool, schema)
      const agents = new AgentRepository(database.pool, schema)
      const api = createCapabilityApi({
        ownerId,
        tools,
        skills: new SkillRepository(database.pool, schema),
        links: new CapabilityLinks(database.pool, schema),
        readWorkspace: async (id) => {
          const workspace = await workspaces.find(id)
          return workspace === undefined
            ? undefined
            : { allowAll: workspace.allowAll, archivedAt: workspace.archivedAt }
        },
        readAgent: async (id) => {
          const agent = await agents.find(id)
          return agent === undefined
            ? undefined
            : { workspaceId: agent.workspaceId, archivedAt: agent.archivedAt }
        },
      })
      await tools.sync(ownerId, [{ name: 'bash' }, { name: 'read' }])

      await use({
        api,
        tools,
        workspaces,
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

    it('does not apply a workspace ceiling to agent tool grants', async () => {
      await withApi(async ({ api, workspaces, agents, ownerId, toolId }) => {
        const workspace = await workspaces.create(ownerId, { name: 'Platform' })
        const agent = await agents.create(workspace.id, { name: 'Reviewer' })
        const bash = await toolId('bash')
        const read = await toolId('read')

        await api.setWorkspaceGrants(workspace.id, { skills: [] })

        await expect(
          api.setAgentGrants(agent.id, { tools: [bash], skills: [] }),
        ).resolves.toMatchObject({ tools: [bash] })
        await expect(
          api.setAgentGrants(agent.id, { tools: [read], skills: [] }),
        ).resolves.toMatchObject({ tools: [read] })
      })
    })

    it('leaves a global profile’s grants alone: its workspace ceiling is applied per run, not at edit time', async () => {
      await withApi(async ({ api, workspaces, agents, ownerId }) => {
        const workspace = await workspaces.create(ownerId, { name: 'Platform' })
        const skill = await api.skills.create({ name: 'deploy', description: 'How to deploy', body: 'Run it.' })
        const own = await agents.create(workspace.id, { name: 'Own' })
        const global = await agents.createGlobal(ownerId, { name: 'Global' })
        await api.setWorkspaceGrants(workspace.id, { skills: [] })

        // A workspace-owned profile is still bounded when its grant is written.
        await expect(api.setAgentGrants(own.id, { tools: [], skills: [skill.id] })).rejects.toMatchObject({
          code: 'CAPABILITY_NOT_ALLOWED',
        })
        // A global one has no workspace to check against: the link is stored and intersected when a run happens.
        await expect(api.setAgentGrants(global.id, { tools: [], skills: [skill.id] })).resolves.toMatchObject({
          skills: [skill.id],
        })
      })
    })

    it('lets a workspace that allows everything grant without a list', async () => {
      await withApi(async ({ api, tools, workspaces, agents, ownerId }) => {
        const workspace = await workspaces.create(ownerId, { name: 'General', allowAll: true })
        const agent = await agents.create(workspace.id, { name: 'Anything' })
        const all = await tools.list(ownerId)

        await api.setWorkspaceGrants(workspace.id, { skills: [] })

        await expect(
          api.setAgentGrants(agent.id, {
            tools: all.map((tool) => tool.id),
            skills: [],
          }),
        ).resolves.toMatchObject({ tools: all.map((tool) => tool.id) })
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
