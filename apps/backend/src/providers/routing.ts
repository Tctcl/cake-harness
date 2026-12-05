/** How one tier of a model's route picks its account. */
export type RouteStrategy = 'single' | 'failover' | 'round-robin'

/** One tier: a strategy and the accounts it may spend, in the order its strategy reads them. */
export interface RouteTier {
  readonly strategy: RouteStrategy
  readonly accountIds: readonly string[]
}

/** A model's routing, stored only when the user changed it: no rows means the default below. */
export interface ModelRoute {
  readonly modelKey: string
  readonly tiers: readonly RouteTier[]
}

/** What routing knows about one account's allowance. `unknown` is usable, it is just not proof of anything. */
export interface QuotaState {
  readonly accountId: string
  readonly state: 'ok' | 'exhausted' | 'unknown'
  /** When the exhausted window opens again; a time in the past is an account that is usable again. */
  readonly resetsAt: Date | null
}

/** One account a call may be made with, and the tier that chose it. */
export interface RouteAttempt {
  readonly accountId: string
  readonly tier: number
}

/** The whole decision of one model call, so the caller can say what happened without asking again. */
export interface Routing {
  readonly attempts: readonly RouteAttempt[]
  /** `extra-usage`: every account is exhausted and one is tried anyway, because a plan may still honour it. */
  readonly mode: 'normal' | 'extra-usage' | 'exhausted'
  /** The earliest reset among the accounts that made this model unusable, for the refusal's sentence. */
  readonly resetsAt: Date | null
}

/**
 * Clock skew tolerated when reading `resets_at`: an account whose window expired a minute ago is usable, whatever the two
 * clocks say. pi-ai's own OAuth skew is five minutes; a minute is enough for a quota stamp.
 */
export const SKEW_MS = 60_000

/**
 * The route a model has when nobody edited it: one failover tier over every account that offers it, in the order the
 * accounts were added. Stable across restarts and predictable before anyone opens the sheet.
 */
export const defaultRoute = (modelKey: string, accountIds: readonly string[]): ModelRoute => ({
  modelKey,
  tiers: accountIds.length === 0 ? [] : [{ strategy: 'failover', accountIds: [...accountIds] }],
})

const live = (accountId: string, quota: ReadonlyMap<string, QuotaState>, now: Date): boolean => {
  const state = quota.get(accountId)
  if (state === undefined || state.state !== 'exhausted') return true
  if (state.resetsAt === null) return false

  return state.resetsAt.getTime() <= now.getTime() + SKEW_MS
}

/** Where a round-robin tier starts: after the account it picked last time, wrapping. */
const rotated = (accountIds: readonly string[], previous: string | undefined): readonly string[] => {
  if (previous === undefined) return accountIds
  const at = accountIds.indexOf(previous)
  if (at === -1) return accountIds

  return [...accountIds.slice(at + 1), ...accountIds.slice(0, at + 1)]
}

export interface RouteInput {
  readonly route: ModelRoute
  readonly quota: ReadonlyMap<string, QuotaState>
  readonly now: Date
  /** The account each round-robin tier picked last time, by `${modelKey}:${tier}`. */
  readonly pointers?: Readonly<Record<string, string>>
  /** Accounts whose last refusal is still inside the Extra-Usage backoff, so they are not spent a second time. */
  readonly backedOff?: ReadonlySet<string>
  /**
   * Accounts a call is about to wait a throttle out. They are skipped rather than tried: the provider asked for a pause,
   * and a request sent anyway is the one that keeps the pause going.
   */
  readonly paused?: ReadonlySet<string>
}

/**
 * The accounts one model call is tried on, in order.
 *
 * A tier is consulted only while an earlier one has no live account: the first tier with one emits its attempts and the
 * walk stops, so a later tier never pays for a call the earlier one could have. `single` is a tier of one and advances
 * exactly like a dead failover tier — "this account only" means "no other account in *this* tier", which is what the UI
 * says. When no tier has a live account the call is not refused outright: one Extra-Usage attempt is emitted, because a
 * plan may still honour a request past its reported allowance, unless that account is inside the refusal backoff.
 */
export const route = (input: RouteInput): Routing => {
  const { route: modelRoute, quota, now, pointers = {}, backedOff, paused } = input

  for (const [tier, entry] of modelRoute.tiers.entries()) {
    const liveAccounts = entry.accountIds.filter(
      (accountId) => paused?.has(accountId) !== true && live(accountId, quota, now),
    )
    if (liveAccounts.length === 0) {
      // A `single` tier is a wall, not a preference: when its one account is out, the call stops with the reason instead of
      // quietly moving to the next tier, which is what "this account only" asked for.
      if (entry.strategy === 'single') {
        const only = entry.accountIds[0]
        const resetsAt = only === undefined ? null : (quota.get(only)?.resetsAt ?? null)

        return { attempts: [], mode: 'exhausted', resetsAt }
      }

      continue
    }

    const accounts =
      entry.strategy === 'round-robin' ? rotated(liveAccounts, pointers[`${modelRoute.modelKey}:${tier}`]) : liveAccounts

    return {
      attempts: accounts.map((accountId) => ({ accountId, tier })),
      mode: 'normal',
      resetsAt: null,
    }
  }

  // The refusal's sentence and the extra-usage candidate read the same list, and an account inside the refusal backoff
  // still counts for the wait it names: it is blocked, whoever asked.
  const blocked = modelRoute.tiers.flatMap((entry) =>
    entry.accountIds.flatMap((accountId) => {
      const state = quota.get(accountId)
      if (state === undefined || state.state !== 'exhausted') return []

      return [{ accountId, tier: 0, resetsAt: state.resetsAt }]
    }),
  )
  // An account inside its refusal backoff, or one the call is about to wait a throttle out, is not spent for an
  // Extra-Usage attempt either: the answer would be the same refusal, and it would keep the provider's pause going.
  const exhausted = blocked.filter(
    (entry) => backedOff?.has(entry.accountId) !== true && paused?.has(entry.accountId) !== true,
  )
  const earliest = blocked
    .map((entry) => entry.resetsAt)
    .filter((entry): entry is Date => entry !== null)
    .sort((left, right) => left.getTime() - right.getTime())[0]

  // The account that ran out most recently is the likeliest to have its plan's own extra usage left, which `resets_at`
  // approximates: the later its window opens, the later it was spent. An unknown reset is tried last.
  const candidate = [...exhausted].sort((left, right) => (right.resetsAt?.getTime() ?? 0) - (left.resetsAt?.getTime() ?? 0))[0]
  if (candidate === undefined) return { attempts: [], mode: 'exhausted', resetsAt: earliest ?? null }

  return { attempts: [{ accountId: candidate.accountId, tier: candidate.tier }], mode: 'extra-usage', resetsAt: earliest ?? null }
}

/** The pointer a round-robin tier keeps after a pick: the account it serves the call with, not the last one it skipped. */
export const pointerAfter = (
  pointers: Readonly<Record<string, string>>,
  modelKey: string,
  tier: number,
  accountId: string,
): Readonly<Record<string, string>> => ({ ...pointers, [`${modelKey}:${tier}`]: accountId })
