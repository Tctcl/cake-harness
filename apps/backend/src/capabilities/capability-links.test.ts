import { Client } from 'pg'
import { afterAll, describe, expect, it } from 'vitest'

import { createSchema, openCakeDatabase } from '../storage/postgres/index.js'
import { ensureLocalUser } from '../threads/local-user.js'
import { AgentRepository } from '../agents/agent-repository.js'
import { WorkspaceRepository } from '../workspaces/workspace-repository.js'
import { CapabilityLinks } from './capability-links.js'
import { SkillRepository } from './text-repository.js'
import { ToolRepository } from './tool-repository.js'

/** Live-server suite like its neighbours: `DATABASE_URL` names a disposable database, and every case gets a prefix. */
/** The image a workspace records until its container is first started. */
const IMAGE = 'cake-harness/dev-env:dev'

const url = process.env['DATABASE_URL']

if (url === undefined) {
  describe.skip('CapabilityLinks (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const run = Math.random().toString(36).slice(2, 8)
  let caseIndex = 0
  const created: string[] = []

  const withWorld = async (
    use: (world: {
      links: CapabilityLinks
      tools: ToolRepository
      workspaces: WorkspaceRepository
      agents: AgentRepository
      skills: SkillRepository
      ownerId: string
    }) => Promise<void>,
  ): Promise<void> => {
    const prefix = `l${run}_${caseIndex++}_`
    const database = await openCakeDatabase(url, { prefix })
    created.push(...Object.values(createSchema(prefix).tables))
    try {
      const ownerId = await ensureLocalUser(database.pool, database.schema)
      const schema = database.schema
      await use({
        links: new CapabilityLinks(database.pool, schema),
        tools: new ToolRepository(database.pool, schema),
        workspaces: new WorkspaceRepository(database.pool, schema),
        agents: new AgentRepository(database.pool, schema),
        skills: new SkillRepository(database.pool, schema),
        ownerId,
      })
    } finally {
      await database.close()
    }
  }

  describe('CapabilityLinks', () => {
    it('syncs tools from what the registry offers and archives what it stops offering', async () => {
      await withWorld(async ({ tools, ownerId }) => {
        await tools.sync(ownerId, [
          { name: 'bash', description: 'Run a command', parameters: { type: 'object' } },
          { name: 'read' },
        ])

        const synced = await tools.list(ownerId)
        expect(synced.map((tool) => tool.name)).toEqual(['bash', 'read'])
        expect(synced[0]?.inputSchema).toEqual({ type: 'object' })

        await tools.sync(ownerId, [{ name: 'bash' }, { name: 'read' }])
        expect((await tools.list(ownerId)).map((tool) => tool.name)).toEqual(['bash', 'read'])

        await tools.sync(ownerId, [{ name: 'bash' }])
        expect((await tools.list(ownerId)).map((tool) => tool.name)).toEqual(['bash'])
        expect((await tools.list(ownerId, { archived: true })).map((tool) => tool.name)).toEqual(['read'])
      })
    })

    it('grants a skill to one agent without touching its sibling', async () => {
      await withWorld(async ({ links, workspaces, agents, skills, ownerId }) => {
        const workspace = await workspaces.create(ownerId, { name: 'Platform' }, IMAGE)
        const first = await agents.create(workspace.id, { name: 'first' })
        const second = await agents.create(workspace.id, { name: 'second' })
        const skill = await skills.create(ownerId, { name: 'house-style', body: 'Write plainly.' })

        await links.replaceWorkspace(workspace.id, { skills: [skill.id] })
        await links.replaceAgent(first.id, { tools: [], skills: [] })
        await links.replaceAgent(second.id, { tools: [], skills: [skill.id] })

        expect(await links.readWorkspace(workspace.id)).toEqual({ skills: [skill.id] })
        expect(await links.readAgent(first.id)).toEqual({ tools: [], skills: [] })
        expect(await links.readAgent(second.id)).toEqual({ tools: [], skills: [skill.id] })
      })
    })

    it('refuses a grant of a row that does not exist', async () => {
      await withWorld(async ({ links, workspaces, ownerId }) => {
        const workspace = await workspaces.create(ownerId, { name: 'Platform' }, IMAGE)

        await expect(
          links.replaceWorkspace(workspace.id, {
            skills: ['00000000-0000-4000-8000-0000000000ff'],
          }),
        ).rejects.toThrow(/foreign key/i)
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
  })
}
