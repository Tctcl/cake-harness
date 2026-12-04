import { createModels } from '@earendil-works/pi-ai/models'
import { describe, expect, it } from 'vitest'

import type { ProviderLogin } from './provider-repository.js'
import { registerKeyProvider, storedCredentials } from './stored-credentials.js'
import type { StoredKeys } from './stored-credentials.js'

const OWNER = 'owner-1'

const login = (id: string, provider: string, config: Record<string, string> = {}): ProviderLogin => ({
  id,
  provider,
  label: id,
  config,
  billing: 'metered',
  createdAt: '2026-11-25T00:00:00Z',
})

/** Logins newest first, the order the repository answers in, each with its key in the clear. */
const keysOf = (entries: readonly (readonly [string, string, string?])[]): StoredKeys => ({
  logins: async (ownerId) =>
    ownerId === OWNER ? entries.map(([id, , provider]) => login(id, provider ?? 'opencode-go')) : [],
  key: async (ownerId, id) => (ownerId === OWNER ? entries.find(([entry]) => entry === id)?.[1] : undefined),
})

/** No environment at all, so a resolved key can only have come from the store. */
const emptyEnvironment = { env: async () => undefined, fileExists: async () => false }

describe('storedCredentials', () => {
  it('answers each key under its own provider id, and the newest under the bare provider', async () => {
    const store = storedCredentials(keysOf([['new', 'key-new'], ['old', 'key-old']]), OWNER)

    await expect(store.read('opencode-go~old')).resolves.toEqual({ type: 'api_key', key: 'key-old' })
    await expect(store.read('opencode-go~new')).resolves.toEqual({ type: 'api_key', key: 'key-new' })
    await expect(store.read('opencode-go')).resolves.toEqual({ type: 'api_key', key: 'key-new' })
    await expect(store.list()).resolves.toEqual([
      { providerId: 'opencode-go~new', type: 'api_key' },
      { providerId: 'opencode-go~old', type: 'api_key' },
    ])
  })

  it('keeps two providers apart, so a bare provider id answers that provider s newest key', async () => {
    const store = storedCredentials(
      keysOf([
        ['claude', 'key-claude', 'anthropic'],
        ['new', 'key-new'],
        ['old', 'key-old'],
      ]),
      OWNER,
    )

    await expect(store.read('anthropic')).resolves.toEqual({ type: 'api_key', key: 'key-claude' })
    await expect(store.read('anthropic~claude')).resolves.toEqual({ type: 'api_key', key: 'key-claude' })
    await expect(store.read('opencode-go')).resolves.toEqual({ type: 'api_key', key: 'key-new' })
  })

  it('knows nothing about other providers, unknown keys or an owner without keys', async () => {
    await expect(storedCredentials(keysOf([['a', 'key-a']]), OWNER).read('anthropic')).resolves.toBeUndefined()
    await expect(storedCredentials(keysOf([['a', 'key-a']]), OWNER).read('opencode-go~zzz')).resolves.toBeUndefined()
    await expect(storedCredentials(keysOf([]), OWNER).read('opencode-go')).resolves.toBeUndefined()
    await expect(storedCredentials(keysOf([]), OWNER).list()).resolves.toEqual([])
  })

  it('refuses writes: keys are stored through the credentials API', async () => {
    const store = storedCredentials(keysOf([]), OWNER)

    await expect(store.modify('opencode-go', async (current) => current)).rejects.toThrow('credentials API')
    await expect(store.delete('opencode-go')).rejects.toThrow('credentials API')
  })
})

describe('registerKeyProvider', () => {
  it('makes a model runnable under one key, authenticated with exactly that key', async () => {
    const models = createModels({
      credentials: storedCredentials(keysOf([['first', 'key-first'], ['second', 'key-second']]), OWNER),
      authContext: emptyEnvironment,
    })
    registerKeyProvider(models, login('second', 'opencode-go'))
    // Idempotent: a second registration of the same key changes nothing.
    registerKeyProvider(models, login('second', 'opencode-go'))

    const model = models.getModel('opencode-go~second', 'deepseek-v4.1-flash')
    expect(model?.provider).toBe('opencode-go~second')
    if (model === undefined) return

    await expect(models.getAuth(model)).resolves.toMatchObject({ auth: { apiKey: 'key-second' } })
    expect(models.getModel('opencode-go~first', 'deepseek-v4.1-flash')).toBeUndefined()
  })

  it('registers any provider, under the key that pays for it', async () => {
    const models = createModels({
      credentials: storedCredentials(keysOf([['claude', 'sk-ant', 'anthropic']]), OWNER),
      authContext: emptyEnvironment,
    })
    registerKeyProvider(models, login('claude', 'anthropic'))

    const model = models.getModel('anthropic~claude', 'claude-sonnet-5')
    expect(model?.provider).toBe('anthropic~claude')
    if (model === undefined) return

    await expect(models.getAuth(model)).resolves.toMatchObject({ auth: { apiKey: 'sk-ant' } })
  })

  it('moves every model of the login to the base URL it was configured with', () => {
    const models = createModels({ credentials: storedCredentials(keysOf([['claude', 'sk', 'anthropic']]), OWNER) })
    registerKeyProvider(models, login('claude', 'anthropic', { baseUrl: 'https://gateway.example.com' }))

    const [model] = models.getModels('anthropic~claude')
    expect(model?.baseUrl).toBe('https://gateway.example.com')
  })

  it('ignores a provider pi-ai does not ship, rather than registering an empty one', () => {
    const models = createModels({ credentials: storedCredentials(keysOf([['x', 'k', 'not-a-provider']]), OWNER) })
    registerKeyProvider(models, login('x', 'not-a-provider'))

    expect(models.getProvider('not-a-provider~x')).toBeUndefined()
  })
})
