import { request } from './http.ts'

/**
 * The Insights tab's payload: the conversation's context over time, its spend, and the work its agents did. Every figure
 * that has an exact source — the usage a model call reports — is exact; everything derived from characters says so with
 * `estimated`, and the tab prints those with an "≈".
 */

/** What a tool call did, reduced to the classes a colour can distinguish. `model` is generation, not a tool. */
export const INSIGHTS_SEGMENT_CATEGORIES = ['model', 'shell', 'edit', 'read', 'web', 'mcp', 'other'] as const
export type InsightsSegmentCategory = (typeof INSIGHTS_SEGMENT_CATEGORIES)[number]

export type InsightsLaneKind = 'main' | 'subagent'
export type InsightsLaneStatus = 'running' | 'done' | 'failed'

export interface InsightsSegment {
  readonly kind: 'model' | 'tool'
  readonly category: InsightsSegmentCategory
  readonly name: string
  /** Epoch milliseconds. `end` equals `start` when the transcript recorded no duration. */
  readonly start: number
  readonly end: number
}

export interface InsightsLane {
  readonly id: string
  readonly name: string
  readonly kind: InsightsLaneKind
  readonly status: InsightsLaneStatus | null
  readonly segments: readonly InsightsSegment[]
}

export interface InsightsCall {
  readonly laneId: string
  readonly lane: string
  readonly index: number
  readonly at: number
  readonly provider: string
  readonly model: string
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly cost: number
  /** The size of the request this answer was given: `input + cacheRead + cacheWrite`. */
  readonly contextTokens: number
  readonly window: number | null
  readonly share: number | null
}

export interface InsightsCompaction {
  readonly at: number
  readonly reason: string | null
}

export interface InsightsTotals {
  readonly calls: number
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly cost: number
  readonly cacheHitRate: number | null
}

export interface InsightsSpend {
  readonly calls: number
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly cost: number
}

export interface InsightsModelSpend extends InsightsSpend {
  readonly provider: string
  readonly model: string
}

export interface InsightsAgentSpend extends InsightsSpend {
  readonly id: string
  readonly name: string
  readonly kind: InsightsLaneKind
}

export interface InsightsContribution {
  readonly name: string
  readonly label: string
  readonly tokens: number
  readonly share: number
}

export interface InsightsPromptSize {
  readonly system: number
  readonly tools: number
  readonly reminders: number
}

export interface InsightsContext {
  readonly tokens: number
  readonly window: number | null
  readonly share: number | null
  readonly compactionThreshold: number | null
  readonly compactionShare: number | null
  readonly prompt: InsightsPromptSize
  readonly contributions: readonly InsightsContribution[]
}

export interface InsightsToolTime {
  readonly name: string
  readonly category: Exclude<InsightsSegmentCategory, 'model'>
  readonly totalMs: number
  readonly calls: number
  readonly averageMs: number
}

export interface ThreadInsights {
  readonly context: InsightsContext | null
  readonly totals: InsightsTotals
  readonly calls: readonly InsightsCall[]
  readonly compactions: readonly InsightsCompaction[]
  readonly lanes: readonly InsightsLane[]
  readonly models: readonly InsightsModelSpend[]
  readonly agents: readonly InsightsAgentSpend[]
  readonly tools: readonly InsightsToolTime[]
  /** Whether the oldest entries were left unread to bound the work; the newest calls are always included. */
  readonly truncated: boolean
}

export const readInsights = (threadId: string): Promise<ThreadInsights> =>
  request<ThreadInsights>(`/threads/${threadId}/insights`)
