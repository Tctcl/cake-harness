import type { QuotaState } from './routing.js'
import type { Refusal } from './quota.js'
import { RATE_LIMIT_RESET_MS } from './quota.js'

/**
 * Waiting out a throttle instead of refusing the call.
 *
 * A provider that answers `429 rate_limit_error` with a reset forty-five seconds away has not spent the plan's allowance —
 * it asked for a pause. The router therefore waits for that reset and routes again, which is what lets six sessions that
 * were throttled together all answer instead of all dying.
 *
 * Three limits keep the wait honest: only a reset this close is worth waiting for, one call never sits longer than
 * `WAIT_CAP_MS` in total, and it never spends more than `WAIT_ROUNDS` rounds doing it. Past any of them the failure is the
 * person's to see, in the words of whatever stood in the way.
 */

/** The longest one call will sit and wait for throttles before it refuses. */
export const WAIT_CAP_MS = 5 * 60_000

/** Rounds of wait→retry. A throttle that has not lifted in ten tries is a refusal, not a wait. */
export const WAIT_ROUNDS = 10

/** Spread over the sessions that were throttled together, so they do not retry in lockstep and throttle each other again. */
export const WAIT_JITTER_MS = 1_000

/**
 * Whether a refusal should be read as a throttle: the provider named one, or — when all this call knows is a stored reset
 * — that reset is close enough that waiting is the answer. A quota observation is never a throttle, whatever its reset.
 */
export const isThrottle = (input: {
  readonly refusal: Refusal | null
  readonly resetsAt: Date | null
  readonly now: Date
}): boolean => {
  const { refusal, resetsAt, now } = input
  if (refusal === 'rate-limit') return true
  if (refusal === 'quota' || resetsAt === null) return false

  return resetsAt.getTime() - now.getTime() <= RATE_LIMIT_RESET_MS
}

/**
 * How long this call should wait for the throttle it is looking at, or `undefined` when waiting is not the answer.
 *
 * The wait is the reset plus a jitter, so sessions refused together come back a little apart. It is refused when the reset
 * is further than `RATE_LIMIT_RESET_MS`, when the rounds are spent, or when the wait would take the call past its cap.
 */
export const waitFor = (input: {
  readonly refusal: Refusal | null
  readonly resetsAt: Date | null
  readonly now: Date
  /** How long this call has already waited, across its rounds. */
  readonly waited: number
  /** How many wait→retry rounds it has already spent. */
  readonly round: number
}): number | undefined => {
  const { resetsAt, now, waited, round } = input
  if (round >= WAIT_ROUNDS) return undefined
  if (!isThrottle({ refusal: input.refusal, resetsAt, now }) || resetsAt === null) return undefined

  const wait = Math.max(0, resetsAt.getTime() - now.getTime()) + 1 + Math.floor(Math.random() * WAIT_JITTER_MS)
  if (waited + wait > WAIT_CAP_MS) return undefined

  return wait
}

/**
 * The accounts a call must not spend again while their reset is a throttle it is about to wait out: an Extra-Usage attempt
 * on a 45-second pause is exactly the request that made six sessions throttle each other in the first place.
 */
export const throttledAccounts = (quota: ReadonlyMap<string, QuotaState>, now: Date): ReadonlySet<string> =>
  new Set(
    [...quota.entries()]
      .filter(
        ([, state]) =>
          state.state === 'exhausted' &&
          // A window whose reset has passed is open, and one that was never named says nothing: neither is a pause.
          state.resetsAt !== null &&
          state.resetsAt.getTime() > now.getTime() &&
          isThrottle({ refusal: null, resetsAt: state.resetsAt, now }),
      )
      .map(([accountId]) => accountId),
  )

/**
 * Sleeps for `ms`, or until `signal` aborts: a stopped run must not wait out a throttle, and the caller checks the signal
 * once this resolves to end its call as aborted rather than as a refusal.
 */
export const pause = (ms: number, signal?: AbortSignal | undefined): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve()

      return
    }

    const done = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    // `done` only runs from the timer it clears, or from a listener added once that timer exists.
    const timer = setTimeout(done, ms)
    signal?.addEventListener('abort', done, { once: true })
  })
