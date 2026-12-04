import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify'
import { afterAll, describe, expect, it } from 'vitest'

import type { Agent } from '../agent.js'
import { AuthService } from '../auth/service.js'
import { loadConfig } from '../config.js'
import { createCredentialApi } from '../credentials/api.js'
import type { SearchKeyHooks } from '../credentials/api.js'
import { CredentialRepository } from '../credentials/credential-repository.js'
import { buildServer } from '../server.js'
import { createPool } from '../storage/postgres/db.js'
import { createSchema, migrate } from '../storage/postgres/schema.js'
import { LOCAL_USER_ID } from '../threads/local-user.js'

/**
 * The credentials routes over the real repository and a real database: what the settings page sends, what it gets back,
 * and that a stored value never comes back out over HTTP.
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
  describe.skip('credential routes (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const run = Math.random().toString(36).slice(2, 8)
  let caseIndex = 0
  const pools: ReturnType<typeof createPool>[] = []

  afterAll(async () => {
    await Promise.all(pools.map((pool) => pool.end()))
  })

  const serve = async (hooks: { readonly searchKeys?: SearchKeyHooks } = {}) => {
    const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: url, SECRET_KEY: 'a-test-secret-key' })
    const pool = createPool(url, { max: 2 })
    pools.push(pool)
    const schema = createSchema(`cred${run}_${caseIndex++}_`)
    await migrate(pool, schema)
    const auth = new AuthService({ pool, schema, secrets: config.secrets })
    // A provider account is not one of these kinds any more: it has its own page and its own suite.
    const credentials = createCredentialApi({
      ownerId: LOCAL_USER_ID,
      credentials: new CredentialRepository(pool, schema, config.secrets),
      ...hooks,
    })
    // Single-user mode, as a fresh install is: every request is the owner. The catalogs are looked up at registration.
    const agent = { auth, credentials, capabilities: { skills: {} } } as unknown as Agent

    const server = buildServer(config, { agent })

    return signedIn(server, await install(server, auth))
  }

  describe('credential routes', () => {
    it('stores a key, lists it without its value, and deletes it once', async () => {
      const server = await serve()
      try {
        const created = await server.inject({
          method: 'POST',
          url: '/credentials',
          payload: { kind: 'mcp', mcpId: 'github', name: 'work', value: 'sk-never-returned' },
        })
        expect(created.statusCode).toBe(201)
        expect(created.body).not.toContain('sk-never-returned')
        const { id } = created.json<{ id: string }>()

        const listed = await server.inject({ method: 'GET', url: '/credentials' })
        expect(listed.json()).toMatchObject({ credentials: [{ id, kind: 'mcp', mcpId: 'github' }] })
        expect(listed.body).not.toContain('sk-never-returned')

        expect((await server.inject({ method: 'DELETE', url: `/credentials/${id}` })).statusCode).toBe(204)
        const again = await server.inject({ method: 'DELETE', url: `/credentials/${id}` })
        expect(again.statusCode).toBe(404)
        expect(again.json()).toMatchObject({ error: { code: 'CREDENTIAL_NOT_FOUND' } })
      } finally {
        await server.close()
      }
    })

    it('stores a GitHub token without returning its value', async () => {
      const server = await serve()
      try {
        const created = await server.inject({
          method: 'POST',
          url: '/credentials',
          payload: { kind: 'github-token', name: 'GitHub', value: 'ghp-never-returned' },
        })

        expect(created.statusCode).toBe(201)
        expect(created.json()).toMatchObject({ kind: 'github-token', note: null, mcpId: null })
        expect(created.body).not.toContain('ghp-never-returned')
        expect((await server.inject({ method: 'GET', url: '/credentials' })).body).not.toContain('ghp-never-returned')
      } finally {
        await server.close()
      }
    })

    it('checks a Brave Search key before storing it, and stores nothing when the key is refused', async () => {
      const checked: string[] = []
      const server = await serve({
        searchKeys: {
          check: async (key) => {
            checked.push(key)

            return key === 'brave-good'
              ? { ok: true }
              : { ok: false, problem: 'invalid', message: 'Brave Search refused the key (401)' }
          },
        },
      })
      try {
        const refused = await server.inject({
          method: 'POST',
          url: '/credentials',
          payload: { kind: 'brave-search', name: 'search', value: 'brave-bad' },
        })
        expect(refused.statusCode).toBe(400)
        expect(refused.json()).toMatchObject({ error: { code: 'BRAVE_SEARCH_KEY_INVALID' } })
        const listed = await server.inject({ method: 'GET', url: '/credentials' })
        expect(listed.json()).toMatchObject({ credentials: [] })

        const accepted = await server.inject({
          method: 'POST',
          url: '/credentials',
          payload: { kind: 'brave-search', name: 'search', value: 'brave-good' },
        })
        expect(accepted.statusCode).toBe(201)
        expect(accepted.json()).toMatchObject({ kind: 'brave-search', mcpId: null })
        expect(accepted.body).not.toContain('brave-good')
        expect(checked).toEqual(['brave-bad', 'brave-good'])
      } finally {
        await server.close()
      }
    })

    it('calls an unreachable search API a bad gateway, not a bad key', async () => {
      const server = await serve({
        searchKeys: {
          check: async () => ({
            ok: false,
            problem: 'unavailable',
            message: 'Brave Search could not be reached: getaddrinfo ENOTFOUND',
          }),
        },
      })
      try {
        const answer = await server.inject({
          method: 'POST',
          url: '/credentials',
          payload: { kind: 'brave-search', name: 'search', value: 'brave-any' },
        })
        expect(answer.statusCode).toBe(502)
        expect(answer.json()).toMatchObject({ error: { code: 'BRAVE_SEARCH_UNAVAILABLE' } })
      } finally {
        await server.close()
      }
    })

    it('refuses a provider account on this route, and names the server an MCP key needs', async () => {
      const server = await serve()
      try {
        // A provider sign-in carries more than a secret, so it has its own page: this route does not accept the kind.
        const provider = await server.inject({
          method: 'POST',
          url: '/credentials',
          payload: { kind: 'provider', provider: 'anthropic', name: 'work', value: 'sk-1' },
        })
        expect(provider.statusCode).toBe(400)

        const noServer = await server.inject({
          method: 'POST',
          url: '/credentials',
          payload: { kind: 'mcp', name: 'github', value: 'ghp-1' },
        })
        expect(noServer.statusCode).toBe(400)
        expect(noServer.json()).toMatchObject({ error: { code: 'CREDENTIAL_MCP_REQUIRED' } })
      } finally {
        await server.close()
      }
    })
  })
}
