/**
 * What a workspace has spent this month, and the ceiling it may set.
 *
 * The ledger behind this is written from the durable log (one row per model call) and summed by the backend, so a panel
 * reads one answer instead of adding up a transcript. `pricedCalls` is the honest part: a model the catalog cannot price
 * is in the tokens and not in the dollars, and a screen that added it as `$0` would understate the month.
 */

import { request } from './http.ts'

/** The two units a cap can be written in, matching the two billing kinds in `docs/providers.md`. */
export type BudgetKind = 'usd' | 'tokens'

export interface WorkspaceBudget {
  readonly kind: BudgetKind
  readonly limit: number
}

export interface SpendTotals {
  readonly calls: number
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
  /** `input + output + cacheRead + cacheWrite`: the unit a token budget counts. */
  readonly billedTokens: number
  readonly costUsd: number
  /** Calls the catalog could price; the rest are counted in tokens only. */
  readonly pricedCalls: number
}

export interface ModelSpend extends SpendTotals {
  readonly provider: string
  readonly model: string
}

export interface AgentSpend extends SpendTotals {
  /** Null for a call whose agent row is gone, which keeps its spend under "unknown" rather than dropping it. */
  readonly agentId: string | null
  readonly name: string | null
}

/** How close the month is to its cap. `none` means there is no cap, never that nothing was spent. */
export type BudgetLevel = 'none' | 'ok' | 'warn' | 'exceeded'

export interface BudgetAssessment {
  readonly level: BudgetLevel
  readonly kind: BudgetKind | null
  readonly limit: number | null
  /** What the month used of the cap's own unit. */
  readonly used: number
  /** `used / limit`, clamped to 0..1; null without a cap. */
  readonly share: number | null
}

export interface WorkspaceUsage {
  readonly workspaceId: string
  /** The first instant of the month the figures count, in UTC. */
  readonly since: string
  readonly totals: SpendTotals
  readonly models: readonly ModelSpend[]
  readonly agents: readonly AgentSpend[]
  readonly budget: WorkspaceBudget | null
  readonly assessment: BudgetAssessment
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

export const readWorkspaceUsage = async (workspaceId: string): Promise<WorkspaceUsage> =>
  await request<WorkspaceUsage>(`/workspaces/${workspaceId}/usage`)

/** `null` clears the cap: a workspace without one never refuses a turn. */
export const setWorkspaceBudget = async (
  workspaceId: string,
  budget: WorkspaceBudget | null,
): Promise<WorkspaceUsage> =>
  await request<WorkspaceUsage>(
    `/workspaces/${workspaceId}/usage/budget`,
    json('PUT', { kind: budget?.kind ?? null, limit: budget?.limit ?? null }),
  )
