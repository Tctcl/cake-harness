import { Client } from 'pg'
import { afterAll, describe, expect, it } from 'vitest'

import { createSecretBox } from '../auth/secret-box.js'
import { silentLogger } from '../logger.js'
import { AgentRepository } from '../agents/agent-repository.js'
import { createSchema, openCakeDatabase } from '../storage/postgres/index.js'
import { ensureLocalUser } from '../threads/local-user.js'
import { ProjectRepository } from '../projects/project-repository.js'
import { McpServerAuthRepository } from './auth-repository.js'
import type { McpCatalog } from './catalog.js'
import { createMcpCatalog } from './catalog.js'
import { createMcpTokenKeeper } from './oauth-refresh.js'
import { McpOauthFlowRepository } from './oauth-flow-repository.js'
import { McpServerRepository } from './server-repository.js'

/** The image a project records until its container is first started. */

const url = process.env['DATABASE_URL']

if (url === undefined) {
  describe.skip('McpCatalog (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const run = Math.random().toString(36).slice(2, 8)
  let caseIndex = 0
  const created: string[] = []

  interface World {
    readonly mcp: McpCatalog
    readonly projects: ProjectRepository
    readonly agents: AgentRepository
    readonly servers: McpServerRepository
    readonly auths: McpServerAuthRepository
    readonly flows: McpOauthFlowRepository
    readonly ownerId: string
  }

  const withCatalog = async (use: (world: World) => Promise<void>): Promise<void> => {
    const prefix = `m${run}_${caseIndex++}_`
    const database = await openCakeDatabase(url, { prefix })
    created.push(...Object.values(createSchema(prefix).tables))
    try {
      const schema = database.schema
      const ownerId = await ensureLocalUser(database.pool, schema)
      const projects = new ProjectRepository(database.pool, schema)
      const agents = new AgentRepository(database.pool, schema)
      const secrets = createSecretBox('a-test-secret-key-for-the-mcp-catalog')
      const servers = new McpServerRepository(database.pool, schema)
      const auths = new McpServerAuthRepository(database.pool, schema, secrets)
      // Freshness is the keeper's own test; here it must simply never find anything to refresh.
      const tokenKeeper = createMcpTokenKeeper({
        ownerId,
        store: auths,
        fetch: globalThis.fetch,
        log: silentLogger,
      })
      const mcp = createMcpCatalog({
        ownerId,
        servers,
        auths,
        tokenKeeper,
        readAgent: async (id) => {
          const agent = await agents.find(id)

          return agent === undefined
            ? undefined
            : { name: agent.name, projectId: agent.projectId, archivedAt: agent.archivedAt }
        },
      })

      await use({
        mcp,
        projects,
        agents,
        servers,
        auths,
        flows: new McpOauthFlowRepository(database.pool, schema, secrets),
        ownerId,
      })
    } finally {
      await database.close()
    }
  }

  describe('McpCatalog', () => {
    it('keeps a server’s shape apart from its auth methods, and never serves a secret back', async () => {
      await withCatalog(async ({ mcp }) => {
        const server = await mcp.servers.create({
          name: 'github',
          description: 'Issues and pull requests',
          icon: '🐙',
          transport: 'http',
          url: 'https://api.githubcopilot.com/mcp',
        })
        expect(server.icon).toBe('🐙')

        const key = await mcp.auths.create(server.id, {
          label: 'work PAT',
          kind: 'key',
          headerName: 'X-Api-Key',
          secret: 'ghp_secret',
        })
        expect(key.hasSecret).toBe(true)
        expect(JSON.stringify(key)).not.toContain('ghp_secret')

        const [listed] = await mcp.auths.list(server.id)
        expect(listed).toMatchObject({ label: 'work PAT', kind: 'key', headerName: 'X-Api-Key' })
      })
    })

    it('refuses a kind the transport cannot carry, and a key with no header', async () => {
      await withCatalog(async ({ mcp }) => {
        const http = await mcp.servers.create({ name: 'github', transport: 'http', url: 'https://example.com/mcp' })
        const stdio = await mcp.servers.create({ name: 'files', transport: 'stdio', command: 'npx' })

        await expect(mcp.auths.create(http.id, { label: 'cookie', kind: 'env', envName: 'X' })).rejects.toThrow(
          /variable only applies/,
        )
        await expect(mcp.auths.create(stdio.id, { label: 'header', kind: 'key', headerName: 'X-Api-Key' })).rejects.toThrow(
          /header cannot be set/,
        )
        await expect(mcp.auths.create(http.id, { label: 'no name', kind: 'key', secret: 's' })).rejects.toThrow(
          /header name is required/,
        )
      })
    })

    it('clears the fields a kind no longer owns when the kind changes', async () => {
      await withCatalog(async ({ mcp }) => {
        const server = await mcp.servers.create({ name: 'github', transport: 'http', url: 'https://example.com/mcp' })
        const auth = await mcp.auths.create(server.id, { label: 'pat', kind: 'key', headerName: 'X-Api-Key', secret: 's' })

        const patched = await mcp.auths.update(server.id, auth.id, { kind: 'none' })

        expect(patched).toMatchObject({ kind: 'none', headerName: null, envName: null, hasSecret: false })
      })
    })

    it('renames the header when a key is repointed, and refuses a key with none', async () => {
      await withCatalog(async ({ mcp }) => {
        const server = await mcp.servers.create({ name: 'github', transport: 'http', url: 'https://example.com/mcp' })
        const auth = await mcp.auths.create(server.id, { label: 'pat', kind: 'key', headerName: 'X-Api-Key', secret: 's' })

        await expect(mcp.auths.update(server.id, auth.id, { headerName: 'X-GitHub-Key' })).resolves.toMatchObject({
          kind: 'key',
          headerName: 'X-GitHub-Key',
          hasSecret: true,
        })
        await expect(mcp.auths.update(server.id, auth.id, { headerName: null })).rejects.toThrow(/header name is required/)
      })
    })

    it('runs a server as the agent’s auth, then the project default, then the only one it has', async () => {
      await withCatalog(async ({ mcp, projects, agents, ownerId }) => {
        const project = await projects.create(ownerId, { name: 'Platform', slug: 'platform' })
        const agent = await agents.createForProject(project.id, { name: 'Reviewer' })
        const server = await mcp.servers.create({ name: 'github', transport: 'http', url: 'https://example.com/mcp' })
        const personal = await mcp.auths.create(server.id, { label: 'personal', kind: 'bearer', secret: 'p' })
        const work = await mcp.auths.create(server.id, { label: 'work', kind: 'bearer', secret: 'w' })
        const scope = { projectId: project.id }

        // No project default and two methods is ambiguous, and says so rather than guessing who pays.
        await mcp.setAgentServers(agent.id, [{ serverId: server.id }])
        await expect(mcp.resolve(server.id, null, scope)).rejects.toThrow(/2 auth methods/)

        await expect(mcp.resolve(server.id, null, { ...scope, mcpAuthId: personal.id })).resolves.toMatchObject({
          auth: { secret: 'p' },
        })
        await expect(mcp.resolve(server.id, work.id, scope)).resolves.toMatchObject({ auth: { secret: 'w' } })
      })
    })

    it('has nothing to run for a server the project excluded, or one that is archived', async () => {
      await withCatalog(async ({ mcp, projects, ownerId }) => {
        const project = await projects.create(ownerId, { name: 'Platform', slug: 'platform' })
        const server = await mcp.servers.create({ name: 'files', transport: 'stdio', command: 'npx' })

        await expect(mcp.resolve(server.id, null, { projectId: project.id, excluded: true })).resolves.toBeUndefined()

        await mcp.servers.archive(server.id)
        await expect(mcp.resolve(server.id, null, { projectId: project.id })).resolves.toBeUndefined()
      })
    })

    it('reaches a project-owned server only from the project that owns it', async () => {
      await withCatalog(async ({ mcp, projects, ownerId }) => {
        const project = await projects.create(ownerId, { name: 'Platform', slug: 'platform' })
        const other = await projects.create(ownerId, { name: 'Elsewhere', slug: 'elsewhere' })
        const server = await mcp.servers.create(
          { name: 'files', transport: 'stdio', command: 'npx' },
          project.id,
        )

        await expect(mcp.resolve(server.id, null, { projectId: project.id })).resolves.toMatchObject({
          server: { name: 'files' },
        })
        await expect(mcp.resolve(server.id, null, { projectId: other.id })).resolves.toBeUndefined()
      })
    })

    it('says who uses a server, and refuses to delete one that somebody does', async () => {
      await withCatalog(async ({ mcp, projects, agents, ownerId }) => {
        const project = await projects.create(ownerId, { name: 'Platform', slug: 'platform' })
        const agent = await agents.createForProject(project.id, { name: 'Reviewer' })
        const server = await mcp.servers.create({ name: 'files', transport: 'stdio', command: 'npx' })
        const auth = await mcp.auths.create(server.id, { label: 'personal', kind: 'bearer', secret: 'p' })

        await mcp.setAgentServers(agent.id, [{ serverId: server.id, authId: auth.id }])

        await expect(mcp.usage(server.id)).resolves.toMatchObject({
          agents: [{ id: agent.id, name: 'Reviewer', projectId: project.id, authId: auth.id }],
        })
        await expect(mcp.servers.remove(server.id)).rejects.toThrow(/still uses/)
      })
    })

    it('consumes a sign-in attempt once, and only for the owner that started it', async () => {
      await withCatalog(async ({ mcp, flows, ownerId }) => {
        const server = await mcp.servers.create({ name: 'github', transport: 'http', url: 'https://example.com/mcp' })
        const auth = await mcp.auths.create(server.id, { label: 'oauth', kind: 'oauth' })

        const id = await flows.start({
          ownerId,
          authId: auth.id,
          state: 'state-1',
          verifier: 'verifier-1',
          redirectUri: 'https://cake.example.com/settings/mcp',
        })

        await expect(flows.consume(ownerId, { state: 'state-1' })).resolves.toMatchObject({
          id,
          authId: auth.id,
          verifier: 'verifier-1',
        })
        await expect(flows.consume(ownerId, { state: 'state-1' })).rejects.toThrow(/expired or was already used/)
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
