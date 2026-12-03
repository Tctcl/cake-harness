/**
 * A workspace's monthly ceiling, and what the month so far has used of it.
 *
 * Two kinds, because the two billing shapes in `docs/providers.md` cannot be added together: a metered key spends
 * dollars at list price, and the same money buys different amounts of a subscription's allowance, so a cap is written in
 * one unit and only ever compared against its own unit.
 */
export type BudgetKind = 'usd' | 'tokens'

export interface WorkspaceBudget {
  readonly kind: BudgetKind
  /** Dollars for `usd`, tokens for `tokens`. Always positive: a zero cap would refuse every turn. */
  readonly limit: number
}

/** What the month has used, in both units. `tokens` is input + output + both cache sides, as pi-ai totals them. */
export interface MonthSpend {
  readonly tokens: number
  readonly costUsd: number
}

/** How close the month is to its cap. `none` means the workspace has no cap, never that it is at zero. */
export type BudgetLevel = 'none' | 'ok' | 'warn' | 'exceeded'

export const BUDGET_WARN_SHARE = 0.8

export interface BudgetAssessment {
  readonly level: BudgetLevel
  /** The unit the cap is written in; `null` only with no cap. */
  readonly kind: BudgetKind | null
  readonly limit: number | null
  /** What the month used of that unit. */
  readonly used: number
  /** `used / limit`, clamped to 0..1; `null` without a cap so a bar has nothing to draw. */
  readonly share: number | null
}

/** The unit a cap counts: a dollar budget reads dollars, a token budget reads tokens. */
const usedOf = (kind: BudgetKind, spend: MonthSpend): number => (kind === 'usd' ? spend.costUsd : spend.tokens)

/**
 * Where the workspace stands. Reaching the cap is `exceeded` and refuses a new turn; `>= 80 %` warns and refuses
 * nothing. A run already in flight is never touched by this decision — the caller only asks before admitting a turn.
 */
export const assessBudget = (
  budget: WorkspaceBudget | null,
  spend: MonthSpend,
): BudgetAssessment => {
  if (budget === null) {
    return { level: 'none', kind: null, limit: null, used: 0, share: null }
  }

  const used = usedOf(budget.kind, spend)
  const share = budget.limit <= 0 ? 1 : Math.min(Math.max(used / budget.limit, 0), 1)
  const level: BudgetLevel = budget.limit > 0 && used >= budget.limit
    ? 'exceeded'
    : budget.limit > 0 && used >= budget.limit * BUDGET_WARN_SHARE
      ? 'warn'
      : 'ok'

  return { level, kind: budget.kind, limit: budget.limit, used, share }
}

/** Whether a turn may start: the cap is not reached, or the caller asked for this one turn anyway. */
export const admitsTurn = (assessment: BudgetAssessment): boolean => assessment.level !== 'exceeded'

/** `$12.40 of $20.00`, or `1,240,000 of 2,000,000 tokens`: the figure a refusal is written with. */
export const describeBudget = (assessment: BudgetAssessment): string => {
  const used = assessment.kind === 'usd' ? `$${assessment.used.toFixed(2)}` : assessment.used.toLocaleString('en-US')
  const limit = assessment.kind === 'usd'
    ? `$${(assessment.limit ?? 0).toFixed(2)}`
    : `${(assessment.limit ?? 0).toLocaleString('en-US')} tokens`

  return `${used} of ${limit}`
}
