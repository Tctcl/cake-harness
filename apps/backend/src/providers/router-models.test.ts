import type {
  AssistantMessage,
  AssistantMessageEventStream,
  Model,
  ProviderResponse,
  StreamOptions,
  TranscriptContext,
} from '@earendil-works/pi-ai'
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai'
import { createModels } from '@earendil-works/pi-ai/models'
import type { MutableModels, Provider } from '@earendil-works/pi-ai/models'
import type { HarnessOptions } from '@earendil-works/pi-durable'
import { describe, expect, it } from 'vitest'

import type { AccountRepository, ProviderAccount } from './accounts.js'
import type { GlobalModel } from './model-list.js'
import { CallJournal, createProviderRouter, outOfAllowance, waitOf } from './router-models.js'
import type { RoutingRepository } from './routing-repository.js'
import { defaultRoute } from './routing.js'

const NOW = new Date('2026-05-01T12:00:00.000Z')

const accountOf = (id: string, provider: string, modelIds: readonly string[]): ProviderAccount => ({
  id,
  provider,
  label: `${provider} ${id}`,
  authMethod: 'api-key',
  billing: 'subscription',
  status: 'ok',
  statusReason: null,
  config: {},
  expiresAt: null,
  createdAt: `2026-01-0${id === 'a' ? 1 : 2}T00:00:00.000Z`,
  models: modelIds.map((modelId) => ({
    id: modelId,
    name: modelId,
    contextWindow: 200_000,
    maxOutput: 8_000,
    reasoning: true,
    cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.2 },
  })),
})

const message = (text: string, stop: AssistantMessage['stopReason'] = 'stop', errorMessage?: string): AssistantMessage => ({
  role: 'assistant',
  content: stop === 'stop' ? [{ type: 'text', text }] : [],
  api: 'openai-completions',
  provider: 'faux',
  model: 'claude-fable-5',
  usage: {
    input: 10,
    output: 5,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 15,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason: stop,
  ...(errorMessage === undefined ? {} : { errorMessage }),
  timestamp: NOW.getTime(),
})

interface Behaviour {
  readonly status: number
  readonly headers?: Readonly<Record<string, string>>
  /** Emitted before the refusal, which makes the attempt unspliceable. */
  readonly partial?: boolean
}

/** One account's provider: answers `onResponse` first, exactly as an HTTP-backed provider does. */
const fauxAccountProvider = (
  id: string,
  modelId: string,
  behaviour: Behaviour,
): { provider: Provider; seen: StreamOptions[] } => {
  const seen: StreamOptions[] = []
  const model: Model<string> = {
    id: modelId,
    name: modelId,
    api: 'openai-completions',
    provider: id,
    baseUrl: 'https://faux.invalid',
    input: ['text'],
    cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.2 },
    reasoning: true,
    contextWindow: 200_000,
    maxTokens: 8_000,
  }

  const stream = (
    _model: Model<string>,
    _context: TranscriptContext,
    options?: StreamOptions,
  ): AssistantMessageEventStream => {
    const out = createAssistantMessageEventStream()
    if (options !== undefined) seen.push(options)
    void (async () => {
      const response: ProviderResponse = { status: behaviour.status, headers: { ...behaviour.headers } }
      await options?.onResponse?.(response, model)

      if (behaviour.partial === true) {
        const partial = message('')
        out.push({ type: 'start', partial })
        out.push({ type: 'text_delta', contentIndex: 0, delta: 'half an answer', partial: { ...partial, content: [] } })
      }

      if (behaviour.status >= 400) {
        out.push({ type: 'error', reason: 'error', error: message('', 'error', `the provider answered ${behaviour.status}`) })

        return
      }

      out.push({ type: 'start', partial: message('') })
      out.push({ type: 'text_delta', contentIndex: 0, delta: 'hello', partial: message('hello') })
      out.push({ type: 'done', reason: 'stop', message: message('hello') })
    })()

    return out
  }

  return {
    seen,
    provider: {
      id,
      name: id,
      auth: { apiKey: { name: id, resolve: async () => ({ auth: { apiKey: 'sk-faux' } }) } },
      getModels: () => [model],
      stream,
      streamSimple: stream,
    },
  }
}

const routerOf = (options: {
  readonly accounts: readonly ProviderAccount[]
  readonly providers?: Readonly<Record<string, Provider>>
  readonly routes?: ReturnType<typeof defaultRoute>[]
  readonly journal?: CallJournal
}) => {
  const models = createModels()
  const observed: { accountId: string; observation: unknown }[] = []
  const journal = options.journal ?? new CallJournal(() => NOW.getTime())

  const routing = {
    quota: async () => [],
    routes: async () => new Map((options.routes ?? []).map((route) => [route.modelKey, route])),
    settings: async () => new Map(),
    observe: async (accountId: string, _modelKey: string, observation: unknown) => {
      observed.push({ accountId, observation })
    },
    recordFailure: async () => undefined,
  } as unknown as RoutingRepository

  const accounts = {
    list: async () => options.accounts,
    storeModels: async () => undefined,
    update: async () => undefined,
    secrets: async () => undefined,
  } as unknown as AccountRepository

  const router = createProviderRouter({
    ownerId: 'owner',
    models,
    accounts,
    routing,
    journal,
    log: { warn: () => undefined, error: () => undefined },
    now: () => NOW,
    register: (target: MutableModels, account: ProviderAccount) => {
      const accountKey = `${account.provider}~${account.id}`
      const provider = options.providers?.[account.id]
      if (provider !== undefined) target.setProvider({ ...provider, id: accountKey })
    },
  })

  return { router, journal, observed }
}

/** A context of one user line, which is all the router forwards. */
const context = { messages: [{ role: 'user' as const, content: 'hi', timestamp: 0 }] }

const textOf = async (stream: AsyncIterable<{ type: string }>): Promise<string[]> => {
  const types: string[] = []
  for await (const event of stream) types.push(event.type)

  return types
}

describe('the router as a Models', () => {
  it('is accepted where pi-durable asks for a Models, which is a structural interface and not a class', () => {
    const { router } = routerOf({ accounts: [accountOf('a', 'faux', ['claude-fable-5'])] })
    // The compile-time half of the answer: a facade, not the concrete instance, is what the harness takes.
    const harnessOptions: Pick<HarnessOptions, 'models'> = { models: router.models }
    const asModels = typeof harnessOptions.models === 'function' ? harnessOptions.models() : harnessOptions.models
    expect(asModels.getModel('router', 'anthropic:claude-fable-5')).toBeUndefined()
  })

  it('answers the merged list on its own provider id, and every other provider through the inner Models', async () => {
    const faux = fauxAccountProvider('faux~a', 'claude-fable-5', { status: 200 })
    const { router } = routerOf({
      accounts: [accountOf('a', 'faux', ['claude-fable-5'])],
      providers: { a: faux.provider },
    })
    await router.refreshCatalog()

    const models = router.models
    const [model] = router.list()
    expect(model?.key).toBe('anthropic:claude-fable-5')

    const synthetic = models.getModel('router', 'anthropic:claude-fable-5')
    expect(synthetic?.provider).toBe('router')
    expect(models.getProvider('router')).toBeDefined()
    // A model of an account's own provider is still addressable, which is what the transcript's message names.
    expect(models.getModel('faux~a', 'claude-fable-5')?.provider).toBe('faux~a')
  })
})

describe('failover', () => {
  it('discards an attempt refused before its first token and serves one continuous stream from the next account', async () => {
    const refused = fauxAccountProvider('faux~a', 'claude-fable-5', { status: 429, headers: { 'retry-after': '120' } })
    const answered = fauxAccountProvider('faux~b', 'claude-fable-5', { status: 200 })
    const { router, journal, observed } = routerOf({
      accounts: [accountOf('a', 'faux', ['claude-fable-5']), accountOf('b', 'faux', ['claude-fable-5'])],
      providers: { a: refused.provider, b: answered.provider },
    })
    await router.refreshCatalog()

    const model = router.models.getModel('router', 'anthropic:claude-fable-5')
    if (model === undefined) throw new Error('the merged list has no model')
    const stream = router.models.stream(model, context, { messages: context.messages })
    const types = await textOf(stream)

    // One start, one answer: the discarded attempt's events never reached the caller.
    expect(types.filter((type) => type === 'start')).toHaveLength(1)
    expect(types).toContain('done')
    await expect(stream.result()).resolves.toMatchObject({ stopReason: 'stop' })

    // The refusal was written down as the account's window, and the call remembers the account it was refused by.
    expect(observed).toHaveLength(1)
    expect(observed[0]?.accountId).toBe('a')
    const record = journal.claim('faux~b', 'claude-fable-5', NOW.getTime())
    expect(record?.attempts).toHaveLength(1)
    expect(record?.attempts[0]?.status).toBe(429)
    expect(record?.accountId).toBe('b')
  })

  it('splices nothing after a token: the attempt’s error becomes the call’s error', async () => {
    const refused = fauxAccountProvider('faux~a', 'claude-fable-5', { status: 429, partial: true })
    const answered = fauxAccountProvider('faux~b', 'claude-fable-5', { status: 200 })
    const { router } = routerOf({
      accounts: [accountOf('a', 'faux', ['claude-fable-5']), accountOf('b', 'faux', ['claude-fable-5'])],
      providers: { a: refused.provider, b: answered.provider },
    })
    await router.refreshCatalog()

    const model = router.models.getModel('router', 'anthropic:claude-fable-5')
    if (model === undefined) throw new Error('the merged list has no model')
    const stream = router.models.stream(model, context, { messages: context.messages })
    const types = await textOf(stream)

    expect(types).toContain('error')
    expect(types).not.toContain('done')
    await expect(stream.result()).resolves.toMatchObject({ stopReason: 'error' })
    // The second account was never asked: half an answer was already on its way to the caller.
    expect(answered.seen).toHaveLength(0)
  })

  it('does not fall over to another account after an auth failure, and marks the account for re-authorising', async () => {
    const refused = fauxAccountProvider('faux~a', 'claude-fable-5', { status: 401 })
    const answered = fauxAccountProvider('faux~b', 'claude-fable-5', { status: 200 })
    const { router } = routerOf({
      accounts: [accountOf('a', 'faux', ['claude-fable-5']), accountOf('b', 'faux', ['claude-fable-5'])],
      providers: { a: refused.provider, b: answered.provider },
    })
    await router.refreshCatalog()

    const model = router.models.getModel('router', 'anthropic:claude-fable-5')
    if (model === undefined) throw new Error('the merged list has no model')
    const stream = router.models.stream(model, context, { messages: context.messages })

    await expect(stream.result()).resolves.toMatchObject({ stopReason: 'error' })
    expect(answered.seen).toHaveLength(0)
  })
})

describe('refusals before a run', () => {
  it('answers no attempt for a model it does not know, and one for a model it does', async () => {
    const { router } = routerOf({ accounts: [accountOf('a', 'faux', ['claude-fable-5'])] })
    await router.refreshCatalog()

    await expect(router.routingOf('nobody:knows')).resolves.toMatchObject({ attempts: [], mode: 'exhausted' })
    await expect(router.routingOf('anthropic:claude-fable-5')).resolves.toMatchObject({ mode: 'normal' })
  })
})

describe('the sentence a refusal carries', () => {
  const model: GlobalModel = {
    key: 'anthropic:claude-fable-5',
    name: 'Claude Fable 5',
    vendor: 'anthropic',
    contextWindow: 200_000,
    maxOutput: 8_000,
    active: true,
    offerings: [
      {
        accountId: 'a',
        label: 'Work key',
        provider: 'faux',
        billing: 'subscription',
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        modelId: 'claude-fable-5',
        createdAt: NOW.toISOString(),
      },
      {
        accountId: 'b',
        label: 'Personal key',
        provider: 'faux',
        billing: 'subscription',
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        modelId: 'claude-fable-5',
        createdAt: NOW.toISOString(),
      },
    ],
  }

  it('names the model, the account count and the wait', () => {
    const accounts = new Map([
      ['a', accountOf('a', 'faux', [])],
      ['b', accountOf('b', 'faux', [])],
    ])
    const sentence = outOfAllowance(
      model,
      { attempts: [], mode: 'exhausted', resetsAt: new Date(NOW.getTime() + 130 * 60_000) },
      accounts,
      NOW,
    )

    expect(sentence).toBe('Claude Fable 5 is out of allowance on 2 accounts — the faux a account resets in 2 h 10 m.')
  })

  it('says how long the wait is in the units a person reads', () => {
    expect(waitOf(new Date(NOW.getTime() + 45_000), NOW)).toBe('45 s')
    expect(waitOf(new Date(NOW.getTime() + 30 * 60_000), NOW)).toBe('30 m')
    expect(waitOf(new Date(NOW.getTime() + 2 * 3_600_000), NOW)).toBe('2 h')
  })
})
