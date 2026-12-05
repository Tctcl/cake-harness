import { Secret, TOTP } from 'otpauth'
import { afterAll, describe, expect, it } from 'vitest'

import type { Agent } from '../agent.js'
import { LOGIN_FAILURE_LIMIT } from '../auth/login-throttle.js'
import { AuthService } from '../auth/service.js'
import { DEFAULT_SETTINGS } from '../auth/settings-repository.js'
import { loadConfig } from '../config.js'
import { buildServer } from '../server.js'
import type { TestDatabase } from '../test/postgres/database.js'
import { openTestDatabase } from '../test/postgres/database.js'
import type { ProviderApi } from '../providers/api.js'

/**
 * Sign-in end to end: the real AuthService over a real database behind the real routes. The rest of the agent is absent,
 * because nothing here reaches it; a route that did would fail loudly on the missing method.
 */
const url = process.env['DATABASE_URL']
const PASSWORD = 'correct horse battery staple'

/** A code from the secret an enrolment just handed back, generated the way an authenticator app would. */
const codeFor = (base32: string): string =>
  new TOTP({ secret: Secret.fromBase32(base32), digits: 6, period: 30, algorithm: 'SHA1' }).generate()

if (url === undefined) {
  describe.skip('auth routes (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  // One database per case, dropped when the file is done with it.
  const databases: TestDatabase[] = []

  afterAll(async () => {
    await Promise.all(databases.map((database) => database.dispose()))
  })

  /** A fresh install per case: its own tables, migrated, and the seeded owner with no password yet. */
  const install = async (
    environment: Record<string, string> = {},
    now: () => number = Date.now,
    providers: Pick<ProviderApi, 'loginMethods' | 'models'> = { loginMethods: () => [], models: async () => [] },
  ) => {
    const opened = await openTestDatabase({ max: 2 })
    databases.push(opened)
    const { pool, schema } = opened.database
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: opened.url,
      SECRET_KEY: 'a-test-secret-key',
      ...environment,
    })
    const auth = new AuthService({ pool, schema, secrets: config.secrets }, now)
    // The catalog routes look up their two text catalogs while registering; nothing here calls them.
    const agent = { auth, capabilities: { skills: {} }, providers } as unknown as Agent
    const server = buildServer(config, { agent })

    return { auth, server, pool, schema, secrets: config.secrets }
  }

  const login = (server: ReturnType<typeof buildServer>, password: string, headers: Record<string, string> = {}) =>
    server.inject({ method: 'POST', url: '/auth/login', payload: { username: 'Admin', password }, headers })

  const sessionCookieOf = (setCookie: string | string[] | undefined): string => {
    const header = Array.isArray(setCookie) ? setCookie[0] : setCookie
    const pair = header?.split(';')[0]
    if (pair === undefined) throw new Error('no session cookie was set')

    return pair
  }

  /** What `install.sh` leaves behind: the owner named, a password set, and a session to ask with. */
  const installed = async (
    environment: Record<string, string> = {},
    now: () => number = Date.now,
    providers?: Pick<ProviderApi, 'loginMethods' | 'models'>,
  ) => {
    const result = await install(environment, now, providers)
    await result.auth.bootstrapOwner('admin', PASSWORD)
    const cookie = sessionCookieOf((await login(result.server, PASSWORD)).headers['set-cookie'])

    return { ...result, cookie }
  }

  describe('a fresh install', () => {
    it('has nobody who can sign in, so nothing but the public routes answers', async () => {
      const { server } = await install()
      try {
        expect((await server.inject({ method: 'GET', url: '/auth/session' })).statusCode).toBe(401)
        expect((await server.inject({ method: 'GET', url: '/settings' })).statusCode).toBe(401)
        expect((await login(server, PASSWORD)).statusCode).toBe(401)
      } finally {
        await server.close()
      }
    })

    it('stores the owner git identity used by environment manifests', async () => {
      const { server, cookie } = await installed()
      try {
        const saved = await server.inject({
          method: 'PUT',
          url: '/account/git',
          headers: { cookie },
          payload: { name: 'A Developer', email: 'dev@example.com' },
        })
        expect(saved.statusCode).toBe(200)
        expect(saved.json()).toEqual({ name: 'A Developer', email: 'dev@example.com' })
        await expect(server.inject({ method: 'GET', url: '/account/git', headers: { cookie } })).resolves.toMatchObject({
          statusCode: 200,
          body: JSON.stringify({ name: 'A Developer', email: 'dev@example.com' }),
        })
      } finally {
        await server.close()
      }
    })

    it('serves the built-in system prompt and saves or resets an override through settings routes', async () => {
      const { server, cookie } = await installed()
      try {
        const initial = await server.inject({ method: 'GET', url: '/settings', headers: { cookie } })
        expect(initial.statusCode).toBe(200)
        expect(initial.json()).toMatchObject({
          systemPrompt: DEFAULT_SETTINGS.systemPrompt,
          defaultSystemPrompt: DEFAULT_SETTINGS.systemPrompt,
        })

        const changed = await server.inject({
          method: 'PUT',
          url: '/settings',
          headers: { cookie },
          payload: { systemPrompt: 'Use the concise house style.' },
        })
        expect(changed.statusCode).toBe(200)
        expect(changed.json()).toMatchObject({
          systemPrompt: 'Use the concise house style.',
          defaultSystemPrompt: DEFAULT_SETTINGS.systemPrompt,
        })

        const reset = await server.inject({
          method: 'PUT',
          url: '/settings',
          headers: { cookie },
          payload: { systemPrompt: DEFAULT_SETTINGS.systemPrompt },
        })
        expect(reset.statusCode).toBe(200)
        expect(reset.json()).toMatchObject({
          systemPrompt: DEFAULT_SETTINGS.systemPrompt,
          defaultSystemPrompt: DEFAULT_SETTINGS.systemPrompt,
        })
      } finally {
        await server.close()
      }
    })

    it('validates and persists the ordered background model chain', async () => {
      const entry = { modelId: 'deepseek:model-1', thinkingLevel: 'low' } as const
      const model = {
        key: 'deepseek:model-1',
        name: 'Model',
        vendor: 'deepseek',
        active: true,
        contextWindow: 1000,
        maxOutput: 100,
        costClass: 'exact',
        offerings: [
          {
            accountId: 'account-1',
            label: 'Key',
            provider: 'opencode-go',
            billing: 'subscription',
            costClass: 'exact',
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          },
        ],
        route: { tiers: [], isDefault: true },
      } as const
      const { server, cookie } = await installed({}, Date.now, { loginMethods: () => [], models: async () => [model] })
      try {
        const saved = await server.inject({
          method: 'PUT',
          url: '/settings',
          headers: { cookie },
          payload: { backgroundModel: [entry] },
        })
        expect(saved.statusCode).toBe(200)
        expect(saved.json()).toMatchObject({ backgroundModel: [entry] })
        const loaded = await server.inject({ method: 'GET', url: '/settings', headers: { cookie } })
        expect(loaded.statusCode).toBe(200)
        expect(loaded.json()).toMatchObject({ backgroundModel: [entry] })

        // An account no longer selects who pays: only the model decides, and the router resolves it at the call. An
        // entry that still names one (a client from before that change) is saved without it.
        const namesAccount = await server.inject({
          method: 'PUT',
          url: '/settings',
          headers: { cookie },
          payload: { backgroundModel: [{ ...entry, credentialId: 'key-1' }] },
        })
        expect(namesAccount.statusCode).toBe(200)
        expect(namesAccount.json<{ backgroundModel: object[] }>().backgroundModel).toEqual([entry])

        const unknownModel = await server.inject({
          method: 'PUT',
          url: '/settings',
          headers: { cookie },
          payload: { backgroundModel: [{ ...entry, modelId: 'missing' }] },
        })
        expect(unknownModel.statusCode).toBe(400)
        expect(unknownModel.json()).toMatchObject({ error: { code: 'MODEL_UNKNOWN' } })
      } finally {
        await server.close()
      }
    })

    it('serves, saves and resets the separate global subagent system prompt', async () => {
      const { server, cookie } = await installed()
      try {
        const initial = await server.inject({ method: 'GET', url: '/settings', headers: { cookie } })
        expect(initial.statusCode).toBe(200)
        expect(initial.json()).toMatchObject({
          subagentSystemPrompt: DEFAULT_SETTINGS.subagentSystemPrompt,
          defaultSubagentSystemPrompt: DEFAULT_SETTINGS.subagentSystemPrompt,
        })

        const changed = await server.inject({
          method: 'PUT',
          url: '/settings',
          headers: { cookie },
          payload: { subagentSystemPrompt: 'Report only verified results.' },
        })
        expect(changed.statusCode).toBe(200)
        expect(changed.json()).toMatchObject({
          systemPrompt: DEFAULT_SETTINGS.systemPrompt,
          subagentSystemPrompt: 'Report only verified results.',
        })

        const reset = await server.inject({
          method: 'PUT',
          url: '/settings',
          headers: { cookie },
          payload: { subagentSystemPrompt: DEFAULT_SETTINGS.subagentSystemPrompt },
        })
        expect(reset.statusCode).toBe(200)
        expect(reset.json()).toMatchObject({
          subagentSystemPrompt: DEFAULT_SETTINGS.subagentSystemPrompt,
          defaultSubagentSystemPrompt: DEFAULT_SETTINGS.subagentSystemPrompt,
        })
      } finally {
        await server.close()
      }
    })

    it('stores requireTwoFactor through the settings route, and refuses it unsigned', async () => {
      const { server, auth, cookie } = await installed()
      try {
        expect((await server.inject({ method: 'GET', url: '/settings', headers: { cookie } })).json()).toMatchObject({
          requireTwoFactor: false,
        })

        const saved = await server.inject({
          method: 'PUT',
          url: '/settings',
          headers: { cookie },
          payload: { requireTwoFactor: true },
        })
        expect(saved.statusCode).toBe(200)
        expect(saved.json()).toMatchObject({ requireTwoFactor: true })

        // The stored row is what a later sign-in reads, not only the answer the switch got.
        expect((await auth.currentSettings()).requireTwoFactor).toBe(true)
        expect((await server.inject({ method: 'GET', url: '/settings', headers: { cookie } })).json()).toMatchObject({
          requireTwoFactor: true,
        })

        const off = await server.inject({
          method: 'PUT',
          url: '/settings',
          headers: { cookie },
          payload: { requireTwoFactor: false },
        })
        expect(off.json()).toMatchObject({ requireTwoFactor: false })
        expect((await auth.currentSettings()).requireTwoFactor).toBe(false)

        // Nothing about sign-in is a setting a signed-out caller may change.
        const anonymous = await server.inject({
          method: 'PUT',
          url: '/settings',
          payload: { requireTwoFactor: true },
        })
        expect(anonymous.statusCode).toBe(401)
        expect((await auth.currentSettings()).requireTwoFactor).toBe(false)
      } finally {
        await server.close()
      }
    })
  })

  describe('bootstrapOwner', () => {
    it('names the owner and sets the password that signing in needs, once', async () => {
      const { auth, server } = await install()

      await expect(auth.bootstrapOwner('Admin', PASSWORD)).resolves.toBe('created')
      // A second run must not reset a password the owner may have changed since.
      await expect(auth.bootstrapOwner('admin', 'another long password')).resolves.toBe('exists')

      const owner = await auth.users.findByUsername('admin')
      expect(owner).toMatchObject({ username: 'admin' })
      expect(owner?.passwordHash).not.toBeNull()
      expect((await login(server, PASSWORD)).statusCode).toBe(200)

      await server.close()
    })

    it('is visible to a running server at once, though another process made it', async () => {
      const { server, pool, schema, secrets } = await install()
      try {
        expect((await server.inject({ method: 'GET', url: '/auth/session' })).statusCode).toBe(401)

        // What install.sh does: a separate process with its own AuthService sets the password.
        await new AuthService({ pool, schema, secrets }).bootstrapOwner('admin', PASSWORD)

        expect((await login(server, PASSWORD)).statusCode).toBe(200)
      } finally {
        await server.close()
      }
    })

    it('notices a setting another process wrote once its brief cache has run out', async () => {
      let now = 0
      const { server, pool, schema, secrets } = await installed({}, () => now)
      try {
        // Another process turns the second-factor requirement on; this one still trusts what it read a moment ago.
        await new AuthService({ pool, schema, secrets }).updateSettings({ requireTwoFactor: true })
        expect((await login(server, PASSWORD)).json()).toMatchObject({ pending: null })

        now += 10_000
        expect((await login(server, PASSWORD)).json()).toMatchObject({ pending: 'totp-setup' })
      } finally {
        await server.close()
      }
    })

    it('refuses a bad username or a short password and leaves the owner without a password', async () => {
      const { auth } = await install()

      await expect(auth.bootstrapOwner('x', PASSWORD)).rejects.toMatchObject({ code: 'auth.invalid_username' })
      await expect(auth.bootstrapOwner('admin', 'short')).rejects.toMatchObject({ code: 'auth.invalid_password' })
      expect((await auth.users.findByUsername('admin'))?.passwordHash ?? null).toBeNull()
    })
  })

  describe('signing in', () => {
    it('answers 401 to everything but the public routes until a session arrives', async () => {
      const { server } = await installed()
      try {
        const projects = await server.inject({ method: 'GET', url: '/projects' })
        expect(projects.statusCode).toBe(401)
        expect(projects.json()).toMatchObject({ error: { code: 'auth.unauthenticated' } })

        expect((await server.inject({ method: 'GET', url: '/health' })).statusCode).toBe(200)
      } finally {
        await server.close()
      }
    })

    it('signs in with the right password, case-insensitively by username, and signs out again', async () => {
      const { server } = await installed()
      try {
        expect((await login(server, 'wrong password!!')).json()).toMatchObject({
          error: { code: 'auth.invalid_credentials' },
        })

        const signedIn = await login(server, PASSWORD)
        expect(signedIn.statusCode).toBe(200)
        expect(signedIn.json()).toMatchObject({ username: 'admin', pending: null })
        const setCookie = signedIn.headers['set-cookie']
        expect(String(setCookie)).toContain('HttpOnly')
        expect(String(setCookie)).not.toContain('Secure')

        const cookie = sessionCookieOf(setCookie)
        const session = await server.inject({ method: 'GET', url: '/auth/session', headers: { cookie } })
        expect(session.json()).toMatchObject({ username: 'admin' })

        const logout = await server.inject({ method: 'POST', url: '/auth/logout', headers: { cookie } })
        expect(logout.statusCode).toBe(204)
        expect((await server.inject({ method: 'GET', url: '/auth/session', headers: { cookie } })).statusCode).toBe(401)
      } finally {
        await server.close()
      }
    })

    it('marks the cookie Secure behind a TLS-terminating proxy when TRUST_PROXY is on', async () => {
      const { server } = await installed({ TRUST_PROXY: 'true' })
      try {
        const signedIn = await login(server, PASSWORD, { 'x-forwarded-proto': 'https' })
        expect(String(signedIn.headers['set-cookie'])).toContain('Secure')
      } finally {
        await server.close()
      }
    })

    it('stops answering after too many failures from one address, even with the right password', async () => {
      const { server } = await installed()
      try {
        for (let attempt = 0; attempt < LOGIN_FAILURE_LIMIT; attempt += 1) {
          expect((await login(server, 'wrong password!!')).statusCode).toBe(401)
        }

        const blocked = await login(server, PASSWORD)
        expect(blocked.statusCode).toBe(429)
        expect(blocked.headers['retry-after']).toBeDefined()
      } finally {
        await server.close()
      }
    })

    it('answers a too-short new password with 400, not a server error', async () => {
      const { server, cookie } = await installed()
      try {
        const changed = await server.inject({
          method: 'POST',
          url: '/auth/password/change',
          headers: { cookie },
          payload: { current: PASSWORD, next: 'short' },
        })

        expect(changed.statusCode).toBe(400)
        expect(changed.json()).toMatchObject({ error: { code: 'auth.invalid_password' } })
      } finally {
        await server.close()
      }
    })

    it('lets a session that owes enrolment enrol, and finishes signing in with the code', async () => {
      const { server, auth } = await installed()
      try {
        await auth.updateSettings({ requireTwoFactor: true })

        const cookie = sessionCookieOf((await login(server, PASSWORD)).headers['set-cookie'])
        const pending = await server.inject({ method: 'GET', url: '/auth/session', headers: { cookie } })
        expect(pending.json()).toMatchObject({ pending: 'totp-setup' })

        // The account screen is unreachable while pending, so this is the one way to finish.
        const setup = await server.inject({ method: 'POST', url: '/auth/2fa/setup', headers: { cookie } })
        expect(setup.statusCode).toBe(200)
        const { secret } = setup.json<{ secret: string }>()

        const enabled = await server.inject({
          method: 'POST',
          url: '/auth/2fa/enable',
          headers: { cookie },
          payload: { code: codeFor(secret) },
        })
        expect(enabled.statusCode).toBe(204)
        expect((await server.inject({ method: 'GET', url: '/auth/session', headers: { cookie } })).json()).toMatchObject({
          pending: null,
        })
      } finally {
        await server.close()
      }
    })

    it('refuses a new enrolment while a session owes the code it already has', async () => {
      const { server, auth } = await installed()
      try {
        await auth.updateSettings({ requireTwoFactor: true })

        const first = sessionCookieOf((await login(server, PASSWORD)).headers['set-cookie'])
        const setup = await server.inject({ method: 'POST', url: '/auth/2fa/setup', headers: { cookie: first } })
        const { secret } = setup.json<{ secret: string }>()
        await server.inject({
          method: 'POST',
          url: '/auth/2fa/enable',
          headers: { cookie: first },
          payload: { code: codeFor(secret) },
        })

        const owing = sessionCookieOf((await login(server, PASSWORD)).headers['set-cookie'])
        const refused = await server.inject({ method: 'POST', url: '/auth/2fa/setup', headers: { cookie: owing } })
        expect(refused.statusCode).toBe(409)
        expect(refused.json()).toMatchObject({ error: { code: 'auth.no_step' } })
      } finally {
        await server.close()
      }
    })

    it('says whether the account has a second factor, and hides that from a signed-out caller', async () => {
      const { server, cookie } = await installed()
      try {
        expect((await server.inject({ method: 'GET', url: '/account/second-factor' })).statusCode).toBe(401)

        const read = await server.inject({ method: 'GET', url: '/account/second-factor', headers: { cookie } })
        expect(read.statusCode).toBe(200)
        expect(read.json()).toEqual({ enabled: false })
      } finally {
        await server.close()
      }
    })
  })
}
