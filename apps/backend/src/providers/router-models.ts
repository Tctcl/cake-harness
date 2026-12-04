import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  AssistantMessageEventStream,
  Context,
  Model,
  StreamOptions,
} from '@earendil-works/pi-ai'
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai'
import type { Models, MutableModels, Provider } from '@earendil-works/pi-ai/models'

import { providerIdFor, ROUTER_PROVIDER } from '../agents/run-settings.js'
import type { Logger } from '../logger.js'
import { AppError } from '../errors.js'
import type { AccountRepository, CachedModel, ProviderAccount } from './accounts.js'
import { cachedCatalogOf, registerAccountProvider } from './accounts.js'
import type { GlobalModel, ModelOffering } from './model-list.js'
import { mergeModels, offeringOf } from './model-list.js'
import { quotaOfResponse } from './quota.js'
import { defaultRoute, pointerAfter, route } from './routing.js'
import type { ModelRoute, QuotaState, Routing } from './routing.js'
import type { RoutingRepository } from './routing-repository.js'

/** One account a call was discarded on, as the ledger's `attempts` records it. */
export interface AttemptRecord {
  readonly accountId: string
  readonly status: number | null
  readonly ms: number
  readonly detail: string | null
}

/** One model call as the router saw it: who served it, and every account it was refused by first. */
export interface CallRecord {
  /** The account provider id the durable message carries (`<provider>~<account id>`). */
  readonly providerId: string
  readonly modelId: string
  readonly accountId: string
  readonly startedAt: number
  readonly finishedAt: number
  readonly attempts: readonly AttemptRecord[]
  readonly extraUsage: boolean
}

/**
 * The attempts of calls this process made, waiting for the ledger to claim them.
 *
 * Durable writes one assistant message per successful call, carrying the *serving* account's provider and model, which is
 * what makes a row attributable. What it cannot carry is who refused the call first, so the router keeps that here and the
 * usage recorder claims it by (provider id, model, time). Claims remove the record; a record nobody claims is dropped after
 * ten minutes, because accounting must never grow with uptime.
 */
export class CallJournal {
  readonly #records: CallRecord[] = []
  readonly #now: () => number

  constructor(now: () => number = Date.now) {
    this.#now = now
  }

  add(record: CallRecord): void {
    this.#records.push(record)
    this.#trim()
  }

  /** The record of the call that produced a message stamped at `at`, closest first. */
  claim(providerId: string, modelId: string, at: number): CallRecord | undefined {
    this.#trim()
    let best: { record: CallRecord; index: number } | undefined
    for (const [index, record] of this.#records.entries()) {
      if (record.providerId !== providerId || record.modelId !== modelId) continue
      if (record.finishedAt > at + 5_000) continue
      if (best === undefined || record.finishedAt > best.record.finishedAt) best = { record, index }
    }
    if (best === undefined) return undefined
    this.#records.splice(best.index, 1)

    return best.record
  }

  size(): number {
    this.#trim()

    return this.#records.length
  }

  #trim(): void {
    const cutoff = this.#now() - 10 * 60_000
    for (let index = this.#records.length - 1; index >= 0; index -= 1) {
      const record = this.#records[index]
      if (record !== undefined && record.finishedAt < cutoff) this.#records.splice(index, 1)
    }
  }
}

/** What the router needs that is not a database read of its own. */
export interface ProviderRouterOptions {
  readonly ownerId: string
  readonly models: MutableModels
  readonly accounts: AccountRepository
  readonly routing: RoutingRepository
  readonly journal: CallJournal
  readonly log: Logger
  readonly now?: () => Date
  /** How an account becomes a model-runtime provider; the default is the installed catalog's. A test plugs a faux one. */
  readonly register?: (models: MutableModels, account: ProviderAccount) => void
}

/** The router, its per-call state, and what a host asks it besides being a `Models`. */
export interface ProviderRouter {
  /** What durable is handed: the facade, structural `Models` like any other. */
  readonly models: Models
  readonly journal: CallJournal
  /** Re-reads the accounts and their cached catalogs and rebuilds the merged list. Called at boot and after a change. */
  refreshCatalog(): Promise<void>
  /** The list the pages and the pickers read. */
  list(): readonly GlobalModel[]
  /** The route one model would take now, which is what a refusal before a run is decided on. */
  routingOf(modelKey: string): Promise<Routing>
  /** Registers an account's provider so its models are addressable without another database read. */
  adopt(account: ProviderAccount): void
}

/**
 * Whether a failure's text is the sentence `outOfAllowance` composes. The run's own record comes from durable, which keeps
 * only the message, so the one place that composes it is also the one place that recognises it.
 */
export const isOutOfAllowance = (detail: string): boolean => detail.includes('is out of allowance on ')

const seconds = (ms: number): number => Math.max(0, Math.round(ms / 1000))

/** "2 h 10 m", "45 s": the wait a refusal sentence names. */
export const waitOf = (until: Date, now: Date): string => {
  const total = seconds(until.getTime() - now.getTime())
  if (total < 60) return `${Math.max(total, 1)} s`

  const minutes = Math.round(total / 60)
  if (minutes < 60) return `${minutes} m`

  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60

  return rest === 0 ? `${hours} h` : `${hours} h ${rest} m`
}

/** The sentence a refusal carries, composed in one place so the frame, the banner and the 409 cannot disagree. */
export const outOfAllowance = (
  model: GlobalModel,
  routing: Routing,
  accounts: ReadonlyMap<string, ProviderAccount>,
  now: Date,
): string => {
  const names = model.offerings.map((offering) => accounts.get(offering.accountId)?.label ?? offering.label)
  const count = names.length
  const who = count === 1 ? `${names[0] ?? 'its account'}` : `${count} accounts`
  if (routing.resetsAt === null) return `${model.name} is out of allowance on ${who}.`

  return `${model.name} is out of allowance on ${who} — the ${names[0] ?? 'first'} account resets in ${waitOf(routing.resetsAt, now)}.`
}

const quotaOfModel = (
  rows: readonly { accountId: string; modelKey: string; state: QuotaState['state']; resetsAt: Date | null }[],
  modelKey: string,
): ReadonlyMap<string, QuotaState> => {
  const own = new Map<string, QuotaState>()
  const metered = new Map<string, QuotaState>()
  for (const row of rows) {
    const state: QuotaState = { accountId: row.accountId, state: row.state, resetsAt: row.resetsAt }
    if (row.modelKey === modelKey) metered.set(row.accountId, state)
    else if (row.modelKey === '') own.set(row.accountId, state)
  }

  // A window the provider reports per model is more specific than the account's own, so it wins where both are stored.
  return new Map([...own, ...metered])
}

/** The content events that make an attempt unspliceable: once one has been read, the transcript would lie if it moved. */
const carriesContent = (event: AssistantMessageEvent): boolean =>
  event.type === 'text_delta' ||
  event.type === 'text_end' ||
  event.type === 'thinking_delta' ||
  event.type === 'thinking_end' ||
  event.type === 'toolcall_end'

/** A refusal the next account may survive: a quota, or a transport the provider's own retry budget gave up on. */
const retryable = (status: number | null): boolean => status === null || status === 429 || status === 402 || status >= 500

/** The auth failures that make an account unusable until somebody signs in again. */
const needsReauth = (status: number | null): boolean => status === 401 || status === 403

const catalogueOf = (account: ProviderAccount): CachedModel[] =>
  account.models.length > 0 ? [...account.models] : [...cachedCatalogOf(account.provider, account.config)]

/**
 * The one place a model call is made across accounts.
 *
 * It stands in front of `Models`, not inside a `Provider`: a provider receives a normalized `TranscriptContext`, and routing
 * needs the caller's own `Context` unchanged, because every attempt after the first is the same request. Requests are
 * dispatched on the synthetic `router` provider; every other provider is the inner `Models`' own business.
 */
export const createProviderRouter = (options: ProviderRouterOptions): ProviderRouter => {
  const { ownerId, models, accounts, routing, journal, log } = options
  const clock = options.now ?? ((): Date => new Date())

  let snapshot: readonly GlobalModel[] = []
  let byAccount = new Map<string, ProviderAccount>()
  let routes: ReadonlyMap<string, ModelRoute> = new Map()
  let pointers: Readonly<Record<string, string>> = {}

  const registerProvider = options.register ?? registerAccountProvider

  const register = (account: ProviderAccount): void => {
    registerProvider(models, account)
    byAccount.set(account.id, account)
  }

  const synthetic = (account: ProviderAccount, offering: ModelOffering): Model<Api> | undefined => {
    const real = models.getModel(providerIdFor(account.provider, account.id), offering.modelId)
    if (real !== undefined) return real

    const cached = account.models.find((model) => model.id === offering.modelId)

    return cached === undefined
      ? undefined
      : {
          id: cached.id,
          name: cached.name,
          api: 'openai-completions',
          provider: providerIdFor(account.provider, account.id),
          baseUrl: '',
          input: ['text'],
          cost: cached.cost,
          reasoning: cached.reasoning,
          contextWindow: cached.contextWindow ?? 200_000,
          maxTokens: cached.maxOutput ?? 8_192,
        }
  }

  /** The model the merged list answers `getModel('router', key)` with: the first offering's, relabelled as the key. */
  const syntheticFor = (model: GlobalModel): Model<Api> | undefined => {
    for (const offering of model.offerings) {
      const account = byAccount.get(offering.accountId)
      if (account === undefined) continue
      const real = synthetic(account, offering)
      if (real === undefined) continue

      return {
        ...real,
        id: model.key,
        provider: ROUTER_PROVIDER,
        name: model.name,
        contextWindow: model.contextWindow ?? real.contextWindow,
        maxTokens: model.maxOutput ?? real.maxTokens,
        cost: offering.cost,
      }
    }

    return undefined
  }

  const synthetics = (): readonly Model<Api>[] => snapshot.flatMap((model) => syntheticFor(model) ?? [])

  const routerProvider: Provider = {
    id: ROUTER_PROVIDER,
    name: 'Cake',
    auth: {
      apiKey: {
        name: 'Cake routing',
        resolve: async () => undefined,
      },
    },
    getModels: () => synthetics(),
    // A provider is addressed through `Models` for auth and normalization; a direct call would have no context to route.
    stream: () => {
      const stream = createAssistantMessageEventStream()
      stream.push({
        type: 'error',
        reason: 'error',
        error: errorMessage('the router is used through Models.stream()', 'router'),
      })

      return stream
    },
    streamSimple: () => {
      const stream = createAssistantMessageEventStream()
      stream.push({
        type: 'error',
        reason: 'error',
        error: errorMessage('the router is used through Models.stream()', 'router'),
      })

      return stream
    },
  }

  const errorMessage = (text: string, model: string): AssistantMessage => ({
    role: 'assistant',
    content: [],
    api: 'openai-completions',
    provider: ROUTER_PROVIDER,
    model,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'error',
    errorMessage: text,
    timestamp: clock().getTime(),
  })

  const recordQuota = async (
    accountId: string,
    modelKey: string,
    status: number | null,
    headers: Readonly<Record<string, string>>,
    detail: string | null,
  ): Promise<void> => {
    const now = clock()
    if (status !== null && status >= 400) {
      const observation = quotaOfResponse(status, headers, now)
      if (observation !== undefined) {
        await routing.observe(accountId, modelKey, observation, now)
        if (detail !== null) await routing.recordFailure(accountId, modelKey, detail, now)
      }

      return
    }

    if (detail !== null) await routing.recordFailure(accountId, modelKey, detail, now)
  }

  const markNeedsReauth = async (account: ProviderAccount, detail: string | null): Promise<void> => {
    await accounts.update(ownerId, account.id, {
      status: 'needs-reauth',
      statusReason: detail ?? 'the provider rejected the stored sign-in',
    })
    log.warn({ account: account.id, provider: account.provider }, 'a stored sign-in was rejected; it needs re-authorising')
  }

  /**
   * One model call: resolve the route, try each account in turn, and forward the first answer. An attempt refused before
   * its first content event is discarded whole; one refused after it ends the call, because splicing half an answer written
   * by one account into another's would make the transcript lie about who wrote it.
   */
  const routeStream = (
    model: Model<Api>,
    context: Context,
    streamOptions: StreamOptions | undefined,
  ): AssistantMessageEventStream => {
    const output = createAssistantMessageEventStream()
    const modelKey = model.id

    void (async () => {
      const now = clock()
      const entry = snapshot.find((candidate) => candidate.key === modelKey)
      if (entry === undefined) {
        output.push({
          type: 'error',
          reason: 'error',
          error: errorMessage(`Cake does not know the model “${modelKey}”.`, modelKey),
        })

        return
      }

      const stored = routes.get(modelKey)
      const [quotaRows, fresh] = await Promise.all([routing.quota(), routing.routes()])
      routes = fresh
      const modelRoute =
        stored ??
        defaultRoute(
          modelKey,
          entry.offerings.map((offering) => offering.accountId),
        )
      const quota = quotaOfModel(quotaRows, modelKey)
      const decision = route({ route: modelRoute, quota, now, pointers })

      if (decision.attempts.length === 0) {
        output.push({
          type: 'error',
          reason: 'error',
          error: errorMessage(outOfAllowance(entry, decision, byAccount, now), modelKey),
        })

        return
      }

      const attempts: AttemptRecord[] = []
      const startedAt = now.getTime()

      for (const [index, attempt] of decision.attempts.entries()) {
        const account = byAccount.get(attempt.accountId)
        if (account === undefined) continue
        const offering = offeringOf(entry, account.id)
        if (offering === undefined) continue

        register(account)
        const real = synthetic(account, offering)
        if (real === undefined) {
          attempts.push({ accountId: account.id, status: null, ms: 0, detail: 'the account does not list this model' })
          continue
        }

        const attemptStarted = clock().getTime()
        let status: number | null = null
        let headers: Readonly<Record<string, string>> = {}
        // `onResponse` fires before the body is read, so a refusal's window is written there; the failed attempt must not
        // write the same observation a second time.
        let observed = false

        const inner = models.stream(real, context, {
          ...streamOptions,
          onResponse: async (response, seen) => {
            status = response.status
            headers = response.headers
            const caller = streamOptions?.onResponse
            if (caller !== undefined) await caller(response, seen)
            const observation = quotaOfResponse(response.status, response.headers, clock())
            if (observation !== undefined) {
              observed = true
              await routing.observe(account.id, modelKey, observation, clock())
            }
          },
        })

        let committed = false
        let failure: AssistantMessage | undefined
        const buffered: AssistantMessageEvent[] = []

        for await (const event of inner) {
          if (event.type === 'error') {
            failure = event.error
            break
          }

          if (!committed) {
            buffered.push(event)
            if (carriesContent(event)) {
              committed = true
              for (const pending of buffered) output.push(pending)
              buffered.length = 0
            }

            if (event.type === 'done') {
              for (const pending of buffered) output.push(pending)
              buffered.length = 0
            }
          } else {
            output.push(event)
          }
        }

        const finished = clock().getTime()
        if (failure === undefined) {
          if (!committed) {
            for (const pending of buffered) output.push(pending)
          }

          // A round-robin tier remembers who served the call, so the next one starts after it.
          pointers = pointerAfter(pointers, modelKey, attempt.tier, account.id)
          journal.add({
            providerId: providerIdFor(account.provider, account.id),
            modelId: offering.modelId,
            accountId: account.id,
            startedAt,
            finishedAt: finished,
            attempts,
            extraUsage: decision.mode === 'extra-usage',
          })
          if (decision.mode === 'extra-usage') {
            log.warn({ model: modelKey, account: account.id }, 'served past a reported allowance')
          }

          return
        }

        const detail = failure.errorMessage ?? null
        attempts.push({ accountId: account.id, status, ms: finished - attemptStarted, detail })
        if (!observed) await recordQuota(account.id, modelKey, status, headers, detail)
        else if (detail !== null && status !== null && status >= 400) await routing.recordFailure(account.id, modelKey, detail, clock())

        if (needsReauth(status) && index < decision.attempts.length) {
          await markNeedsReauth(account, detail)
          output.push({ type: 'error', reason: 'error', error: failure })

          return
        }

        if (committed || !retryable(status)) {
          output.push({ type: 'error', reason: 'error', error: failure })

          return
        }

        log.warn({ model: modelKey, account: account.id, status }, 'a model call was refused; trying the next account')
      }

      // Every attempt was refused before it produced anything: the last refusal is the turn's failure.
      output.push({
        type: 'error',
        reason: 'error',
        error: errorMessage(outOfAllowance(entry, { ...decision, mode: 'exhausted' }, byAccount, now), modelKey),
      })
    })().catch((error: unknown) => {
      const text = error instanceof AppError ? error.message : error instanceof Error ? error.message : String(error)
      output.push({ type: 'error', reason: 'error', error: errorMessage(text, model.id) })
    })

    return output
  }

  const facade = new Proxy(models, {
    get(target, property, receiver) {
      switch (property) {
        case 'getProviders':
          return () => [...target.getProviders(), routerProvider]
        case 'getProvider':
          return (id: string) => (id === ROUTER_PROVIDER ? routerProvider : target.getProvider(id))
        case 'getModels':
          return (provider?: string) =>
            provider === undefined
              ? [...target.getModels(), ...synthetics()]
              : provider === ROUTER_PROVIDER
                ? synthetics()
                : target.getModels(provider)
        case 'getModel':
          return (provider: string, id: string) =>
            provider === ROUTER_PROVIDER
              ? (snapshot.find((model) => model.key === id) === undefined
                  ? undefined
                  : synthetics().find((model) => model.id === id))
              : target.getModel(provider, id)
        case 'getAllModels':
          return (provider?: string) =>
            provider === undefined
              ? [...target.getAllModels(), ...synthetics()]
              : provider === ROUTER_PROVIDER
                ? synthetics()
                : target.getAllModels(provider)
        case 'getModelsOfType':
          return (type: string, provider?: string) =>
            type === 'chat' ? (facade.getModels(provider) as never) : target.getModelsOfType(type as never, provider)
        case 'getModelOfType':
          return (type: string, provider: string, id: string) =>
            type === 'chat'
              ? (facade.getModel(provider, id) as never)
              : target.getModelOfType(type as never, provider, id)
        case 'getAllAvailable':
          return async (provider?: string) => (provider === ROUTER_PROVIDER ? synthetics() : target.getAllAvailable(provider))
        case 'getAvailable':
          return async (provider?: string) => (provider === ROUTER_PROVIDER ? synthetics() : target.getAvailable(provider))
        case 'stream':
          return (model: Model<Api>, context: Context, streamOptions?: StreamOptions) =>
            model.provider === ROUTER_PROVIDER
              ? routeStream(model, context, streamOptions)
              : target.stream(model, context, streamOptions)
        case 'streamSimple':
          return (model: Model<Api>, context: Context, streamOptions?: StreamOptions) =>
            model.provider === ROUTER_PROVIDER
              ? routeStream(model, context, streamOptions)
              : target.streamSimple(model, context, streamOptions)
        case 'complete':
          return async (model: Model<Api>, context: Context, streamOptions?: StreamOptions) =>
            model.provider === ROUTER_PROVIDER
              ? await routeStream(model, context, streamOptions).result()
              : await target.complete(model, context, streamOptions)
        case 'completeSimple':
          return async (model: Model<Api>, context: Context, streamOptions?: StreamOptions) =>
            model.provider === ROUTER_PROVIDER
              ? await routeStream(model, context, streamOptions).result()
              : await target.completeSimple(model, context, streamOptions)
        default: {
          const value: unknown = Reflect.get(target, property, receiver)

          return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value
        }
      }
    },
  }) as Models

  const router: ProviderRouter = {
    models: facade,
    journal,

    adopt(account: ProviderAccount) {
      register(account)
    },

    list: () => snapshot,

    async refreshCatalog() {
      const all = await accounts.list(ownerId)
      const catalogs = all.map((account) => {
        const models = catalogueOf(account)
        register({ ...account, models })

        return {
          id: account.id,
          label: account.label,
          provider: account.provider,
          billing: account.billing,
          status: account.status,
          createdAt: account.createdAt,
          models,
        }
      })

      // A catalog read from the installed one is worth keeping: a cold start must not re-read every provider.
      for (const account of all) {
        if (account.models.length === 0) await accounts.storeModels(ownerId, account.id, catalogueOf(account))
      }

      const settings = await routing.settings()
      routes = await routing.routes()
      snapshot = mergeModels(catalogs, settings)
      byAccount = new Map(all.map((account) => [account.id, account]))
    },

    async routingOf(modelKey: string): Promise<Routing> {
      const entry = snapshot.find((model) => model.key === modelKey)
      const now = clock()
      if (entry === undefined) return { attempts: [], mode: 'exhausted', resetsAt: null }

      const [quotaRows, fresh] = await Promise.all([routing.quota(), routing.routes()])
      routes = fresh
      const modelRoute =
        routes.get(modelKey) ??
        defaultRoute(
          modelKey,
          entry.offerings.map((offering) => offering.accountId),
        )

      return route({ route: modelRoute, quota: quotaOfModel(quotaRows, modelKey), now, pointers })
    },
  }

  return router
}
