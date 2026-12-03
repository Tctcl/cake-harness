import type { Api } from '@earendil-works/pi-ai'

import { AppError } from '../errors.js'
import type { ProviderConfig, ProviderDescriptor } from './catalog.js'
import { providerFactory } from './catalog.js'

/**
 * Proving a key before it is stored, without a model call.
 *
 * Which endpoint proves a key is a fact about one provider, not about Cake: an OpenAI-compatible API answers `/models`
 * for the same token inference needs, an Anthropic-compatible one answers `/v1/models` with `x-api-key`, and a Google key
 * travels in the query. The provider's own chat API is what decides the family, and the base URL is the one the login
 * would use, so a base-URL override is proven against the endpoint it points at.
 *
 * When no such read exists — a Bedrock bearer token, an Azure deployment, a Copilot token — the key is stored without
 * upstream proof and marked unverified. A wrong guess must never refuse a good key, so an endpoint that turns out not to
 * be a probe (`404`, `405`, `501`) also counts as unverified rather than rejected.
 */

/** Long enough for a slow list, short enough that a page load is not held by an upstream nobody is answering. */
const TIMEOUT_MS = 10_000

export interface KeyProbe {
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
}

/**
 * One allowance window of a subscription plan, as the provider meters it: a percentage of the plan and when it resets.
 * `percent` is a whole number, so meters prove a window and cannot bill a request — see `docs/providers.md`.
 */
export interface UpstreamMeter {
  /** `rolling` (five hours), `weekly` or `monthly`, as the endpoint names them. */
  readonly meter: string
  readonly percent: number
  /** `ok` or `rate-limited`; anything else is passed through rather than guessed at. */
  readonly status: string
  readonly resetsAt: string | null
}

/** The windows a plan meters, in the order a reader thinks of them. */
const METERS = ['rolling', 'weekly', 'monthly'] as const

/** Why a key was refused, so the route can say which one it was instead of "bad request". */
export type ProviderKeyProblem = 'invalid' | 'entitlement' | 'unavailable'

export type ProviderKeyCheck =
  | {
      readonly ok: true
      /** True when the provider itself accepted the key; false when no endpoint could prove it. */
      readonly verified: boolean
    }
  | { readonly ok: false; readonly problem: ProviderKeyProblem; readonly message: string }

export type Fetcher = (input: string, init: RequestInit) => Promise<Response>

/** A refused key is the user's to fix; an unreachable provider is not, so the two carry different statuses. */
export const keyProblem = (check: Extract<ProviderKeyCheck, { ok: false }>): AppError => {
  if (check.problem === 'invalid') {
    return new AppError(check.message, { statusCode: 400, code: 'PROVIDER_KEY_INVALID' })
  }

  if (check.problem === 'entitlement') {
    return new AppError(check.message, { statusCode: 400, code: 'PROVIDER_KEY_NOT_ENTITLED' })
  }

  return new AppError(check.message, { statusCode: 502, code: 'PROVIDER_UNAVAILABLE' })
}

/** Statuses that mean "there is no probe here", not "this key is bad". */
const NOT_A_PROBE = new Set([404, 405, 501])

/** Providers whose auth cannot be proven with a cheap read: the token is exchanged, signed, or sent to a deployment. */
const NO_PROBE = new Set(['azure', 'amazon-bedrock', 'github-copilot'])

/** Families an endpoint can be probed in, in the order a mixed provider is tried. */
type Family = 'openai' | 'anthropic' | 'google'

const familyOf = (api: Api): Family | undefined => {
  if (api === 'openai-completions' || api === 'openai-responses' || api === 'azure-openai-responses') return 'openai'
  if (api === 'anthropic-messages') return 'anthropic'
  if (api === 'google-generative-ai') return 'google'

  return undefined
}

const trimEnd = (url: string): string => url.replace(/\/+$/, '')

/** The probe order of a mixed provider: a readable model list first, then the Anthropic-compatible one, then Google. */
const PRIORITY: readonly Family[] = ['openai', 'anthropic', 'google']

const familyFor = (id: string): Family | undefined => {
  const families = new Set(providerFactory(id)?.getModels().map((model) => familyOf(model.api)))

  return PRIORITY.find((family) => families.has(family))
}

/**
 * The base URL the login itself would use. A base URL with a `{PLACEHOLDER}` in it is composed from other config, so it
 * cannot be probed as it stands.
 */
const ownBase = (id: string, override: string | undefined): string | undefined => {
  const candidate = override ?? providerFactory(id)?.baseUrl

  if (candidate === undefined || candidate === '' || candidate.includes('{')) return undefined

  return trimEnd(candidate)
}

/**
 * The base URL a probe goes to: the login's override, else the provider's own, else the endpoint of a model of the
 * family in question.
 */
const baseUrlFor = (id: string, family: Family, override: string | undefined): string | undefined => {
  const provider = providerFactory(id)
  const candidate =
    override ??
    provider?.baseUrl ??
    provider?.getModels().find((model) => familyOf(model.api) === family)?.baseUrl

  if (candidate === undefined || candidate === '' || candidate.includes('{')) return undefined

  return trimEnd(candidate)
}

const bearer = (key: string): Record<string, string> => ({ authorization: `Bearer ${key}` })

type ProbeFactory = (base: string | undefined, key: string) => KeyProbe | undefined

/**
 * The endpoints a family is proven through. Curated where the catalog's base URL is not the API root the read lives
 * under, or where the read that answers says more than the model list.
 */
const PROBES: Readonly<Record<string, ProbeFactory>> = {
  // Go's usage endpoint authenticates exactly like inference, and answers whether the plan covers the key.
  'opencode-go': (_base, key) => ({
    url: 'https://opencode.ai/inference/go/v1/usage',
    headers: bearer(key),
  }),
  // OpenRouter's model list is public; the key endpoint is the one that says whether the key works.
  openrouter: (_base, key) => ({ url: 'https://openrouter.ai/api/v1/key', headers: bearer(key) }),
  huggingface: (_base, key) => ({ url: 'https://huggingface.co/api/whoami-v2', headers: bearer(key) }),
  mistral: (base, key) => (base === undefined ? undefined : { url: `${base}/v1/models`, headers: bearer(key) }),
}

/** The probe for one login, or `undefined` when this provider cannot be proven before it is stored. */
export const probeFor = (descriptor: ProviderDescriptor, config: ProviderConfig, key: string): KeyProbe | undefined => {
  if (NO_PROBE.has(descriptor.id)) return undefined

  const curated = PROBES[descriptor.id]
  if (curated !== undefined) return curated(ownBase(descriptor.id, config.baseUrl), key)

  const family = familyFor(descriptor.id)
  if (family === undefined) return undefined

  const base = baseUrlFor(descriptor.id, family, config.baseUrl)
  if (base === undefined) return undefined

  if (family === 'openai') return { url: `${base}/models`, headers: bearer(key) }
  if (family === 'anthropic') {
    return { url: `${base}/v1/models`, headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' } }
  }

  return { url: `${base}/models?key=${encodeURIComponent(key)}`, headers: {} }
}

const json = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined

const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined)

const bodyOf = async (response: Response): Promise<unknown> => {
  try {
    return await response.json()
  } catch {
    return undefined
  }
}

/** Why the provider refused, when it said so; the fallbacks name the condition without inventing a cause. */
const refusalOf = async (response: Response): Promise<string> => {
  const body = json(await bodyOf(response))
  const error = json(body?.['error'])

  return text(error?.['message']) ?? text(error?.['type']) ?? text(body?.['message']) ?? 'the key is not covered by the plan'
}

/**
 * Whether the provider accepts this key. A key is proven before it is stored rather than on the first turn that tries to
 * spend it; a provider with no probe stores it unverified, and says so in the answer.
 */
export const checkProviderKey = async (
  input: { readonly descriptor: ProviderDescriptor; readonly config: ProviderConfig; readonly key: string },
  fetcher: Fetcher = fetch,
): Promise<ProviderKeyCheck> => {
  const probe = probeFor(input.descriptor, input.config, input.key)
  if (probe === undefined) return { ok: true, verified: false }

  let response: Response
  try {
    response = await fetcher(probe.url, {
      headers: { ...probe.headers, accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch {
    return { ok: false, problem: 'unavailable', message: 'the provider could not be reached' }
  }

  if (response.ok) return { ok: true, verified: true }
  if (NOT_A_PROBE.has(response.status)) return { ok: true, verified: false }

  if (response.status === 401) {
    return { ok: false, problem: 'invalid', message: 'the provider rejected the key' }
  }

  if (response.status === 403) {
    return {
      ok: false,
      problem: 'entitlement',
      message: `the key is not covered by the plan: ${await refusalOf(response)}`,
    }
  }

  return { ok: false, problem: 'unavailable', message: `the provider answered ${response.status}` }
}

/** The plan's usage endpoint: it authenticates like inference and reports Go's three allowance windows. */
const USAGE_URL = 'https://opencode.ai/inference/go/v1/usage'

/**
 * The three allowance meters of a subscription key, or `undefined` when the endpoint could not be read. A metered key
 * answers no meters rather than an error: it has no windows to report, which is not a failure to report them.
 */
export const fetchMeters = async (
  key: string,
  fetcher: Fetcher = fetch,
): Promise<readonly UpstreamMeter[] | undefined> => {
  let response: Response
  try {
    response = await fetcher(USAGE_URL, {
      headers: { ...bearer(key), accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch {
    return undefined
  }
  if (!response.ok) return undefined

  const usage = json(json(await bodyOf(response))?.['usage'])
  if (usage === undefined) return []

  return METERS.flatMap((meter): UpstreamMeter[] => {
    const entry = json(usage[meter])
    if (entry === undefined) return []

    const percent = entry['percent']
    const status = text(entry['status'])
    if (typeof percent !== 'number' || !Number.isFinite(percent) || status === undefined) return []

    return [{ meter, percent, status, resetsAt: text(entry['resetsAt'] ?? entry['resets_at']) ?? null }]
  })
}
