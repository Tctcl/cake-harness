import type { Api, Model, ProviderEnv } from '@earendil-works/pi-ai'
import type { Provider } from '@earendil-works/pi-ai/models'
import { builtinProviders } from '@earendil-works/pi-ai/providers/all'
import { z } from 'zod'

import { AppError } from '../errors.js'
import { qualifyModel } from './model-id.js'

/**
 * Every provider `@earendil-works/pi-ai` ships, described in the terms Cake needs: whether a login can be added, which
 * non-secret fields that login carries, how it is accounted for, and which OAuth flow pi-ai offers but Cake cannot
 * start yet.
 *
 * The list is read from pi-ai rather than kept here: a provider added upstream is describable without editing this
 * module, and the curated table below only says what pi-ai does not — which extra provider settings Cake asks for and
 * which two providers cannot be logged into at all. A provider pi-ai drops disappears from the catalogue with it.
 */

/** How a login is accounted for. Two currencies that are never summed: see `docs/providers.md`. */
export type BillingKind = 'metered' | 'subscription'

/** The non-secret settings a login may carry besides its key. Everything here is safe to read back over HTTP. */
export const PROVIDER_CONFIG_FIELDS = [
  'baseUrl',
  'region',
  'project',
  'location',
  'accountId',
  'gatewayId',
  'deployment',
] as const

export type ProviderConfigField = (typeof PROVIDER_CONFIG_FIELDS)[number]

/** What a login stores besides its key: a subset of {@link PROVIDER_CONFIG_FIELDS}, always validated per provider. */
export type ProviderConfig = Readonly<Partial<Record<ProviderConfigField, string>>>

export interface ProviderConfigFieldSpec {
  readonly name: ProviderConfigField
  readonly label: string
  readonly required: boolean
  /** One sentence the settings page shows under the input. */
  readonly help: string
  readonly placeholder?: string
}

/** An OAuth login pi-ai offers and Cake does not start yet, with the reason. */
export interface ProviderOauth {
  readonly name: string
  /** True when the login is backed by a provider subscription rather than a pay-per-token key. */
  readonly subscription: boolean
  readonly reason: string
}

export type ProviderLoginSupport =
  | { readonly kind: 'api-key'; readonly keyLabel: string }
  | { readonly kind: 'unsupported'; readonly reason: string }

export interface ProviderDescriptor {
  readonly id: string
  readonly name: string
  readonly login: ProviderLoginSupport
  readonly oauth: ProviderOauth | null
  readonly billing: BillingKind
  readonly fields: readonly ProviderConfigFieldSpec[]
  /** Chat models the installed catalog knows, which is what a refresh writes into the cached catalog. */
  readonly modelCount: number
}

/** One model as the catalog caches it and a workspace allows it. */
export interface CatalogModel {
  /** The id within the provider, e.g. `anthropic/claude-sonnet-4`. */
  readonly id: string
  readonly name: string
  readonly contextWindow: number | null
  readonly maxOutput: number | null
  readonly inputUsdPerMillion: number | null
  readonly outputUsdPerMillion: number | null
  readonly supportsReasoning: boolean
  readonly supportsTools: boolean
}

const OAUTH_REASON =
  'pi-ai’s OAuth flow needs an interactive prompt channel, and Cake has no login session yet: add an API key instead.'

const OPTIONAL_BASE_URL: ProviderConfigFieldSpec = {
  name: 'baseUrl',
  label: 'Base URL',
  required: false,
  help: 'Point this login at a gateway or proxy. Leave empty for the provider’s own endpoint.',
  placeholder: 'https://gateway.example.com/v1',
}

interface Curated {
  readonly fields?: readonly ProviderConfigFieldSpec[]
  readonly billing?: BillingKind
  /** Why a login cannot be added at all. */
  readonly unsupported?: string
}

/**
 * The three providers whose settings pi-ai reads from somewhere other than the key are named here; everything else
 * takes the provider's own endpoint and an optional override. `billing` is a property of the login, not the catalog:
 * OpenCode Go is sold as a plan with allowance, GitHub Copilot is reached with a subscription token.
 */
const CURATED: Readonly<Record<string, Curated>> = {
  azure: {
    fields: [
      {
        name: 'baseUrl',
        label: 'Resource base URL',
        required: true,
        help: 'The Azure OpenAI resource endpoint, e.g. https://my-resource.openai.azure.com/openai/v1.',
        placeholder: 'https://my-resource.openai.azure.com/openai/v1',
      },
      {
        name: 'deployment',
        label: 'Deployment name',
        required: false,
        help: 'The deployment every model of this resource answers on. Leave empty when deployments are named after models.',
      },
    ],
  },
  'amazon-bedrock': {
    fields: [
      {
        name: 'region',
        label: 'Region',
        required: true,
        help: 'The AWS region Bedrock runs in, e.g. us-east-1. The key is a Bedrock bearer token.',
        placeholder: 'us-east-1',
      },
    ],
  },
  'google-vertex': {
    fields: [
      {
        name: 'project',
        label: 'Project',
        required: true,
        help: 'The Google Cloud project the key belongs to.',
      },
      {
        name: 'location',
        label: 'Location',
        required: true,
        help: 'The Vertex region, e.g. us-central1.',
        placeholder: 'us-central1',
      },
    ],
  },
  'cloudflare-workers-ai': {
    fields: [
      {
        name: 'accountId',
        label: 'Account ID',
        required: true,
        help: 'The Cloudflare account the Workers AI binding bills.',
      },
    ],
  },
  'cloudflare-ai-gateway': {
    fields: [
      {
        name: 'accountId',
        label: 'Account ID',
        required: true,
        help: 'The Cloudflare account the gateway belongs to.',
      },
      {
        name: 'gatewayId',
        label: 'Gateway ID',
        required: true,
        help: 'The AI Gateway the requests are routed through.',
      },
    ],
  },
  'openai-codex': {
    unsupported:
      'OpenAI Codex is OAuth only: pi-ai offers no API key for it, and Cake cannot run an interactive ChatGPT login yet.',
  },
  typesafe: {
    unsupported:
      'pi-ai registers TypeSafe for structured classifiers only. It serves no chat model an agent could run.',
  },
  'opencode-go': { billing: 'subscription' },
  'github-copilot': { billing: 'subscription' },
}

let builtin: readonly Provider<Api>[] | undefined

/** pi-ai's providers, constructed once: their catalogs are the source of every model Cake knows. */
const providers = (): readonly Provider<Api>[] => (builtin ??= builtinProviders() as readonly Provider<Api>[])

export const providerFactory = (id: string): Provider<Api> | undefined =>
  providers().find((provider) => provider.id === id)

const describe = (provider: Provider<Api>): ProviderDescriptor => {
  const curated = CURATED[provider.id] ?? {}
  const models = provider.getModels()
  const unsupported =
    curated.unsupported ??
    (models.length === 0 ? 'pi-ai lists no chat model for this provider, so an agent could not run on it.' : undefined)

  return {
    id: provider.id,
    name: provider.name,
    login:
      unsupported === undefined
        ? { kind: 'api-key', keyLabel: provider.auth.apiKey?.name ?? `${provider.name} API key` }
        : { kind: 'unsupported', reason: unsupported },
    oauth:
      provider.auth.oauth === undefined
        ? null
        : {
            name: provider.auth.oauth.name,
            subscription: provider.auth.oauth.isSubscription === true,
            reason: OAUTH_REASON,
          },
    billing: curated.billing ?? 'metered',
    fields: curated.fields ?? (models.length === 0 ? [] : [OPTIONAL_BASE_URL]),
    modelCount: models.length,
  }
}

let described: readonly ProviderDescriptor[] | undefined

/** Every provider pi-ai ships, in pi-ai's order, unsupported ones included so the page can say why. */
export const providerCatalog = (): readonly ProviderDescriptor[] =>
  (described ??= providers().map(describe))

export const providerDescriptor = (id: string): ProviderDescriptor | undefined =>
  providerCatalog().find((descriptor) => descriptor.id === id)

/** One provider's chat models as the catalog caches them; empty for an id pi-ai does not know. */
export const catalogModelsOf = (id: string): readonly CatalogModel[] => {
  const provider = providerFactory(id)
  if (provider === undefined) return []

  return provider.getModels().map((model) => ({
    id: model.id,
    name: model.name,
    contextWindow: model.contextWindow,
    maxOutput: model.maxTokens,
    inputUsdPerMillion: model.cost.input,
    outputUsdPerMillion: model.cost.output,
    supportsReasoning: model.reasoning,
    // pi-ai has no separate tool-use flag: every chat model it ships a stream for accepts tools.
    supportsTools: true,
  }))
}

/** Every provider-qualified model id the installed catalog knows, which is what a saved setting is validated against. */
export const catalogModelIds = (): ReadonlySet<string> =>
  new Set(providerCatalog().flatMap((descriptor) => catalogModelsOf(descriptor.id).map((model) => qualifyModel(descriptor.id, model.id))))

const BEDROCK_HOST = /^bedrock-runtime\.[a-z0-9-]+\.amazonaws\.com$/

/** The regional endpoint of an AWS host, keeping the path and protocol. */
const regional = (baseUrl: string, region: string): string => {
  try {
    const url = new URL(baseUrl)
    if (!BEDROCK_HOST.test(url.hostname)) return baseUrl

    url.hostname = `bedrock-runtime.${region}.amazonaws.com`

    return url.toString().replace(/\/+$/, '')
  } catch {
    return baseUrl
  }
}

/**
 * The provider's catalog as this login reaches it: a base URL override replaces every model's endpoint (that is how a
 * self-hosted gateway or a regional proxy is addressed), and a region moves Bedrock's models to that region.
 */
export const configuredModels = <M extends Model<Api>>(models: readonly M[], config: ProviderConfig): readonly M[] => {
  const { baseUrl, region } = config
  if (baseUrl === undefined && region === undefined) return models

  return models.map((model) => {
    const endpoint = baseUrl ?? model.baseUrl

    return { ...model, baseUrl: region === undefined ? endpoint : regional(endpoint, region) }
  })
}

/**
 * What the provider needs in `ApiKeyCredential.env`. pi-ai reads these names itself, so this is the whole translation
 * between a login's validated config and the request it authenticates. `undefined` when nothing is configured.
 */
export const loginEnv = (providerId: string, config: ProviderConfig): ProviderEnv | undefined => {
  const env: ProviderEnv = {}

  if (config.region !== undefined) env['AWS_REGION'] = config.region
  if (config.project !== undefined) env['GOOGLE_CLOUD_PROJECT'] = config.project
  if (config.location !== undefined) env['GOOGLE_CLOUD_LOCATION'] = config.location
  if (config.accountId !== undefined) env['CLOUDFLARE_ACCOUNT_ID'] = config.accountId
  if (config.gatewayId !== undefined) env['CLOUDFLARE_GATEWAY_ID'] = config.gatewayId
  // Azure resolves both from the credential env: the resource endpoint, and a single deployment every model answers on.
  if (providerId === 'azure' && config.baseUrl !== undefined) env['AZURE_OPENAI_BASE_URL'] = config.baseUrl
  if (providerId === 'azure' && config.deployment !== undefined) {
    const mapping = catalogModelsOf(providerId).map((model) => `${model.id}=${config.deployment ?? ''}`)
    env['AZURE_OPENAI_DEPLOYMENT_NAME_MAP'] = mapping.join(',')
  }

  return Object.keys(env).length === 0 ? undefined : env
}

/** A login's config as `jsonb` hands it back: a flat string map, and anything else dropped rather than trusted. */
export const storedConfig = (value: unknown): ProviderConfig => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}

  const config: Record<string, string> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'string') config[key] = entry
  }

  return config
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

/**
 * A base URL is stored in the clear next to the sealed key, so it must not be a place to hide one, and a key must not
 * travel to a plaintext endpoint that is not this machine. Both are refused by name rather than silently accepted.
 */
const baseUrlProblem = (value: string): string | undefined => {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return 'it is not a URL'
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'only http and https endpoints are supported'
  if (url.username !== '' || url.password !== '') return 'it must not carry credentials'
  if (url.search !== '' || url.hash !== '') return 'it must not carry a query or a fragment'
  if (url.protocol === 'http:' && !LOOPBACK.has(url.hostname)) {
    return 'plain http is only allowed for a loopback address'
  }

  return undefined
}

const fieldSchema = (spec: ProviderConfigFieldSpec): z.ZodType =>
  spec.name === 'baseUrl'
    ? z
        .string()
        .trim()
        .max(500)
        .superRefine((value, context) => {
          const problem = baseUrlProblem(value)
          if (problem !== undefined) context.addIssue({ code: 'custom', message: problem })
        })
    : z.string().trim().min(1).max(200)

/**
 * The login config a page sent, validated against what this provider actually takes. Unknown fields are refused rather
 * than dropped, so a client that names `region` on a provider without one is told so instead of silently losing it.
 */
export const providerConfigOf = (descriptor: ProviderDescriptor, value: unknown): ProviderConfig => {
  const shape: Record<string, z.ZodType> = {}
  for (const spec of descriptor.fields) {
    shape[spec.name] = spec.required ? fieldSchema(spec) : fieldSchema(spec).optional()
  }

  const parsed = z.strictObject(shape).safeParse(value ?? {})
  if (parsed.success) return parsed.data as ProviderConfig

  const detail = parsed.error.issues
    .map((issue) => (issue.path.length === 0 ? issue.message : `${issue.path.join('.')}: ${issue.message}`))
    .join('; ')

  throw new AppError(`that is not a valid ${descriptor.name} login: ${detail}`, {
    statusCode: 400,
    code: 'PROVIDER_CONFIG_INVALID',
  })
}
