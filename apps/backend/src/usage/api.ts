import { AppError } from '../errors.js'
import type { AgentSpend, ModelSpend, SpendTotals } from './accounting.js'
import { monthStart, totalsOf } from './accounting.js'
import type { BudgetAssessment, MonthSpend, ProjectBudget } from './budget.js'
import { assessBudget } from './budget.js'
import type { MeterReader, MeterReport } from './meters.js'
import type { UsageRepository } from './usage-repository.js'

/** What one project spent this month, split the two ways a reader asks for it, plus where its cap stands. */
export interface ProjectUsage {
  readonly projectId: string
  /** The first instant of the month the figures count, so a panel can say "since" instead of guessing. */
  readonly since: string
  readonly totals: SpendTotals
  readonly models: readonly ModelSpend[]
  readonly agents: readonly AgentSpend[]
  readonly budget: ProjectBudget | null
  readonly assessment: BudgetAssessment
  /**
   * The subscription allowances behind the keys this project may spend, read now rather than stored. Empty for a
   * project with no subscription key, and `unread` counts the keys that could not be asked.
   */
  readonly allowance: MeterReport
}

export interface UsageApi {
  /** One project's month: totals, per model, per agent and its cap. `PROJECT_NOT_FOUND` for somebody else's. */
  project(projectId: string): Promise<ProjectUsage>
  /** Replace the cap, or clear it with `null`; the answer is the read that follows. */
  setBudget(projectId: string, budget: ProjectBudget | null): Promise<ProjectUsage>
  /**
   * One project's month, for the decision to admit a turn: the same figures without the grouping. A conversation filed
   * under no project has no cap to reach, so `null` answers an empty month rather than refusing.
   */
  month(projectId: string | null): Promise<{ readonly since: Date; readonly totals: SpendTotals; readonly assessment: BudgetAssessment }>
}

export interface UsageApiOptions {
  readonly ownerId: string
  readonly usage: UsageRepository
  /** The clock the month is measured on, so a test is not at the mercy of the wall clock. */
  readonly now?: (() => Date) | undefined
  /** Absent in suites that do not care about the plan's windows: then nothing is read and nothing is claimed. */
  readonly meters?: MeterReader | undefined
}

/** A project that is unknown and one that is somebody else's are one answer, because the rows cannot tell them apart. */
const notFound = (): AppError => new AppError('project not found', { statusCode: 404, code: 'PROJECT_NOT_FOUND' })

/** The cap must be a positive number: a zero or negative ceiling would refuse every turn it was set to allow. */
export const parseBudget = (kind: unknown, limit: unknown): ProjectBudget | null => {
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

  /** The month's figures for one project, refusing one that is unknown or another owner's. */
  const figures = async (projectId: string): Promise<{
    readonly since: Date
    readonly budget: ProjectBudget | null
    readonly models: readonly ModelSpend[]
    readonly agents: readonly AgentSpend[]
    readonly totals: SpendTotals
    readonly assessment: BudgetAssessment
  }> => {
    const since = monthStart(now())
    const [owned, budget, spend] = await Promise.all([
      usage.owned(ownerId, projectId),
      usage.budgetOf(projectId),
      usage.spend(projectId, since),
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

  const view = async (projectId: string): Promise<ProjectUsage> => {
    const [read, allowance] = await Promise.all([
      figures(projectId),
      options.meters === undefined ? undefined : options.meters.of(),
    ])

    return {
      projectId,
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
    project: view,

    async setBudget(projectId: string, budget: ProjectBudget | null) {
      const written = await usage.setBudget(ownerId, projectId, budget)
      if (!written) throw notFound()

      return view(projectId)
    },

    async month(projectId: string | null) {
      if (projectId === null) {
        return {
          since: monthStart(now()),
          totals: totalsOf([]),
          assessment: assessBudget(null, { tokens: 0, costUsd: 0 }),
        }
      }
      const read = await figures(projectId)

      return { since: read.since, totals: read.totals, assessment: read.assessment }
    },
  }
}
