import type { InputEntry } from '@earendil-works/pi-durable'

import type { AgentProfile } from '../agents/agent-repository.js'
import { AppError } from '../errors.js'
import type { Logger } from '../logger.js'
import type { ChatThread } from '../threads/thread-repository.js'
import { ShareRateLimit } from '../sharing/public-rate-limit.js'
import {
  pollMinutesOf,
  pollRepoOf,
  validateConfig,
  validateWrite,
  type TriggerWrite,
} from './config.js'
import { pollRelease } from './poll.js'
import type { Trigger, TriggerConfig, TriggerPatch, TriggerRun, TriggerRunStatus } from './repository.js'
import { TriggerRepository } from './repository.js'
import { nextFire } from './schedule.js'
import type { ScheduleEvent, TriggerEvent } from './template.js'
import { renderTemplate } from './template.js'
import { deliveryKey, DELIVERY_HEADER, EVENT_HEADER, normaliseWebhook, verifySignature } from './webhook.js'

/** The entry kind a fired trigger's message carries, so the transcript can name the trigger instead of the person. */
export const TRIGGER_INPUT_KIND = 'cake.trigger'

/** How often the ticker looks for work that has come due. */
export const TICK_INTERVAL_MS = 20_000

/** How many due rows one tick takes, so a backlog is worked through rather than swallowed by one pass. */
export const TICK_BATCH = 10

/** Fires one trigger may make in an hour, and fires all of one owner's triggers may make together. */
export interface RateLimits {
  readonly perTriggerHourly: number
  readonly perOwnerHourly: number
}

export const DEFAULT_RATE_LIMITS: RateLimits = { perTriggerHourly: 30, perOwnerHourly: 120 }

export const PER_TRIGGER_HOURLY = 30
export const PER_OWNER_HOURLY = 120
const HOUR_MS = 60 * 60 * 1000

/** The newest runs the panel draws. */
export const HISTORY_LIMIT = 25

/** What the panel and the HTTP API see of a trigger: everything except the secret. */
export interface TriggerView {
  readonly id: string
  readonly projectId: string | null
  readonly environmentId: string | null
  readonly agentId: string
  readonly agentName: string | null
  readonly name: string
  readonly description: string
  readonly kind: Trigger['kind']
  readonly config: TriggerConfig
  readonly messageTemplate: string
  readonly target: Trigger['target']
  readonly threadId: string | null
  readonly enabled: boolean
  readonly createdByAgentId: string | null
  readonly hasSecret: boolean
  readonly nextDueAt: Date | null
  readonly createdAt: Date
  readonly updatedAt: Date
  /** The plaintext secret, only on the answer that generated one: it is never readable again. */
  readonly secret?: string
}

export interface TriggerRunView {
  readonly id: string
  readonly triggerId: string
  readonly status: TriggerRunStatus
  readonly startedAt: Date
  readonly finishedAt: Date | null
  readonly threadId: string | null
  readonly message: string
  readonly error: string | null
  /** A one-line description of the event, for the history row. */
  readonly summary: string
}

/** What a fire did, which the webhook route turns into a status code. */
export type FireOutcome = 'fired' | 'duplicate' | 'skipped' | 'limited' | 'unknown'

/** The few things the service needs from the rest of the process, bound after the agent object exists. */
export interface TriggerRuntime {
  /** Create the conversation a fired trigger works in, narrowed to the tools the trigger froze. */
  openThread(input: {
    readonly agentId: string
    readonly projectId: string | null
    readonly environmentId: string | null
    readonly title: string
    readonly toolAllowlist: readonly string[] | null
  }): Promise<ChatThread>
  /** Hand the rendered message to a conversation as a turn that names the trigger it came from. */
  submit(threadId: string, message: string, entry: InputEntry): Promise<void>
}

export interface TriggerServiceOptions {
  readonly repository: TriggerRepository
  readonly ownerId: string
  readonly log: Logger
  /** The agent a trigger names, or `undefined` when it is gone: a fire then fails with the reason in its history. */
  readonly readAgent: (id: string) => Promise<AgentProfile | undefined>
  /** The tool names an agent holds right now, or `null` when it may use every tool: frozen onto an agent-made trigger. */
  readonly toolNamesOf: (agent: AgentProfile) => Promise<readonly string[] | null>
  /** The project and area a schedule template names, resolved per fire; `undefined` outside a project. */
  readonly describePlace: (
    projectId: string | null,
    areaId: string | null,
  ) => Promise<{ project: string; folder: string } | undefined>
  /** The clock, so a test can move it. */
  readonly now?: (() => number) | undefined
  /** The installed budgets; a suite shrinks them so it can reach one without firing thirty times. */
  readonly limits?: RateLimits | undefined
  /** The fetch the poller uses. */
  readonly fetch?: typeof globalThis.fetch | undefined
}

/** The face this service shows the rest of the backend. */
export interface TriggerApi {
  list(): Promise<TriggerView[]>
  find(id: string): Promise<TriggerView | undefined>
  create(input: TriggerWrite & { readonly createdByAgentId?: string | null }): Promise<TriggerView>
  update(id: string, input: TriggerWrite): Promise<TriggerView | undefined>
  archive(id: string): Promise<boolean>
  runs(id: string): Promise<TriggerRunView[]>
  /** One delivery, already authenticated by its signature; answers what happened so the route can map it. */
  webhook(input: {
    readonly id: string
    readonly headers: Readonly<Record<string, string | undefined>>
    readonly body: string
  }): Promise<FireOutcome>
  /** What the ticker would do right now, once. */
  tick(): Promise<number>
  start(): void
  close(): Promise<void>
}

const summaryOf = (event: Readonly<Record<string, unknown>>): string => {
  const kind = typeof event['kind'] === 'string' ? event['kind'] : ''
  if (kind === 'webhook') {
    const type = typeof event['eventType'] === 'string' ? event['eventType'] : 'event'
    const action = typeof event['action'] === 'string' ? event['action'] : ''
    const repo = typeof event['repo'] === 'string' ? event['repo'] : ''
    return [type, action, repo].filter((part) => part !== '').join(' ')
  }
  if (kind === 'schedule') return `scheduled for ${String(event['scheduledFor'] ?? '')}`
  if (kind === 'poll') {
    const repo = typeof event['repo'] === 'string' ? event['repo'] : ''
    const tag = typeof event['tag'] === 'string' ? event['tag'] : ''
    return `${repo} ${tag}`.trim()
  }

  return ''
}

/**
 * Fires triggers and keeps the record of what fired.
 *
 * Two things are load-bearing. Nothing fires twice: a schedule claims its next due time with a compare-and-set, a
 * webhook inserts its run under a unique key, and a run that a restart left unfinished is closed as failed rather than
 * retried. And nothing fires without a bound: one trigger has an hourly budget, the owner has a bigger one, and a
 * webhook has a small per-minute allowance that is spent before its signature is checked, so a stranger cannot make the
 * process do HMAC work in a loop.
 */
export class TriggerService implements TriggerApi {
  readonly #options: TriggerServiceOptions
  readonly #repository: TriggerRepository
  readonly #now: () => number
  readonly #webhookBudget = new ShareRateLimit()
  #runtime: TriggerRuntime | undefined
  #timer: NodeJS.Timeout | undefined
  #ticking = false
  /** Whether this process has already closed the runs its predecessor left in flight. */
  #swept = false

  constructor(options: TriggerServiceOptions) {
    this.#options = options
    this.#repository = options.repository
    this.#now = options.now ?? Date.now
  }

  /** Bound once the agent object exists, because `submit` and `createThread` live on it. */
  attach(runtime: TriggerRuntime): void {
    this.#runtime = runtime
  }

  get repository(): TriggerRepository {
    return this.#repository
  }

  async list(): Promise<TriggerView[]> {
    const triggers = await this.#repository.list(this.#options.ownerId)

    return this.#views(triggers)
  }

  async find(id: string): Promise<TriggerView | undefined> {
    const trigger = await this.#repository.find(id)
    if (trigger === undefined || trigger.ownerId !== this.#options.ownerId) return undefined

    return (await this.#views([trigger]))[0]
  }

  async create(input: TriggerWrite & { readonly createdByAgentId?: string | null }): Promise<TriggerView> {
    const { createdByAgentId, ...rest } = input
    const write = validateWrite(rest)
    const now = new Date(this.#now())
    const agent = await this.#options.readAgent(write.agentId)
    if (agent === undefined || agent.archivedAt !== null) throw this.#unknownAgent(write.agentId)
    const initial = validateConfig(write.kind, write.config ?? {}, now)
    const enabled = write.enabled ?? false
    // A scheduled or polled trigger is armed only when it is enabled: off, the ticker leaves it alone.
    const nextDueAt = enabled ? initial.nextDueAt : null
    const created = await this.#repository.create(this.#options.ownerId, {
      name: write.name,
      ...(write.description === undefined ? {} : { description: write.description }),
      kind: write.kind,
      config: initial.config,
      messageTemplate: write.messageTemplate,
      target: write.target ?? 'new',
      threadId: write.threadId ?? null,
      projectId: write.projectId ?? null,
      environmentId: write.environmentId ?? null,
      agentId: write.agentId,
      enabled,
      nextDueAt,
      createdByAgentId: createdByAgentId ?? null,
      grantedTools: createdByAgentId === undefined || createdByAgentId === null ? null : await this.#options.toolNamesOf(agent),
      ...(initial.secret === undefined ? {} : { secret: initial.secret }),
    })
    const view = (await this.#views([created]))[0]
    if (view === undefined) throw new Error('the trigger was not readable after it was written')

    return initial.secret === undefined ? view : { ...view, secret: initial.secret }
  }

  async update(id: string, input: TriggerWrite): Promise<TriggerView | undefined> {
    const existing = await this.#repository.find(id)
    if (existing === undefined || existing.ownerId !== this.#options.ownerId) return undefined
    const write = validateWrite(input)
    const now = new Date(this.#now())
    const agent = await this.#options.readAgent(write.agentId)
    if (agent === undefined || agent.archivedAt !== null) throw this.#unknownAgent(write.agentId)
    const initial = validateConfig(write.kind, write.config ?? {}, now, existing.hasSecret ? 'kept' : undefined)
    const enabled = write.enabled ?? existing.enabled
    const rotated = write.rotateSecret === true
    // The secret is generated rather than carried, so an edited webhook keeps the one it already had unless asked.
    const secret = rotated || (existing.kind !== 'webhook' && initial.secret !== undefined)
      ? initial.secret
      : undefined
    const patch: TriggerPatch = {
      name: write.name,
      ...(write.description === undefined ? {} : { description: write.description }),
      kind: write.kind,
      config: initial.config,
      messageTemplate: write.messageTemplate,
      target: write.target ?? existing.target,
      threadId: write.target === 'new' ? null : (write.threadId ?? existing.threadId),
      projectId: write.projectId ?? null,
      environmentId: write.environmentId ?? null,
      agentId: write.agentId,
      enabled,
      nextDueAt: enabled ? initial.nextDueAt : null,
      ...(secret === undefined ? {} : { secret }),
    }
    const updated = await this.#repository.update(id, patch)
    if (updated === undefined) return undefined
    const view = (await this.#views([updated]))[0]

    return view === undefined ? undefined : secret === undefined ? view : { ...view, secret }
  }

  async archive(id: string): Promise<boolean> {
    const existing = await this.#repository.find(id)
    if (existing === undefined || existing.ownerId !== this.#options.ownerId) return false

    return (await this.#repository.archive(id)) !== undefined
  }

  async runs(id: string): Promise<TriggerRunView[]> {
    const existing = await this.#repository.find(id)
    if (existing === undefined || existing.ownerId !== this.#options.ownerId) return []

    return (await this.#repository.runs(id, HISTORY_LIMIT)).map(this.#runView)
  }

  /**
   * One delivery. The budget is spent before the signature check, the signature before anything is read, and the run's
   * key is inserted before anything is created, so a redelivery of a delivery already seen changes nothing.
   */
  async webhook(input: {
    readonly id: string
    readonly headers: Readonly<Record<string, string | undefined>>
    readonly body: string
  }): Promise<FireOutcome> {
    const trigger = await this.#repository.find(input.id)
    if (trigger === undefined || trigger.ownerId !== this.#options.ownerId) return 'unknown'
    if (trigger.archivedAt !== null) return 'unknown'
    if (trigger.kind !== 'webhook') return 'unknown'

    if (this.#webhookBudget.take(trigger.id) !== 0) return 'limited'
    const secret = await this.#repository.openSecret(trigger.id)
    const signature = input.headers['x-hub-signature-256']
    if (secret === undefined) {
      // A webhook with no secret accepts nothing: a trigger that lost its secret must be given a new one, not trusted.
      return 'unknown'
    }
    if (!verifySignature(secret, input.body, signature)) return 'limited'

    let payload: unknown
    try {
      payload = JSON.parse(input.body) as unknown
    } catch {
      payload = undefined
    }
    const eventType = input.headers[EVENT_HEADER] ?? ''
    const event = normaliseWebhook(eventType, input.body, payload)
    const key = deliveryKey(input.headers[DELIVERY_HEADER], input.body)

    return this.#fire(trigger, { event, dedupeKey: key, now: new Date(this.#now()) })
  }

  /**
   * One pass of the ticker: close what a previous process left in flight, claim every due row, fire it, and answer how
   * many fired. The sweep is the first tick's business rather than `start`'s, so the very first tick after a restart
   * already tells the truth about its history.
   */
  async tick(): Promise<number> {
    if (!this.#swept) {
      this.#swept = true
      await this.#sweep()
    }
    const now = new Date(this.#now())
    const due = await this.#repository.due(now, TICK_BATCH)
    let fired = 0
    for (const trigger of due) {
      const dueAt = trigger.nextDueAt
      if (dueAt === null) continue
      const next = this.#nextDueOf(trigger, now)
      // Claimed before it fires: a second process, or a second tick, finds the row already moved and skips it.
      if (!(await this.#repository.claimDue(trigger.id, dueAt, next))) continue
      const outcome = await this.#fireDue(trigger, now)
      if (outcome === 'fired') fired += 1
    }

    return fired
  }

  start(): void {
    if (this.#timer !== undefined) return
    this.#timer = setInterval(() => {
      if (this.#ticking) return
      this.#ticking = true
      void this.tick()
        .catch((error: unknown) => {
          this.#options.log.error({ err: error }, 'a trigger tick failed')
        })
        .finally(() => {
          this.#ticking = false
        })
    }, TICK_INTERVAL_MS)
    // Not a reason for the process to stay up: the HTTP server is.
    this.#timer.unref()
  }

  async close(): Promise<void> {
    if (this.#timer !== undefined) clearInterval(this.#timer)
    this.#timer = undefined
    await this.#sweep().catch(() => undefined)
  }

  /** Fire one due row, recording whether it fired and what went wrong when it did not. */
  async #fireDue(trigger: Trigger, now: Date): Promise<FireOutcome> {
    const projectId = trigger.projectId
    const place = await this.#options.describePlace(projectId, null).catch(() => undefined)
    const event: ScheduleEvent = {
      kind: 'schedule',
      scheduledFor: trigger.nextDueAt === null ? now.toISOString() : trigger.nextDueAt.toISOString(),
      now: now.toISOString(),
      project: place?.project ?? '',
      folder: place?.folder ?? '',
    }
    await this.#repository.setCursor(trigger.id, trigger.cursor)

    if (trigger.kind === 'poll') return this.#poll(trigger, now)

    return this.#fire(trigger, { event, dedupeKey: `due:${String(trigger.nextDueAt?.getTime() ?? 0)}`, now })
  }

  /** A poller asks upstream, fires only on a release it has not seen, and remembers the tag either way. */
  async #poll(trigger: Trigger, now: Date): Promise<FireOutcome> {
    const repo = pollRepoOf(trigger.config)
    if (repo === '') return 'skipped'
    const outcome = await pollRelease({
      repo,
      cursor: trigger.cursor,
      fetch: this.#options.fetch ?? globalThis.fetch,
    })
    if (outcome.status === 'failed') {
      this.#options.log.warn({ trigger: trigger.id, reason: outcome.reason }, 'a trigger poll failed')

      return 'skipped'
    }
    if (outcome.status === 'unchanged') return 'skipped'

    await this.#repository.setCursor(trigger.id, outcome.cursor)
    const event: TriggerEvent = outcome.event
    const dedupeKey = `poll:${event.kind === 'poll' ? event.tag : ''}:${String(now.getTime())}`

    return this.#fire(trigger, { event, dedupeKey, now })
  }

  /**
   * The one path a fire takes: budget, one at a time, the dedupe key, the conversation, the message. Every outcome is
   * left in `trigger_runs`, because "it did not fire" is the question the panel is opened to answer.
   */
  async #fire(
    trigger: Trigger,
    input: { readonly event: TriggerEvent; readonly dedupeKey: string; readonly now: Date },
  ): Promise<FireOutcome> {
    const runtime = this.#runtime
    if (runtime === undefined) return 'skipped'

    const since = new Date(input.now.getTime() - HOUR_MS)
    const [mine, owners] = await Promise.all([
      this.#repository.runsSince(trigger.id, since),
      this.#repository.ownerRunsSince(trigger.ownerId, since),
    ])
    const limits = this.#options.limits ?? DEFAULT_RATE_LIMITS
    if (mine >= limits.perTriggerHourly || owners >= limits.perOwnerHourly) {
      await this.#record(trigger, input, 'skipped', {
        error:
          mine >= limits.perTriggerHourly
            ? `this trigger already fired ${String(mine)} times this hour`
            : `this install already fired ${String(owners)} trigger runs this hour`,
      })

      return 'limited'
    }

    if (await this.#repository.inFlight(trigger.id)) {
      await this.#record(trigger, input, 'skipped', { error: 'the previous run is still going' })

      return 'skipped'
    }

    const message = renderTemplate(trigger.messageTemplate, input.event)
    const run = await this.#record(trigger, input, 'queued', { message })
    if (run === undefined) return 'duplicate'

    try {
      const threadId = await this.#openConversation(trigger, runtime, input.now)
      await this.#repository.finishRun(run.id, { status: 'running', threadId })
      await runtime.submit(threadId, message, {
        kind: TRIGGER_INPUT_KIND,
        data: {
          triggerId: trigger.id,
          triggerName: trigger.name,
          triggerKind: trigger.kind,
          runId: run.id,
        },
      })
      await this.#repository.finishRun(run.id, { status: 'ok' })

      return 'fired'
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      this.#options.log.warn({ trigger: trigger.id, err: error }, 'a trigger failed to fire')
      await this.#repository.finishRun(run.id, { status: 'failed', error: reason })

      return 'fired'
    }
  }

  /** Where the fire works: a fresh conversation narrowed to the frozen tools, or the conversation it appends to. */
  async #openConversation(trigger: Trigger, runtime: TriggerRuntime, now: Date): Promise<string> {
    if (trigger.target === 'append' && trigger.threadId !== null) return trigger.threadId
    if (trigger.target === 'append') throw new AppError('this trigger appends to a conversation that is not set', {
      statusCode: 409,
      code: 'TRIGGER_NO_THREAD',
    })

    const thread = await runtime.openThread({
      agentId: trigger.agentId,
      projectId: trigger.projectId,
      environmentId: trigger.environmentId,
      title: `${trigger.name} — ${now.toISOString().slice(0, 16).replace('T', ' ')}`,
      toolAllowlist: trigger.grantedTools,
    })

    return thread.id
  }

  async #record(
    trigger: Trigger,
    input: { readonly event: TriggerEvent; readonly dedupeKey: string },
    status: TriggerRunStatus,
    extra: { readonly message?: string; readonly error?: string | null },
  ): Promise<TriggerRun | undefined> {
    const run = await this.#repository.recordRun({
      triggerId: trigger.id,
      dedupeKey: input.dedupeKey,
      status,
      event: { ...input.event },
      message: extra.message ?? '',
    })
    if (run === undefined) return undefined
    if (status === 'skipped') {
      await this.#repository.finishRun(run.id, { status, error: extra.error ?? 'the trigger did not fire' })
    }

    return run
  }

  /** The next due time this kind has after `now`; `undefined` for a trigger a clock does not drive. */
  #nextDueOf(trigger: Trigger, now: Date): Date | null {
    if (trigger.kind === 'poll') return new Date(now.getTime() + pollMinutesOf(trigger.config) * 60_000)
    if (trigger.kind !== 'schedule') return null
    const expression = trigger.config['cron']
    const zone = trigger.config['tz'] ?? 'UTC'
    if (expression === undefined) return null

    return nextFire(expression, zone, now) ?? null
  }

  /** Close the runs a previous process left in flight: their message may already have been submitted, so they are not retried. */
  async #sweep(): Promise<void> {
    const unfinished = await this.#repository.unfinishedRuns()
    for (const run of unfinished) {
      await this.#repository.finishRun(run.id, {
        status: 'failed',
        error: 'the backend restarted while this run was in flight',
      })
    }
  }

  #unknownAgent(id: string): AppError {
    return new AppError(`the agent ${id} does not exist`, { statusCode: 400, code: 'TRIGGER_AGENT_INVALID' })
  }

  /** Resolve each trigger's agent once per list, so the panel can print a name instead of an id. */
  async #views(triggers: readonly Trigger[]): Promise<TriggerView[]> {
    const ids = [...new Set(triggers.map((trigger) => trigger.agentId))]
    const names = new Map<string, string>()
    await Promise.all(
      ids.map(async (id) => {
        const agent = await this.#options.readAgent(id)
        if (agent !== undefined) names.set(id, agent.name)
      }),
    )

    return triggers.map((trigger) => ({
      id: trigger.id,
      projectId: trigger.projectId,
      environmentId: trigger.environmentId,
      agentId: trigger.agentId,
      agentName: names.get(trigger.agentId) ?? null,
      name: trigger.name,
      description: trigger.description,
      kind: trigger.kind,
      config: trigger.config,
      messageTemplate: trigger.messageTemplate,
      target: trigger.target,
      threadId: trigger.threadId,
      enabled: trigger.enabled,
      createdByAgentId: trigger.createdByAgentId,
      hasSecret: trigger.hasSecret,
      nextDueAt: trigger.nextDueAt,
      createdAt: trigger.createdAt,
      updatedAt: trigger.updatedAt,
    }))
  }

  readonly #runView = (run: TriggerRun): TriggerRunView => ({
    id: run.id,
    triggerId: run.triggerId,
    status: run.status,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    threadId: run.threadId,
    message: run.message,
    error: run.error,
    summary: summaryOf(run.event),
  })
}
