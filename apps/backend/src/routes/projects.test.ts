import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify'
import { afterAll, describe, expect, it } from 'vitest'

import type { Agent } from '../agent.js'
import { AuthService } from '../auth/service.js'
import { loadConfig } from '../config.js'
import { createProjectApi } from '../projects/api.js'
import { ProjectItemRepository } from '../projects/item-repository.js'
import { EnvironmentRepository } from '../environments/environment-repository.js'
import { ProjectRepository } from '../projects/project-repository.js'
import { buildServer } from '../server.js'
import { createPool } from '../storage/postgres/db.js'
import { createSchema, migrate } from '../storage/postgres/schema.js'
import { LOCAL_USER_ID } from '../threads/local-user.js'
import { WorkspaceRepository } from '../workspaces/workspace-repository.js'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'

/**
 * The project routes over an isolated set of tables and a container that answers `ls` and `git` without one. Without
 * `DATABASE_URL` the file reports nothing instead of failing.
 */
const url = process.env['DATABASE_URL']

const OWNER = 'admin'
const PASSWORD = 'a password long enough to sign in'

/**
 * The owner is bootstrapped and signed in the way `install.sh` leaves an install: the point of this suite is the routes,
 * and every one of them now needs a session. `inject` carries that session's cookie, so the cases below read as the
 * browser's requests; `close` shuts the server down.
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

if (url === undefined) {
  describe.skip('project routes (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const run = Math.random().toString(36).slice(2, 8)
  let caseIndex = 0
  const pools: ReturnType<typeof createPool>[] = []

  afterAll(async () => {
    await Promise.all(pools.map((pool) => pool.end()))
  })

  /** A container with an empty workspace: `ls` finds nothing, everything else succeeds. */
  const fakeEnvironment = (): ExecutionEnv => ({
    exec: async (argv: readonly string[]) => ({
      ok: true as const,
      value: { exitCode: argv[0] === 'ls' ? 2 : 0 },
    }),
  }) as unknown as ExecutionEnv

  const serve = async (withContainer = true) => {
    const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: url, SECRET_KEY: 'a-test-secret-key' })
    const pool = createPool(url, { max: 2 })
    pools.push(pool)
    const schema = createSchema(`projects${run}_${caseIndex++}_`)
    await migrate(pool, schema)

    const workspaces = new WorkspaceRepository(pool, schema)
    const workspace = await workspaces.create(LOCAL_USER_ID, { name: 'Platform', description: '', allowAll: false })
    const environment = new EnvironmentRepository(pool, schema)
    const environmentId = (await environment.create(LOCAL_USER_ID, { name: 'Node', image: 'image' })).id
    const projects = createProjectApi({
      ownerId: LOCAL_USER_ID,
      projects: new ProjectRepository(pool, schema),
      items: new ProjectItemRepository(pool, schema),
      threads: { find: async () => undefined, findByConversation: async () => undefined },
      threadsOfProject: async () => [],
      agentName: async () => undefined,
      activityOf: async () => ({ blocks: [], tools: [], turns: 0, compacting: 0, failure: null }),
      todosOf: async () => [],
      delegationsOf: async () => [],
      environments: environment,
      openForEnvironment: async () => (withContainer ? fakeEnvironment() : undefined),
      openForConversation: async () => fakeEnvironment(),
      githubToken: async () => undefined,
      context: BACKGROUND_CONTEXT,
    })
    const auth = new AuthService({ pool, schema, secrets: config.secrets })
    // Registration reads the auth service; every other member is reached only by the routes this suite exercises.
    // The build registers every route module; the capability ones only need a catalog to read at registration.
    const agent = { auth, projects, capabilities: { tools: {}, skills: {}, servers: {} } } as unknown as Agent
    const server = buildServer(config, { agent })

    return { server: signedIn(server, await install(server, auth)), workspaceId: workspace.id, environmentId }
  }

  describe('project routes', () => {
    it('creates a project by initialising its folder, then lists and reads it', async () => {
      const { server, workspaceId, environmentId } = await serve()
      try {
        const created = await server.inject({
          method: 'POST',
          url: `/workspaces/${workspaceId}/projects`,
          payload: { name: 'Chord Postgres', mode: 'init', defaultBranch: 'main', environmentId },
        })
        expect(created.statusCode).toBe(201)
        expect(created.json()).toMatchObject({
          name: 'Chord Postgres',
          slug: 'chord-postgres',
          folder: 'chord-postgres',
          defaultBranch: 'main',
          archivedAt: null,
        })
        const id = created.json<{ id: string }>().id

        const listed = await server.inject({ method: 'GET', url: `/workspaces/${workspaceId}/projects` })
        expect(listed.json<{ projects: { id: string }[] }>().projects.map((project) => project.id)).toEqual([id])

        const read = await server.inject({ method: 'GET', url: `/projects/${id}` })
        expect(read.statusCode).toBe(200)
        expect(read.json()).toMatchObject({ id, folder: 'chord-postgres' })
      } finally {
        await server.close()
      }
    })

    it('refuses a project that names no environment, and one whose environment has no container', async () => {
      const { server, workspaceId, environmentId } = await serve(false)
      try {
        const unnamed = await server.inject({
          method: 'POST',
          url: `/workspaces/${workspaceId}/projects`,
          payload: { name: 'No Place', mode: 'init' },
        })
        expect(unnamed.statusCode).toBe(400)

        const response = await server.inject({
          method: 'POST',
          url: `/workspaces/${workspaceId}/projects`,
          payload: { name: 'No Container', mode: 'init', environmentId },
        })
        expect(response.statusCode).toBe(409)
        expect(response.json()).toMatchObject({ error: { code: 'PROJECT_NEEDS_ENVIRONMENT' } })
      } finally {
        await server.close()
      }
    })

    it('adds an area, then items filtered by kind and area, and closes one', async () => {
      const { server, workspaceId, environmentId } = await serve()
      try {
        const project = await server.inject({
          method: 'POST',
          url: `/workspaces/${workspaceId}/projects`,
          payload: { name: 'mono', mode: 'empty', areaHint: 'apps/backend', environmentId },
        })
        const projectId = project.json<{ id: string }>().id

        const areas = await server.inject({ method: 'GET', url: `/projects/${projectId}/areas` })
        expect(areas.json<{ areas: { slug: string; path: string }[] }>().areas).toEqual([
          expect.objectContaining({ slug: 'backend', path: 'apps/backend' }),
        ])

        const added = await server.inject({
          method: 'POST',
          url: `/projects/${projectId}/items`,
          payload: { kind: 'backlog', title: 'Fix the KV cache path' },
        })
        expect(added.statusCode).toBe(201)
        const itemId = added.json<{ id: string }>().id

        const filtered = await server.inject({ method: 'GET', url: `/projects/${projectId}/items?kind=goal` })
        expect(filtered.json<{ items: unknown[] }>().items).toEqual([])

        const closed = await server.inject({
          method: 'PATCH',
          url: `/projects/${projectId}/items/${itemId}`,
          payload: { status: 'done' },
        })
        expect(closed.json()).toMatchObject({ status: 'done' })
        expect(closed.json<{ closedAt: string | null }>().closedAt).not.toBeNull()

        const removed = await server.inject({ method: 'DELETE', url: `/projects/${projectId}/items/${itemId}` })
        expect(removed.statusCode).toBe(204)
      } finally {
        await server.close()
      }
    })

    it('refuses a status the kind does not have, and an item of another project', async () => {
      const { server, workspaceId, environmentId } = await serve()
      try {
        const project = await server.inject({
          method: 'POST',
          url: `/workspaces/${workspaceId}/projects`,
          payload: { name: 'api', mode: 'empty', environmentId },
        })
        const projectId = project.json<{ id: string }>().id

        const refused = await server.inject({
          method: 'POST',
          url: `/projects/${projectId}/items`,
          payload: { kind: 'release', title: '0.2.0', status: 'failing' },
        })
        expect(refused.statusCode).toBe(400)
        expect(refused.json()).toMatchObject({ error: { code: 'PROJECT_ITEM_STATUS_INVALID' } })

        const missing = await server.inject({
          method: 'PATCH',
          url: `/projects/${projectId}/items/00000000-0000-4000-8000-0000000000ff`,
          payload: { title: 'nope' },
        })
        expect(missing.statusCode).toBe(404)
      } finally {
        await server.close()
      }
    })

    it('answers the overview of a project with no conversation yet', async () => {
      const { server, workspaceId, environmentId } = await serve()
      try {
        const project = await server.inject({
          method: 'POST',
          url: `/workspaces/${workspaceId}/projects`,
          payload: { name: 'empty-repo', mode: 'empty', environmentId },
        })
        const projectId = project.json<{ id: string }>().id
        await server.inject({
          method: 'POST',
          url: `/projects/${projectId}/items`,
          payload: { kind: 'goal', title: 'Ship 0.2' },
        })

        const overview = await server.inject({ method: 'GET', url: `/projects/${projectId}/overview` })
        expect(overview.statusCode).toBe(200)
        expect(overview.json()).toMatchObject({
          project: { name: 'empty-repo', folder: 'empty-repo', areaCount: 0 },
          conversations: [],
          items: { goals: [expect.objectContaining({ title: 'Ship 0.2' })] },
        })
      } finally {
        await server.close()
      }
    })

    it('refuses a project that does not exist, on every route that names one', async () => {
      const { server } = await serve()
      const id = '00000000-0000-4000-8000-0000000000aa'
      try {
        for (const url of [`/projects/${id}`, `/projects/${id}/overview`, `/projects/${id}/areas`, `/projects/${id}/items`]) {
          const response = await server.inject({ method: 'GET', url })
          // An empty list for a project that does not exist would read as "this project tracks nothing".
          expect(response.statusCode).toBe(404)
        }
      } finally {
        await server.close()
      }
    })
  })
}
