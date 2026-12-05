import type { FastifyInstance } from 'fastify'
import { afterAll, describe, expect, it } from 'vitest'

import type { Agent } from '../agent.js'
import { AgentRepository } from '../agents/agent-repository.js'
import { AuthService } from '../auth/service.js'
import { loadConfig } from '../config.js'
import { McpServerAuthRepository } from '../mcp/auth-repository.js'
import { createMcpCatalog } from '../mcp/catalog.js'
import { McpServerRepository } from '../mcp/server-repository.js'
import { createProjectOverridesApi } from '../projects/overrides-api.js'
import { ProjectOverridesRepository } from '../projects/overrides-repository.js'
import { ProjectRepository } from '../projects/project-repository.js'
import { buildServer } from '../server.js'
import { createPool } from '../storage/postgres/db.js'
import { createSchema, migrate } from '../storage/postgres/schema.js'
import { LOCAL_USER_ID } from '../threads/local-user.js'

/**
 * `GET /projects/:id/capabilities` is what a project page and the agent editor read: every shared row with an `excluded`
 * flag, plus the project's own. The editor's "unavailable" badge is drawn from that flag (#151), so the route is proved
 * here over real tables rather than only against a stub.
 *
 * The same suite holds the two writes the badge promises are reversible: a project's exclusion, and the single-item
 * choice of a server's auth for a project (no read-modify-write of a list).
 */
const url = process.env['DATABASE_URL']

const OWNER = 'admin'
const PASSWORD = 'a password long enough to sign in'

const signIn = async (server: FastifyInstance, auth: AuthService): Promise<string> => {
  await auth.bootstrapOwner(OWNER, PASSWORD)
  const response = await server.inject({
    method: 'POST',
    url: '/auth/login',
    payload: { username: OWNER, password: PASSWORD },
  })
  const cookie = String(response.headers['set-cookie'] ?? '').split(';')[0]
  if (cookie === undefined || cookie === '') throw new Error(`the owner could not sign in: ${response.statusCode}`)

  return cookie
}

interface McpRow {
  readonly id: string
  readonly name: string
  readonly excluded: boolean
  readonly owned: boolean
  readonly authId: string | null
}

if (url === undefined) {
  describe.skip('project capability rows (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const run = Math.random().toString(36).slice(2, 8)
  const pools: ReturnType<typeof createPool>[] = []

  afterAll(async () => {
    await Promise.all(pools.map((pool) => pool.end()))
  })

  describe('project capability rows', () => {
    it('flags the servers a project hid, keeps the grant, and takes one item back at a time', async () => {
      const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: url, SECRET_KEY: 'a-test-secret-key' })
      const pool = createPool(url, { max: 2 })
      pools.push(pool)
      const schema = createSchema(`projover${run}_`)
      await migrate(pool, schema)

      const projects = new ProjectRepository(pool, schema)
      const agents = new AgentRepository(pool, schema)
      const servers = new McpServerRepository(pool, schema)
      const auths = new McpServerAuthRepository(pool, schema, config.secrets)
      const overrides = new ProjectOverridesRepository(pool, schema)
      const mcp = createMcpCatalog({
        ownerId: LOCAL_USER_ID,
        servers,
        auths,
        tokenKeeper: { ensure: async () => {}, reauthorize: async () => false },
        readAgent: async (id) => {
          const agent = await agents.find(id)

          return agent === undefined
            ? undefined
            : { name: agent.name, projectId: agent.projectId, archivedAt: agent.archivedAt }
        },
      })

      const project = await projects.create(LOCAL_USER_ID, { name: 'Shop' })
      const other = await projects.create(LOCAL_USER_ID, { name: 'Other' })
      const kept = await servers.create(LOCAL_USER_ID, { name: 'files', transport: 'stdio', command: 'npx' })
      const hidden = await servers.create(LOCAL_USER_ID, { name: 'issues', transport: 'http', url: 'https://x.test/mcp' })
      const own = await servers.create(
        LOCAL_USER_ID,
        { name: 'own', transport: 'http', url: 'https://own.test/mcp' },
        project.id,
      )
      const foreign = await servers.create(
        LOCAL_USER_ID,
        { name: 'foreign', transport: 'http', url: 'https://foreign.test/mcp' },
        other.id,
      )
      const auth = await auths.create(LOCAL_USER_ID, hidden.id, { label: 'personal', kind: 'bearer', secret: 'token' })
      const reviewer = await agents.createForProject(project.id, { name: 'Reviewer' })
      await overrides.setExcluded('mcp', project.id, hidden.id, true)
      // The grant outlives the exclusion: nothing prunes it, which is why the editor has to say so.
      await servers.setAgentLinks(reviewer.id, [{ serverId: hidden.id }])

      const projectOverrides = createProjectOverridesApi({
        ownerId: LOCAL_USER_ID,
        readProject: async (id) => {
          const found = await projects.find(id)

          return found === undefined ? undefined : { id: found.id }
        },
        overrides,
        readAgent: async (id) => await agents.find(id),
        listAgents: async (projectId) => await agents.listForProject(LOCAL_USER_ID, projectId),
        createAgentInProject: async (projectId, input) => await agents.createForProject(projectId, input),
        listSkills: async () => [],
        createSkill: async () => {
          throw new Error('unused')
        },
        listServers: async (query) => await servers.list(LOCAL_USER_ID, { projectId: query.projectId }),
        createServer: async (input, projectId) => await servers.create(LOCAL_USER_ID, input, projectId),
      })
      const authService = new AuthService({ pool, schema, secrets: config.secrets })
      // Registration reads these members; the routes under test reach only these four plus the capability catalog.
      const agent = {
        auth: authService,
        mcp,
        projects,
        projectOverrides,
        capabilities: { skills: {}, tools: {} },
      } as unknown as Agent
      const server = buildServer(config, { agent })
      try {
        const cookie = await signIn(server, authService)
        const headers = { cookie }

        const read = await server.inject({ method: 'GET', url: `/projects/${project.id}/capabilities`, headers })
        expect(read.statusCode).toBe(200)
        const rows = read.json<{ mcp: McpRow[] }>().mcp
        const byName = new Map(rows.map((row) => [row.name, row]))

        expect(byName.get('issues')).toMatchObject({ excluded: true, owned: false, authId: null })
        expect(byName.get('files')).toMatchObject({ excluded: false, owned: false })
        expect(byName.get('own')).toMatchObject({ id: own.id, excluded: false, owned: true })
        // Another project's own row is not this project's to see.
        expect(byName.has('foreign')).toBe(false)
        expect(foreign.id).not.toBe('')

        const granted = await server.inject({ method: 'GET', url: `/agents/${reviewer.id}/mcp`, headers })
        expect(granted.json<{ servers: { serverId: string }[] }>().servers.map((link) => link.serverId)).toEqual([
          hidden.id,
        ])

        // The project's auth choice is one item's write, not a list the page read first.
        const chose = await server.inject({
          method: 'PUT',
          url: `/projects/${project.id}/mcp/${hidden.id}/auth`,
          headers,
          payload: { authId: auth.id },
        })
        expect(chose.statusCode).toBe(200)

        const offered = await server.inject({
          method: 'PUT',
          url: `/projects/${project.id}/exclusions/mcp/${hidden.id}`,
          headers,
          payload: { excluded: false },
        })
        expect(offered.statusCode).toBe(200)

        const reread = await server.inject({ method: 'GET', url: `/projects/${project.id}/capabilities`, headers })
        const afterwards = reread.json<{ mcp: McpRow[] }>().mcp.find((row) => row.id === hidden.id)
        expect(afterwards).toMatchObject({ excluded: false, authId: auth.id })
        expect(kept.id).not.toBe('')
      } finally {
        await server.close()
      }
    })
  })
}
