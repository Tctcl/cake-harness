import type { EntryRecord } from '@earendil-works/pi-durable'
import { CompactionEntry, ResetEntry } from '@earendil-works/pi-durable'
import type { ImageContent, JsonValue, TextContent } from '@earendil-works/pi-ai'

import { reminderOf } from './agents/turn-reminder.js'
import { estimateTokens, replaySystem } from './context-usage.js'

/**
 * Everything the Insights tab draws, derived from the transcript alone.
 *
 * The reader is about two questions: how full the context is, and what the conversation has spent. Both have one exact
 * source — the usage every assistant message carries — and everything else has to be estimated from characters, which is
 * why each estimated figure says so instead of pretending to be a measurement.
 *
 * The main conversation is read twice: its whole history, which is where the calls, the activity and the spend come from
 * (a compaction must leave the drop it caused visible), and its active context, which is what the next request carries
 * and therefore the only honest basis for "what fills the context now". Child conversations of sub agents are read the
 * same way as the history; they have no context window of their own to report.
 */

/** What a tool call did, reduced to the classes a colour can distinguish. */
export const TOOL_CATEGORIES = ['shell', 'edit', 'read', 'web', 'mcp', 'other'] as const
export type ToolCategory = (typeof TOOL_CATEGORIES)[number]

/** A lane segment is either the model writing or one tool call; the model is its own colour rather than a tool kind. */
export type SegmentCategory = 'model' | ToolCategory
export type SegmentKind = 'model' | 'tool'

export type LaneKind = 'main' | 'subagent'
export type LaneStatus = 'running' | 'done' | 'failed'

/** The lane the conversation itself runs in; a sub agent's lane id is its delegation id. */
export const MAIN_LANE_ID = 'main'

export interface InsightsSegment {
  readonly kind: SegmentKind
  readonly category: SegmentCategory
  /** The tool's name, or the model of a generation segment. */
  readonly name: string
  /** Epoch milliseconds. `end` equals `start` when the transcript never recorded a duration. */
  readonly start: number
  readonly end: number
}

export interface InsightsLane {
  readonly id: string
  readonly name: string
  readonly kind: LaneKind
  /** A sub agent's delegation status; `null` for the main lane, which is not delegated. */
  readonly status: LaneStatus | null
  readonly segments: readonly InsightsSegment[]
}

/** One model call, from the usage the provider reported for it. */
export interface InsightsCall {
  readonly laneId: string
  /** The lane's name, so a tooltip can say which agent made the call. */
  readonly lane: string
  /** 1-based position among the calls of its own lane. */
  readonly index: number
  readonly at: number
  readonly provider: string
  readonly model: string
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly cost: number
  /** `input + cacheRead + cacheWrite`: the size of the request the model was given. */
  readonly contextTokens: number
  /** The answering model's window, or `null` once it left the catalog. */
  readonly window: number | null
  /** `contextTokens / window`, or `null` without a window. Can exceed 1 on a request that overflowed. */
  readonly share: number | null
}

export interface InsightsCompaction {
  readonly at: number
  /** `manual`, `threshold` or `overflow`, as the durable entry recorded it. */
  readonly reason: string | null
}

export interface InsightsTotals {
  readonly calls: number
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly cost: number
  /** `cacheRead / (input + cacheRead + cacheWrite)`, or `null` before the first call. */
  readonly cacheHitRate: number | null
}

export interface InsightsModelSpend {
  readonly provider: string
  readonly model: string
  readonly calls: number
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly cost: number
}

export interface InsightsAgentSpend {
  readonly id: string
  readonly name: string
  readonly kind: LaneKind
  readonly calls: number
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly cost: number
}

/** One tool result in the current context, with what it costs to keep it there. */
export interface InsightsContribution {
  readonly name: string
  /** A one-line reminder of what the call was: its command, its path, or the start of its output. */
  readonly label: string
  /** Estimated tokens, from the characters of the stored result. */
  readonly tokens: number
  /** Share of the context as it stands now. */
  readonly share: number
}

/** The parts of the context that are not tool output; each is an estimate from its own characters. */
export interface InsightsPromptSize {
  readonly system: number
  readonly tools: number
  readonly reminders: number
}

/** What the context is now: the request the newest answer was given, and the room left around it. */
export interface InsightsContext {
  readonly tokens: number
  readonly window: number | null
  readonly share: number | null
  /** Where pi compacts a blocking request: the window less the room it keeps free for the answer. */
  readonly compactionThreshold: number | null
  readonly compactionShare: number | null
  readonly prompt: InsightsPromptSize
  /** The largest tool results in the context, biggest first. */
  readonly contributions: readonly InsightsContribution[]
}

export interface InsightsToolTime {
  readonly name: string
  readonly category: ToolCategory
  readonly totalMs: number
  readonly calls: number
  readonly averageMs: number
}

export interface ThreadInsights {
  /** `null` until the conversation has answered once: there is no context to describe before that. */
  readonly context: InsightsContext | null
  readonly totals: InsightsTotals
  /** Oldest first across every lane. */
  readonly calls: readonly InsightsCall[]
  readonly compactions: readonly InsightsCompaction[]
  readonly lanes: readonly InsightsLane[]
  readonly models: readonly InsightsModelSpend[]
  readonly agents: readonly InsightsAgentSpend[]
  readonly tools: readonly InsightsToolTime[]
  /** Whether the oldest entries were left unread to bound the work; the newest calls are always included. */
  readonly truncated: boolean
}

export interface InsightsLaneInput {
  readonly id: string
  readonly name: string
  readonly kind: LaneKind
  readonly status: LaneStatus | null
  readonly entries: readonly EntryRecord[]
}

export interface InsightsInput {
  /** The main conversation's transcript, oldest first. */
  readonly main: readonly EntryRecord[]
  /** The entries of the main conversation's active context: what the next request would carry. */
  readonly active: readonly EntryRecord[]
  readonly subagents: readonly InsightsLaneInput[]
  /** Context window of a model, from the provider catalog; `null` for a model that is not in it. */
  readonly windowOf: (provider: string, model: string) => number | null
  /** Room the harness keeps free for an answer; the compaction threshold sits that far below the window. */
  readonly reserveTokens: number
  readonly truncated: boolean
}

const SHELL_TOOLS = new Set(['bash', 'shell', 'exec', 'run', 'terminal', 'powershell', 'process'])
const EDIT_TOOLS = new Set(['edit', 'write', 'multi_edit', 'apply_patch', 'patch', 'create', 'delete', 'move', 'insert'])
const READ_TOOLS = new Set(['read', 'glob', 'grep', 'find', 'ls', 'list', 'search', 'cat', 'git', 'tree'])
const WEB_TOOLS = new Set(['web_fetch', 'web_search', 'fetch', 'http', 'browse', 'browser'])

/**
 * Which colour a tool wears. A name outside the four coding families is `other` rather than guessed at: MCP servers bring
 * their own names, and a prefix of `mcp` or a `server__tool` pair is the one convention there is.
 */
export const toolCategoryOf = (name: string): ToolCategory => {
  const lower = name.toLowerCase()
  if (lower.startsWith('mcp') || lower.includes('__')) return 'mcp'
  if (SHELL_TOOLS.has(lower)) return 'shell'
  if (EDIT_TOOLS.has(lower)) return 'edit'
  if (READ_TOOLS.has(lower)) return 'read'
  if (WEB_TOOLS.has(lower)) return 'web'

  return 'other'
}

const contentText = (content: string | readonly (TextContent | ImageContent)[]): string =>
  typeof content === 'string'
    ? content
    : content.map((block) => (block.type === 'text' ? block.text : '')).join('')

const compactionReasonOf = (entry: EntryRecord): string | null => {
  const data: unknown = entry.data
  if (typeof data !== 'object' || data === null || Array.isArray(data) || !('reason' in data)) return null

  return typeof data.reason === 'string' ? data.reason : null
}

const isBoundary = (entry: EntryRecord): boolean =>
  entry.kind === CompactionEntry.kind || entry.kind === ResetEntry.kind

/** The work one lane did, in order: the model writing, then the tools it called. */
const segmentsOf = (entries: readonly EntryRecord[]): InsightsSegment[] =>
  entries.flatMap((entry): InsightsSegment[] => {
    // A compaction or reset boundary is not work: it is a line the harness wrote between two rounds.
    if (isBoundary(entry)) return []

    return (entry.model ?? []).flatMap((message): InsightsSegment[] => {
      if (message.role === 'assistant') {
        return [
          {
            kind: 'model',
            category: 'model',
            name: message.model,
            start: message.timestamp,
            end: message.timestamp + (message.durationMs ?? 0),
          },
        ]
      }

      if (message.role !== 'toolResult') return []

      // A result is stamped when it was created, so its duration puts the call's start before that.
      return [
        {
          kind: 'tool',
          category: toolCategoryOf(message.toolName),
          name: message.toolName,
          start: message.timestamp - (message.durationMs ?? 0),
          end: message.timestamp,
        },
      ]
    })
  })

/** Every call one lane made, oldest first, numbered within the lane. */
const callsOf = (lane: InsightsLaneInput, windowOf: InsightsInput['windowOf']): InsightsCall[] => {
  const unnumbered = lane.entries.flatMap((entry) =>
    (entry.model ?? []).flatMap((message) => {
      if (message.role !== 'assistant') return []

      const contextTokens = message.usage.input + message.usage.cacheRead + message.usage.cacheWrite
      const window = windowOf(message.provider, message.model)

      return [
        {
          laneId: lane.id,
          lane: lane.name,
          at: message.timestamp,
          provider: message.provider,
          model: message.model,
          input: message.usage.input,
          output: message.usage.output,
          cacheRead: message.usage.cacheRead,
          cacheWrite: message.usage.cacheWrite,
          cost: message.usage.cost.total,
          contextTokens,
          window,
          share: window === null || window <= 0 ? null : contextTokens / window,
        },
      ]
    }),
  )

  return unnumbered.map((call, position) => ({ ...call, index: position + 1 }))
}

const LABEL_KEYS = ['command', 'path', 'file_path', 'pattern', 'url', 'query', 'prompt', 'name'] as const
const LABEL_LIMIT = 60

const clip = (text: string, limit: number): string =>
  text.length <= limit ? text : `${text.slice(0, limit - 1).trimEnd()}…`

const labelFromArguments = (args: JsonValue | undefined): string | null => {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return null

  for (const key of LABEL_KEYS) {
    const value = (args as Record<string, JsonValue>)[key]
    if (typeof value === 'string' && value.trim() !== '') return clip(value.trim().replace(/\s+/g, ' '), LABEL_LIMIT)
  }

  return null
}

/** What a tool result is about: its call's most telling argument, or the first line of its output when it has none. */
const labelOfResult = (
  message: { readonly toolCallId: string; readonly toolName: string; readonly content: readonly (TextContent | ImageContent)[] },
  callLabels: ReadonlyMap<string, string>,
): string => {
  const fromCall = callLabels.get(message.toolCallId)
  if (fromCall !== undefined) return fromCall

  const [first = ''] = contentText(message.content).split('\n')

  return clip(first.trim(), LABEL_LIMIT) || message.toolName
}

/** The call ids of the context's tool calls, labelled by their arguments, so a result can say what it answered. */
const callLabelsOf = (entries: readonly EntryRecord[]): Map<string, string> => {
  const labels = new Map<string, string>()

  for (const entry of entries) {
    for (const message of entry.model ?? []) {
      if (message.role !== 'assistant') continue

      for (const block of message.content) {
        if (block.type !== 'toolCall') continue

        const label = labelFromArguments(block.arguments)
        if (label !== null) labels.set(block.id, label)
      }
    }
  }

  return labels
}

/** How many tool results the "what fills the context" list shows before it becomes a transcript again. */
const MAX_CONTRIBUTIONS = 8

/** Estimated tokens of every tool result in the active context, largest first, with its share of the context now. */
const contributionsOf = (active: readonly EntryRecord[], tokensNow: number): InsightsContribution[] => {
  const callLabels = callLabelsOf(active)
  const results: InsightsContribution[] = []

  for (const entry of active) {
    for (const message of entry.model ?? []) {
      if (message.role !== 'toolResult') continue

      const tokens = estimateTokens(contentText(message.content))
      results.push({
        name: message.toolName,
        label: labelOfResult(message, callLabels),
        tokens,
        share: tokensNow <= 0 ? 0 : tokens / tokensNow,
      })
    }
  }

  return results.sort((left, right) => right.tokens - left.tokens).slice(0, MAX_CONTRIBUTIONS)
}

const promptSizeOf = (active: readonly EntryRecord[]): InsightsPromptSize => {
  const { prompt, tools } = replaySystem(active)
  const reminders = active.reduce((total, entry) => {
    const reminder = reminderOf(entry.data)

    return reminder === undefined ? total : total + estimateTokens(reminder)
  }, 0)

  return {
    system: estimateTokens(prompt),
    // A tool's schema is what dominates its size, so it is measured as the provider receives it.
    tools: tools.reduce(
      (total, tool) =>
        total + estimateTokens(JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.parameters })),
      0,
    ),
    reminders,
  }
}

const contextOf = (main: readonly InsightsCall[], active: readonly EntryRecord[], input: InsightsInput): InsightsContext | null => {
  const newest = main.at(-1)
  if (newest === undefined) return null

  const threshold =
    newest.window === null ? null : Math.max(0, newest.window - input.reserveTokens)

  return {
    tokens: newest.contextTokens,
    window: newest.window,
    share: newest.share,
    compactionThreshold: threshold,
    compactionShare: newest.window === null || threshold === null || newest.window <= 0
      ? null
      : threshold / newest.window,
    prompt: promptSizeOf(active),
    contributions: contributionsOf(active, newest.contextTokens),
  }
}

const totalsOf = (calls: readonly InsightsCall[]): InsightsTotals => {
  const totals = { calls: calls.length, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 }

  for (const call of calls) {
    totals.input += call.input
    totals.output += call.output
    totals.cacheRead += call.cacheRead
    totals.cacheWrite += call.cacheWrite
    totals.cost += call.cost
  }

  const prompted = totals.input + totals.cacheRead + totals.cacheWrite

  return { ...totals, cacheHitRate: prompted === 0 ? null : totals.cacheRead / prompted }
}

const spendKeys = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 } as const

const modelSpendOf = (calls: readonly InsightsCall[]): InsightsModelSpend[] => {
  const byModel = new Map<string, InsightsModelSpend>()

  for (const call of calls) {
    const key = `${call.provider}/${call.model}`
    const spend = byModel.get(key) ?? { provider: call.provider, model: call.model, calls: 0, ...spendKeys }
    byModel.set(key, {
      ...spend,
      calls: spend.calls + 1,
      input: spend.input + call.input,
      output: spend.output + call.output,
      cacheRead: spend.cacheRead + call.cacheRead,
      cacheWrite: spend.cacheWrite + call.cacheWrite,
      cost: spend.cost + call.cost,
    })
  }

  return [...byModel.values()].sort((left, right) => right.cost - left.cost)
}

const agentSpendOf = (lanes: readonly InsightsLane[], calls: readonly InsightsCall[]): InsightsAgentSpend[] =>
  lanes.map((lane) => {
    const own = calls.filter((call) => call.laneId === lane.id)

    return {
      id: lane.id,
      name: lane.name,
      kind: lane.kind,
      calls: own.length,
      input: own.reduce((total, call) => total + call.input, 0),
      output: own.reduce((total, call) => total + call.output, 0),
      cacheRead: own.reduce((total, call) => total + call.cacheRead, 0),
      cacheWrite: own.reduce((total, call) => total + call.cacheWrite, 0),
      cost: own.reduce((total, call) => total + call.cost, 0),
    }
  })

const toolTimeOf = (lanes: readonly InsightsLane[]): InsightsToolTime[] => {
  const byTool = new Map<string, InsightsToolTime>()

  for (const lane of lanes) {
    for (const segment of lane.segments) {
      if (segment.kind !== 'tool') continue

      const known = byTool.get(segment.name)
      const totalMs = (known?.totalMs ?? 0) + Math.max(0, segment.end - segment.start)
      const calls = (known?.calls ?? 0) + 1
      byTool.set(segment.name, {
        name: segment.name,
        category: segment.category === 'model' ? 'other' : segment.category,
        totalMs,
        calls,
        averageMs: Math.round(totalMs / calls),
      })
    }
  }

  // The slowest first: a reader opens this list to find what a run spends its time waiting on.
  return [...byTool.values()].sort((left, right) => right.totalMs - left.totalMs)
}

/** Order calls by when they were made; two lanes can share a millisecond, so the lane break keeps the sort stable. */
const byTime = (left: InsightsCall, right: InsightsCall): number =>
  left.at - right.at || left.laneId.localeCompare(right.laneId) || left.index - right.index

export const buildInsights = (input: InsightsInput): ThreadInsights => {
  const mainLane: InsightsLaneInput = {
    id: MAIN_LANE_ID,
    name: 'Main agent',
    kind: 'main',
    status: null,
    entries: input.main,
  }
  const inputs = [mainLane, ...input.subagents]
  // The lanes are derived once: the chart draws the same segments the tool times are summed from.
  const lanes: InsightsLane[] = inputs.map((lane) => ({
    id: lane.id,
    name: lane.name,
    kind: lane.kind,
    status: lane.status,
    segments: segmentsOf(lane.entries),
  }))

  const calls = inputs
    .flatMap((lane) => callsOf(lane, input.windowOf))
    .toSorted(byTime)
  const mainCalls = calls.filter((call) => call.laneId === MAIN_LANE_ID)

  return {
    context: contextOf(mainCalls, input.active, input),
    totals: totalsOf(calls),
    calls,
    compactions: input.main.flatMap((entry): InsightsCompaction[] => {
      if (entry.kind !== CompactionEntry.kind) return []

      return [{ at: entry.model?.[0]?.timestamp ?? 0, reason: compactionReasonOf(entry) }]
    }),
    lanes,
    models: modelSpendOf(calls),
    agents: agentSpendOf(lanes, calls),
    tools: toolTimeOf(lanes),
    truncated: input.truncated,
  }
}
