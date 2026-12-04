import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify'
import { afterAll, describe, expect, it } from 'vitest'

import type { Agent } from '../agent.js'
import { AgentRepository } from '../agents/agent-repository.js'
import { AuthService } from '../auth/service.js'
import { loadConfig } from '../config.js'
import { createMcpCatalog } from '../mcp/catalog.js'
import { McpServerAuthRepository } from '../mcp/auth-repository.js'
import { McpServerRepository } from '../mcp/server-repository.js'
import { buildServer } from '../server.js'
import { createPool } from '../storage/postgres/db.js'
import { createSchema, migrate } from '../storage/postgres/schema.js'
import { LOCAL_USER_ID } from '../threads/local-user.js'
import { WorkspaceRepository } from '../workspaces/workspace-repository.js'

/**
 * The MCP routes over the real catalog and a real database: what the settings window sends, what comes back, and that a
 * stored secret never leaves the backend. MCP servers are owner-level, so nothing here names a workspace in the URL.
 */
const url = process.env['DATABASE_URL']

const OWNER = 'admin'
const PASSWORD = 'a password long enough to sign in'

if (url === undefined) {
  describe.skip('MCP routes (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
/**
 * The owner is bootstrapped and signed in the way `install.sh` leaves an install: every route here needs a session, and
 * `inject` carries that session's cookie so the cases below read as the browser's requests.
 */
const signedIn = (server: FastifyInstance, cookie: string) => ({
  inject: async (options: InjectOptions): Promise<LightMyRequestResponse> =>
    await server.inject({ ...options, headers: { cookie, ...options.headers } }),
  close: async (): Promise<void> => {
    await server.close()
  },
})

/** What the installer does before a browser can sign in: a username and a password on the seeded owner row. */
const install = async (server: FastifyInstance, auth: AuthService): Promise<string> => {
  await auth.bootstrapOwner(OWNER, PASSWORD)
  const signedInResponse = await server.inject({
    method: 'POST',
    url: '/auth/login',
    payload: { username: OWNER, password: PASSWORD },
  })
  const cookie = String(signedInResponse.headers['set-cookie'] ?? '').split(';')[0]
  if (cookie === undefined || cookie === '') throw new Error(`the owner could not sign in: ${signedInResponse.statusCode}`)

  return cookie
}
  const run = Math.random().toString(36).slice(2, 8)
  let caseIndex = 0
  const pools: ReturnType<typeof createPool>[] = []
  const IMAGE = 'cake-harness/dev-env:dev'

  afterAll(async () => {
    await Promise.all(pools.map((pool) => pool.end()))
  })

  const serve = async () => {
    const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: url, SECRET_KEY: 'a-test-secret-key' })
    const pool = createPool(url, { max: 2 })
    pools.push(pool)
    const schema = createSchema(`mcpr${run}_${caseIndex++}_`)
    await migrate(pool, schema)
    const auth = new AuthService({ pool, schema, secrets: config.secrets })
    const workspaces = new WorkspaceRepository(pool, schema)
    const agents = new AgentRepository(pool, schema)
    const mcp = createMcpCatalog({
      ownerId: LOCAL_USER_ID,
      servers: new McpServerRepository(pool, schema),
      auths: new McpServerAuthRepository(pool, schema, config.secrets),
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
    // Single-user mode, as a fresh install is: every request is the owner. The catalogs are looked up at registration.
    const agent = {
      auth,
      mcp,
      mcpOauth: { start: async () => ({ flowId: '', authorizationUrl: '', redirectUri: '' }), finish: async () => ({ serverId: '', authId: '' }) },
      capabilities: { skills: {} },
    } as unknown as Agent
    const server = buildServer(config, { agent })
    const workspace = await workspaces.create(LOCAL_USER_ID, { name: 'Platform' }, IMAGE)
    const reviewer = await agents.create(workspace.id, { name: 'Reviewer' })

    return { server: signedIn(server, await install(server, auth)), workspace, reviewer }
  }

  describe('MCP routes', () => {
    it('creates a server, lists it, and serves its auth methods without the secret', async () => {
      const { server } = await serve()
      try {
        const created = await server.inject({
          method: 'POST',
          url: '/mcp/servers',
          payload: {
            name: 'github',
            description: 'Issues and pull requests',
            icon: '🐙',
            transport: 'http',
            url: 'https://api.githubcopilot.com/mcp',
          },
        })
        expect(created.statusCode).toBe(201)
        const serverId = (created.json() as { id: string }).id
        expect(created.json()).toMatchObject({ name: 'github', icon: '🐙', transport: 'http' })

        const auth = await server.inject({
          method: 'POST',
          url: `/mcp/servers/${serverId}/auths`,
          payload: { label: 'work PAT', kind: 'key', headerName: 'X-Api-Key', secret: 'ghp_never_returned' },
        })
        expect(auth.statusCode).toBe(201)
        expect(auth.body).not.toContain('ghp_never_returned')
        expect(auth.json()).toMatchObject({ label: 'work PAT', kind: 'key', hasSecret: true })

        const listed = await server.inject({ method: 'GET', url: '/mcp/servers' })
        expect((listed.json() as { servers: { name: string }[] }).servers.map((entry) => entry.name)).toEqual(['github'])
      } finally {
        await server.close()
      }
    })

    it('enables a server for a workspace, grants it to an agent with an auth, and reports who uses it', async () => {
      const { server, workspace, reviewer } = await serve()
      try {
        const created = await server.inject({
          method: 'POST',
          url: '/mcp/servers',
          payload: { name: 'files', transport: 'stdio', command: 'npx', args: ['-y', 'files-mcp'] },
        })
        const serverId = (created.json() as { id: string }).id
        const auth = await server.inject({
          method: 'POST',
          url: `/mcp/servers/${serverId}/auths`,
          payload: { label: 'personal', kind: 'bearer', secret: 'token' },
        })
        const authId = (auth.json() as { id: string }).id

        const enabled = await server.inject({
          method: 'PUT',
          url: `/workspaces/${workspace.id}/mcp`,
          payload: { servers: [{ serverId, defaultAuthId: authId }] },
        })
        expect(enabled.statusCode).toBe(200)
        expect(enabled.json()).toEqual({ servers: [{ serverId, defaultAuthId: authId }] })

        const granted = await server.inject({
          method: 'PUT',
          url: `/agents/${reviewer.id}/mcp`,
          payload: { servers: [{ serverId, authId }] },
        })
        expect(granted.statusCode).toBe(200)
        expect(granted.json()).toEqual({ servers: [{ serverId, authId }] })

        const usage = await server.inject({ method: 'GET', url: `/mcp/servers/${serverId}/usage` })
        expect(usage.json()).toMatchObject({
          workspaces: [{ id: workspace.id, name: 'Platform', defaultAuthId: authId }],
          agents: [{ id: reviewer.id, name: 'Reviewer', authId }],
        })

        // Still enabled and granted, so it is not deleted under them.
        const removed = await server.inject({ method: 'DELETE', url: `/mcp/servers/${serverId}` })
        expect(removed.statusCode).toBe(409)
        expect((removed.json() as { error: { code: string } }).error.code).toBe('CAPABILITY_IN_USE')
      } finally {
        await server.close()
      }
    })

    it('refuses a body the route cannot use, without writing anything', async () => {
      const { server } = await serve()
      try {
        const missingName = await server.inject({ method: 'POST', url: '/mcp/servers', payload: { transport: 'http' } })
        expect(missingName.statusCode).toBe(400)

        const created = await server.inject({
          method: 'POST',
          url: '/mcp/servers',
          payload: { name: 'github', transport: 'http', url: 'https://example.com/mcp' },
        })
        const serverId = (created.json() as { id: string }).id
        const headerless = await server.inject({
          method: 'POST',
          url: `/mcp/servers/${serverId}/auths`,
          payload: { label: 'pat', kind: 'key', secret: 's' },
        })
        expect(headerless.statusCode).toBe(400)
        expect((headerless.json() as { error: { code: string } }).error.code).toBe('MCP_AUTH_INVALID')
      } finally {
        await server.close()
      }
    })
  })
}
