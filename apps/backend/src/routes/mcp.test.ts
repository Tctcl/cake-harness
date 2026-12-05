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
import { ProjectRepository } from '../projects/project-repository.js'

/**
 * The MCP routes over the real catalog and a real database: what the settings window sends, what comes back, and that a
 * stored secret never leaves the backend. MCP servers are owner-level, so nothing here names a project in the URL.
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
    const projects = new ProjectRepository(pool, schema)
    const agents = new AgentRepository(pool, schema)
    const mcp = createMcpCatalog({
      ownerId: LOCAL_USER_ID,
      servers: new McpServerRepository(pool, schema),
      auths: new McpServerAuthRepository(pool, schema, config.secrets),
      tokenKeeper: { ensure: async () => {}, reauthorize: async () => false },
      readAgent: async (id) => {
        const agent = await agents.find(id)

        return agent === undefined
          ? undefined
          : { name: agent.name, projectId: agent.projectId, archivedAt: agent.archivedAt }
      },
    })
    // Single-user mode, as a fresh install is: every request is the owner. The catalogs are looked up at registration.
    const project = await projects.create(LOCAL_USER_ID, { name: 'Platform', slug: 'platform' })
    const reviewer = await agents.createForProject(project.id, { name: 'Reviewer' })

    // The project page is not under test here: only the one write that names a server's auth for a project is.
    const projectsApi = {
      find: async (id: string) => (id === project.id ? project : undefined),
    }
    const projectOverrides = {
      setMcpAuth: async (projectId: string, serverId: string, authId: string | null) => {
        await pool.query(
          `INSERT INTO ${schema.tables.projectMcpAuths} (project_id, mcp_server_id, auth_id) VALUES ($1, $2, $3)`,
          [projectId, serverId, authId],
        )
      },
    }
    const agent = {
      auth,
      mcp,
      projects: projectsApi,
      projectOverrides,
      mcpOauth: { start: async () => ({ flowId: '', authorizationUrl: '', redirectUri: '' }), finish: async () => ({ serverId: '', authId: '' }) },
      capabilities: { skills: {} },
    } as unknown as Agent
    const server = buildServer(config, { agent })

    return { server: signedIn(server, await install(server, auth)), project, reviewer, pool, schema }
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

    it('enables a server for a project, grants it to an agent with an auth, and reports who uses it', async () => {
      const { server, project, reviewer } = await serve()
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

        // A project does not enable a server, it picks an auth for a shared one and can exclude it.
        const enabled = await server.inject({
          method: 'PUT',
          url: `/projects/${project.id}/mcp/${serverId}/auth`,
          payload: { authId },
        })
        expect(enabled.statusCode).toBe(200)

        const granted = await server.inject({
          method: 'PUT',
          url: `/agents/${reviewer.id}/mcp`,
          payload: { servers: [{ serverId, authId }] },
        })
        expect(granted.statusCode).toBe(200)
        expect(granted.json()).toEqual({ servers: [{ serverId, authId }] })

        const usage = await server.inject({ method: 'GET', url: `/mcp/servers/${serverId}/usage` })
        expect(usage.json()).toMatchObject({
          projects: [{ id: project.id, name: 'Platform', authId }],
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

    it('keeps a client registered by hand for an OAuth server that has no dynamic registration, sealed', async () => {
      const { server, pool, schema } = await serve()
      try {
        const created = await server.inject({
          method: 'POST',
          url: '/mcp/servers',
          payload: { name: 'internal', transport: 'http', url: 'https://sso.example.test/mcp' },
        })
        const serverId = (created.json() as { id: string }).id

        const auth = await server.inject({
          method: 'POST',
          url: `/mcp/servers/${serverId}/auths`,
          payload: { label: 'sso', kind: 'oauth', clientId: 'cake-client', clientSecret: 'client_s3cret' },
        })
        expect(auth.statusCode).toBe(201)
        // The id is what a sign-in needs and is served; the secret is write-only, reported as present and no more.
        expect(auth.body).not.toContain('client_s3cret')
        expect(auth.json()).toMatchObject({
          kind: 'oauth',
          oauth: { clientId: 'cake-client', hasClientSecret: true },
        })
        const authId = (auth.json() as { id: string }).id

        // Sealed at rest, like every other secret this install holds.
        const stored = await pool.query<{ oauth_client_secret: string | null }>(
          `SELECT oauth_client_secret FROM ${schema.tables.mcpServerAuths} WHERE id = $1`,
          [authId],
        )
        expect(stored.rows[0]?.oauth_client_secret).not.toContain('client_s3cret')

        // A patch that names only the client id leaves the stored secret alone: it cannot be read back to resend it.
        const patched = await server.inject({
          method: 'PATCH',
          url: `/mcp/servers/${serverId}/auths/${authId}`,
          payload: { clientId: 'replacement-client' },
        })
        expect(patched.statusCode).toBe(200)
        expect(patched.json()).toMatchObject({ oauth: { clientId: 'replacement-client', hasClientSecret: true } })

        // And a route that names only a password-style secret keeps that one sealed too.
        const withSecret = await server.inject({
          method: 'PATCH',
          url: `/mcp/servers/${serverId}/auths/${authId}`,
          payload: { clientSecret: 'rotated_s3cret' },
        })
        expect(withSecret.statusCode).toBe(200)
        expect(withSecret.body).not.toContain('rotated_s3cret')
        const rotated = await pool.query<{ oauth_client_secret: string | null }>(
          `SELECT oauth_client_secret FROM ${schema.tables.mcpServerAuths} WHERE id = $1`,
          [authId],
        )
        expect(rotated.rows[0]?.oauth_client_secret).not.toContain('rotated_s3cret')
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
