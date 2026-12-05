import type { EntryRecord } from '@earendil-works/pi-durable'
import type { Usage } from '@earendil-works/pi-ai'

/**
 * What one model call cost, read from the usage the provider reported for it.
 *
 * Everything here is derived from the durable transcript alone, which is the one place a call's own numbers exist: the
 * conversation's usage document is a running total per model and cannot say which entry spent what. A row therefore
 * carries what the response said at the time, and nothing is recomputed later — a price change must not rewrite last
 * month's bill.
 */
export interface CallSpend {
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
  /** The request's size: input plus both cache sides, which is what a context window is measured against. */
  readonly tokens: number
  /** `input + output + cacheRead + cacheWrite`: the sum pi-ai reports as `totalTokens`, and the unit a token budget counts. */
  readonly billedTokens: number
  /** Reasoning tokens, when the provider reports them; a subset of `output`, never added to it. */
  readonly reasoning: number | null
  /** The cost the catalog arithmetic produced, or `null` when nothing could price the call. */
  readonly costUsd: number | null
}

/** One model call as it is stored: the ledger's unit, and the row a replay must not duplicate. */
export interface UsageCall extends CallSpend {
  /** The durable conversation the call belongs to, as a number (the log's own id space). */
  readonly conversationId: number
  readonly entryId: number
  /** 1-based position of the assistant message inside its entry; an entry is immutable, so this is stable. */
  readonly callIndex: number
  readonly provider: string
  readonly model: string
  /** When the answer was stamped, so a row says when it happened rather than when it was written. */
  readonly at: Date
  /** `null` for a call that is not attributed to a project, which is then not stored. */
  readonly projectId: string | null
  /** The agent that answered, as the project's row names it. */
  readonly agentId: string | null
  /** The account that paid, read from the provider id the committed message carries. */
  readonly accountId: string | null
  /** True when the figure is the equivalent API price of a subscription that does not bill per token. */
  readonly estimated: boolean
  /** How many accounts the call was refused by before the one that answered. */
  readonly failovers: number
  /** What each refused attempt was: never replayed into a prompt, only read by accounting. */
  readonly attempts: readonly CallAttempt[]
}

/** One discarded attempt of a call: which account, what it answered, and how long it took. */
export interface CallAttempt {
  readonly accountId: string
  readonly status: number | null
  readonly ms: number
  readonly detail: string | null
}

/**
 * A call is priced when the response carried a cost. A zero total is not "free": it is the arithmetic of a model the
 * catalog cannot price, and the UI shows tokens without a dollar figure rather than inventing `$0`.
 */
export const isPriced = (usage: Usage): boolean => usage.cost.total > 0 || usage.cost.totalFromProvider === true

const spendOf = (usage: Usage): CallSpend => {
  const cacheRead = usage.cacheRead
  const cacheWrite = usage.cacheWrite

  return {
    input: usage.input,
    output: usage.output,
    cacheRead,
    cacheWrite,
    tokens: usage.input + cacheRead + cacheWrite,
    billedTokens: usage.totalTokens > 0 ? usage.totalTokens : usage.input + usage.output + cacheRead + cacheWrite,
    reasoning: usage.reasoning ?? null,
    costUsd: isPriced(usage) ? usage.cost.total : null,
  }
}

/**
 * The spend of one transcript entry: one call per assistant message, numbered by its position in the entry. A user,
 * system or tool-result entry answers nothing and therefore costs nothing.
 */
export const callsOfEntry = (entry: EntryRecord): { readonly callIndex: number; readonly provider: string; readonly model: string; readonly spend: CallSpend; readonly at: Date }[] =>
  (entry.model ?? []).flatMap((message, index) =>
    message.role === 'assistant'
      ? [{
          callIndex: index + 1,
          provider: message.provider,
          model: message.model,
          spend: spendOf(message.usage),
          at: new Date(message.timestamp),
        }]
      : [],
  )

/**
 * What the transcript line under an answer shows: the answer's own tokens and what they cost. Narrower than a ledger
 * row on purpose — the pane prints three numbers, and a frame that carried the cache split for every turn would be
 * paying for detail nothing renders.
 */
export interface TurnSpend {
  readonly input: number
  readonly output: number
  readonly billedTokens: number
  /** `null` when nothing could price the call, which is not the same as free. */
  readonly costUsd: number | null
}

/** The turn line's numbers, or `undefined` for a message the provider reported no usage for. */
export const turnSpendOf = (usage: Usage | undefined): TurnSpend | undefined => {
  if (usage === undefined) return undefined

  const spend = spendOf(usage)

  return {
    input: spend.input,
    output: spend.output,
    billedTokens: spend.billedTokens,
    costUsd: spend.costUsd,
  }
}

/** The first instant of the month a timestamp falls in, in UTC: the window a monthly budget counts. */
export const monthStart = (at: Date): Date => new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1))

/** One model's share of a project's spend, summed by the database. */
export interface ModelSpend {
  readonly provider: string
  readonly model: string
  readonly calls: number
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
  /** `input + output + cacheRead + cacheWrite` over the calls in the group. */
  readonly billedTokens: number
  readonly costUsd: number
  /** How much of `costUsd` is an estimate rather than a price the provider itself stated. */
  readonly estimatedCostUsd: number
  /** Calls the catalog could price; `calls - pricedCalls` were counted in tokens only. */
  readonly pricedCalls: number
}

/** One provider account's share of the month, as the ledger attributes it. */
export interface AccountSpend {
  readonly accountId: string
  readonly provider: string
  readonly label: string
  readonly calls: number
  readonly costUsd: number
  /** How much of `costUsd` is the equivalent API price of a subscription rather than a bill. */
  readonly estimatedCostUsd: number
  readonly pricedCalls: number
}

/** One agent's share of a project's spend. A sub agent's child conversation counts for that sub agent. */
export interface AgentSpend extends Omit<ModelSpend, 'provider' | 'model'> {
  readonly agentId: string | null
  readonly name: string | null
}

/** Every line of a grouped spend, added up: what a project spent this month. */
export type SpendTotals = Omit<ModelSpend, 'provider' | 'model'>

/**
 * The totals of a grouped spend. Summed here rather than by a second query, so the total a panel shows is the sum of the
 * rows under it by construction — two numbers that disagree are worse than one that is missing.
 */
export const totalsOf = (groups: readonly Omit<ModelSpend, 'provider' | 'model'>[]): SpendTotals =>
  groups.reduce<SpendTotals>(
    (total, group) => ({
      calls: total.calls + group.calls,
      input: total.input + group.input,
      output: total.output + group.output,
      cacheRead: total.cacheRead + group.cacheRead,
      cacheWrite: total.cacheWrite + group.cacheWrite,
      billedTokens: total.billedTokens + group.billedTokens,
      costUsd: total.costUsd + group.costUsd,
      estimatedCostUsd: total.estimatedCostUsd + group.estimatedCostUsd,
      pricedCalls: total.pricedCalls + group.pricedCalls,
    }),
    {
      calls: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      billedTokens: 0,
      costUsd: 0,
      estimatedCostUsd: 0,
      pricedCalls: 0,
    },
  )
