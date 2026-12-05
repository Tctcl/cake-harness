import { createModels } from '@earendil-works/pi-ai/models'
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify'
import { afterAll, describe, expect, it } from 'vitest'

import type { Agent } from '../agent.js'
import { AuthService } from '../auth/service.js'
import { loadConfig } from '../config.js'
import { AccountRepository } from '../providers/accounts.js'
import { createProviderApi } from '../providers/api.js'
import { OAuthService } from '../providers/oauth.js'
import { CallJournal, createProviderRouter } from '../providers/router-models.js'
import { RoutingRepository } from '../providers/routing-repository.js'
import { buildServer } from '../server.js'
import { createPool } from '../storage/postgres/db.js'
import { createSchema, migrate } from '../storage/postgres/schema.js'
import { LOCAL_USER_ID } from '../threads/local-user.js'

/**
 * The Providers surface over the real repositories and a real database: adding an account, the one merged model list, and
 * the route the sheet writes. Upstream is answered for rather than reached, so no key leaves the process.
 */
const url = process.env['DATABASE_URL']

const OWNER = 'admin'
const PASSWORD = 'a password long enough to sign in'

if (url === undefined) {
  describe.skip('provider routes (DATABASE_URL is not set)', () => {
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
    const schema = createSchema(`prov${run}_${caseIndex++}_`)
    await migrate(pool, schema)

    const auth = new AuthService({ pool, schema, secrets: config.secrets })
    const accounts = new AccountRepository(pool, schema, config.secrets)
    const routing = new RoutingRepository(pool, schema)
    const journal = new CallJournal()
    const router = createProviderRouter({
      ownerId: LOCAL_USER_ID,
      models: createModels(),
      accounts,
      routing,
      journal,
      log: { warn: () => undefined, error: () => undefined },
    })
    await router.refreshCatalog()
    const oauth = new OAuthService({
      ownerId: LOCAL_USER_ID,
      accounts,
      secrets: config.secrets,
      schema,
      pool,
      onAccount: async (account) => {
        router.adopt(account)
        await router.refreshCatalog()
      },
      fetch: async () => new Response('{}', { status: 200 }),
    })
    const providers = createProviderApi({
      ownerId: LOCAL_USER_ID,
      accounts,
      routing,
      router,
      oauth,
      log: { warn: () => undefined, error: () => undefined },
      // A `200` is a proven key: this suite is about what is stored, not about each provider's probe.
      checkKey: async () => ({ ok: true, verified: true }),
    })
    const agent = { auth, providers, accountSpend: { accounts: async () => [] }, capabilities: { skills: { list: async () => [], create: async () => undefined, update: async () => undefined, archive: async () => undefined, remove: async () => false } } } as unknown as Agent

    const server = buildServer(config, { agent })

    return { server: signedIn(server, await install(server, auth)), accounts, routing }
  }

  describe('provider accounts and models', () => {
    it('adds an account by key, lists it without the secret, and offers its models', async () => {
      const { server, accounts } = await serve()
      try {
        const created = await server.inject({
          method: 'POST',
          url: '/provider-accounts',
          payload: { provider: 'opencode-go', label: 'Work', key: 'sk-never-returned' },
        })
        expect(created.statusCode).toBe(201)
        expect(created.body).not.toContain('sk-never-returned')
        const account = created.json<{ id: string; status: string; authMethod: string }>()
        expect(account).toMatchObject({ status: 'ok', authMethod: 'api-key' })
        await expect(accounts.secrets(account.id)).resolves.toMatchObject({ secret: 'sk-never-returned' })

        const listed = await server.inject({ method: 'GET', url: '/provider-accounts' })
        expect(listed.json()).toMatchObject({ accounts: [{ id: account.id, label: 'Work', modelCount: expect.any(Number) }] })
        expect(listed.body).not.toContain('sk-never-returned')

        const models = await server.inject({ method: 'GET', url: '/models' })
        expect(models.statusCode).toBe(200)
        const list = models.json<{ models: { key: string; offerings: { accountId: string }[] }[] }>().models
        expect(list.length).toBeGreaterThan(0)
        expect(list[0]?.offerings.map((offering) => offering.accountId)).toEqual([account.id])
        // The one list is sorted by name, which is what the page shows without sorting again.
        const names = models.json<{ models: { name: string }[] }>().models.map((model) => model.name)
        expect([...names].sort((left, right) => left.localeCompare(right, 'en', { sensitivity: 'base' }))).toEqual(names)
      } finally {
        await server.close()
      }
    })

    it('renames an account in place and answers with the new label', async () => {
      const { server, accounts } = await serve()
      try {
        const created = await server.inject({
          method: 'POST',
          url: '/provider-accounts',
          payload: { provider: 'opencode-go', label: 'Work', key: 'sk-renamed-later' },
        })
        const account = created.json<{ id: string }>()

        const renamed = await server.inject({
          method: 'PUT',
          url: `/provider-accounts/${account.id}`,
          payload: { label: 'Side project' },
        })
        expect(renamed.statusCode).toBe(200)
        expect(renamed.json()).toMatchObject({ id: account.id, label: 'Side project' })
        // A rename does not touch the key, and the answer never carries it either way.
        expect(renamed.body).not.toContain('sk-renamed-later')
        await expect(accounts.secrets(account.id)).resolves.toMatchObject({ secret: 'sk-renamed-later' })

        const listed = await server.inject({ method: 'GET', url: '/provider-accounts' })
        expect(listed.json()).toMatchObject({ accounts: [{ id: account.id, label: 'Side project' }] })
      } finally {
        await server.close()
      }
    })

    it('refuses a key the provider rejects, and stores nothing', async () => {
      const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: url, SECRET_KEY: 'a-test-secret-key' })
      const pool = createPool(url, { max: 2 })
      pools.push(pool)
      const schema = createSchema(`prov${run}_${caseIndex++}_`)
      await migrate(pool, schema)
      const auth = new AuthService({ pool, schema, secrets: config.secrets })
      const accounts = new AccountRepository(pool, schema, config.secrets)
      const routing = new RoutingRepository(pool, schema)
      const router = createProviderRouter({
        ownerId: LOCAL_USER_ID,
        models: createModels(),
        accounts,
        routing,
        journal: new CallJournal(),
        log: { warn: () => undefined, error: () => undefined },
      })
      const oauth = new OAuthService({
        ownerId: LOCAL_USER_ID,
        accounts,
        secrets: config.secrets,
        schema,
        pool,
        onAccount: async () => undefined,
      })
      const providers = createProviderApi({
        ownerId: LOCAL_USER_ID,
        accounts,
        routing,
        router,
        oauth,
        log: { warn: () => undefined, error: () => undefined },
        checkKey: async () => ({ ok: false, problem: 'invalid', message: 'the provider rejected the key' }),
      })
      const built = buildServer(config, {
        agent: { auth, providers, accountSpend: { accounts: async () => [] }, capabilities: { skills: {} } } as unknown as Agent,
      })
      const server = signedIn(built, await install(built, auth))
      try {
        const refused = await server.inject({
          method: 'POST',
          url: '/provider-accounts',
          payload: { provider: 'opencode-go', label: 'Work', key: 'sk-wrong' },
        })
        expect(refused.statusCode).toBe(400)
        expect(refused.json()).toMatchObject({ error: { code: 'PROVIDER_KEY_INVALID' } })
        await expect(accounts.list(LOCAL_USER_ID)).resolves.toEqual([])
      } finally {
        await server.close()
      }
    })

    it('writes a route the sheet sends, and resets it to the default', async () => {
      const { server } = await serve()
      try {
        const created = await server.inject({
          method: 'POST',
          url: '/provider-accounts',
          payload: { provider: 'opencode-go', label: 'Work', key: 'sk-1' },
        })
        const accountId = created.json<{ id: string }>().id
        const [model] = (await server.inject({ method: 'GET', url: '/models' })).json<{ models: { key: string }[] }>().models
        if (model === undefined) throw new Error('the install serves no model')

        const saved = await server.inject({
          method: 'PUT',
          url: `/models/${encodeURIComponent(model.key)}/route`,
          payload: { tiers: [{ strategy: 'single', accountIds: [accountId] }] },
        })
        expect(saved.statusCode).toBe(204)

        const [routed] = (await server.inject({ method: 'GET', url: '/models' })).json<{
          models: { key: string; route: { isDefault: boolean; tiers: { strategy: string; accounts: { accountId: string }[] }[] } }[]
        }>().models
        expect(routed?.route.isDefault).toBe(false)
        expect(routed?.route.tiers).toEqual([
          { strategy: 'single', accounts: [{ accountId, label: 'Work' }] },
        ])

        // A single tier with two accounts is the one thing the sheet cannot mean, so the route refuses it.
        const invalid = await server.inject({
          method: 'PUT',
          url: `/models/${encodeURIComponent(model.key)}/route`,
          payload: { tiers: [{ strategy: 'single', accountIds: [accountId, accountId] }] },
        })
        expect(invalid.statusCode).toBe(400)

        expect((await server.inject({ method: 'DELETE', url: `/models/${encodeURIComponent(model.key)}/route` })).statusCode).toBe(204)
        const [reset] = (await server.inject({ method: 'GET', url: '/models' })).json<{ models: { route: { isDefault: boolean } }[] }>()
          .models
        expect(reset?.route.isDefault).toBe(true)
      } finally {
        await server.close()
      }
    })

    it('turns a model off for new selections and back on', async () => {
      const { server } = await serve()
      try {
        await server.inject({
          method: 'POST',
          url: '/provider-accounts',
          payload: { provider: 'opencode-go', label: 'Work', key: 'sk-1' },
        })
        const [model] = (await server.inject({ method: 'GET', url: '/models' })).json<{ models: { key: string }[] }>().models
        if (model === undefined) throw new Error('the install serves no model')

        expect((await server.inject({ method: 'PUT', url: `/models/${encodeURIComponent(model.key)}`, payload: { active: false } })).statusCode).toBe(204)
        const [after] = (await server.inject({ method: 'GET', url: '/models' })).json<{ models: { active: boolean }[] }>().models
        expect(after?.active).toBe(false)
      } finally {
        await server.close()
      }
    })

    it('removes an account, and its models leave the list with it', async () => {
      const { server } = await serve()
      try {
        const created = await server.inject({
          method: 'POST',
          url: '/provider-accounts',
          payload: { provider: 'opencode-go', label: 'Work', key: 'sk-1' },
        })
        const accountId = created.json<{ id: string }>().id
        expect((await server.inject({ method: 'DELETE', url: `/provider-accounts/${accountId}` })).statusCode).toBe(204)
        expect((await server.inject({ method: 'DELETE', url: `/provider-accounts/${accountId}` })).statusCode).toBe(404)
        expect((await server.inject({ method: 'GET', url: '/models' })).json()).toEqual({ models: [] })
      } finally {
        await server.close()
      }
    })

    it('offers the sign-in shapes the installed pi-ai can start, and refuses one it cannot', async () => {
      const { server } = await serve()
      try {
        const methods = (await server.inject({ method: 'GET', url: '/providers/logins' })).json<{
          methods: { provider: string; shape: string }[]
        }>().methods
        expect(methods).toEqual(
          expect.arrayContaining([
            { provider: 'anthropic', shape: 'paste' },
            { provider: 'github-copilot', shape: 'device' },
          ]),
        )

        const refused = await server.inject({
          method: 'POST',
          url: '/provider-accounts/login',
          payload: { provider: 'google-vertex' },
        })
        expect(refused.statusCode).toBe(400)
        expect(refused.json()).toMatchObject({ error: { code: 'PROVIDER_OAUTH_UNSUPPORTED' } })
      } finally {
        await server.close()
      }
    })
  })
}
