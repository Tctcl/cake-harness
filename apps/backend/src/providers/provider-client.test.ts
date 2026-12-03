import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ProviderDescriptor } from './catalog.js'
import { providerDescriptor } from './catalog.js'
import type { Fetcher } from './provider-client.js'
import { checkProviderKey, fetchMeters, keyProblem, probeFor } from './provider-client.js'

const descriptor = (id: string): ProviderDescriptor => {
  const found = providerDescriptor(id)
  if (found === undefined) throw new Error(`${id} is not in the catalogue`)

  return found
}

interface Call {
  readonly url: string
  readonly headers: Record<string, string>
}

/** A fake HTTP that answers with one response and records what it was asked, so no test reaches a provider. */
const http = (answer: () => Promise<Response> | Response): { fetcher: Fetcher; calls: Call[] } => {
  const calls: Call[] = []

  return {
    calls,
    fetcher: async (url, init) => {
      calls.push({ url, headers: { ...(init.headers as Record<string, string>) } })

      return await answer()
    },
  }
}

const check = async (
  id: string,
  answer: () => Promise<Response> | Response,
  config: Readonly<Record<string, string>> = {},
  key = 'sk-key',
) => {
  const fake = http(answer)
  const result = await checkProviderKey({ descriptor: descriptor(id), config, key }, fake.fetcher)

  return { result, calls: fake.calls }
}

describe('probeFor', () => {
  it('proves a bearer-key provider through its own model list', () => {
    expect(probeFor(descriptor('openai'), {}, 'sk-1')).toEqual({
      url: 'https://api.openai.com/v1/models',
      headers: { authorization: 'Bearer sk-1' },
    })
    expect(probeFor(descriptor('deepseek'), {}, 'sk-1')?.url).toBe('https://api.deepseek.com/models')
  })

  it('proves an Anthropic-compatible provider with x-api-key, the way its inference is authenticated', () => {
    expect(probeFor(descriptor('anthropic'), {}, 'sk-ant')).toEqual({
      url: 'https://api.anthropic.com/v1/models',
      headers: { 'x-api-key': 'sk-ant', 'anthropic-version': '2023-06-01' },
    })
  })

  it('puts a Google key in the query, where that API expects it', () => {
    expect(probeFor(descriptor('google'), {}, 'gk')?.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models?key=gk',
    )
  })

  it('uses the login s base URL, so a gateway is proven where the login points', () => {
    expect(probeFor(descriptor('openai'), { baseUrl: 'https://gateway.example.com/v1' }, 'k')?.url).toBe(
      'https://gateway.example.com/v1/models',
    )
  })

  it('prefers a curated endpoint where the model list does not authenticate the key', () => {
    expect(probeFor(descriptor('opencode-go'), {}, 'go-key')?.url).toBe('https://opencode.ai/inference/go/v1/usage')
    expect(probeFor(descriptor('openrouter'), {}, 'or-key')?.url).toBe('https://openrouter.ai/api/v1/key')
    expect(probeFor(descriptor('huggingface'), {}, 'hf')?.url).toBe('https://huggingface.co/api/whoami-v2')
    expect(probeFor(descriptor('mistral'), {}, 'm')?.url).toBe('https://api.mistral.ai/v1/models')
  })

  it('has no probe where the token is exchanged, signed, or sent to a deployment', () => {
    expect(probeFor(descriptor('azure'), { baseUrl: 'https://r.openai.azure.com/openai/v1' }, 'k')).toBeUndefined()
    expect(probeFor(descriptor('amazon-bedrock'), { region: 'us-east-1' }, 'k')).toBeUndefined()
    expect(probeFor(descriptor('github-copilot'), {}, 'k')).toBeUndefined()
  })
})

describe('checkProviderKey', () => {
  it('accepts a key the provider answers for, and sends the probe it derived', async () => {
    const { result, calls } = await check('anthropic', () => new Response('{}', { status: 200 }))

    expect(result).toEqual({ ok: true, verified: true })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe('https://api.anthropic.com/v1/models')
    expect(calls[0]?.headers['x-api-key']).toBe('sk-key')
  })

  it('stores a key unverified when the provider has no probe, rather than refusing it', async () => {
    const { result, calls } = await check('amazon-bedrock', () => new Response('', { status: 500 }), {
      region: 'us-east-1',
    })

    expect(result).toEqual({ ok: true, verified: false })
    expect(calls).toHaveLength(0)
  })

  it('refuses a key the provider rejects', async () => {
    const { result } = await check('openai', () => new Response('', { status: 401 }))

    expect(result).toEqual({ ok: false, problem: 'invalid', message: 'the provider rejected the key' })
    expect(keyProblem(result as Extract<typeof result, { ok: false }>)).toMatchObject({
      code: 'PROVIDER_KEY_INVALID',
      statusCode: 400,
    })
  })

  it('names an entitlement refusal with what the provider said', async () => {
    const { result } = await check(
      'opencode-go',
      () =>
        new Response(JSON.stringify({ error: { type: 'EntitlementError', message: 'no Go plan on this key' } }), {
          status: 403,
        }),
    )

    expect(result).toEqual({
      ok: false,
      problem: 'entitlement',
      message: 'the key is not covered by the plan: no Go plan on this key',
    })
    expect(keyProblem(result as Extract<typeof result, { ok: false }>)).toMatchObject({
      code: 'PROVIDER_KEY_NOT_ENTITLED',
    })
  })

  it('treats a missing endpoint as unverified, because a wrong guess must not refuse a good key', async () => {
    for (const status of [404, 405, 501]) {
      const { result } = await check('minimax', () => new Response('', { status }))
      expect(result).toEqual({ ok: true, verified: false })
    }
  })

  it('reports an unreachable or failing provider as unavailable, which is not the user s to fix', async () => {
    const unreachable = await check('openai', () => Promise.reject(new Error('ENOTFOUND')))
    expect(unreachable.result).toEqual({
      ok: false,
      problem: 'unavailable',
      message: 'the provider could not be reached',
    })
    expect(keyProblem(unreachable.result as Extract<typeof unreachable.result, { ok: false }>)).toMatchObject({
      code: 'PROVIDER_UNAVAILABLE',
      statusCode: 502,
    })

    const limited = await check('openai', () => new Response('', { status: 429 }))
    expect(limited.result).toEqual({ ok: false, problem: 'unavailable', message: 'the provider answered 429' })
  })
})

// The plan's windows, read from the same endpoint the key probe uses and never stored (see `usage/meters.ts`).
/** The endpoint is answered here; nothing in this suite reaches the network, and no key is real. */
const answer = (body: unknown, ok = true, status = ok ? 200 : 500) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve({ ok, status, json: () => Promise.resolve(body) })),
  )

afterEach(() => {
  vi.unstubAllGlobals()
})

const usageOf = (usage: unknown) => ({ usage })

describe('fetchMeters', () => {
  it('reads the three windows in the order a reader expects them', async () => {
    answer(usageOf({
      monthly: { status: 'ok', percent: 50, resetsAt: '2026-12-01T00:00:00.000Z' },
      rolling: { status: 'ok', percent: 30, resetsAt: '2026-11-21T15:00:00.000Z' },
      weekly: { status: 'rate-limited', percent: 100, resetsAt: '2026-11-23T00:00:00.000Z' },
    }))

    await expect(fetchMeters('sk-test')).resolves.toEqual([
      { meter: 'rolling', percent: 30, status: 'ok', resetsAt: '2026-11-21T15:00:00.000Z' },
      { meter: 'weekly', percent: 100, status: 'rate-limited', resetsAt: '2026-11-23T00:00:00.000Z' },
      { meter: 'monthly', percent: 50, status: 'ok', resetsAt: '2026-12-01T00:00:00.000Z' },
    ])
  })

  it('drops a window it cannot read rather than inventing a percentage', async () => {
    answer(usageOf({
      rolling: { status: 'ok', percent: '30' },
      weekly: { percent: 100 },
      monthly: { status: 'ok', percent: 50 },
    }))

    await expect(fetchMeters('sk-test')).resolves.toEqual([
      { meter: 'monthly', percent: 50, status: 'ok', resetsAt: null },
    ])
  })

  it('says it could not read a meter when the key is refused or the body has no usage', async () => {
    answer({ error: { type: 'EntitlementError' } }, false, 403)
    await expect(fetchMeters('sk-test')).resolves.toBeUndefined()

    answer({ not: 'usage' })
    await expect(fetchMeters('sk-test')).resolves.toEqual([])
  })

  it('reports no meters for a plan that has no windows', async () => {
    answer(usageOf({}))
    await expect(fetchMeters('sk-test')).resolves.toEqual([])
  })
})
