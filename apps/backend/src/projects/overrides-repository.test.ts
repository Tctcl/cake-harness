import { Client } from 'pg'
import { afterAll, describe, expect, it } from 'vitest'

import { AgentRepository } from '../agents/agent-repository.js'
import { SkillRepository } from '../capabilities/text-repository.js'
import { createSecretBox } from '../auth/secret-box.js'
import { McpServerAuthRepository } from '../mcp/auth-repository.js'
import { McpServerRepository } from '../mcp/server-repository.js'
import { createSchema, openCakeDatabase } from '../storage/postgres/index.js'
import { WorkspaceRepository } from '../workspaces/workspace-repository.js'
import { ensureLocalUser } from '../threads/local-user.js'
import { ProjectRepository } from './project-repository.js'
import { ProjectOverridesRepository } from './overrides-repository.js'

/** Live-server suite like its neighbours: `DATABASE_URL` names a disposable database, and every case gets a prefix. */
const url = process.env['DATABASE_URL']

if (url === undefined) {
  describe.skip('ProjectOverridesRepository (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const run = Math.random().toString(36).slice(2, 8)
  let caseIndex = 0
  const created: string[] = []

  const withWorld = async (
    use: (world: {
      overrides: ProjectOverridesRepository
      agents: AgentRepository
      skills: SkillRepository
      servers: McpServerRepository
      auths: McpServerAuthRepository
      projects: ProjectRepository
      workspaces: WorkspaceRepository
      workspaceId: string
      ownerId: string
      projectId: string
      otherProjectId: string
    }) => Promise<void>,
  ): Promise<void> => {
    const prefix = `o${run}_${caseIndex++}_`
    const database = await openCakeDatabase(url, { prefix })
    created.push(...Object.values(createSchema(prefix).tables))
    try {
      const { pool, schema } = database
      const secretsKey = `an-overrides-test-secret-key-${prefix.trim()}0123456789`
      const ownerId = await ensureLocalUser(pool, schema)
      const projects = new ProjectRepository(pool, schema)
      const workspaces = new WorkspaceRepository(pool, schema)
      const workspace = await workspaces.create(ownerId, { name: 'Platform' })
      const project = await projects.create(workspace.id, ownerId, { name: 'Alpha' })
      const other = await projects.create(workspace.id, ownerId, { name: 'Beta' })
      await use({
        overrides: new ProjectOverridesRepository(pool, schema),
        agents: new AgentRepository(pool, schema),
        skills: new SkillRepository(pool, schema),
        servers: new McpServerRepository(pool, schema),
        auths: new McpServerAuthRepository(pool, schema, createSecretBox(secretsKey)),
        projects,
        workspaces,
        workspaceId: workspace.id,
        ownerId,
        projectId: project.id,
        otherProjectId: other.id,
      })
    } finally {
      await database.close()
    }
  }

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

  describe('ProjectOverridesRepository', () => {
    it('records and clears one exclusion per catalog, and reads them back by project', async () => {
      await withWorld(async ({ overrides, skills, projectId, otherProjectId, ownerId }) => {
        const shared = await skills.create(ownerId, { name: 'shared' })
        const own = await skills.create(ownerId, { name: 'own' }, projectId)
        await overrides.setExcluded('skills', projectId, shared.id, true)
        // Twice is still one answer, and the other project did not exclude it at all.
        await overrides.setExcluded('skills', projectId, shared.id, true)

        expect((await overrides.exclusions(projectId)).skills.has(shared.id)).toBe(true)
        expect((await overrides.exclusions(otherProjectId)).skills.size).toBe(0)

        await overrides.setExcluded('skills', projectId, shared.id, false)
        expect((await overrides.exclusions(projectId)).skills.size).toBe(0)
        // A project's own row is never an exclusion: only shared rows are in that table's reach.
        await overrides.setExcluded('skills', projectId, own.id, true)
        expect((await overrides.exclusions(projectId)).skills.size).toBe(0)
      })
    })

    it("keeps mcp_servers' project ids apart, and only shared servers are excludable", async () => {
      await withWorld(async ({ overrides, servers, projectId, ownerId, otherProjectId }) => {
        const shared = await servers.create(ownerId, { name: 'shared', transport: 'http', url: 'https://a' })
        const own = await servers.create(ownerId, { name: 'own', transport: 'http', url: 'https://b' }, projectId)
        await overrides.setExcluded('mcp', projectId, own.id, true)

        expect((await overrides.exclusions(projectId)).mcp.size).toBe(0)
        await overrides.setExcluded('mcp', projectId, shared.id, true)
        expect((await overrides.exclusions(projectId)).mcp.has(shared.id)).toBe(true)
        expect((await overrides.exclusions(otherProjectId)).mcp.size).toBe(0)
      })
    })

    it('files an agent under one project and offers it only there', async () => {
      await withWorld(async ({ agents, projectId, otherProjectId, workspaceId }) => {
        const owned = await agents.createForProject(projectId, { name: 'Alpha agent' })
        expect(owned.projectId).toBe(projectId)
        expect(owned.workspaceId).toBe(workspaceId)

        // The workspace's own list is workspace-wide profiles: a project's own row is not the workspace's business.
        expect((await agents.list(workspaceId)).some((agent) => agent.id === owned.id)).toBe(false)
        void otherProjectId
      })
    })

    it('stores the auth a project picked for a shared server, and clears it back to the workspace default', async () => {
      await withWorld(async ({ overrides, servers, auths, ownerId, projectId, otherProjectId }) => {
        const server = await servers.create(ownerId, { name: 'shared', transport: 'http', url: 'https://a' })
        const serverId = server.id
        const auth = await auths.create(ownerId, serverId, { label: 'personal', kind: 'bearer', secret: 's' })
        const authId = auth.id
        await overrides.setMcpAuth(projectId, serverId, authId)

        expect((await overrides.mcpAuths(projectId)).get(serverId)).toBe(authId)
        expect((await overrides.mcpAuth(projectId, serverId))).toBe(authId)
        expect((await overrides.mcpAuths(otherProjectId)).size).toBe(0)

        // Replacing is one row, not a second: the project has one answer per server.
        const other = await auths.create(ownerId, serverId, { label: 'work', kind: 'bearer', secret: 's' })
        const second = other.id
        await overrides.setMcpAuth(projectId, serverId, second)
        expect((await overrides.mcpAuths(projectId)).get(serverId)).toBe(second)

        await overrides.setMcpAuth(projectId, serverId, null)
        expect((await overrides.mcpAuths(projectId)).size).toBe(0)
      })
    })
  })
}
