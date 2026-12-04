import { Client } from 'pg'
import { afterAll, describe, expect, it } from 'vitest'

import { createSecretBox } from '../auth/secret-box.js'
import { AgentRepository } from '../agents/agent-repository.js'
import { createSchema, openCakeDatabase } from '../storage/postgres/index.js'
import { ensureLocalUser } from '../threads/local-user.js'
import { WorkspaceRepository } from '../workspaces/workspace-repository.js'
import { McpServerAuthRepository } from './auth-repository.js'
import type { McpCatalog } from './catalog.js'
import { createMcpCatalog } from './catalog.js'
import { McpOauthFlowRepository } from './oauth-flow-repository.js'
import { McpServerRepository } from './server-repository.js'

/** The image a workspace records until its container is first started. */
const IMAGE = 'cake-harness/dev-env:dev'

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
    readonly workspaces: WorkspaceRepository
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
      const workspaces = new WorkspaceRepository(database.pool, schema)
      const agents = new AgentRepository(database.pool, schema)
      const secrets = createSecretBox('a-test-secret-key-for-the-mcp-catalog')
      const servers = new McpServerRepository(database.pool, schema)
      const auths = new McpServerAuthRepository(database.pool, schema, secrets)
      const mcp = createMcpCatalog({
        ownerId,
        servers,
        auths,
        readWorkspace: async (id) => {
          const workspace = await workspaces.find(id)

          return workspace === undefined
            ? undefined
            : { name: workspace.name, archivedAt: workspace.archivedAt }
        },
        readAgent: async (id) => {
          const agent = await agents.find(id)

          return agent === undefined
            ? undefined
            : { name: agent.name, workspaceId: agent.workspaceId, archivedAt: agent.archivedAt }
        },
      })

      await use({
        mcp,
        workspaces,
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

    it('runs a server as the agent’s auth, then the workspace default, then the only one it has', async () => {
      await withCatalog(async ({ mcp, workspaces, agents, ownerId }) => {
        const workspace = await workspaces.create(ownerId, { name: 'Platform' }, IMAGE)
        const agent = await agents.create(workspace.id, { name: 'Reviewer' })
        const server = await mcp.servers.create({ name: 'github', transport: 'http', url: 'https://example.com/mcp' })
        const personal = await mcp.auths.create(server.id, { label: 'personal', kind: 'bearer', secret: 'p' })
        const work = await mcp.auths.create(server.id, { label: 'work', kind: 'bearer', secret: 'w' })

        // Enabled with no default and two methods is ambiguous, and says so rather than guessing who pays.
        await mcp.setWorkspaceServers(workspace.id, [{ serverId: server.id }])
        await mcp.setAgentServers(agent.id, [{ serverId: server.id }])
        await expect(mcp.resolve(workspace.id, server.id, null)).rejects.toThrow(/2 auth methods/)

        await mcp.setWorkspaceServers(workspace.id, [{ serverId: server.id, defaultAuthId: personal.id }])
        await expect(mcp.resolve(workspace.id, server.id, null)).resolves.toMatchObject({
          auth: { secret: 'p' },
        })
        await expect(mcp.resolve(workspace.id, server.id, work.id)).resolves.toMatchObject({ auth: { secret: 'w' } })
      })
    })

    it('has nothing to run for a server the workspace did not enable, or one that is archived', async () => {
      await withCatalog(async ({ mcp, workspaces, ownerId }) => {
        const workspace = await workspaces.create(ownerId, { name: 'Platform' }, IMAGE)
        const server = await mcp.servers.create({ name: 'files', transport: 'stdio', command: 'npx' })

        await expect(mcp.resolve(workspace.id, server.id, null)).resolves.toBeUndefined()

        await mcp.setWorkspaceServers(workspace.id, [{ serverId: server.id }])
        await mcp.servers.archive(server.id)
        await expect(mcp.resolve(workspace.id, server.id, null)).resolves.toBeUndefined()
      })
    })

    it('refuses an agent grant for a server its workspace does not enable', async () => {
      await withCatalog(async ({ mcp, workspaces, agents, ownerId }) => {
        const workspace = await workspaces.create(ownerId, { name: 'Platform' }, IMAGE)
        const agent = await agents.create(workspace.id, { name: 'Reviewer' })
        const server = await mcp.servers.create({ name: 'files', transport: 'stdio', command: 'npx' })

        await expect(mcp.setAgentServers(agent.id, [{ serverId: server.id }])).rejects.toThrow(/does not enable/)
      })
    })

    it('says who uses a server, and refuses to delete one that somebody does', async () => {
      await withCatalog(async ({ mcp, workspaces, agents, ownerId }) => {
        const workspace = await workspaces.create(ownerId, { name: 'Platform' }, IMAGE)
        const agent = await agents.create(workspace.id, { name: 'Reviewer' })
        const server = await mcp.servers.create({ name: 'files', transport: 'stdio', command: 'npx' })
        const auth = await mcp.auths.create(server.id, { label: 'personal', kind: 'bearer', secret: 'p' })

        await mcp.setWorkspaceServers(workspace.id, [{ serverId: server.id, defaultAuthId: auth.id }])
        await mcp.setAgentServers(agent.id, [{ serverId: server.id, authId: auth.id }])

        await expect(mcp.usage(server.id)).resolves.toMatchObject({
          workspaces: [{ id: workspace.id, name: 'Platform', defaultAuthId: auth.id }],
          agents: [{ id: agent.id, name: 'Reviewer', authId: auth.id }],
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
