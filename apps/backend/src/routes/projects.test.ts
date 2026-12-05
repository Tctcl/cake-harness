import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify'
import { afterAll, describe, expect, it } from 'vitest'

import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'

import type { Agent } from '../agent.js'
import { AuthService } from '../auth/service.js'
import { loadConfig } from '../config.js'
import { EnvironmentRepository } from '../environments/environment-repository.js'
import { createProjectApi } from '../projects/api.js'
import { ProjectItemRepository } from '../projects/item-repository.js'
import { ProjectRepository } from '../projects/project-repository.js'
import { buildServer } from '../server.js'
import { createPool } from '../storage/postgres/db.js'
import { createSchema, migrate } from '../storage/postgres/schema.js'
import { LOCAL_USER_ID } from '../threads/local-user.js'

/**
 * The project routes over an isolated set of tables and a container that answers `ls` and `git` without one. Without
 * `DATABASE_URL` the file reports nothing instead of failing.
 */
const url = process.env['DATABASE_URL']

const OWNER = 'admin'
const PASSWORD = 'a password long enough to sign in'

/**
 * The owner is bootstrapped and signed in the way `install.sh` leaves an install: the point of this suite is the routes,
 * and every one of them needs a session. `inject` carries that session's cookie, so the cases below read as the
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

  /** A container with an empty project: `ls` finds nothing, everything else succeeds. */
  const fakeEnvironment = (): ExecutionEnv =>
    ({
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

    const projects = new ProjectRepository(pool, schema)
    const environment = new EnvironmentRepository(pool, schema)
    const environmentId = (await environment.create(LOCAL_USER_ID, { name: 'Node', image: 'image' })).id
    const api = createProjectApi({
      ownerId: LOCAL_USER_ID,
      projects,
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
    // Registration reads the auth service and the project API; every other member is reached only by these routes.
    const agent = { auth, projects: api, capabilities: { tools: {}, skills: {}, servers: {} } } as unknown as Agent
    const server = buildServer(config, { agent })

    return { server: signedIn(server, await install(server, auth)), environmentId, projects }
  }

  describe('project routes', () => {
    it('creates a project by initialising its folder, then lists and reads it', async () => {
      const { server, environmentId } = await serve()
      try {
        const created = await server.inject({
          method: 'POST',
          url: '/projects',
          payload: { name: 'Chord Postgres', mode: 'init', defaultBranch: 'main', environmentId },
        })
        expect(created.statusCode).toBe(201)
        const project = created.json<{ id: string; slug: string; folder: string; environmentId: string }>()
        expect(project).toMatchObject({
          slug: 'chord-postgres',
          folder: 'chord-postgres',
          environmentId,
        })

        const listed = await server.inject({ method: 'GET', url: '/projects' })
        expect(listed.statusCode).toBe(200)
        expect(listed.json<{ projects: { id: string }[] }>().projects.map((row) => row.id)).toEqual([project.id])

        const read = await server.inject({ method: 'GET', url: `/projects/${project.id}` })
        expect(read.statusCode).toBe(200)
        expect(read.json<{ id: string }>().id).toBe(project.id)
      } finally {
        await server.close()
      }
    })

    it('answers 404 for a project that does not exist', async () => {
      const { server } = await serve()
      try {
        const read = await server.inject({
          method: 'GET',
          url: '/projects/00000000-0000-4000-8000-0000000000ff',
        })
        expect(read.statusCode).toBe(404)
        expect(read.json<{ error: { code: string } }>().error.code).toBe('PROJECT_NOT_FOUND')
      } finally {
        await server.close()
      }
    })

    it('renames a project, archives it out of the list, and restores it', async () => {
      const { server, environmentId } = await serve()
      try {
        const created = await server.inject({
          method: 'POST',
          url: '/projects',
          payload: { name: 'Platform', mode: 'init', environmentId },
        })
        const project = created.json<{ id: string }>()

        const renamed = await server.inject({
          method: 'PATCH',
          url: `/projects/${project.id}`,
          payload: { name: 'Platform Two' },
        })
        expect(renamed.statusCode).toBe(200)
        expect(renamed.json<{ name: string }>().name).toBe('Platform Two')

        const archived = await server.inject({ method: 'POST', url: `/projects/${project.id}/archive` })
        expect(archived.statusCode).toBe(200)
        const visible = await server.inject({ method: 'GET', url: '/projects' })
        expect(visible.json<{ projects: unknown[] }>().projects).toEqual([])
        const hidden = await server.inject({ method: 'GET', url: '/projects?archived=true' })
        expect(hidden.json<{ projects: { id: string }[] }>().projects.map((row) => row.id)).toEqual([project.id])

        const restored = await server.inject({ method: 'POST', url: `/projects/${project.id}/restore` })
        expect(restored.statusCode).toBe(200)
        const again = await server.inject({ method: 'GET', url: '/projects' })
        expect(again.json<{ projects: { id: string }[] }>().projects.map((row) => row.id)).toEqual([project.id])
      } finally {
        await server.close()
      }
    })

    it('tracks an item against a project, from filed to closed', async () => {
      const { server, environmentId } = await serve()
      try {
        const created = await server.inject({
          method: 'POST',
          url: '/projects',
          payload: { name: 'Platform', mode: 'init', environmentId },
        })
        const project = created.json<{ id: string }>()

        const area = await server.inject({
          method: 'POST',
          url: `/projects/${project.id}/areas`,
          payload: { name: 'backend', path: 'apps/backend' },
        })
        expect(area.statusCode).toBe(201)
        const areaId = area.json<{ id: string }>().id

        const item = await server.inject({
          method: 'POST',
          url: `/projects/${project.id}/items`,
          payload: { kind: 'backlog', title: 'Wire the sidebar', areaId },
        })
        expect(item.statusCode).toBe(201)
        const filed = item.json<{ id: string; status: string; areaId: string | null }>()
        expect(filed).toMatchObject({ status: 'open', areaId })

        const closed = await server.inject({
          method: 'PATCH',
          url: `/projects/${project.id}/items/${filed.id}`,
          payload: { status: 'done' },
        })
        expect(closed.statusCode).toBe(200)
        expect(closed.json<{ status: string }>().status).toBe('done')

        const listed = await server.inject({ method: 'GET', url: `/projects/${project.id}/items?status=done` })
        expect(listed.statusCode).toBe(200)
        expect(listed.json<{ items: { id: string }[] }>().items.map((row) => row.id)).toEqual([filed.id])
      } finally {
        await server.close()
      }
    })

    it('refuses a project whose environment the owner does not have', async () => {
      const { server } = await serve()
      try {
        const created = await server.inject({
          method: 'POST',
          url: '/projects',
          payload: { name: 'Orphan', mode: 'init', environmentId: '00000000-0000-4000-8000-0000000000ff' },
        })
        expect(created.statusCode).toBeGreaterThanOrEqual(400)
      } finally {
        await server.close()
      }
    })
  })
}
