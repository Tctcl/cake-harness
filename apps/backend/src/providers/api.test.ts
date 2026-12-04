import { createModels } from '@earendil-works/pi-ai/models'
import { Client } from 'pg'
import { afterAll, describe, expect, it } from 'vitest'

import { CredentialRepository } from '../credentials/credential-repository.js'
import { createCredentialApi } from '../credentials/api.js'
import { createSecretBox } from '../auth/secret-box.js'
import { createSchema, openCakeDatabase } from '../storage/postgres/index.js'
import { ensureLocalUser } from '../threads/local-user.js'
import { WorkspaceRepository } from '../workspaces/workspace-repository.js'
import { createProviderApi } from './api.js'
import { createProviderLogins } from './login-service.js'
import { ProviderRepository } from './provider-repository.js'

/** Live-server suite like its neighbours: `DATABASE_URL` names a disposable database, and every case gets a prefix. */
const IMAGE = 'cake-harness/dev-env:dev'

/**
 * The provider is a collaborator, not the subject: a test answers for it and nothing reaches the network. Every
 * provider the suite adds has a probe, so a `200` means "this key works" for all of them.
 */
const reachable = async (): Promise<Response> => new Response('[]', { status: 200 })

const url = process.env['DATABASE_URL']

if (url === undefined) {
  describe.skip('ProviderApi (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const run = Math.random().toString(36).slice(2, 8)
  let caseIndex = 0
  const created: string[] = []

  const withApi = async (
    use: (world: {
      api: ReturnType<typeof createProviderApi>
      addKey: (provider: string, label: string) => Promise<{ readonly id: string }>
      addKeyWith: (input: {
        provider: string
        name: string
        value: string
        config?: Readonly<Record<string, string>>
      }) => Promise<{ readonly id: string }>
      providers: ProviderRepository
      workspaces: WorkspaceRepository
      ownerId: string
    }) => Promise<void>,
    fetcher: typeof reachable = reachable,
  ): Promise<void> => {
    const prefix = `p${run}_${caseIndex++}_`
    const database = await openCakeDatabase(url, { prefix })
    created.push(...Object.values(createSchema(prefix).tables))
    try {
      const ownerId = await ensureLocalUser(database.pool, database.schema)
      const schema = database.schema
      const workspaces = new WorkspaceRepository(database.pool, schema)
      const secrets = createSecretBox('provider-test-key')
      const providers = new ProviderRepository(database.pool, schema, secrets)
      const api = createProviderApi({ ownerId, providers })
      // Keys arrive through the credentials page, with the same provider hooks the app wires in agent.ts.
      const models = createModels()
      const credentials = createCredentialApi({
        ownerId,
        credentials: new CredentialRepository(database.pool, schema, secrets),
        providerLogins: createProviderLogins({ models, providers, fetcher }),
      })
      const addKeyWith = (input: {
        provider: string
        name: string
        value: string
        config?: Readonly<Record<string, string>>
      }) => credentials.create({ kind: 'provider', ...input })
      const addKey = (provider: string, label: string) =>
        addKeyWith({ provider, name: label, value: `sk-${provider}-${label}` })

      await use({ api, addKey, addKeyWith, providers, workspaces, ownerId })
    } finally {
      await database.close()
    }
  }

  describe('ProviderApi', () => {
    it('lists a stored login by its label and provider, never the key, and opens it only for its owner', async () => {
      await withApi(async ({ api, addKey, providers, ownerId }) => {
        const login = await addKey('anthropic', 'work')

        await expect(api.logins()).resolves.toEqual([
          {
            id: login.id,
            provider: 'anthropic',
            label: 'work',
            config: {},
            billing: 'metered',
            createdAt: expect.any(String),
          },
        ])
        expect(JSON.stringify(await api.logins())).not.toContain('sk-anthropic-work')
        await expect(providers.key(ownerId, login.id)).resolves.toBe('sk-anthropic-work')
        await expect(providers.key(login.id, login.id)).resolves.toBeUndefined()
      })
    })

    it('keeps a login s own settings and the billing kind its provider is sold as', async () => {
      await withApi(async ({ api, addKeyWith }) => {
        await addKeyWith({
          provider: 'cloudflare-workers-ai',
          name: 'workers',
          value: 'cf-key',
          config: { accountId: 'acct-1' },
        })
        await addKeyWith({ provider: 'opencode-go', name: 'go', value: 'go-key' })

        await expect(api.logins()).resolves.toEqual([
          expect.objectContaining({ provider: 'opencode-go', billing: 'subscription' }),
          expect.objectContaining({ provider: 'cloudflare-workers-ai', config: { accountId: 'acct-1' } }),
        ])
      })
    })

    it('stores nothing when the provider rejects the key, and says which way it failed', async () => {
      await withApi(
        async ({ api, addKey }) => {
          await expect(addKey('anthropic', 'x')).rejects.toMatchObject({
            code: 'PROVIDER_KEY_INVALID',
            statusCode: 400,
          })
          await expect(api.logins()).resolves.toEqual([])
        },
        async () => new Response('{}', { status: 401 }),
      )
    })

    it('treats an unreachable provider as a server failure, not a bad key', async () => {
      await withApi(
        async ({ addKey }) => {
          await expect(addKey('anthropic', 'x')).rejects.toMatchObject({
            code: 'PROVIDER_UNAVAILABLE',
            statusCode: 502,
          })
        },
        async () => Promise.reject(new Error('getaddrinfo ENOTFOUND')),
      )
    })

    it('describes every provider pi-ai ships, so the page can offer all of them', async () => {
      await withApi(async ({ api }) => {
        const catalog = api.catalog()

        expect(catalog.length).toBeGreaterThan(30)
        expect(catalog.map((provider) => provider.id)).toEqual(
          expect.arrayContaining(['anthropic', 'amazon-bedrock', 'google', 'opencode-go', 'openrouter']),
        )
        expect(catalog.find((provider) => provider.id === 'openai-codex')?.login.kind).toBe('unsupported')
      })
    })

    it('fills the catalog with every added provider s models, provider-qualified', async () => {
      await withApi(async ({ api, addKey }) => {
        await expect(api.models()).resolves.toEqual([])
        await addKey('anthropic', 'work')
        await addKey('opencode-go', 'go')

        const models = await api.models()
        const providers = new Set(models.map((model) => model.provider))
        expect(providers).toEqual(new Set(['anthropic', 'opencode-go']))
        expect(models).toContainEqual(
          expect.objectContaining({ id: 'opencode-go/deepseek-v4.1-flash', provider: 'opencode-go' }),
        )
        expect(models.filter((model) => model.provider === 'anthropic').length).toBeGreaterThan(0)
      })
    })

    it('refreshes the catalog of the providers the owner has a login on', async () => {
      await withApi(async ({ api, addKey, providers }) => {
        await addKey('anthropic', 'work')
        await providers.replaceModels('anthropic', [])
        await expect(api.models()).resolves.toEqual([])

        await api.refresh()

        await expect(api.models()).resolves.not.toEqual([])
      })
    })

    it('round-trips what a workspace may spend and starts it empty', async () => {
      await withApi(async ({ api, addKey, workspaces, ownerId }) => {
        const workspace = await workspaces.create(ownerId, { name: 'Platform' }, IMAGE)
        const login = await addKey('anthropic', 'work')

        await expect(api.workspaceProviders(workspace.id)).resolves.toEqual({
          loginIds: [],
          allowedModels: [],
          allowAllModels: false,
        })

        const saved = { loginIds: [login.id], allowedModels: ['anthropic/claude-sonnet-5'], allowAllModels: false }

        await expect(api.setWorkspaceProviders(workspace.id, saved)).resolves.toEqual(saved)
        await expect(api.workspaceProviders(workspace.id)).resolves.toEqual(saved)
      })
    })

    it('answers not found for a workspace that does not exist, and for somebody else s', async () => {
      await withApi(async ({ api }) => {
        const missing = '00000000-0000-4000-8000-000000000001'

        await expect(api.workspaceProviders(missing)).rejects.toMatchObject({
          code: 'WORKSPACE_NOT_FOUND',
          statusCode: 404,
        })
        await expect(
          api.setWorkspaceProviders(missing, { loginIds: [], allowedModels: [], allowAllModels: false }),
        ).rejects.toMatchObject({ code: 'WORKSPACE_NOT_FOUND', statusCode: 404 })
        await expect(api.usage(missing)).rejects.toMatchObject({ code: 'WORKSPACE_NOT_FOUND', statusCode: 404 })
      })
    })

    it('counts the logins a workspace links, one row per provider and billing kind', async () => {
      await withApi(async ({ api, addKey, workspaces, ownerId }) => {
        const workspace = await workspaces.create(ownerId, { name: 'Platform' }, IMAGE)

        await expect(api.usage(workspace.id)).resolves.toEqual([])

        const claude = await addKey('anthropic', 'claude')
        const go = await addKey('opencode-go', 'go')
        await api.setWorkspaceProviders(workspace.id, {
          loginIds: [claude.id, go.id],
          allowedModels: [],
          allowAllModels: false,
        })

        await expect(api.usage(workspace.id)).resolves.toEqual([
          { provider: 'anthropic', billing: 'metered', loginCount: 1, requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 },
          {
            provider: 'opencode-go',
            billing: 'subscription',
            loginCount: 1,
            requests: 0,
            inputTokens: 0,
            outputTokens: 0,
            costUsd: 0,
          },
        ])
      })
    })

    it('counts every key the owner stored for a workspace that reaches everything', async () => {
      await withApi(async ({ api, addKey, workspaces, ownerId }) => {
        const workspace = await workspaces.create(ownerId, { name: 'General' }, IMAGE)
        await workspaces.update(workspace.id, { allowAll: true })

        await addKey('anthropic', 'one')
        await addKey('anthropic', 'two')

        // Nothing is linked on the workspace; reaching everything is what makes the owner's keys count.
        await expect(api.usage(workspace.id)).resolves.toEqual([
          { provider: 'anthropic', billing: 'metered', loginCount: 2, requests: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 },
        ])
      })
    })
  })

  afterAll(async () => {
    if (created.length === 0) return
    const client = new Client({ connectionString: url })
    await client.connect()
    try {
      for (const table of created) {
        const drop = `DROP TABLE IF EXISTS ${table} CASCADE`
        await client.query(drop)
      }
    } finally {
      await client.end()
    }
  }, 60_000)
}
