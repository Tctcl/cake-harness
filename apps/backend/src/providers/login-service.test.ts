import { createModels } from '@earendil-works/pi-ai/models'
import { describe, expect, it } from 'vitest'

import type { Credential } from '../credentials/credential-repository.js'
import type { CatalogModel } from './catalog.js'
import { createProviderLogins } from './login-service.js'
import type { ProviderLogins } from './login-service.js'

/** The repository half the service writes through; a test records what it was asked to cache. */
const withLogins = (
  fetcher: () => Promise<Response> = async () => new Response('[]', { status: 200 }),
): { logins: ProviderLogins; cached: Map<string, readonly CatalogModel[]>; models: ReturnType<typeof createModels> } => {
  const cached = new Map<string, readonly CatalogModel[]>()
  const models = createModels()

  return {
    cached,
    models,
    logins: createProviderLogins({
      models,
      providers: {
        replaceModels: async (provider, catalog) => {
          cached.set(provider, catalog)
        },
      },
      fetcher,
    }),
  }
}

const credential = (overrides: Partial<Credential> = {}): Credential => ({
  id: 'cred-1',
  kind: 'provider',
  name: 'work',
  expiresAt: null,
  provider: 'anthropic',
  config: {},
  billing: 'metered',
  note: null,
  mcpId: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
})

describe('ProviderLogins.verify', () => {
  it('fills in the billing kind and the validated settings a login stores', async () => {
    const { logins } = withLogins()

    await expect(
      logins.verify({ kind: 'provider', provider: 'cloudflare-workers-ai', name: 'w', value: 'k', config: { accountId: 'a' } }),
    ).resolves.toEqual({
      kind: 'provider',
      provider: 'cloudflare-workers-ai',
      name: 'w',
      value: 'k',
      config: { accountId: 'a' },
      billing: 'metered',
    })
    await expect(logins.verify({ kind: 'provider', provider: 'opencode-go', name: 'g', value: 'k' })).resolves.toMatchObject(
      { billing: 'subscription', config: {} },
    )
  })

  it('refuses a login for a provider pi-ai does not ship', async () => {
    const { logins } = withLogins()

    await expect(logins.verify({ kind: 'provider', provider: 'nope', name: 'x', value: 'k' })).rejects.toMatchObject({
      code: 'PROVIDER_UNKNOWN',
      statusCode: 400,
    })
    await expect(logins.verify({ kind: 'provider', name: 'x', value: 'k' })).rejects.toMatchObject({
      code: 'PROVIDER_REQUIRED',
    })
  })

  it('refuses a provider that cannot be logged into, with the reason', async () => {
    const { logins } = withLogins()

    await expect(logins.verify({ kind: 'provider', provider: 'openai-codex', name: 'x', value: 'k' })).rejects.toMatchObject(
      { code: 'PROVIDER_UNSUPPORTED', message: expect.stringContaining('OAuth only') as unknown as string },
    )
  })

  it('refuses settings the provider does not take, before any key is proven', async () => {
    const { logins, cached } = withLogins()

    await expect(
      logins.verify({ kind: 'provider', provider: 'anthropic', name: 'x', value: 'k', config: { region: 'us-east-1' } }),
    ).rejects.toMatchObject({ code: 'PROVIDER_CONFIG_INVALID' })
    expect(cached.size).toBe(0)
  })

  it('refuses a key the provider rejects and accepts one it cannot prove', async () => {
    const refused = withLogins(async () => new Response('', { status: 401 }))
    await expect(
      refused.logins.verify({ kind: 'provider', provider: 'anthropic', name: 'x', value: 'k' }),
    ).rejects.toMatchObject({ code: 'PROVIDER_KEY_INVALID' })
    await expect(refused.logins.verify({ kind: 'provider', provider: 'amazon-bedrock', name: 'x', value: 'k', config: { region: 'us-east-1' } }))
      .resolves.toMatchObject({ provider: 'amazon-bedrock' })
  })
})

describe('ProviderLogins.added', () => {
  it('registers the login as a provider and caches its provider s catalog', async () => {
    const { logins, cached, models } = withLogins()

    await logins.added(credential())

    expect(cached.get('anthropic')?.map((model) => model.id)).toContain('claude-sonnet-5')
    expect(models.getModel('anthropic~cred-1', 'claude-sonnet-5')).toBeDefined()
  })

  it('does nothing for a credential that is not a provider login', async () => {
    const { logins, cached, models } = withLogins()

    await logins.added(credential({ kind: 'mcp', provider: null, billing: null }))

    expect(cached.size).toBe(0)
    expect(models.getProviders()).toEqual([])
  })
})
