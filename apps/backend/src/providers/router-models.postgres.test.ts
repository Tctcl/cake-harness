import type {
  AssistantMessage,
  AssistantMessageEventStream,
  Model,
  StreamOptions,
  TranscriptContext,
} from '@earendil-works/pi-ai'
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai'
import { createModels } from '@earendil-works/pi-ai/models'
import type { MutableModels, Provider } from '@earendil-works/pi-ai/models'
import { Client } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { createSecretBox } from '../auth/secret-box.js'
import type { CakeDatabase } from '../storage/postgres/database.js'
import { openCakeDatabase } from '../storage/postgres/index.js'
import { ensureLocalUser } from '../threads/local-user.js'
import type { ProviderAccount } from './accounts.js'
import { AccountRepository } from './accounts.js'
import { RATE_LIMIT_RESET_MS } from './quota.js'
import { pause, WAIT_CAP_MS, WAIT_JITTER_MS, WAIT_ROUNDS } from './rate-limit.js'
import { CallJournal, createProviderRouter, isOutOfAllowance } from './router-models.js'
import type { ProviderRouter } from './router-models.js'
import { RoutingRepository } from './routing-repository.js'

/**
 * The router against a live database, because the six sessions of the staging incident only knew about each other's
 * refusals through `account_quota`: the point of the fix is that the second session waits instead of dying, and an
 * in-memory stand-in for the store would not prove that.
 *
 * The provider is the only faux part (`register` is the seam the existing suite uses too); it behaves the way OpenCode Go
 * did: it throttles a burst of calls and names a 45-second reset.
 */
const url = process.env['DATABASE_URL']

/** The refusal a rate-limited provider sends, word for word as staging received it. */
const RATE_LIMIT_BODY = '{"type":"rate_limit_error","message":"Rate limit exceeded. Please try again later."}'

/** The same account's plan being spent, which is what a 429 is not. */
const QUOTA_BODY = '{"type":"GoUsageLimitError","message":"Monthly usage limit reached"}'

const NOW = new Date('2026-05-01T12:00:00.000Z')

/** How the faux provider answers: a throttle the test lifts, a burst it throttles, or a plan that is really spent. */
type Behaviour =
  /** Throttled with a 45-second reset until the test opens the gate, then answered. */
  | { readonly kind: 'gated'; readonly gate: { open: boolean } }
  /** Every call is refused as the plan's own limit. */
  | { readonly kind: 'quota' }

if (url === undefined) {
  describe.skip('rate limits against a live database (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const prefix = `rl${Math.random().toString(36).slice(2, 8)}_`
  let database: CakeDatabase
  let ownerId: string
  let accounts: AccountRepository
  let routingRepository: RoutingRepository

  beforeAll(async () => {
    database = await openCakeDatabase(url, { prefix })
    ownerId = await ensureLocalUser(database.pool, database.schema)
    accounts = new AccountRepository(database.pool, database.schema, createSecretBox('rate-limit-test'))
    routingRepository = new RoutingRepository(database.pool, database.schema)
  }, 120_000)

  // The suite owns a table prefix of its own on a database other suites share: it drops what it created, so a long-lived
  // server does not accumulate one copy of the schema per run.
  afterAll(async () => {
    try {
      const client = new Client({ connectionString: url })
      await client.connect()
      try {
        // This database holds a lot of other suites' tables, and a parallel worker on it can outgrow the container's
        // `/dev/shm`; dropping a schema does not need them.
        await client.query('SET max_parallel_workers_per_gather = 0')
        for (const table of Object.values(database.schema.tables)) {
          await client.query(`DROP TABLE IF EXISTS ${table} CASCADE`)
        }
      } finally {
        await client.end()
      }
    } finally {
      await database.close()
    }
  }, 60_000)

  beforeEach(async () => {
    await database.pool.query(`DELETE FROM ${database.schema.tables.providerAccounts}`)
  })

  const assistant = (stop: AssistantMessage['stopReason'], errorMessage?: string): AssistantMessage => ({
    role: 'assistant',
    content: stop === 'stop' ? [{ type: 'text', text: 'hello' }] : [],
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

  interface Clock {
    readonly waits: number[]
    now(): number
    /** Moves the clock, which is what real time does while a call waits. */
    move(ms: number): void
    wait(ms: number, signal?: AbortSignal | undefined): Promise<void>
  }

  /** A clock at `NOW` that only a test moves: waiting is the behaviour under test, not something a suite can spend. */
  const clockAt = (wait: (ms: number, signal?: AbortSignal | undefined) => Promise<void>): Clock => {
    let current = NOW.getTime()
    const waits: number[] = []

    return {
      waits,
      now: () => current,
      move: (ms) => {
        current += ms
      },
      wait: async (ms, signal) => {
        waits.push(ms)
        await wait(ms, signal)
      },
    }
  }

  /** The provider of one account, counting its calls so a test can assert the burst it was asked for. */
  const fauxProvider = (input: {
    readonly id: string
    readonly behaviour: Behaviour
    readonly clock: () => number
  }): { provider: Provider; calls: number[] } => {
    const calls: number[] = []
    const model: Model<string> = {
      id: 'claude-fable-5',
      name: 'Claude Fable 5',
      api: 'openai-completions',
      provider: input.id,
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
      calls.push(input.clock())
      const refusal =
        input.behaviour.kind === 'quota'
          ? { retryAfter: '7200', body: QUOTA_BODY }
          : input.behaviour.gate.open
            ? undefined
            : { retryAfter: '45', body: RATE_LIMIT_BODY }

      void (async () => {
        // A refusal answers `onResponse` before its body is read, exactly as an HTTP provider does.
        if (refusal !== undefined) {
          await options?.onResponse?.({ status: 429, headers: { 'retry-after': refusal.retryAfter } }, model)
          out.push({ type: 'error', reason: 'error', error: assistant('error', refusal.body) })

          return
        }

        out.push({ type: 'start', partial: assistant('stop') })
        out.push({ type: 'text_delta', contentIndex: 0, delta: 'hello', partial: assistant('stop') })
        out.push({ type: 'done', reason: 'stop', message: assistant('stop') })
      })()

      return out
    }

    return {
      calls,
      provider: {
        id: input.id,
        name: input.id,
        auth: { apiKey: { name: input.id, resolve: async () => ({ auth: { apiKey: 'sk-faux' } }) } },
        getModels: () => [model],
        stream,
        streamSimple: stream,
      },
    }
  }

  const worldOf = async (input: {
    readonly behaviour: Behaviour
    /** `undefined` uses the fake clock; a test that aborts passes the real sleep so the abort has something to cut. */
    readonly clock?: Clock
  }): Promise<{
    router: ProviderRouter
    account: ProviderAccount
    modelKey: string
    calls: number[]
    waits: number[]
    clock: Clock
  }> => {
    const clock = input.clock ?? clockAt(async () => undefined)
    const account = await accounts.create(ownerId, {
      provider: 'faux',
      label: 'Key 3',
      authMethod: 'api-key',
      billing: 'subscription',
      config: {},
      secret: 'sk-faux',
      models: [
        {
          id: 'claude-fable-5',
          name: 'Claude Fable 5',
          contextWindow: 200_000,
          maxOutput: 8_000,
          reasoning: true,
          cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.2 },
        },
      ],
    })
    const faux = fauxProvider({ id: `faux~${account.id}`, behaviour: input.behaviour, clock: clock.now })

    const router = createProviderRouter({
      ownerId,
      models: createModels(),
      accounts,
      routing: routingRepository,
      journal: new CallJournal(clock.now),
      log: { warn: () => undefined, error: () => undefined },
      now: () => new Date(clock.now()),
      wait: clock.wait,
      register: (target: MutableModels, registered: ProviderAccount) => {
        target.setProvider({ ...faux.provider, id: `${registered.provider}~${registered.id}` })
      },
    })
    await router.refreshCatalog()

    const [model] = router.list()
    if (model === undefined) throw new Error('the merged list has no model')

    return { router, account, modelKey: model.key, calls: faux.calls, waits: clock.waits, clock }
  }

  /** A context of one user line, which is all the router forwards. */
  const context = { messages: [{ role: 'user' as const, content: 'hi', timestamp: 0 }] }

  const callOf = (router: ProviderRouter, modelKey: string, signal?: AbortSignal) => {
    const model = router.models.getModel('router', modelKey)
    if (model === undefined) throw new Error('the router does not answer the model')

    return router.models.stream(model, context, {
      messages: context.messages,
      ...(signal === undefined ? {} : { signal }),
    })
  }

  describe('a throttle on the live store', () => {
    it('stores the rate limit, waits it out, serves and clears it', async () => {
      const gate = { open: false }
      // The clock stays put until the throttle lifts, so the call is parked on the refusal it stored.
      const clock = clockAt(async (ms) => {
        while (!gate.open) await pause(2)
        clock.move(ms)
      })
      const world = await worldOf({ behaviour: { kind: 'gated', gate }, clock })

      // The provider is throttled for this first call and answers the second, which is the shape of a burst that lifts.
      const result = callOf(world.router, world.modelKey).result()
      while (clock.waits.length === 0) await new Promise((resume) => setTimeout(resume, 2))

      // The refusal was written to the live `account_quota`, as a rate limit with the reset the provider named.
      const [stored] = await routingRepository.quota()
      expect(stored).toMatchObject({ accountId: world.account.id, state: 'exhausted', window: null })
      expect(stored?.resetsAt?.getTime()).toBeGreaterThan(NOW.getTime())
      gate.open = true

      await expect(result).resolves.toMatchObject({ stopReason: 'stop' })
      // A served call clears the block, so the next message does not wait out a throttle that has already lifted. The
      // clear follows the answer, which is why this waits for it rather than reading once.
      await vi.waitFor(async () => expect(await routingRepository.quota()).toEqual([]), { timeout: 2_000 })
    }, 30_000)
  })

  describe('a plan that is really spent', () => {
    it('refuses with "out of allowance" and does not wait', async () => {
      const world = await worldOf({ behaviour: { kind: 'quota' } })

      const result = await callOf(world.router, world.modelKey).result()

      expect(result.stopReason).toBe('error')
      expect(result.errorMessage).toContain('is out of allowance on Key 3')
      expect(isOutOfAllowance(result.errorMessage ?? '')).toBe(true)
      expect(world.waits).toHaveLength(0)
      expect(world.calls).toHaveLength(1)

      // The quota's own window is what is stored, with the fifteen-minute floor a bare refusal gets.
      const [row] = await routingRepository.quota()
      expect(row?.state).toBe('exhausted')
      expect(row?.window).toBeNull()
    })
  })

  describe('a stopped run', () => {
    it('ends the call while it waits for a throttle instead of waiting the throttle out', async () => {
      // The real sleep, so the abort has something to cut, and a clock that does not move: the call is parked on the
      // throttle when the run is stopped, which is the case the fix has to keep abortable.
      const clock = clockAt(async (ms, signal) => {
        await pause(ms, signal)
        clock.move(ms)
      })
      const world = await worldOf({ behaviour: { kind: 'gated', gate: { open: false } }, clock })
      const controller = new AbortController()
      const stream = callOf(world.router, world.modelKey, controller.signal)

      while (clock.waits.length === 0) await new Promise((resume) => setTimeout(resume, 5))
      controller.abort()

      await expect(stream.result()).resolves.toMatchObject({ stopReason: 'aborted' })
      // One refusal, and no request after the stop: the wait was cut, it was not slept through and retried.
      expect(world.calls).toHaveLength(1)
    })
  })

  describe('a throttle that never lifts', () => {
    it('refuses once the call has waited its cap, and says it was rate-limited', async () => {
      const clock = clockAt(async (ms) => {
        clock.move(ms)
      })
      const world = await worldOf({ behaviour: { kind: 'gated', gate: { open: false } }, clock })

      const result = await callOf(world.router, world.modelKey).result()

      expect(result.stopReason).toBe('error')
      expect(result.errorMessage).toMatch(/is rate-limited on Key 3 — retry in \d+ s\./)
      expect(isOutOfAllowance(result.errorMessage ?? '')).toBe(true)
      // The caps: it waited rounds of ~45 s and not one more, and never past the call's total budget.
      expect(world.waits.length).toBeGreaterThan(0)
      expect(world.waits.length).toBeLessThanOrEqual(WAIT_ROUNDS)
      expect(world.waits.reduce((total, wait) => total + wait, 0)).toBeLessThanOrEqual(WAIT_CAP_MS)
      expect(world.waits.at(-1)).toBeLessThanOrEqual(RATE_LIMIT_RESET_MS + WAIT_JITTER_MS)
    })
  })
}
