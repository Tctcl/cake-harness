import { AppError } from '../errors.js'
import type { AgentSpend, ModelSpend, SpendTotals } from './accounting.js'
import { monthStart, totalsOf } from './accounting.js'
import type { BudgetAssessment, MonthSpend, WorkspaceBudget } from './budget.js'
import { assessBudget } from './budget.js'
import type { MeterReader, MeterReport } from './meters.js'
import type { UsageRepository } from './usage-repository.js'

/** What one workspace spent this month, split the two ways a reader asks for it, plus where its cap stands. */
export interface WorkspaceUsage {
  readonly workspaceId: string
  /** The first instant of the month the figures count, so a panel can say "since" instead of guessing. */
  readonly since: string
  readonly totals: SpendTotals
  readonly models: readonly ModelSpend[]
  readonly agents: readonly AgentSpend[]
  readonly budget: WorkspaceBudget | null
  readonly assessment: BudgetAssessment
  /**
   * The subscription allowances behind the keys this workspace may spend, read now rather than stored. Empty for a
   * workspace with no subscription key, and `unread` counts the keys that could not be asked.
   */
  readonly allowance: MeterReport
}

export interface UsageApi {
  /** One workspace's month: totals, per model, per agent and its cap. `WORKSPACE_NOT_FOUND` for somebody else's. */
  workspace(workspaceId: string): Promise<WorkspaceUsage>
  /** Replace the cap, or clear it with `null`; the answer is the read that follows. */
  setBudget(workspaceId: string, budget: WorkspaceBudget | null): Promise<WorkspaceUsage>
  /** One workspace's month, for the decision to admit a turn: the same figures without the grouping. */
  month(workspaceId: string): Promise<{ readonly since: Date; readonly totals: SpendTotals; readonly assessment: BudgetAssessment }>
}

export interface UsageApiOptions {
  readonly ownerId: string
  readonly usage: UsageRepository
  /** The clock the month is measured on, so a test is not at the mercy of the wall clock. */
  readonly now?: (() => Date) | undefined
  /** Absent in suites that do not care about the plan's windows: then nothing is read and nothing is claimed. */
  readonly meters?: MeterReader | undefined
}

/** A workspace that is unknown and one that is somebody else's are one answer, because the rows cannot tell them apart. */
const notFound = (): AppError => new AppError('workspace not found', { statusCode: 404, code: 'WORKSPACE_NOT_FOUND' })

/** The cap must be a positive number: a zero or negative ceiling would refuse every turn it was set to allow. */
export const parseBudget = (kind: unknown, limit: unknown): WorkspaceBudget | null => {
  if (kind === null || kind === undefined) return null
  if (kind !== 'usd' && kind !== 'tokens') {
    throw new AppError('a budget is in dollars or in tokens', { statusCode: 400, code: 'BUDGET_KIND_INVALID' })
  }
  if (typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0) {
    throw new AppError('a budget needs a positive limit', { statusCode: 400, code: 'BUDGET_LIMIT_INVALID' })
  }

  return { kind, limit }
}

/** The month's spend in the two units a cap may be written in. */
const monthSpendOf = (totals: SpendTotals): MonthSpend => ({ tokens: totals.billedTokens, costUsd: totals.costUsd })

export const createUsageApi = (options: UsageApiOptions): UsageApi => {
  const { ownerId, usage } = options
  const now = options.now ?? ((): Date => new Date())

  /** The month's figures for one workspace, refusing one that is unknown or another owner's. */
  const figures = async (workspaceId: string): Promise<{
    readonly since: Date
    readonly budget: WorkspaceBudget | null
    readonly models: readonly ModelSpend[]
    readonly agents: readonly AgentSpend[]
    readonly totals: SpendTotals
    readonly assessment: BudgetAssessment
  }> => {
    const since = monthStart(now())
    const [owned, budget, spend] = await Promise.all([
      usage.owned(ownerId, workspaceId),
      usage.budgetOf(workspaceId),
      usage.spend(workspaceId, since),
    ])
    if (!owned) throw notFound()

    const totals = totalsOf(spend.models)

    return {
      since,
      budget,
      models: spend.models,
      agents: spend.agents,
      totals,
      assessment: assessBudget(budget, monthSpendOf(totals)),
    }
  }

  const view = async (workspaceId: string): Promise<WorkspaceUsage> => {
    const [read, allowance] = await Promise.all([
      figures(workspaceId),
      options.meters === undefined ? undefined : options.meters.of(workspaceId),
    ])

    return {
      workspaceId,
      since: read.since.toISOString(),
      totals: read.totals,
      models: read.models,
      agents: read.agents,
      budget: read.budget,
      assessment: read.assessment,
      allowance: allowance ?? { credentials: [], unread: 0 },
    }
  }

  return {
    workspace: view,

    async setBudget(workspaceId: string, budget: WorkspaceBudget | null) {
      const written = await usage.setBudget(ownerId, workspaceId, budget)
      if (!written) throw notFound()

      return view(workspaceId)
    },

    async month(workspaceId: string) {
      const read = await figures(workspaceId)

      return { since: read.since, totals: read.totals, assessment: read.assessment }
    },
  }
}
