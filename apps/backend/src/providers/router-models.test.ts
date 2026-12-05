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
import type { QuotaObservation } from './quota.js'
import { pause } from './rate-limit.js'
import type { QuotaRow, RoutingRepository } from './routing-repository.js'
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
  /** The body the provider sent, which is the text pi-ai hands the router as `errorMessage`. */
  readonly errorText?: string
  /** Refuse only the first `refusals` calls and answer the rest, the way a burst's throttle lifts. */
  readonly refusals?: number
  /** Refuse while the gate is closed and answer once the test opens it: the throttle lifting, on the test's clock. */
  readonly gate?: { open: boolean }
}

/** One account's provider: answers `onResponse` first, exactly as an HTTP-backed provider does. */
const fauxAccountProvider = (
  id: string,
  modelId: string,
  behaviour: Behaviour,
): { provider: Provider; seen: StreamOptions[]; calls: () => number } => {
  const seen: StreamOptions[] = []
  let calls = 0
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
    calls += 1
    if (options !== undefined) seen.push(options)
    const refused =
      behaviour.status >= 400 &&
      (behaviour.gate === undefined || !behaviour.gate.open) &&
      (behaviour.refusals === undefined || calls <= behaviour.refusals)
    void (async () => {
      const response: ProviderResponse = {
        status: refused ? behaviour.status : 200,
        headers: refused ? { ...behaviour.headers } : {},
      }
      await options?.onResponse?.(response, model)

      if (behaviour.partial === true) {
        const partial = message('')
        out.push({ type: 'start', partial })
        out.push({ type: 'text_delta', contentIndex: 0, delta: 'half an answer', partial: { ...partial, content: [] } })
      }

      if (refused) {
        out.push({
          type: 'error',
          reason: 'error',
          error: message('', 'error', behaviour.errorText ?? `the provider answered ${behaviour.status}`),
        })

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
    calls: () => calls,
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

/** The primary key of `account_quota`, so the stand-in store keys a row the way the table does. */
const rowKey = (accountId: string, modelKey: string): string => JSON.stringify([accountId, modelKey])

const routerOf = (options: {
  readonly accounts: readonly ProviderAccount[]
  readonly providers?: Readonly<Record<string, Provider>>
  readonly routes?: ReturnType<typeof defaultRoute>[]
  readonly journal?: CallJournal
  /** What the store already says about the accounts, which is how one session sees another's refusal. */
  readonly quota?: readonly QuotaRow[]
  /** A clock a test moves, for the waits a throttle earns. */
  readonly clock?: { readonly now: () => number; readonly wait: (ms: number) => Promise<void> }
}) => {
  const models = createModels()
  const observed: { accountId: string; observation: unknown }[] = []
  const cleared: { accountId: string; modelKey: string }[] = []
  const journal = options.journal ?? new CallJournal(() => NOW.getTime())

  // One shared `account_quota`: what one session writes, the next one reads, which is how a burst of calls discovers the
  // throttle instead of each of them asking the provider again.
  const stored = new Map<string, QuotaRow>(
    (options.quota ?? []).map((row) => [rowKey(row.accountId, row.modelKey), row]),
  )
  const routing = {
    quota: async () => [...stored.values()],
    routes: async () => new Map((options.routes ?? []).map((route) => [route.modelKey, route])),
    settings: async () => new Map(),
    observe: async (accountId: string, modelKey: string, observation: QuotaObservation) => {
      observed.push({ accountId, observation })
      stored.set(rowKey(accountId, modelKey), {
        accountId,
        modelKey,
        state: observation.state,
        resetsAt: observation.resetsAt,
        window: observation.window,
        source: observation.source,
        observedAt: NOW,
        detail: observation.detail,
      })
    },
    recordFailure: async () => undefined,
    clear: async (accountId: string, modelKey: string) => {
      cleared.push({ accountId, modelKey })
      stored.delete(rowKey(accountId, modelKey))
    },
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
    now: options.clock === undefined ? () => NOW : () => new Date(options.clock?.now() ?? NOW.getTime()),
    ...(options.clock === undefined ? {} : { wait: options.clock.wait }),
    register: (target: MutableModels, account: ProviderAccount) => {
      const accountKey = `${account.provider}~${account.id}`
      const provider = options.providers?.[account.id]
      if (provider !== undefined) target.setProvider({ ...provider, id: accountKey })
    },
  })

  return { router, journal, observed, cleared, stored }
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

/** One stored observation of an account's window, as `account_quota` hands it back. */
const quotaRowOf = (input: {
  readonly accountId: string
  readonly modelKey: string
  readonly resetsAt: Date | null
}): QuotaRow => ({
  accountId: input.accountId,
  modelKey: input.modelKey,
  state: 'exhausted',
  resetsAt: input.resetsAt,
  window: null,
  source: 'error',
  observedAt: NOW,
  detail: null,
})

/** What OpenCode Go answered on staging when a burst of six sessions hit one key. */
const RATE_LIMIT_BODY = '{"type":"rate_limit_error","message":"Rate limit exceeded. Please try again later."}'

describe('a burst of parallel sessions on one account', () => {
  it('answers all six after waiting out the 45-second throttle the provider named', async () => {
    const gate = { open: false }
    const throttled = fauxAccountProvider('faux~a', 'claude-fable-5', {
      status: 429,
      headers: { 'retry-after': '45' },
      errorText: RATE_LIMIT_BODY,
      gate,
    })
    let now = NOW.getTime()
    const waits: number[] = []
    const { router, stored } = routerOf({
      accounts: [accountOf('a', 'faux', ['claude-fable-5'])],
      providers: { a: throttled.provider },
      clock: {
        now: () => now,
        wait: async (ms: number) => {
          waits.push(ms)
          while (!gate.open) await pause(2)
          now += ms
        },
      },
    })
    await router.refreshCatalog()

    const model = router.models.getModel('router', 'anthropic:claude-fable-5')
    if (model === undefined) throw new Error('the merged list has no model')
    // The staging shape: one main session and five sub-agents on one key, every one of them refused inside a second.
    const sessions = Array.from({ length: 6 }, () =>
      router.models.stream(model, context, { messages: context.messages }).result(),
    )

    // The provider stops refusing only once all six are parked on the throttle, so each of them waited the same reset.
    const parked = Date.now() + 5_000
    while (waits.length < 6 && Date.now() < parked) await new Promise((resume) => setTimeout(resume, 1))
    expect(waits).toHaveLength(6)
    gate.open = true

    const results = await Promise.all(sessions)
    expect(results.flatMap((result) => (result.stopReason === 'stop' ? [] : [result.errorMessage ?? 'no reason']))).toEqual([])
    // Before the fix each of these died with "Claude Fable 5 is out of allowance on Key 3".
    expect(results.map((result) => result.content)).toMatchObject(
      Array.from({ length: 6 }, () => [{ type: 'text', text: 'hello' }]),
    )

    // Every session waited the reset the provider named, and none was refused by the throttle.
    for (const wait of waits) {
      expect(wait).toBeGreaterThanOrEqual(45_000)
      expect(wait).toBeLessThanOrEqual(45_000 + 1_000)
    }
    // The account was spent as few times as the burst allowed: sessions that read a refusal waited for it rather than
    // asking again, and a served call cleared the row, so nothing is left to wait for.
    expect(throttled.calls()).toBeGreaterThanOrEqual(1)
    expect(throttled.calls()).toBeLessThanOrEqual(12)
    expect(stored.size).toBe(0)
  })
})

describe('what one session sees of another', () => {
  it('stores a throttle as a rate limit with the reset it named', async () => {
    const refused = fauxAccountProvider('faux~a', 'claude-fable-5', { status: 429, headers: { 'retry-after': '45' } })
    let now = NOW.getTime()
    const { router, observed } = routerOf({
      accounts: [accountOf('a', 'faux', ['claude-fable-5'])],
      providers: { a: refused.provider },
      clock: { now: () => now, wait: async (ms: number) => { now += ms } },
    })
    await router.refreshCatalog()

    const model = router.models.getModel('router', 'anthropic:claude-fable-5')
    if (model === undefined) throw new Error('the merged list has no model')
    await router.models.stream(model, context, { messages: context.messages }).result()

    // A rate limit blocks until its own reset and no longer: it is not the fifteen-minute allowance backoff.
    expect(observed[0]?.observation).toMatchObject({
      state: 'exhausted',
      refusal: 'rate-limit',
      resetsAt: new Date(NOW.getTime() + 45_000),
    })
  })

  it('waits out a throttle another session wrote and then serves, instead of refusing at once', async () => {
    const answered = fauxAccountProvider('faux~a', 'claude-fable-5', { status: 200 })
    let now = NOW.getTime()
    const waits: number[] = []
    const { router } = routerOf({
      accounts: [accountOf('a', 'faux', ['claude-fable-5'])],
      providers: { a: answered.provider },
      quota: [
        quotaRowOf({ accountId: 'a', modelKey: 'anthropic:claude-fable-5', resetsAt: new Date(NOW.getTime() + 45_000) }),
      ],
      clock: {
        now: () => now,
        wait: async (ms: number) => {
          waits.push(ms)
          now += ms
        },
      },
    })
    await router.refreshCatalog()

    const model = router.models.getModel('router', 'anthropic:claude-fable-5')
    if (model === undefined) throw new Error('the merged list has no model')
    const result = await router.models.stream(model, context, { messages: context.messages }).result()

    expect(result.stopReason).toBe('stop')
    expect(waits).toHaveLength(1)
    expect(waits[0]).toBeGreaterThanOrEqual(45_000)
    // The account was asked once, after the wait, and not before it: the stored throttle was believed.
    expect(answered.seen).toHaveLength(1)
  })

  it('clears the row a refusal wrote once a call is served, so the next one does not wait it out', async () => {
    const answered = fauxAccountProvider('faux~a', 'claude-fable-5', { status: 200 })
    const { router, cleared } = routerOf({
      accounts: [accountOf('a', 'faux', ['claude-fable-5'])],
      providers: { a: answered.provider },
      // A block whose reset has passed: it does not stop the call, and the answer proves it was wrong.
      quota: [quotaRowOf({ accountId: 'a', modelKey: 'anthropic:claude-fable-5', resetsAt: new Date(NOW.getTime() - 1_000) })],
    })
    await router.refreshCatalog()

    const model = router.models.getModel('router', 'anthropic:claude-fable-5')
    if (model === undefined) throw new Error('the merged list has no model')
    await expect(router.models.stream(model, context, { messages: context.messages }).result()).resolves.toMatchObject({
      stopReason: 'stop',
    })
    expect(cleared).toEqual([{ accountId: 'a', modelKey: 'anthropic:claude-fable-5' }])
  })
})

describe('refusals before a run', () => {
  it('answers no attempt for a model it does not know, and one for a model it does', async () => {
    const { router } = routerOf({ accounts: [accountOf('a', 'faux', ['claude-fable-5'])] })
    await router.refreshCatalog()

    await expect(router.routingOf('nobody:knows')).resolves.toMatchObject({ attempts: [], mode: 'exhausted' })
    await expect(router.routingOf('anthropic:claude-fable-5')).resolves.toMatchObject({ mode: 'normal' })
  })

  it('does not refuse a run for a throttle a call would only wait out', async () => {
    // A `single` tier is a wall: without the wait, ninety seconds of throttling would refuse the run before it starts.
    const key = 'anthropic:claude-fable-5'
    const single = [{ modelKey: key, tiers: [{ strategy: 'single' as const, accountIds: ['a'] }] }]
    const throttled = routerOf({
      accounts: [accountOf('a', 'faux', ['claude-fable-5'])],
      routes: single,
      quota: [quotaRowOf({ accountId: 'a', modelKey: key, resetsAt: new Date(NOW.getTime() + 90_000) })],
    })
    await throttled.router.refreshCatalog()

    // The run starts; its first call waits the throttle out, which is the behaviour a person wants from a 429.
    await expect(throttled.router.routingOf(key)).resolves.toMatchObject({
      mode: 'normal',
      attempts: [{ accountId: 'a', tier: 0 }],
    })

    const spent = routerOf({
      accounts: [accountOf('a', 'faux', ['claude-fable-5'])],
      routes: single,
      quota: [quotaRowOf({ accountId: 'a', modelKey: key, resetsAt: new Date(NOW.getTime() + 30 * 60_000) })],
    })
    await spent.router.refreshCatalog()

    // An allowance that refills in half an hour is a real refusal: the person is told instead of being left waiting.
    await expect(spent.router.routingOf(key)).resolves.toMatchObject({ attempts: [], mode: 'exhausted' })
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
