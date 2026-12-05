/** Where a quota observation came from: a plan's own meter, a response header, or a refusal. */
export type QuotaSource = 'meter' | 'header' | 'error' | 'manual'

/** The windows a provider may meter. `null` when the provider did not say. */
export type QuotaWindow = 'rolling' | 'weekly' | 'monthly' | 'requests' | 'tokens'

/**
 * Why an account cannot be spent: `rate-limit` is the provider's own pace and lifts on its own within seconds,
 * `quota` is the plan's allowance and does not. The two are the same row and not the same problem.
 */
export type Refusal = 'rate-limit' | 'quota'

/** What one observation says about one account. `unknown` is usable and never proof; `ok` is proof of a live window. */
export interface QuotaObservation {
  readonly state: 'ok' | 'exhausted' | 'unknown'
  readonly window: QuotaWindow | null
  readonly resetsAt: Date | null
  readonly source: QuotaSource
  /** Why the account is blocked, or `null` when it is not. */
  readonly refusal: Refusal | null
  readonly detail: string | null
}

/**
 * The floor a refusal puts on an account: after a 429 with no reset hint, the router does not spend that account again for
 * fifteen minutes. Long enough not to waste a request per message, short enough that a window nobody reports is usable
 * again while the person is still at the keyboard.
 */
export const REFUSAL_BACKOFF_MS = 15 * 60_000

/**
 * A 429 with a reset this close is a throttle on the burst, not the end of the plan's allowance: it is worth waiting out,
 * and the 429s of one account were cheaper than a refusal that killed six sessions.
 */
export const RATE_LIMIT_RESET_MS = 2 * 60_000

/**
 * The block a rate limit with no reset hint leaves. Shorter than a quota's on purpose: a throttle is the provider's own
 * pace and it never blocks longer than its reset, whereas a used-up allowance must not be spent once per message.
 */
export const RATE_LIMIT_BACKOFF_MS = 60_000

/** Statuses that mean "this account cannot spend now" and, unlike 401/403, may well work again on their own. */
const QUOTA_STATUSES = new Set([429, 402])

/**
 * Wording that means the plan's allowance is gone, whatever the status says. `GoUsageLimitError` and
 * `FreeUsageLimitError` are OpenCode's own error types for it, `insufficient_quota` is OpenAI's, and `billing` is what a
 * gateway says when the account behind it has not paid.
 */
const QUOTA_TEXT = /go usage limit|free usage limit|insufficient_quota|usage[ _-]?limit|quota|allowance|out of budget|available balance|billing/i

/** Wording a throttle uses: a pace, not a plan. */
const RATE_LIMIT_TEXT = /rate[ _-]?limit|too many requests|slow down|throttl/i

/**
 * Which of the two a refusal is.
 *
 * The body wins where it names one: a provider that answered `GoUsageLimitError` is out of allowance even if its reset
 * hint is short, and a provider that said `rate_limit_error` is throttling even if its hint is long. Without a body, the
 * reset decides: a window that reopens within `RATE_LIMIT_RESET_MS` is a pace, and anything else is the plan.
 */
export const refusalKind = (input: {
  readonly status: number
  readonly body: string | null
  readonly resetsAt: Date | null
  readonly now: Date
}): Refusal => {
  const { status, body, resetsAt, now } = input
  if (status === 402) return 'quota'
  if (body !== null && QUOTA_TEXT.test(body)) return 'quota'
  if (status === 429 && body !== null && RATE_LIMIT_TEXT.test(body)) return 'rate-limit'
  if (resetsAt !== null && resetsAt.getTime() - now.getTime() <= RATE_LIMIT_RESET_MS) return 'rate-limit'

  return 'quota'
}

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
  /** The refusal's body, which is the one place a provider says whether it is throttling or charging. */
  body: string | null = null,
): QuotaObservation | undefined => {
  const at = lower(headers)
  const retryAfter = at['retry-after'] === undefined ? undefined : resetTimeOf(at['retry-after'], now)

  if (QUOTA_STATUSES.has(status)) {
    const refusal = refusalKind({ status, body, resetsAt: retryAfter ?? null, now })
    const backoff = refusal === 'rate-limit' ? RATE_LIMIT_BACKOFF_MS : REFUSAL_BACKOFF_MS

    return {
      state: 'exhausted',
      window: null,
      resetsAt: retryAfter ?? new Date(now.getTime() + backoff),
      source: 'error',
      refusal,
      detail: `the provider refused with ${status} (${refusal === 'rate-limit' ? 'rate limit' : 'allowance'})`,
    }
  }

  // A bucket that is empty and says when it refills is exhaustion; one that is empty without a reset is not actionable.
  for (const [name, value] of Object.entries(at)) {
    const family = remainingFamily(name)
    if (family === undefined) continue
    if (!/^0+(?:\.0+)?$/.test(value.trim())) continue

    const resetHeader = at[name.replace(/remaining/i, 'reset')]
    const resetsAt = resetHeader === undefined ? retryAfter : resetTimeOf(resetHeader, now)
    const refusal = refusalKind({ status, body, resetsAt: resetsAt ?? null, now })

    return {
      state: 'exhausted',
      window: windowOf(family),
      resetsAt: resetsAt ?? new Date(now.getTime() + REFUSAL_BACKOFF_MS),
      source: 'header',
      refusal,
      detail: `${name}: ${value}`,
    }
  }

  if (retryAfter !== undefined) {
    return {
      state: 'exhausted',
      window: null,
      resetsAt: retryAfter,
      source: 'header',
      refusal: refusalKind({ status, body, resetsAt: retryAfter, now }),
      detail: 'retry-after',
    }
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
  // A meter is the plan's own window: whatever its reset, a percentage of the allowance is not a throttle.
  refusal: reading.percent >= 100 ? 'quota' : null,
  detail: `${reading.percent}%`,
})

/** Whether an observation says the account cannot spend now. `unknown` never blocks. */
export const blocks = (observation: QuotaObservation | undefined, now: Date): boolean =>
  observation !== undefined &&
  observation.state === 'exhausted' &&
  (observation.resetsAt === null || observation.resetsAt.getTime() > now.getTime())
