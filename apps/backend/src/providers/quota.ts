/** Where a quota observation came from: a plan's own meter, a response header, or a refusal. */
export type QuotaSource = 'meter' | 'header' | 'error' | 'manual'

/** The windows a provider may meter. `null` when the provider did not say. */
export type QuotaWindow = 'rolling' | 'weekly' | 'monthly' | 'requests' | 'tokens'

/** What one observation says about one account. `unknown` is usable and never proof; `ok` is proof of a live window. */
export interface QuotaObservation {
  readonly state: 'ok' | 'exhausted' | 'unknown'
  readonly window: QuotaWindow | null
  readonly resetsAt: Date | null
  readonly source: QuotaSource
  readonly detail: string | null
}

/**
 * The floor a refusal puts on an account: after a 429 with no reset hint, the router does not spend that account again for
 * fifteen minutes. Long enough not to waste a request per message, short enough that a window nobody reports is usable
 * again while the person is still at the keyboard.
 */
export const REFUSAL_BACKOFF_MS = 15 * 60_000

/** Statuses that mean "this account cannot spend now" and, unlike 401/403, may well work again on their own. */
const QUOTA_STATUSES = new Set([429, 402])

/** Header families that report a window: `anthropic-ratelimit-requests-remaining` and `x-ratelimit-remaining-requests`. */
const remainingFamily = (name: string): string | undefined => {
  const before = /-ratelimit-([a-z0-9]+)-remaining$/.exec(name)
  if (before?.[1] !== undefined) return before[1]

  return /^x-ratelimit-remaining-([a-z0-9]+)$/.exec(name)?.[1]
}

const lower = (headers: Readonly<Record<string, string>>): Record<string, string> =>
  Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]))

/**
 * A reset hint, in any of the shapes the providers use: `retry-after` in seconds or as a date, an ISO timestamp, an epoch
 * second or millisecond, or a bare duration in seconds. `undefined` when the value cannot be read as a time.
 */
export const resetTimeOf = (value: string, now: Date): Date | undefined => {
  const trimmed = value.trim()
  if (/^\d{12,}$/.test(trimmed)) return new Date(Number(trimmed))
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed)
    // An epoch second is ~1.7e9; anything smaller is a duration, which is how `retry-after` and `-reset` often arrive.
    return seconds > 1_000_000_000 ? new Date(seconds * 1000) : new Date(now.getTime() + seconds * 1000)
  }
  const asDate = new Date(trimmed)

  return Number.isNaN(asDate.getTime()) ? undefined : asDate
}

/** A window named in a header or a meter: `monthly`, `weekly`, `requests`, … `null` when it is not one of them. */
export const windowOf = (value: string | undefined): QuotaWindow | null => {
  const name = value?.toLowerCase()
  if (name === 'minute' || name === 'hourly' || name === 'rolling') return 'rolling'
  if (name === 'day' || name === 'daily' || name === 'week' || name === 'weekly') return 'weekly'
  if (name === 'month' || name === 'monthly') return 'monthly'
  if (name === 'request' || name === 'requests') return 'requests'
  if (name === 'token' || name === 'tokens') return 'tokens'

  return null
}

/**
 * What one HTTP response says about the account it was made with, or `undefined` when it says nothing worth writing.
 *
 * Per-minute buckets are not exhaustion: only a `retry-after`, a `remaining: 0` bucket or a refusal is. Everything else —
 * including a subscription that reports nothing at all — stays `unknown` rather than claiming `ok`, because "no news" is
 * not a full allowance.
 */
export const quotaOfResponse = (
  status: number,
  headers: Readonly<Record<string, string>>,
  now: Date,
): QuotaObservation | undefined => {
  const at = lower(headers)
  const retryAfter = at['retry-after'] === undefined ? undefined : resetTimeOf(at['retry-after'], now)

  if (QUOTA_STATUSES.has(status)) {
    const resetsAt = retryAfter ?? new Date(now.getTime() + REFUSAL_BACKOFF_MS)

    return {
      state: 'exhausted',
      window: null,
      resetsAt,
      source: 'error',
      detail: `the provider refused with ${status}`,
    }
  }

  // A bucket that is empty and says when it refills is exhaustion; one that is empty without a reset is not actionable.
  for (const [name, value] of Object.entries(at)) {
    const family = remainingFamily(name)
    if (family === undefined) continue
    if (!/^0+(?:\.0+)?$/.test(value.trim())) continue

    const resetHeader = at[name.replace(/remaining/i, 'reset')]
    const resetsAt = resetHeader === undefined ? retryAfter : resetTimeOf(resetHeader, now)

    return {
      state: 'exhausted',
      window: windowOf(family),
      resetsAt: resetsAt ?? new Date(now.getTime() + REFUSAL_BACKOFF_MS),
      source: 'header',
      detail: `${name}: ${value}`,
    }
  }

  if (retryAfter !== undefined) {
    return { state: 'exhausted', window: null, resetsAt: retryAfter, source: 'header', detail: 'retry-after' }
  }

  return undefined
}

/** One meter as a subscription reports it: a percentage of a window, and when that window opens again. */
export interface MeterReading {
  readonly window: QuotaWindow | null
  readonly percent: number
  readonly resetsAt: Date | null
}

/**
 * The observation a meter read produces: exhausted at 100 %, ok below it. A meter is a percentage of a plan the provider
 * computes, so it is the one source that is *exact* about a subscription — and it is only ever present for providers that
 * publish meters at all.
 */
export const quotaOfMeter = (reading: MeterReading, now: Date): QuotaObservation => ({
  state: reading.percent >= 100 ? 'exhausted' : 'ok',
  window: reading.window,
  resetsAt: reading.percent >= 100 ? (reading.resetsAt ?? new Date(now.getTime() + REFUSAL_BACKOFF_MS)) : reading.resetsAt,
  source: 'meter',
  detail: `${reading.percent}%`,
})

/** Whether an observation says the account cannot spend now. `unknown` never blocks. */
export const blocks = (observation: QuotaObservation | undefined, now: Date): boolean =>
  observation !== undefined &&
  observation.state === 'exhausted' &&
  (observation.resetsAt === null || observation.resetsAt.getTime() > now.getTime())
