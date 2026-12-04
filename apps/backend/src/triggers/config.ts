import { randomBytes } from 'node:crypto'

import { AppError } from '../errors.js'
import { nextFire } from './schedule.js'
import type { TriggerConfig, TriggerKind, TriggerTarget } from './repository.js'

/** A cron expression plus the zone it means; both are required, because `0 6 * * *` means nothing without one. */
export const SCHEDULE_CRON = 'cron'
export const SCHEDULE_TZ = 'tz'

/** The only poller v1 has. */
export const POLL_SOURCE = 'source'
export const POLL_REPO = 'repo'
export const POLL_INTERVAL_MINUTES = 'intervalMinutes'
export const GITHUB_RELEASES = 'github-releases'

/** How often a poll runs when the trigger does not say; upstream releases are not a minute-by-minute thing. */
export const DEFAULT_POLL_MINUTES = 360
export const MIN_POLL_MINUTES = 5
export const MAX_POLL_MINUTES = 24 * 60

export const MAX_NAME_LENGTH = 80
export const MAX_TEMPLATE_LENGTH = 8000
export const MAX_DESCRIPTION_LENGTH = 500

const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/u

const invalid = (message: string): AppError => new AppError(message, { statusCode: 400, code: 'TRIGGER_INVALID' })

/** The secret a webhook is created with, when the caller did not bring one of its own. */
export const generateSecret = (): string => randomBytes(32).toString('base64url')

export interface ConfigOutcome {
  /** What to store in `config`: everything except the secret, which gets a column of its own. */
  readonly config: TriggerConfig
  /** A webhook's secret in the clear, for the caller to seal; absent when the trigger is not a webhook. */
  readonly secret?: string | undefined
  /** When this trigger is next due, for the two kinds a clock drives. */
  readonly nextDueAt: Date | null
}

/**
 * Check a kind's configuration and work out when it is next due.
 *
 * Every value is a string, because that is what the column holds and what an HTML form sends. The validation is here
 * rather than in a route so the agent tool and the HTTP API refuse the same things for the same reasons.
 */
export const validateConfig = (
  kind: TriggerKind,
  raw: TriggerConfig,
  now: Date,
  /** A secret the caller already has, which a webhook keeps rather than replacing when it is edited. */
  existingSecret?: string | undefined,
): ConfigOutcome => {
  if (kind === 'webhook') {
    const secret = raw['secret'] !== undefined && raw['secret'] !== '' ? raw['secret'] : (existingSecret ?? generateSecret())
    if (existingSecret !== undefined && raw['secret'] === undefined) return { config: {}, secret: undefined, nextDueAt: null }

    return { config: {}, secret, nextDueAt: null }
  }

  if (kind === 'schedule') {
    const cron = (raw[SCHEDULE_CRON] ?? '').trim()
    const tz = (raw[SCHEDULE_TZ] ?? 'UTC').trim()
    if (cron === '') throw invalid('a schedule needs a cron expression')
    let next: Date | undefined
    try {
      next = nextFire(cron, tz, now)
    } catch (error) {
      throw invalid(error instanceof Error ? error.message : String(error))
    }
    if (next === undefined) throw invalid('that cron expression does not come round again')

    return { config: { [SCHEDULE_CRON]: cron, [SCHEDULE_TZ]: tz }, nextDueAt: next }
  }

  const source = (raw[POLL_SOURCE] ?? GITHUB_RELEASES).trim()
  if (source !== GITHUB_RELEASES) throw invalid(`"${source}" is not a source Cake polls; only ${GITHUB_RELEASES} is`)
  const repo = (raw[POLL_REPO] ?? '').trim()
  if (!REPOSITORY.test(repo)) throw invalid('a poller needs a repository as owner/name')
  const minutes = Number(raw[POLL_INTERVAL_MINUTES] ?? DEFAULT_POLL_MINUTES)
  if (!Number.isInteger(minutes) || minutes < MIN_POLL_MINUTES || minutes > MAX_POLL_MINUTES) {
    throw invalid(`the interval must be a whole number of minutes between ${String(MIN_POLL_MINUTES)} and ${String(MAX_POLL_MINUTES)}`)
  }

  return {
    config: { [POLL_SOURCE]: source, [POLL_REPO]: repo, [POLL_INTERVAL_MINUTES]: String(minutes) },
    nextDueAt: new Date(now.getTime() + minutes * 60_000),
  }
}

/** The interval a poller runs at, defaulted, so the ticker and the editor agree. */
export const pollMinutesOf = (config: TriggerConfig): number => {
  const minutes = Number(config[POLL_INTERVAL_MINUTES] ?? DEFAULT_POLL_MINUTES)

  return Number.isInteger(minutes) && minutes >= MIN_POLL_MINUTES ? minutes : DEFAULT_POLL_MINUTES
}

/** The repository a poller watches. */
export const pollRepoOf = (config: TriggerConfig): string => config[POLL_REPO] ?? ''

/**
 * What a caller may send for an editable trigger. `secret` is deliberately absent: a webhook's secret is generated,
 * replaced or left alone, never echoed back, and only ever handed out once when it is created.
 */
export interface TriggerWrite {
  readonly name: string
  readonly description?: string | undefined
  readonly kind: TriggerKind
  readonly config?: TriggerConfig | undefined
  readonly messageTemplate: string
  readonly target?: TriggerTarget | undefined
  readonly threadId?: string | null | undefined
  readonly projectId?: string | null | undefined
  readonly environmentId?: string | null | undefined
  readonly agentId: string
  readonly enabled?: boolean | undefined
  readonly rotateSecret?: boolean | undefined
}

/** The fields every trigger needs, checked once so both the HTTP route and the agent tool share one answer. */
export const validateWrite = (input: TriggerWrite): TriggerWrite => {
  const name = input.name.trim()
  if (name === '') throw invalid('a trigger needs a name')
  if (name.length > MAX_NAME_LENGTH) throw invalid(`a name is at most ${String(MAX_NAME_LENGTH)} characters`)
  const template = input.messageTemplate.trim()
  if (template === '') throw invalid('a trigger needs a message template')
  if (template.length > MAX_TEMPLATE_LENGTH) {
    throw invalid(`a template is at most ${String(MAX_TEMPLATE_LENGTH)} characters`)
  }
  if ((input.description ?? '').length > MAX_DESCRIPTION_LENGTH) {
    throw invalid(`a description is at most ${String(MAX_DESCRIPTION_LENGTH)} characters`)
  }
  if ((input.target ?? 'new') === 'append' && (input.threadId ?? null) === null) {
    throw invalid('an appending trigger needs the conversation it appends to')
  }

  return { ...input, name, messageTemplate: template }
}
