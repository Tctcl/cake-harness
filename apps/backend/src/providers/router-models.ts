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
import type { QuotaObservation, Refusal } from './quota.js'
import { isThrottle, pause, throttledAccounts, waitFor } from './rate-limit.js'
import type { QuotaRow } from './routing-repository.js'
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
  /**
   * How a call waits out a throttle. The default sleeps in real time; a test drives its own clock through this, because a
   * 45-second reset is the point of the behaviour and not something a suite can spend.
   */
  readonly wait?: (ms: number, signal?: AbortSignal | undefined) => Promise<void>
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
 * Whether a failure's text is a refusal composed here. The run's own record comes from durable, which keeps only the
 * message, so the one place that composes the sentences is also the one place that recognises them: a spent allowance and
 * a rate limit are both reasons to retry, and the sentence says which one it was.
 */
export const isOutOfAllowance = (detail: string): boolean =>
  detail.includes(' is out of allowance on ') || detail.includes(' is rate-limited on ')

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

/** Who a refusal names: the one account that offers the model, or how many do. */
const whoOf = (model: GlobalModel, accounts: ReadonlyMap<string, ProviderAccount>): string => {
  const names = model.offerings.map((offering) => accounts.get(offering.accountId)?.label ?? offering.label)

  return names.length === 1 ? `${names[0] ?? 'its account'}` : `${names.length} accounts`
}

/** The sentence a refusal carries, composed in one place so the frame, the banner and the 409 cannot disagree. */
export const outOfAllowance = (
  model: GlobalModel,
  routing: Routing,
  accounts: ReadonlyMap<string, ProviderAccount>,
  now: Date,
): string => {
  const who = whoOf(model, accounts)
  if (routing.resetsAt === null) return `${model.name} is out of allowance on ${who}.`

  const first = model.offerings[0]
  const label = first === undefined ? 'first' : (accounts.get(first.accountId)?.label ?? first.label)

  return `${model.name} is out of allowance on ${who} — the ${label} account resets in ${waitOf(routing.resetsAt, now)}.`
}

/**
 * The sentence a rate limit carries: not the plan, not the person's fault, and only worth a wait. It names the same
 * accounts as an exhaustion does, so a transcript that says "rate-limited on Key 3" says which key to look at.
 */
export const rateLimited = (
  model: GlobalModel,
  routing: Routing,
  accounts: ReadonlyMap<string, ProviderAccount>,
  now: Date,
): string => {
  const who = whoOf(model, accounts)
  if (routing.resetsAt === null) return `${model.name} is rate-limited on ${who}.`

  return `${model.name} is rate-limited on ${who} — retry in ${waitOf(routing.resetsAt, now)}.`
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
  const sleep = options.wait ?? pause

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
  ): Promise<QuotaObservation | undefined> => {
    const now = clock()
    if (status !== null && status >= 400) {
      const observation = quotaOfResponse(status, headers, now, detail)
      if (observation !== undefined) {
        await routing.observe(accountId, modelKey, observation, now)
        if (detail !== null) await routing.recordFailure(accountId, modelKey, detail, now)
      }

      return observation
    }

    if (detail !== null) await routing.recordFailure(accountId, modelKey, detail, now)

    return undefined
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
   *
   * A throttle is not a spent allowance. When nothing is spendable and the refusal was a rate limit whose reset is close,
   * the call waits for it (with a jitter, honouring the caller's abort signal, up to a cap) and routes again — six sessions
   * refused together all answer once the provider's own pace allows them again, instead of all dying.
   */
  const routeStream = (
    model: Model<Api>,
    context: Context,
    streamOptions: StreamOptions | undefined,
  ): AssistantMessageEventStream => {
    const output = createAssistantMessageEventStream()
    const modelKey = model.id
    const signal = streamOptions?.signal

    void (async () => {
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
      const startedAt = clock().getTime()
      const attempts: AttemptRecord[] = []
      let waited = 0
      // Why the last round refused and until when. Both are unknown until an attempt is refused: before that, only the
      // stored reset says anything, and a throttle and a plan that reopens in a minute are the same wait.
      let refusal: Refusal | null = null
      let resetsAt: Date | null = null

      type Round =
        | { readonly kind: 'served' }
        | { readonly kind: 'stopped' }
        | { readonly kind: 'refused'; readonly refusal: Refusal | null; readonly resetsAt: Date | null }

      /**
       * The attempts of one routing decision: serves the call itself, ends it where no other account can help, or reports
       * the refusal for the next round to wait out.
       */
      const round = async (decision: Routing, rows: readonly QuotaRow[]): Promise<Round> => {
        let refusedKind: Refusal | null = null
        let refusedUntil: Date | null = null
        const refused = (observation: QuotaObservation | undefined): void => {
          if (observation === undefined) return
          refusedKind = observation.refusal
          const until = observation.resetsAt
          if (until !== null && (refusedUntil === null || until.getTime() < refusedUntil.getTime())) refusedUntil = until
        }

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
          // A successful response's window is written as soon as it is seen. A refusal's is written once the attempt has
          // failed, because its body is what tells a throttle from a spent plan and the body is read after `onResponse`.
          let observed = false

          const inner = models.stream(real, context, {
            ...streamOptions,
            onResponse: async (response, seen) => {
              status = response.status
              headers = response.headers
              const caller = streamOptions?.onResponse
              if (caller !== undefined) await caller(response, seen)
              if (response.status >= 400) return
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

            // A served call is proof the window is open: a block a refusal left is dropped rather than waited out.
            if (rows.some((row) => row.accountId === account.id && row.modelKey === modelKey && row.state === 'exhausted')) {
              await routing.clear(account.id, modelKey)
            }

            return { kind: 'served' }
          }

          const detail = failure.errorMessage ?? null
          attempts.push({ accountId: account.id, status, ms: finished - attemptStarted, detail })
          if (!observed) refused(await recordQuota(account.id, modelKey, status, headers, detail))
          else if (detail !== null && status !== null && status >= 400) await routing.recordFailure(account.id, modelKey, detail, clock())

          if (needsReauth(status) && index < decision.attempts.length) {
            await markNeedsReauth(account, detail)
            output.push({ type: 'error', reason: 'error', error: failure })

            return { kind: 'stopped' }
          }

          if (committed || !retryable(status)) {
            output.push({ type: 'error', reason: 'error', error: failure })

            return { kind: 'stopped' }
          }

          log.warn({ model: modelKey, account: account.id, status }, 'a model call was refused; trying the next account')
        }

        return { kind: 'refused', refusal: refusedKind, resetsAt: refusedUntil }
      }

      for (let index = 0; ; index += 1) {
        const [quotaRows, fresh] = await Promise.all([routing.quota(), routing.routes()])
        routes = fresh
        const now = clock()
        const modelRoute =
          stored ??
          defaultRoute(
            modelKey,
            entry.offerings.map((offering) => offering.accountId),
          )
        const quota = quotaOfModel(quotaRows, modelKey)
        // A throttled account is neither tried nor spent for an Extra-Usage attempt: it asked for a pause, and this call is
        // about to wait that pause out instead of spending the account again during it.
        const decision = route({ route: modelRoute, quota, now, pointers, paused: throttledAccounts(quota, now) })

        const outcome = await round(decision, quotaRows)
        if (outcome.kind === 'served' || outcome.kind === 'stopped') return

        refusal = outcome.refusal
        // The refusal's own reset outranks the decision's: an account that was live when the route was read can be
        // refused by the provider, and the observation just written is the truthful "not before" of that account.
        resetsAt = outcome.resetsAt ?? decision.resetsAt

        const delay = waitFor({ refusal, resetsAt, now: clock(), waited, round: index })
        if (delay === undefined) break

        log.warn(
          { model: modelKey, ms: delay, accounts: entry.offerings.length },
          'every account is rate-limited; waiting for the throttle to lift',
        )
        await sleep(delay, signal)
        // A stopped run does not wait out a throttle, and nothing has reached the stream yet: the call ends as the caller
        // asked, not as a refusal it never asked about.
        if (signal?.aborted === true) {
          output.push({
            type: 'error',
            reason: 'aborted',
            error: { ...errorMessage('the call was stopped while waiting for a rate limit', modelKey), stopReason: 'aborted' },
          })

          return
        }

        waited += delay
      }

      // Nothing was served and no wait is left: the refusal, in the words of whatever actually stood in the way.
      const blocked: Routing = { attempts: [], mode: 'exhausted', resetsAt }
      const now = clock()
      output.push({
        type: 'error',
        reason: 'error',
        error: errorMessage(
          isThrottle({ refusal, resetsAt, now })
            ? rateLimited(entry, blocked, byAccount, now)
            : outOfAllowance(entry, blocked, byAccount, now),
          modelKey,
        ),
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

      const quota = quotaOfModel(quotaRows, modelKey)
      const decision = route({ route: modelRoute, quota, now, pointers, paused: throttledAccounts(quota, now) })
      // A run is not refused before it starts for a throttle that a call would simply wait out: answer the route as of the
      // moment that throttle lifts, which is what `routeStream` does by waiting. Only a reset that is too far to wait for
      // is a reason to refuse a run.
      const resetsAt = decision.resetsAt
      if (decision.attempts.length > 0 || resetsAt === null) return decision
      if (!isThrottle({ refusal: null, resetsAt, now })) return decision

      return route({ route: modelRoute, quota, now: new Date(resetsAt.getTime() + 1), pointers })
    },
  }

  return router
}
