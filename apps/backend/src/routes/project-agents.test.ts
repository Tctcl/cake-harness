import type { FastifyInstance } from 'fastify'
import { afterAll, describe, expect, it } from 'vitest'

import type { Agent } from '../agent.js'
import { AgentRepository } from '../agents/agent-repository.js'
import { AuthService } from '../auth/service.js'
import { loadConfig } from '../config.js'
import { createProjectOverridesApi } from '../projects/overrides-api.js'
import { ProjectOverridesRepository } from '../projects/overrides-repository.js'
import { ProjectRepository } from '../projects/project-repository.js'
import { buildServer } from '../server.js'
import type { TestDatabase } from '../test/postgres/database.js'
import { openTestDatabase } from '../test/postgres/database.js'
import { LOCAL_USER_ID } from '../threads/local-user.js'

/**
 * `GET /projects/:id/agents` is what the new-conversation dialog offers for a project. It shipped without a route once,
 * while the dialog's own test mocked the call, so this suite runs it over real tables and the real project view.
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

if (url === undefined) {
  describe.skip('project agent list (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  // One database per case, dropped when the file is done with it.
  const databases: TestDatabase[] = []

  afterAll(async () => {
    await Promise.all(databases.map((database) => database.dispose()))
  })

  describe('project agent list', () => {
    it('offers the project its own agents and the shared ones it did not exclude', async () => {
      const opened = await openTestDatabase({ max: 2 })
      databases.push(opened)
      const { pool, schema } = opened.database
      const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: opened.url, SECRET_KEY: 'a-test-secret-key' })

      const projects = new ProjectRepository(pool, schema)
      const agents = new AgentRepository(pool, schema)
      const overrides = new ProjectOverridesRepository(pool, schema)
      const project = await projects.create(LOCAL_USER_ID, { name: 'Shop' })
      const other = await projects.create(LOCAL_USER_ID, { name: 'Other' })
      const kept = await agents.createGlobal(LOCAL_USER_ID, { name: 'Shared kept' })
      const hidden = await agents.createGlobal(LOCAL_USER_ID, { name: 'Shared hidden' })
      const own = await agents.createForProject(project.id, { name: 'Own' })
      const foreign = await agents.createForProject(other.id, { name: 'Foreign' })
      await overrides.setExcluded('agents', project.id, hidden.id, true)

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
        listServers: async () => [],
        createServer: async () => {
          throw new Error('unused')
        },
      })
      const auth = new AuthService({ pool, schema, secrets: config.secrets })
      // Registration reads these members; the route under test reaches only `projects` and `projectOverrides`.
      const agent = {
        auth,
        projects,
        projectOverrides,
        capabilities: { tools: {}, skills: {}, servers: {} },
      } as unknown as Agent
      const server = buildServer(config, { agent })
      try {
        const cookie = await signIn(server, auth)

        const listed = await server.inject({ method: 'GET', url: `/projects/${project.id}/agents`, headers: { cookie } })
        expect(listed.statusCode).toBe(200)
        const names = listed.json<{ agents: { id: string; name: string }[] }>().agents.map((entry) => entry.id)
        expect(names).toContain(kept.id)
        expect(names).toContain(own.id)
        expect(names).not.toContain(hidden.id)
        expect(names).not.toContain(foreign.id)

        const missing = await server.inject({
          method: 'GET',
          url: '/projects/00000000-0000-0000-0000-000000000000/agents',
          headers: { cookie },
        })
        expect(missing.statusCode).toBe(404)
      } finally {
        await server.close()
      }
    })
  })
}
