import type { EntryRecord } from '@earendil-works/pi-durable'
import { CompactionEntry, SystemEntry, ToolResultEntry, UserEntry } from '@earendil-works/pi-durable'
import type { AssistantMessage, Message, Tool, Usage } from '@earendil-works/pi-ai'
import { describe, expect, it } from 'vitest'

import type { InsightsLaneInput } from './insights.js'
import { MAIN_LANE_ID, buildInsights, toolCategoryOf } from './insights.js'

/** A window per model, as the provider catalog would answer it. */
const WINDOWS: Readonly<Record<string, number>> = { 'model-a': 100_000, 'model-b': 50_000 }
const windowOf = (_provider: string, model: string): number | null => WINDOWS[model] ?? null

const RESERVE = 16_384

const usage = (input: number, output: number, cacheRead = 0, cacheWrite = 0, cost = 0): Usage => ({
  input,
  output,
  cacheRead,
  cacheWrite,
  totalTokens: input + output + cacheRead + cacheWrite,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
})

const assistant = (options: {
  readonly timestamp: number
  readonly model?: string
  readonly usage?: Usage
  readonly durationMs?: number
  readonly tools?: readonly { readonly id: string; readonly name: string; readonly arguments: Record<string, string> }[]
}): AssistantMessage => ({
  role: 'assistant',
  content: [
    ...(options.tools ?? []).map((tool) => ({
      type: 'toolCall' as const,
      id: tool.id,
      name: tool.name,
      arguments: tool.arguments,
    })),
    { type: 'text', text: 'done' },
  ],
  api: 'opencode-go',
  provider: 'opencode-go',
  model: options.model ?? 'model-a',
  usage: options.usage ?? usage(1000, 100),
  stopReason: 'stop',
  timestamp: options.timestamp,
  ...(options.durationMs === undefined ? {} : { durationMs: options.durationMs }),
})

const toolResult = (options: {
  readonly callId: string
  readonly name: string
  readonly text: string
  readonly timestamp: number
  readonly durationMs?: number
}): Message => ({
  role: 'toolResult',
  toolCallId: options.callId,
  toolName: options.name,
  content: [{ type: 'text', text: options.text }],
  isError: false,
  timestamp: options.timestamp,
  ...(options.durationMs === undefined ? {} : { durationMs: options.durationMs }),
})

const entry = (id: number, kind: string, model: readonly Message[], data?: unknown): EntryRecord =>
  ({ id, conversationId: 1, kind, model, ...(data === undefined ? {} : { data }) }) as EntryRecord

const assistantEntry = (id: number, message: AssistantMessage): EntryRecord =>
  entry(id, 'pi.assistant', [message])

const base = {
  active: [] as readonly EntryRecord[],
  subagents: [] as readonly InsightsLaneInput[],
  windowOf,
  reserveTokens: RESERVE,
  truncated: false,
}

describe('buildInsights context per call', () => {
  it('reads the request each answer was given, against the window of the model that answered it', () => {
    const insights = buildInsights({
      ...base,
      main: [
        assistantEntry(1, assistant({ timestamp: 1_000, usage: usage(20_000, 500, 5_000, 1_000, 0.02) })),
        assistantEntry(2, assistant({ timestamp: 2_000, model: 'model-b', usage: usage(1_000, 200) })),
      ],
    })

    expect(insights.calls.map((call) => [call.laneId, call.index, call.contextTokens, call.window])).toEqual([
      [MAIN_LANE_ID, 1, 26_000, 100_000],
      [MAIN_LANE_ID, 2, 1_000, 50_000],
    ])
    expect(insights.calls[0]?.share).toBeCloseTo(0.26)
    expect(insights.calls[1]?.share).toBeCloseTo(0.02)
    // The context is the newest call's request, and the compaction line is the window less the room kept for an answer.
    expect(insights.context).toMatchObject({ tokens: 1_000, window: 50_000, compactionThreshold: 50_000 - RESERVE })
    expect(insights.context?.compactionShare).toBeCloseTo((50_000 - RESERVE) / 50_000)
  })

  it('keeps a call whose model left the catalog, without inventing a share', () => {
    const insights = buildInsights({
      ...base,
      main: [assistantEntry(1, assistant({ timestamp: 1_000, model: 'retired-model', usage: usage(900, 10) }))],
    })

    expect(insights.calls[0]).toMatchObject({ window: null, share: null, contextTokens: 900 })
    expect(insights.context?.compactionThreshold).toBeNull()
  })

  it('shows where a compaction cut the context, with the reason the entry recorded', () => {
    const insights = buildInsights({
      ...base,
      main: [
        assistantEntry(1, assistant({ timestamp: 1_000, usage: usage(90_000, 500) })),
        entry(2, CompactionEntry.kind, [{ role: 'user', content: 'the summary', timestamp: 2_000 }], {
          reason: 'threshold',
        }),
        assistantEntry(3, assistant({ timestamp: 3_000, usage: usage(12_000, 400) })),
      ],
    })

    expect(insights.compactions).toEqual([{ at: 2_000, reason: 'threshold' }])
    expect(insights.calls.map((call) => call.share)).toEqual([0.9, 0.12])
  })

  it('does not count a compaction summary as a call of its own', () => {
    const insights = buildInsights({
      ...base,
      main: [entry(1, CompactionEntry.kind, [{ role: 'user', content: 'summary', timestamp: 5 }])],
    })

    expect(insights.calls).toEqual([])
    expect(insights.context).toBeNull()
  })
})

describe('buildInsights spend', () => {
  const main = [
    assistantEntry(1, assistant({ timestamp: 1_000, usage: usage(1_000, 200, 3_000, 1_000, 0.5) })),
    assistantEntry(2, assistant({ timestamp: 3_000, usage: usage(1_000, 100, 3_000, 0, 0.25) })),
  ]
  const subagent = {
    id: 'delegation-1',
    name: 'Reviewer',
    kind: 'subagent',
    status: 'done',
    entries: [
      assistantEntry(1, assistant({ timestamp: 2_000, model: 'model-b', usage: usage(2_000, 300, 1_000, 0, 1.5) })),
    ],
  } satisfies InsightsLaneInput

  const insights = buildInsights({ ...base, main, subagents: [subagent] })

  it('sums every lane into one ledger and derives the cache hit rate from the prompted side', () => {
    expect(insights.totals).toMatchObject({
      calls: 3,
      input: 4_000,
      output: 600,
      cacheRead: 7_000,
      cacheWrite: 1_000,
      cost: 2.25,
    })
    // 7,000 cached of (4,000 + 7,000 + 1,000) prompted.
    expect(insights.totals.cacheHitRate).toBeCloseTo(7_000 / 12_000)
  })

  it('splits the ledger by model, dearest first, and by agent', () => {
    expect(insights.models.map((spend) => [spend.model, spend.calls, spend.cost])).toEqual([
      ['model-b', 1, 1.5],
      ['model-a', 2, 0.75],
    ])
    expect(insights.agents.map((spend) => [spend.name, spend.kind, spend.calls, spend.cost])).toEqual([
      ['Main agent', 'main', 2, 0.75],
      ['Reviewer', 'subagent', 1, 1.5],
    ])
  })

  it('orders calls by the clock across lanes and numbers them inside their own lane', () => {
    expect(insights.calls.map((call) => [call.at, call.lane, call.index])).toEqual([
      [1_000, 'Main agent', 1],
      [2_000, 'Reviewer', 1],
      [3_000, 'Main agent', 2],
    ])
  })
})

describe('buildInsights context composition', () => {
  const tool: Tool = { name: 'bash', description: 'run a command', parameters: { type: 'object' } }

  const build = ({
    active,
    contextTokens,
  }: {
    readonly active: readonly EntryRecord[]
    readonly contextTokens: number
  }) =>
    buildInsights({
      ...base,
      main: [assistantEntry(1, assistant({ timestamp: 1_000, usage: usage(contextTokens, 100) }))],
      active,
    })

  it('ranks tool results in the active context by the characters they carry', () => {
    const insights = build({
      active: [
        entry(1, SystemEntry.kind, [
          { role: 'system', content: 'a'.repeat(400), toolsAdded: [tool], timestamp: 0 },
        ]),
        entry(2, ToolResultEntry.kind, [
          toolResult({ callId: 'call-1', name: 'bash', text: 'x'.repeat(800), timestamp: 1_000 }),
        ]),
        entry(3, ToolResultEntry.kind, [
          toolResult({ callId: 'call-2', name: 'read', text: 'y'.repeat(40), timestamp: 2_000 }),
        ]),
      ],
      contextTokens: 1_000,
    })

    // Characters over four, and the share is of the context as it stands: 800 chars is 200 tokens of 1,000.
    expect(insights.context?.contributions.map((row) => [row.name, row.tokens, Math.round(row.share * 100)])).toEqual([
      ['bash', 200, 20],
      ['read', 10, 1],
    ])
    expect(insights.context?.prompt.system).toBe(100)
    // A tool is measured as the provider receives it, not by its description alone.
    expect(insights.context?.prompt.tools).toBe(
      Math.ceil(JSON.stringify({ name: 'bash', description: 'run a command', parameters: { type: 'object' } }).length / 4),
    )
    expect(insights.context?.prompt.reminders).toBe(0)
  })

  it('counts the reminder Cake appends, and labels a result by its call’s arguments', () => {
    const insights = build({
      active: [
        entry(1, UserEntry.kind, [{ role: 'user', content: 'hello', timestamp: 0 }], { reminder: 'r'.repeat(44) }),
        entry(2, ToolResultEntry.kind, [
          toolResult({ callId: 'call-9', name: 'bash', text: 'output\nmore', timestamp: 1_000 }),
        ]),
        assistantEntry(
          3,
          assistant({ timestamp: 900, tools: [{ id: 'call-9', name: 'bash', arguments: { command: 'pnpm test' } }] }),
        ),
      ],
      contextTokens: 500,
    })

    expect(insights.context?.prompt.reminders).toBe(11)
    expect(insights.context?.contributions[0]?.label).toBe('pnpm test')
  })

  it('shows no context at all before the conversation has answered', () => {
    const insights = buildInsights({ ...base, active: [], main: [] })

    expect(insights.context).toBeNull()
    expect(insights.totals).toEqual({
      calls: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0,
      cacheHitRate: null,
    })
    expect(insights.lanes).toEqual([{ id: MAIN_LANE_ID, name: 'Main agent', kind: 'main', status: null, segments: [] }])
    expect(insights.tools).toEqual([])
  })
})

describe('buildInsights activity lanes', () => {
  const main = [
    assistantEntry(
      1,
      assistant({ timestamp: 1_000, durationMs: 400, tools: [{ id: 'call-1', name: 'bash', arguments: { command: 'ls' } }] }),
    ),
    entry(2, ToolResultEntry.kind, [
      toolResult({ callId: 'call-1', name: 'bash', text: 'a\nb', timestamp: 1_600, durationMs: 200 }),
    ]),
    entry(3, ToolResultEntry.kind, [
      toolResult({ callId: 'call-2', name: 'mcp__github__search', text: '', timestamp: 3_000, durationMs: 400 }),
    ]),
  ]
  const subagent = {
    id: 'delegation-2',
    name: 'Scout',
    kind: 'subagent',
    status: 'running',
    entries: [
      assistantEntry(1, assistant({ timestamp: 1_200, durationMs: 100 })),
      entry(2, ToolResultEntry.kind, [
        toolResult({ callId: 'call-3', name: 'read', text: '', timestamp: 1_500, durationMs: 100 }),
      ]),
    ],
  } satisfies InsightsLaneInput

  const insights = buildInsights({ ...base, main, subagents: [subagent] })

  it('draws one lane of segments for the main agent and one per sub agent', () => {
    expect(insights.lanes.map((lane) => [lane.name, lane.kind, lane.status, lane.segments.length])).toEqual([
      ['Main agent', 'main', null, 3],
      ['Scout', 'subagent', 'running', 2],
    ])
    expect(insights.lanes[0]?.segments.map((segment) => [segment.kind, segment.category, segment.start, segment.end])).toEqual([
      ['model', 'model', 1_000, 1_400],
      ['tool', 'shell', 1_400, 1_600],
      ['tool', 'mcp', 2_600, 3_000],
    ])
  })

  it('sums time by tool, slowest first, with the call count and the average', () => {
    expect(insights.tools).toEqual([
      { name: 'mcp__github__search', category: 'mcp', totalMs: 400, calls: 1, averageMs: 400 },
      { name: 'bash', category: 'shell', totalMs: 200, calls: 1, averageMs: 200 },
      { name: 'read', category: 'read', totalMs: 100, calls: 1, averageMs: 100 },
    ])
  })

  it('classifies a tool by the family its name belongs to', () => {
    expect(['bash', 'powershell'].map(toolCategoryOf)).toEqual(['shell', 'shell'])
    expect(['edit', 'write', 'apply_patch'].map(toolCategoryOf)).toEqual(['edit', 'edit', 'edit'])
    expect(['read', 'grep', 'ls', 'git'].map(toolCategoryOf)).toEqual(['read', 'read', 'read', 'read'])
    expect(['web_fetch', 'web_search'].map(toolCategoryOf)).toEqual(['web', 'web'])
    expect(['mcp__slack__send', 'mcp.search'].map(toolCategoryOf)).toEqual(['mcp', 'mcp'])
    expect(['ask_user', 'delegate'].map(toolCategoryOf)).toEqual(['other', 'other'])
  })

  it('carries the truncation flag it was given', () => {
    expect(buildInsights({ ...base, main: [], truncated: true }).truncated).toBe(true)
  })
})
