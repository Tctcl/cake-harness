import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ChatThread } from '../../lib/chat-api.ts'
import { openThread, resetThreads, STREAM_EVENT } from '../../lib/chat-store.ts'
import type { InsightsCall, ThreadInsights } from '../../lib/insights-api.ts'
import { bucketSeries, MAX_CHART_POINTS } from '../../lib/insights-series.ts'
import { useThreadSnapshot } from '../../lib/use-thread-snapshot.ts'
import { InsightsPanel } from './insights-panel.tsx'

// The chart's geometry is a collaborator of the component under test, not the component itself: spying keeps the real
// bucketing and lets a test count how often a conversation is turned into a drawing.
vi.mock('../../lib/insights-series.ts', { spy: true })

class FakeStream {
  static readonly opened: FakeStream[] = []
  readonly listeners = new Map<string, Set<(event: MessageEvent<string>) => void>>()

  constructor(_url: string) {
    FakeStream.opened.push(this)
  }

  addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void {
    const listeners = this.listeners.get(type) ?? new Set()
    listeners.add(listener)
    this.listeners.set(type, listeners)
  }

  close(): void {}

  emit(data: unknown): void {
    for (const listener of this.listeners.get(STREAM_EVENT) ?? []) {
      listener({ data: JSON.stringify(data) } as MessageEvent<string>)
    }
  }
}

const thread: ChatThread = {
  id: 'thread-1',
  title: 'Parent',
  titleSource: 'user',
  projectId: 'workspace-1',
  agentId: 'agent-1',
  areaId: null,
  environmentId: null,
  permissionMode: 'ask',
  overrides: { modelId: null, thinkingLevel: null },
}

const NO_LIVE = { blocks: [], tools: [], turns: 0, compacting: 0, failure: null }

/** A stream frame with everything a pane reads, so an emission only has to name what the case is about. */
const frame = (overrides: Record<string, unknown> = {}) => ({
  title: thread.title,
  messages: [],
  tools: [],
  run: null,
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0 },
  context: null,
  live: NO_LIVE,
  delegations: [],
  ...overrides,
})

/** One conversation mid-flight: a cached main-lane call, a sub agent's lane, and one tool result in context. */
const payload = (overrides: Partial<ThreadInsights> = {}): ThreadInsights => ({
  context: {
    tokens: 26_000,
    window: 100_000,
    share: 0.26,
    compactionThreshold: 83_616,
    compactionShare: 0.83616,
    prompt: { system: 1_200, tools: 900, reminders: 220 },
    contributions: [{ name: 'bash', label: 'pnpm test', tokens: 2_000, share: 2_000 / 26_000 }],
  },
  totals: { calls: 1, input: 20_000, output: 500, cacheRead: 5_000, cacheWrite: 1_000, cost: 0.02, cacheHitRate: 0.2 },
  calls: [
    {
      laneId: 'main',
      lane: 'Main agent',
      index: 1,
      at: Date.UTC(2026, 0, 1, 12, 0, 0),
      provider: 'opencode-go',
      model: 'deepseek-v4.1-flash',
      input: 20_000,
      output: 500,
      cacheRead: 5_000,
      cacheWrite: 1_000,
      cost: 0.02,
      contextTokens: 26_000,
      window: 100_000,
      share: 0.26,
    },
  ],
  compactions: [],
  lanes: [
    {
      id: 'main',
      name: 'Main agent',
      kind: 'main',
      status: null,
      segments: [
        {
          kind: 'model',
          category: 'model',
          name: 'deepseek-v4.1-flash',
          start: Date.UTC(2026, 0, 1, 12, 0, 0),
          end: Date.UTC(2026, 0, 1, 12, 0, 2),
        },
        { kind: 'tool', category: 'shell', name: 'bash', start: Date.UTC(2026, 0, 1, 12, 0, 2), end: Date.UTC(2026, 0, 1, 12, 0, 3) },
      ],
    },
    { id: 'delegation-1', name: 'Reviewer', kind: 'subagent', status: 'done', segments: [] },
  ],
  models: [
    {
      provider: 'opencode-go',
      model: 'deepseek-v4.1-flash',
      calls: 1,
      input: 20_000,
      output: 500,
      cacheRead: 5_000,
      cacheWrite: 1_000,
      cost: 0.02,
    },
  ],
  agents: [
    {
      id: 'main',
      name: 'Main agent',
      kind: 'main',
      calls: 1,
      input: 20_000,
      output: 500,
      cacheRead: 5_000,
      cacheWrite: 1_000,
      cost: 0.02,
    },
  ],
  tools: [
    { name: 'grep', category: 'read', totalMs: 4_000, calls: 2, averageMs: 2_000 },
    { name: 'bash', category: 'shell', totalMs: 1_000, calls: 1, averageMs: 1_000 },
  ],
  truncated: false,
  ...overrides,
})

const EMPTY = payload({
  context: null,
  totals: { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, cacheHitRate: null },
  calls: [],
  compactions: [],
  lanes: [{ id: 'main', name: 'Main agent', kind: 'main', status: null, segments: [] }],
  models: [],
  agents: [],
  tools: [],
})

/** The conversation the bug report is about: thousands of model calls on the main lane. */
const MANY = 5_000

const manyCalls = (howMany: number): InsightsCall[] =>
  Array.from({ length: howMany }, (_, index) => ({
    laneId: 'main',
    lane: 'Main agent',
    index: index + 1,
    at: Date.UTC(2026, 0, 1, 12, 0, 0) + index * 1_000,
    provider: 'opencode-go',
    model: 'deepseek-v4.1-flash',
    input: 20_000 + index,
    output: 500,
    cacheRead: 5_000,
    cacheWrite: 1_000,
    cost: 0.02,
    contextTokens: 26_000 + index,
    window: 100_000,
    // A sawtooth, so the downsample has peaks to keep rather than a line it could draw with two points.
    share: 0.26 + (index % 40) / 100,
  }))

/** Five thousand calls, and the same payload either side of the chart: only the `calls` series is long. */
const busy = (): ThreadInsights =>
  payload({
    calls: manyCalls(MANY),
    totals: { calls: MANY, input: 20_000, output: 500, cacheRead: 5_000, cacheWrite: 1_000, cost: 0.02, cacheHitRate: 0.2 },
  })

/** A second subscriber to the same stream, so a test can see a frame land without reaching into the panel's state. */
function TurnProbe({ threadId }: { threadId: string }) {
  const snapshot = useThreadSnapshot(threadId)

  return <span data-testid="probe-turns">{snapshot.live.turns}</span>
}

/** Every read on the wire, with the transcript's own page for the stream the chat store opens beside the panel. */
const stubFetch = (body: unknown) => {
  const fetchMock = vi.fn((url: string) =>
    Promise.resolve({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve(String(url).endsWith('/insights') ? body : { messages: [], nextCursor: null }),
    }),
  )
  vi.stubGlobal('fetch', fetchMock)

  return fetchMock
}

const insightReads = (fetchMock: ReturnType<typeof stubFetch>): number =>
  fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/insights')).length

afterEach(() => {
  resetThreads()
  FakeStream.opened.length = 0
  vi.unstubAllGlobals()
})

describe('InsightsPanel', () => {
  it('sums the conversation into a summary row', async () => {
    stubFetch(payload())
    render(<InsightsPanel thread={thread} />)

    // The context is the newest request against the window of the model that answered it.
    expect(await screen.findByText('26.0k / 100k (26%)')).toBeInTheDocument()
    const summary = within(screen.getByTestId('insights-summary'))
    expect(summary.getByText('$0.02')).toBeInTheDocument()
    expect(summary.getByText('1')).toBeInTheDocument()
    expect(summary.getByText('20%')).toBeInTheDocument()
    expect(
      screen.getByRole('progressbar', { name: 'Context is 26% of the window, 26.0k of 100k tokens' }),
    ).toBeInTheDocument()
  })

  it('says a conversation has made no model call yet', async () => {
    stubFetch(EMPTY)
    render(<InsightsPanel thread={thread} />)

    expect(await screen.findByText('No model calls yet')).toBeInTheDocument()
    expect(screen.queryByText('Context now')).not.toBeInTheDocument()
  })

  it('shows the chart, its threshold and a table a screen reader can read', async () => {
    stubFetch(payload())
    render(<InsightsPanel thread={thread} />)

    expect(await screen.findByRole('img', { name: /Cumulative cost across 1 model calls/ })).toBeInTheDocument()
    // Every chart is described, and the calls are also there as a table rather than only as pixels.
    expect(screen.getByRole('figure', { name: 'Context as a share of the window by model call (calls)' })).toBeInTheDocument()
    expect(screen.getByRole('table', { name: 'Context at each model call of this conversation' })).toBeInTheDocument()
    expect(screen.getByRole('table', { name: 'Work each agent did, by segment' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /model calls; use the arrow keys/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Zoom the activity in' })).toBeInTheDocument()
  })

  it('draws five thousand calls with a bounded number of elements', async () => {
    stubFetch(busy())
    render(<InsightsPanel thread={thread} />)

    // The dots are one per bucket, never one per call: the bound is the chart's, not the conversation's.
    expect(await screen.findByTestId('context-plot')).toBeInTheDocument()
    const points = screen.getAllByTestId('context-point')
    expect(points.length).toBe(MAX_CHART_POINTS)
    expect(points.length).toBeLessThan(MANY)
    // One path for the line and one for the wash under it, however many calls are behind them.
    expect(document.querySelectorAll('figure path')).toHaveLength(2)
    expect(screen.getByText(`5,000 calls, drawn as ${MAX_CHART_POINTS}`)).toBeInTheDocument()
    // The table a screen reader reads is bounded for the same reason, and says how many calls a row stands for.
    const table = screen.getByRole('table', { name: 'Context at each model call of this conversation' })
    expect(within(table).getAllByRole('row')).toHaveLength(MAX_CHART_POINTS + 1)
    expect(within(table).getAllByRole('columnheader').at(-1)).toHaveTextContent('Calls in the span')
  })

  it('keeps both headings in the normal flow', async () => {
    stubFetch(payload())
    render(<InsightsPanel thread={thread} />)

    // These were `<caption>`s of the `sr-only` tables: a positioned, clipped table box clips its grid but not the
    // caption it generates, so the heading floated over the panel instead of scrolling with it.
    for (const name of ['Context at each model call of this conversation', 'Work each agent did, by segment']) {
      const heading = await screen.findByRole('heading', { name })
      expect(heading.className).not.toMatch(/(^|\s)(absolute|fixed|sticky)(\s|$)/)
      expect(heading.closest('.absolute, .fixed, .sticky')).toBeNull()
      expect(heading).toBeVisible()
    }
    expect(document.querySelector('caption')).toBeNull()
  })

  it('hovers a chart with an overlay that cannot move it', async () => {
    stubFetch(payload())
    render(<InsightsPanel thread={thread} />)

    const figure = await screen.findByRole('figure', {
      name: 'Context as a share of the window by model call (calls)',
    })
    const plot = screen.getByTestId('context-plot')
    expect(screen.queryAllByTestId('chart-tooltip')).toHaveLength(0)

    const layout = figure.className
    fireEvent.mouseMove(plot, { clientX: 10 })

    const tooltip = await screen.findByTestId('chart-tooltip')
    // An overlay inside the chart's own box: out of the flow, out of the pointer's way, and no wider than the panel.
    expect(tooltip).toHaveClass('absolute', 'pointer-events-none')
    expect(tooltip.className).toMatch(/max-w-/)
    expect(tooltip.parentElement).toBe(plot)
    expect(figure).toHaveClass('relative')
    expect(tooltip.style.left).toBe('0%')
    expect(tooltip.style.transform).toContain('translate(')
    // Nothing in the flow moved: the class list that carries the chart's layout is the one it had before the hover.
    expect(figure.className).toBe(layout)
    expect(screen.getByText('call 1')).toBeInTheDocument()

    fireEvent.mouseLeave(plot)
    expect(screen.queryAllByTestId('chart-tooltip')).toHaveLength(0)
  })

  it('reads a work segment out in an overlay, leaving the legend where it is', async () => {
    stubFetch(payload())
    render(<InsightsPanel thread={thread} />)

    const segment = await screen.findByRole('button', { name: /Main agent: bash, Shell/ })
    fireEvent.mouseEnter(segment)

    const tooltip = await screen.findByTestId('chart-tooltip')
    expect(tooltip).toHaveClass('absolute', 'pointer-events-none')
    expect(tooltip).toHaveTextContent('bash · Shell · 1.0s')
    // The tooltip is not swapped into the flow: the legend it used to replace is still there.
    expect(screen.getByText('Edit')).toBeInTheDocument()
    expect(tooltip.parentElement).not.toBeNull()
    expect(tooltip.parentElement?.className).toContain('relative')

    fireEvent.mouseLeave(segment)
    expect(screen.queryAllByTestId('chart-tooltip')).toHaveLength(0)
  })

  it('walks the buckets from the keyboard, one tab stop instead of one per call', async () => {
    stubFetch(payload({ calls: manyCalls(3) }))
    render(<InsightsPanel thread={thread} />)

    const plot = await screen.findByTestId('context-plot')
    fireEvent.focus(plot)
    expect(await screen.findByTestId('chart-tooltip')).toHaveTextContent('call 1')

    fireEvent.keyDown(plot, { key: 'ArrowRight' })
    expect(screen.getByTestId('chart-tooltip')).toHaveTextContent('call 2')

    fireEvent.keyDown(plot, { key: 'Home' })
    expect(screen.getByTestId('chart-tooltip')).toHaveTextContent('call 1')

    fireEvent.blur(plot)
    expect(screen.queryAllByTestId('chart-tooltip')).toHaveLength(0)
  })

  it('does not rebuild a chart for a frame the tab was not waiting on', async () => {
    vi.stubGlobal('EventSource', FakeStream)
    const fetchMock = stubFetch(busy())
    openThread(thread.id)
    render(
      <>
        <TurnProbe threadId={thread.id} />
        <InsightsPanel thread={thread} />
      </>,
    )

    await screen.findByTestId('context-plot')
    const drawn = vi.mocked(bucketSeries).mock.calls.length
    expect(drawn).toBeGreaterThan(0)

    FakeStream.opened[0]?.emit(frame({ live: { ...NO_LIVE, turns: 3 }, title: 'A new title' }))

    // The frame landed: the probe reads the same stream and its own subscription rendered the new turn count, so the
    // panel re-rendered around the charts.
    await waitFor(() => expect(screen.getByTestId('probe-turns')).toHaveTextContent('3'))
    await new Promise((resolve) => setTimeout(resolve, 20))

    // Five thousand calls were not bucketed again for a frame that changed nothing the tab draws.
    expect(vi.mocked(bucketSeries).mock.calls.length).toBe(drawn)
    // A run is in flight, so the tab has not read again either.
    expect(insightReads(fetchMock)).toBe(1)
  })

  it('toggles the x axis between calls and the clock', async () => {
    stubFetch(payload())
    render(<InsightsPanel thread={thread} />)

    const time = await screen.findByRole('button', { name: 'Time' })
    expect(screen.getByRole('button', { name: 'Calls' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(time)
    expect(time).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Calls' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('folds the time by tool away until it is asked for, then groups it by type on request', async () => {
    stubFetch(payload())
    render(<InsightsPanel thread={thread} />)

    // Collapsed by default: the tool names are not on the page until the section is opened.
    expect(await screen.findByText('Context now')).toBeInTheDocument()
    expect(screen.queryByText('grep')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Time by tool' }))

    const times = within(await screen.findByTestId('tool-times'))
    expect(times.getByText('grep')).toBeInTheDocument()
    expect(times.getByText('4.0s')).toBeInTheDocument()
    expect(times.getByText('2 calls · 2.0s average')).toBeInTheDocument()

    // By type: the two tools collapse into their families, keeping the slower one first.
    fireEvent.click(times.getByRole('button', { name: 'By type' }))
    expect(times.getByText('Read')).toBeInTheDocument()
    expect(times.getByText('Shell')).toBeInTheDocument()
    expect(times.queryByText('grep')).not.toBeInTheDocument()
  })

  it('reports a failed read with a way to try again', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: false, status: 503, json: () => Promise.resolve({ error: { message: 'the agent is unavailable' } }) })))
    render(<InsightsPanel thread={thread} />)

    expect(await screen.findByRole('alert')).toHaveTextContent('the agent is unavailable')
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })

  it('reads again when the run it was waiting on finishes', async () => {
    vi.stubGlobal('EventSource', FakeStream)
    const fetchMock = stubFetch(payload())

    openThread(thread.id)
    render(<InsightsPanel thread={thread} />)
    await waitFor(() => expect(insightReads(fetchMock)).toBe(1))

    // A run in flight asks nothing of the tab; its end is the moment the figures moved.
    FakeStream.opened[0]?.emit(frame({ live: { ...NO_LIVE, turns: 1 } }))
    await screen.findByText('Context now')
    expect(insightReads(fetchMock)).toBe(1)

    FakeStream.opened[0]?.emit(frame())
    await waitFor(() => expect(insightReads(fetchMock)).toBe(2))
  })

  it('asks nothing of the backend without a conversation', () => {
    const fetchMock = stubFetch(payload())
    render(<InsightsPanel thread={null} />)

    expect(screen.getByText('No conversation selected.')).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
