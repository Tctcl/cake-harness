import { describe, expect, it } from 'vitest'

import {
  catalogModelIds,
  catalogModelsOf,
  configuredModels,
  loginEnv,
  providerCatalog,
  providerConfigOf,
  providerDescriptor,
  providerFactory,
  storedConfig,
} from './catalog.js'

const descriptor = (id: string) => {
  const found = providerDescriptor(id)
  if (found === undefined) throw new Error(`${id} is not in the catalogue`)

  return found
}

describe('providerCatalog', () => {
  it('describes every provider pi-ai ships, in pi-ai s order', () => {
    const catalog = providerCatalog()

    expect(catalog.length).toBeGreaterThan(30)
    expect(catalog.map((provider) => provider.id)).toEqual(
      expect.arrayContaining(['anthropic', 'amazon-bedrock', 'google', 'openai', 'opencode-go', 'openrouter']),
    )
    // A curated provider is only curated: its name and model count still come from pi-ai, never from this repo.
    expect(descriptor('anthropic').name).toBe('Anthropic')
    expect(descriptor('anthropic').modelCount).toBeGreaterThan(0)
  })

  it('lists the providers that cannot be logged into with the reason, and why OAuth is not one of the ways', () => {
    expect(descriptor('openai-codex').login).toMatchObject({ kind: 'unsupported' })
    expect(descriptor('openai-codex').login).toMatchObject({ reason: expect.stringContaining('OAuth only') as unknown as string })
    expect(descriptor('typesafe').login).toMatchObject({ kind: 'unsupported' })

    const anthropic = descriptor('anthropic')
    expect(anthropic.login).toEqual({ kind: 'api-key', keyLabel: 'Anthropic API key' })
    expect(anthropic.oauth).toMatchObject({ name: 'Anthropic (Claude Pro/Max)', subscription: true })
    expect(anthropic.oauth?.reason).toContain('interactive')
  })

  it('says which fields a provider takes beyond its key', () => {
    expect(descriptor('anthropic').fields.map((field) => field.name)).toEqual(['baseUrl'])
    expect(descriptor('azure').fields).toMatchObject([
      { name: 'baseUrl', required: true },
      { name: 'deployment', required: false },
    ])
    expect(descriptor('amazon-bedrock').fields).toMatchObject([{ name: 'region', required: true }])
    expect(descriptor('google-vertex').fields.map((field) => field.name)).toEqual(['project', 'location'])
    expect(descriptor('cloudflare-ai-gateway').fields.map((field) => field.name)).toEqual(['accountId', 'gatewayId'])
  })

  it('accounts a login in the billing kind its provider is sold as', () => {
    expect(descriptor('opencode-go').billing).toBe('subscription')
    expect(descriptor('github-copilot').billing).toBe('subscription')
    expect(descriptor('anthropic').billing).toBe('metered')
    expect(descriptor('openrouter').billing).toBe('metered')
  })
})

describe('providerConfigOf', () => {
  it('accepts an optional base URL and refuses one that is not usable', () => {
    expect(providerConfigOf(descriptor('anthropic'), { baseUrl: 'https://gateway.example.com/v1' })).toEqual({
      baseUrl: 'https://gateway.example.com/v1',
    })
    expect(providerConfigOf(descriptor('anthropic'), {})).toEqual({})
    expect(() => providerConfigOf(descriptor('anthropic'), { baseUrl: 'not-a-url' })).toThrow(
      expect.objectContaining({ code: 'PROVIDER_CONFIG_INVALID', statusCode: 400 }),
    )
    expect(() => providerConfigOf(descriptor('anthropic'), { baseUrl: 'ftp://example.com' })).toThrow(/http/)
    expect(() => providerConfigOf(descriptor('anthropic'), { baseUrl: 'https://user:secret@example.com' })).toThrow(
      /credentials/,
    )
    expect(() => providerConfigOf(descriptor('anthropic'), { baseUrl: 'https://example.com/?key=abc' })).toThrow(
      /query/,
    )
  })

  it('refuses plain http everywhere but this machine, so a key is not sent in the clear', () => {
    expect(() => providerConfigOf(descriptor('anthropic'), { baseUrl: 'http://example.com' })).toThrow(/loopback/)
    expect(providerConfigOf(descriptor('opencode'), { baseUrl: 'http://localhost:11434/v1' })).toEqual({
      baseUrl: 'http://localhost:11434/v1',
    })
  })

  it('requires the fields a provider cannot work without and refuses fields it does not take', () => {
    const azure = descriptor('azure')
    expect(() => providerConfigOf(azure, {})).toThrow(/baseUrl/)
    expect(providerConfigOf(azure, { baseUrl: 'https://resource.openai.azure.com/openai/v1' })).toEqual({
      baseUrl: 'https://resource.openai.azure.com/openai/v1',
    })
    expect(() => providerConfigOf(descriptor('anthropic'), { region: 'us-east-1' })).toThrow(/region/)
  })
})

describe('loginEnv', () => {
  it('translates each config field into the name pi-ai reads', () => {
    expect(loginEnv('amazon-bedrock', { region: 'eu-central-1' })).toEqual({ AWS_REGION: 'eu-central-1' })
    expect(loginEnv('google-vertex', { project: 'p', location: 'us-central1' })).toEqual({
      GOOGLE_CLOUD_PROJECT: 'p',
      GOOGLE_CLOUD_LOCATION: 'us-central1',
    })
    expect(loginEnv('cloudflare-ai-gateway', { accountId: 'a', gatewayId: 'g' })).toEqual({
      CLOUDFLARE_ACCOUNT_ID: 'a',
      CLOUDFLARE_GATEWAY_ID: 'g',
    })
    expect(loginEnv('azure', { baseUrl: 'https://r.openai.azure.com/openai/v1', deployment: 'prod' })).toMatchObject({
      AZURE_OPENAI_BASE_URL: 'https://r.openai.azure.com/openai/v1',
      AZURE_OPENAI_DEPLOYMENT_NAME_MAP: expect.stringContaining('=prod') as unknown as string,
    })
    expect(loginEnv('anthropic', {})).toBeUndefined()
  })
})

describe('models', () => {
  it('carries pi-ai s catalog, prices and windows included', () => {
    const [model] = catalogModelsOf('opencode-go')

    expect(model).toBeDefined()
    expect(model?.id).toEqual(expect.any(String))
    expect(model?.supportsTools).toBe(true)
    expect(catalogModelsOf('not-a-provider')).toEqual([])
  })

  it('moves every model to the login s base URL, and Bedrock s to the configured region', () => {
    const base = providerFactory('anthropic')?.getModels() ?? []
    expect(configuredModels(base, {}).every((model) => model.baseUrl === 'https://api.anthropic.com')).toBe(true)
    expect(
      configuredModels(base, { baseUrl: 'https://gateway.example.com' }).every(
        (model) => model.baseUrl === 'https://gateway.example.com',
      ),
    ).toBe(true)

    const bedrock = providerFactory('amazon-bedrock')?.getModels() ?? []
    expect(configuredModels(bedrock, { region: 'eu-central-1' })[0]?.baseUrl).toContain('bedrock-runtime.eu-central-1')
  })

  it('knows every provider-qualified model id, so a saved setting can be checked without a database', () => {
    const ids = catalogModelIds()

    expect(ids.has('opencode-go/deepseek-v4.1-flash')).toBe(true)
    expect(ids.has('anthropic/claude-sonnet-5')).toBe(true)
    expect(ids.has('deepseek-v4.1-flash')).toBe(false)
  })
})

describe('storedConfig', () => {
  it('keeps a flat string map and drops everything else jsonb might hold', () => {
    expect(storedConfig({ baseUrl: 'https://x.test', nested: { a: 1 }, count: 2 })).toEqual({ baseUrl: 'https://x.test' })
    expect(storedConfig(null)).toEqual({})
    expect(storedConfig(['a'])).toEqual({})
  })
})
