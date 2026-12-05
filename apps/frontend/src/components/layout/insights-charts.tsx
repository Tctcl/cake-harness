import { ZoomInIcon, ZoomOutIcon } from 'lucide-react'
import { memo, useId, useMemo, useState, type KeyboardEvent, type MouseEvent } from 'react'

import type { InsightsCall, InsightsLane, InsightsTotals } from '../../lib/insights-api.ts'
import {
  bucketAt,
  bucketSegments,
  bucketSeries,
  boundsOf,
  cumulativeSeries,
  areaOf,
  pathOf,
  seriesPaper,
  type Plotted,
  type SegmentBand,
} from '../../lib/insights-series.ts'
import {
  count,
  fraction,
  formatClock,
  formatDuration,
  formatMoney,
  formatShare,
  formatTokens,
} from '../../lib/insights-format.ts'
import { SEGMENT_CLASS, SEGMENT_LABEL } from '../../lib/insights-categories.ts'
import { cn } from '../../lib/utils.ts'
import { ChartTooltip } from './chart-tooltip.tsx'

/**
 * The Insights tab's drawings. They are hand-written so that nothing here is a dependency: the only geometry that needs a
 * canvas is a line and an area, the palette comes from the theme's chart tokens, and every readout is an overlay.
 *
 * Both of those are load-bearing. The series is bucketed to at most `MAX_CHART_POINTS` before it is drawn, so a
 * conversation with thousands of model calls still costs one `<path>` per series and a bounded number of elements, and
 * every derived series is memoised and its component wrapped in `memo` so that a transcript frame the reader is not
 * looking at cannot re-render a chart at all.
 */

const clamp01 = (value: number): number => Math.min(Math.max(value, 0), 1)

/** The heading each chart's `sr-only` table is named after. In flow, unlike the `<caption>` it replaces. */
const ChartHeading = ({ id, children }: { id: string; children: string }) => (
  <h3 id={id} className="m-0 text-[10px] leading-tight text-muted-foreground">
    {children}
  </h3>
)

/** A small bar for the summary row, where a `<progress>` would be taller than the line it labels. */
export function Meter({ share, label }: { share: number | null; label: string }) {
  return (
    <progress
      aria-label={label}
      className={cn('h-1.5 w-full', (share ?? 0) >= 0.9 ? 'accent-chart-3' : 'accent-chart-1')}
      max={100}
      value={clamp01(share ?? 0) * 100}
    />
  )
}

/* ---------------------------------------------------------------------------------------------------------------- */
/* The context chart                                                                                                 */
/* ---------------------------------------------------------------------------------------------------------------- */

export type ContextMode = 'calls' | 'time'

/**
 * Where each call sits on the chart. Only calls whose model reports a window can be plotted — a share needs a
 * denominator — and `calls` spaces them evenly while `time` uses the clock, which is what shows a lunch break.
 */
function pointsOf(calls: readonly InsightsCall[], mode: ContextMode): Plotted<InsightsCall>[] {
  const known = calls.filter((call) => call.share !== null)
  const first = known[0]
  const last = known.at(-1)
  if (first === undefined || last === undefined) return []

  if (mode === 'calls') {
    const steps = Math.max(known.length - 1, 1)

    return known.map((call, index) => ({ x: index / steps, y: clamp01(call.share ?? 0), sample: call }))
  }

  const span = Math.max(last.at - first.at, 1)

  return known.map((call) => ({
    x: clamp01((call.at - first.at) / span),
    y: clamp01(call.share ?? 0),
    sample: call,
  }))
}

/** Where a compaction sits on the x axis: the first call the summary fed, or the end when it has not been read yet. */
function compactionX(points: readonly Plotted<InsightsCall>[], mode: ContextMode, at: number): number | null {
  const first = points[0]?.sample.at
  const last = points.at(-1)?.sample.at
  if (first === undefined || last === undefined) return null
  if (mode === 'calls') {
    const index = points.findIndex((point) => point.sample.at >= at)

    return points.length <= 1 ? 0 : clamp01((index === -1 ? points.length - 1 : index) / (points.length - 1))
  }

  return clamp01((at - first) / Math.max(last - first, 1))
}

function CallReadout({ call }: { call: InsightsCall }) {
  return (
    <div className="flex flex-col gap-0.5 text-[11px]">
      <p className="truncate text-xs">
        <span className="font-medium">call {call.index}</span> · {formatClock(call.at)} · {call.model}
      </p>
      <p className="text-muted-foreground">
        {formatTokens(call.contextTokens)} tokens ({formatShare(call.share)} of {formatTokens(call.window ?? 0)})
      </p>
      <p className="text-muted-foreground">
        in {formatTokens(call.input)} · cache read {formatTokens(call.cacheRead)} · cache write{' '}
        {formatTokens(call.cacheWrite)} · out {formatTokens(call.output)}
      </p>
      <p className="text-muted-foreground">
        {formatMoney(call.cost)} · {call.lane}
      </p>
    </div>
  )
}

interface ContextChartProps {
  readonly calls: readonly InsightsCall[]
  /** The compaction threshold of the newest model, as a share of its window. */
  readonly compactionShare: number | null
  readonly compactions: readonly { readonly at: number }[]
}

/**
 * The centrepiece: how full the context was at each model call. The line is the history a reader wants — a compaction
 * shows up as the cliff it was — drawn through at most `MAX_CHART_POINTS` buckets, each keeping its own peak so nothing
 * that happened is dropped from the picture.
 *
 * Hovering the plot resolves to the nearest bucket by x, and the readout is an overlay, so the pointer never has the
 * chart move out from under it.
 */
export const ContextChart = memo(function ContextChart({ calls, compactionShare, compactions }: ContextChartProps) {
  const [mode, setMode] = useState<ContextMode>('calls')
  const [active, setActive] = useState<number | null>(null)
  const headingId = useId()

  const points = useMemo(() => pointsOf(calls, mode), [calls, mode])
  const buckets = useMemo(() => bucketSeries(points), [points])
  const vertices = useMemo(() => seriesPaper(buckets), [buckets])
  const line = useMemo(() => pathOf(vertices), [vertices])
  const area = useMemo(() => areaOf(vertices), [vertices])
  const marks = useMemo(
    () =>
      compactions
        .map((compaction) => compactionX(points, mode, compaction.at))
        .filter((x): x is number => x !== null),
    [compactions, points, mode],
  )

  const activeBucket = active === null ? undefined : buckets[active]

  const hovered = (event: MouseEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    // A plot with no measured width (a fold mid-animation, or a test DOM) has no cursor position to trust.
    const x = rect.width > 0 ? clamp01((event.clientX - rect.left) / rect.width) : 0
    const bucket = bucketAt(buckets, x)

    setActive(bucket === null ? null : buckets.indexOf(bucket))
  }

  const walked = (event: KeyboardEvent<HTMLButtonElement>) => {
    const last = buckets.length - 1
    if (last < 0) return

    const next =
      event.key === 'ArrowRight'
        ? Math.min((active ?? -1) + 1, last)
        : event.key === 'ArrowLeft'
          ? Math.max((active ?? buckets.length) - 1, 0)
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : event.key === 'Escape'
                ? null
                : undefined

    if (next === undefined) return

    event.preventDefault()
    setActive(next)
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-start justify-between gap-2">
        <ChartHeading id={headingId}>Context at each model call of this conversation</ChartHeading>
        <fieldset className="m-0 flex shrink-0 items-center gap-1 border-0 p-0">
          <legend className="sr-only">Plot calls or time</legend>
          {(['calls', 'time'] as const).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={mode === option}
              className={cn(
                'rounded px-1.5 py-0.5 text-[11px]',
                mode === option
                  ? 'bg-secondary text-secondary-foreground'
                  : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground',
              )}
              onClick={() => setMode(option)}
            >
              {option === 'calls' ? 'Calls' : 'Time'}
            </button>
          ))}
        </fieldset>
      </div>

      <span className="text-[11px] text-muted-foreground">
        {points.length === 0
          ? 'No call has a known window yet'
          : `${count(points.length)} ${points.length === 1 ? 'call' : 'calls'}${buckets.length < points.length ? `, drawn as ${buckets.length}` : ''}`}
      </span>

      <div className="flex gap-1">
        <div className="relative h-28 w-7 shrink-0 text-[10px] text-muted-foreground">
          {[100, 75, 50, 25].map((tick) => (
            <span
              key={tick}
              className="absolute right-0 -translate-y-1/2 tabular-nums"
              style={{ top: `${100 - tick}%` }}
            >
              {tick}%
            </span>
          ))}
        </div>

        <figure
          className="relative m-0 h-28 min-w-0 flex-1 text-chart-1"
          aria-label={`Context as a share of the window by model call (${mode})`}
        >
          <figcaption className="sr-only">
            Context at each model call, {mode === 'calls' ? 'spaced by call' : 'on the clock'}, with the line where pi
            compacts.
          </figcaption>

          <button
            type="button"
            data-testid="context-plot"
            aria-label={`${points.length} model calls; use the arrow keys to read one`}
            className="relative block size-full cursor-default rounded p-0 text-left outline-none focus-visible:ring-1 focus-visible:ring-ring"
            onMouseMove={hovered}
            onMouseLeave={() => setActive(null)}
            onFocus={() => setActive((current) => current ?? (buckets.length === 0 ? null : 0))}
            onBlur={() => setActive(null)}
            onKeyDown={walked}
          >
            <svg
              aria-hidden="true"
              className="absolute inset-0 size-full overflow-visible"
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
            >
              <g className="text-border">
                {[25, 50, 75, 100].map((tick) => (
                  <line
                    key={tick}
                    x1="0"
                    x2="100"
                    y1={100 - tick}
                    y2={100 - tick}
                    stroke="currentColor"
                    strokeWidth="1"
                    vectorEffect="non-scaling-stroke"
                  />
                ))}
              </g>
              {compactionShare === null ? null : (
                <line
                  className="text-muted-foreground"
                  x1="0"
                  x2="100"
                  y1={100 - compactionShare * 100}
                  y2={100 - compactionShare * 100}
                  stroke="currentColor"
                  strokeDasharray="4 3"
                  strokeWidth="1"
                  vectorEffect="non-scaling-stroke"
                />
              )}
              {marks.map((x, index) => (
                <line
                  key={`${x}-${index}`}
                  className="text-chart-3"
                  x1={x * 100}
                  x2={x * 100}
                  y1="0"
                  y2="100"
                  stroke="currentColor"
                  strokeDasharray="2 3"
                  strokeWidth="1"
                  vectorEffect="non-scaling-stroke"
                />
              ))}
              <path d={area} fill="currentColor" opacity="0.16" />
              <path
                d={line}
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            </svg>

            {/* One dot per bucket, never per call: HTML rather than `<circle>`s, which the stretched viewBox would
                squash into ellipses as the panel widens. */}
            {buckets.map((bucket, index) => (
              <span
                key={`${bucket.sample.laneId}-${bucket.sample.index}`}
                data-testid="context-point"
                aria-hidden="true"
                className={cn(
                  'pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-background bg-chart-1',
                  active === index ? 'ring-2 ring-ring' : '',
                )}
                style={{ left: `${bucket.middle * 100}%`, top: `${100 - clamp01(bucket.sample.share ?? 0) * 100}%` }}
              />
            ))}

            {activeBucket === undefined ? null : (
              <ChartTooltip at={{ x: activeBucket.middle, y: clamp01(activeBucket.sample.share ?? 0) }}>
                <CallReadout call={activeBucket.sample} />
                {activeBucket.count > 1 ? (
                  <p className="mt-0.5 text-[10px] text-muted-foreground">
                    {activeBucket.count} calls in this span
                  </p>
                ) : null}
              </ChartTooltip>
            )}
          </button>
        </figure>
      </div>

      <table aria-labelledby={headingId} className="sr-only">
        <thead>
          <tr>
            <th scope="col">Call</th>
            <th scope="col">Time</th>
            <th scope="col">Model</th>
            <th scope="col">Context tokens</th>
            <th scope="col">Share of window</th>
            <th scope="col">Cost</th>
            <th scope="col">Calls in the span</th>
          </tr>
        </thead>
        {/* The same buckets the chart draws, for the same reason: a five thousand row table is as slow as five thousand
            dots, and a screen reader cannot read either. */}
        <tbody>
          {buckets.map((bucket, index) => (
            <tr key={`${bucket.sample.laneId}-${bucket.sample.index}-${index}`}>
              <td>{bucket.sample.index}</td>
              <td>{new Date(bucket.sample.at).toISOString()}</td>
              <td>{bucket.sample.model}</td>
              <td>{bucket.sample.contextTokens}</td>
              <td>{formatShare(bucket.sample.share)}</td>
              <td>{formatMoney(bucket.sample.cost)}</td>
              <td>{bucket.count}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
})

/* ---------------------------------------------------------------------------------------------------------------- */
/* Activity lanes                                                                                                    */
/* ---------------------------------------------------------------------------------------------------------------- */

const MIN_SEGMENT_SHARE = 0.6

const ZOOM_STEPS = [1, 2, 4, 8, 16] as const

interface LaneBands {
  readonly lane: InsightsLane
  readonly bands: readonly SegmentBand[]
}

/**
 * One lane per agent, on one time axis: generation and tool calls as bands, coloured by what the tool does. Zoom anchors
 * at the right edge because a reader zooms in on what just happened, not on the start of the conversation.
 *
 * A lane is merged to at most `MAX_CHART_POINTS` bands, so a conversation with tens of thousands of tool calls is still
 * a row of bounded elements, and the readout of a band is an overlay instead of a box in the flow.
 */
export const ActivityLanes = memo(function ActivityLanes({ lanes }: { lanes: readonly InsightsLane[] }) {
  const [zoom, setZoom] = useState<number>(ZOOM_STEPS[0])
  const [active, setActive] = useState<{ readonly laneId: string; readonly band: SegmentBand } | null>(null)
  const headingId = useId()

  const bounds = useMemo(() => boundsOf(lanes), [lanes])
  const drawn = useMemo<LaneBands[]>(
    () =>
      lanes
        .filter((lane) => lane.segments.length > 0)
        .map((lane) => ({ lane, bands: bucketSegments(lane.segments) })),
    [lanes],
  )
  const from = bounds === null ? 0 : bounds.to - (bounds.to - bounds.from) / zoom
  const span = bounds === null ? 1 : Math.max(bounds.to - from, 1)
  const zoomIndex = ZOOM_STEPS.indexOf(zoom as (typeof ZOOM_STEPS)[number])

  const windowed = (band: SegmentBand): { readonly left: number; readonly width: number } | null => {
    const left = fraction(band.start - from, span) * 100
    const right = fraction(band.end - from, span) * 100
    if (right <= 0 || left >= 100) return null

    const start = Math.max(left, 0)

    return { left: start, width: Math.max(Math.min(right, 100) - start, MIN_SEGMENT_SHARE) }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-start justify-between gap-2">
        <ChartHeading id={headingId}>Work each agent did, by segment</ChartHeading>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            aria-label="Zoom the activity in"
            className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-accent-foreground disabled:opacity-40"
            disabled={bounds === null || zoomIndex === ZOOM_STEPS.length - 1}
            onClick={() => setZoom(ZOOM_STEPS[zoomIndex + 1] ?? zoom)}
          >
            <ZoomInIcon className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label="Zoom the activity out"
            className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-accent-foreground disabled:opacity-40"
            disabled={bounds === null || zoomIndex <= 0}
            onClick={() => setZoom(ZOOM_STEPS[zoomIndex - 1] ?? zoom)}
          >
            <ZoomOutIcon className="size-3.5" />
          </button>
        </div>
      </div>

      <div className="flex flex-col gap-1">
        <span className="text-[11px] text-muted-foreground">
          {bounds === null ? 'Nothing has run yet' : `${formatClock(from)} – ${formatClock(bounds.to)}`}
        </span>
        <div className="flex flex-wrap gap-x-2 gap-y-0.5">
          {(['model', 'shell', 'edit', 'read', 'web', 'mcp', 'other'] as const).map((category) => (
            <span key={category} className="flex items-center gap-1 text-[10px] text-muted-foreground">
              <span className={cn('size-1.5 rounded-full', SEGMENT_CLASS[category])} />
              {SEGMENT_LABEL[category]}
            </span>
          ))}
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        {drawn.length === 0 ? (
          <p className="text-[11px] text-muted-foreground">The first run draws its lanes here.</p>
        ) : (
          drawn.map(({ lane, bands }) => (
            <div key={lane.id} className="relative flex items-center gap-2">
              <span className="w-16 shrink-0 truncate text-[10px] text-muted-foreground" title={lane.name}>
                {lane.name}
              </span>
              <div className="relative h-2.5 min-w-0 flex-1 rounded-sm bg-border/40">
                <div className="absolute inset-0 overflow-hidden rounded-sm">
                  {bands.map((band, index) => {
                    const place = windowed(band)
                    if (place === null) return null

                    return (
                      <button
                        key={`${band.name}-${band.start}-${index}`}
                        type="button"
                        className={cn(
                          'absolute inset-y-0 rounded-[1px] outline-none hover:opacity-80 focus-visible:ring-1 focus-visible:ring-ring',
                          SEGMENT_CLASS[band.category],
                        )}
                        style={{ left: `${place.left}%`, width: `${place.width}%` }}
                        aria-label={
                          band.count === 1
                            ? `${lane.name}: ${band.name}, ${SEGMENT_LABEL[band.category]}, ${formatDuration(band.end - band.start)} at ${formatClock(band.start)}`
                            : `${lane.name}: ${band.count} segments from ${formatClock(band.start)} to ${formatClock(band.end)}, mostly ${band.name}`
                        }
                        onMouseEnter={() => setActive({ laneId: lane.id, band })}
                        onMouseLeave={() => setActive(null)}
                        onFocus={() => setActive({ laneId: lane.id, band })}
                        onBlur={() => setActive(null)}
                      />
                    )
                  })}
                </div>

                {active !== null && active.laneId === lane.id ? (
                  <ChartTooltip at={{ x: (windowed(active.band)?.left ?? 0) / 100, y: 1 }}>
                    <p className="text-[11px]">
                      <span
                        className={cn(
                          'mr-1 inline-block size-1.5 rounded-full align-middle',
                          SEGMENT_CLASS[active.band.category],
                        )}
                      />
                      {active.band.name} · {SEGMENT_LABEL[active.band.category]} ·{' '}
                      {formatDuration(active.band.end - active.band.start)} · {formatClock(active.band.start)}
                      {active.band.count > 1 ? ` · ${active.band.count} segments` : ''}
                    </p>
                  </ChartTooltip>
                ) : null}
              </div>
            </div>
          ))
        )}
      </div>

      <table aria-labelledby={headingId} className="sr-only">
        <thead>
          <tr>
            <th scope="col">Agent</th>
            <th scope="col">Segment</th>
            <th scope="col">Start</th>
            <th scope="col">Duration</th>
          </tr>
        </thead>
        <tbody>
          {drawn.flatMap(({ lane, bands }) =>
            bands.map((band, index) => (
              <tr key={`${lane.id}-${band.start}-${index}`}>
                <td>{lane.name}</td>
                <td>
                  {band.name} ({SEGMENT_LABEL[band.category]})
                </td>
                <td>{new Date(band.start).toISOString()}</td>
                <td>{formatDuration(band.end - band.start)}</td>
              </tr>
            )),
          )}
        </tbody>
      </table>
    </div>
  )
})

/* ---------------------------------------------------------------------------------------------------------------- */
/* Budget                                                                                                            */
/* ---------------------------------------------------------------------------------------------------------------- */

/**
 * Cumulative spend over the conversation, one bucket per step: the line a budget question is actually about, drawn as
 * one path whatever the call count.
 */
export const CostCurve = memo(function CostCurve({ calls }: { calls: readonly InsightsCall[] }) {
  const series = useMemo(() => {
    const { total, points } = cumulativeSeries(calls)

    return { total, vertices: seriesPaper(bucketSeries(points)) }
  }, [calls])

  const line = useMemo(() => pathOf(series.vertices), [series])
  const area = useMemo(() => areaOf(series.vertices), [series])

  return (
    <div className="flex flex-col gap-1">
      <svg
        role="img"
        aria-label={`Cumulative cost across ${calls.length} model calls, reaching ${formatMoney(series.total)}`}
        className="h-14 w-full text-chart-1"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
      >
        <path d={area} fill="currentColor" opacity="0.14" />
        <path
          d={line}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <div className="flex justify-between text-[10px] text-muted-foreground">
        <span>{formatMoney(0)}</span>
        <span>{formatMoney(series.total)}</span>
      </div>
    </div>
  )
})

/** Where the prompted tokens went: cached reads are the cheap ones, and writing the cache is the expensive one. */
export const TokenMixBar = memo(function TokenMixBar({ totals }: { totals: InsightsTotals }) {
  const pieces = [
    { key: 'input', label: 'Input', tokens: totals.input, className: 'bg-chart-2' },
    { key: 'cacheRead', label: 'Cache read', tokens: totals.cacheRead, className: 'bg-chart-4' },
    { key: 'cacheWrite', label: 'Cache write', tokens: totals.cacheWrite, className: 'bg-chart-5' },
    { key: 'output', label: 'Output', tokens: totals.output, className: 'bg-chart-3' },
  ] as const
  const whole = pieces.reduce((sum, piece) => sum + piece.tokens, 0)

  return (
    <div className="flex flex-col gap-1">
      <div aria-hidden="true" className="flex h-2 w-full overflow-hidden rounded-full bg-secondary">
        {pieces.map((piece) => (
          <div
            key={piece.key}
            className={piece.className}
            style={{ width: `${fraction(piece.tokens, whole) * 100}%` }}
          />
        ))}
      </div>
      <ul className="flex flex-wrap gap-x-2 gap-y-0.5">
        {pieces.map((piece) => (
          <li key={piece.key} className="flex items-center gap-1 text-[10px] text-muted-foreground">
            <span className={cn('size-1.5 rounded-full', piece.className)} />
            {piece.label} {formatTokens(piece.tokens)}
          </li>
        ))}
      </ul>
    </div>
  )
})
