import { ZoomInIcon, ZoomOutIcon } from 'lucide-react'
import { useState } from 'react'

import type {
  InsightsCall,
  InsightsLane,
  InsightsSegment,
  InsightsTotals,
} from '../../lib/insights-api.ts'
import {
  fraction,
  formatClock,
  formatDuration,
  formatMoney,
  formatShare,
  formatTokens,
} from '../../lib/insights-format.ts'
import { SEGMENT_CLASS, SEGMENT_LABEL } from '../../lib/insights-categories.ts'
import { cn } from '../../lib/utils.ts'

/**
 * The Insights tab's drawings. They are hand-written so that nothing here is a dependency: the only geometry that needs a
 * canvas is a line and an area, the palette comes from the theme's chart tokens, and every hover target is a real button
 * so a keyboard reaches it. Dots are HTML on top of the SVG rather than `<circle>`s: an SVG scaled with
 * `preserveAspectRatio="none"` would stretch them into ellipses as the panel widens.
 */

const clamp01 = (value: number): number => Math.min(Math.max(value, 0), 1)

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

interface Point {
  readonly call: InsightsCall
  /** 0..1 across the plot. */
  readonly x: number
  /** 0..1 up the plot: the share of the window the call's request took. */
  readonly y: number
}

/**
 * Where each call sits on the chart. Only calls whose model reports a window can be plotted — a share needs a
 * denominator — and `calls` spaces them evenly while `time` uses the clock, which is what shows a lunch break.
 */
function pointsOf(calls: readonly InsightsCall[], mode: ContextMode): Point[] {
  const known = calls.filter((call) => call.share !== null)
  const first = known[0]
  const last = known.at(-1)
  if (first === undefined || last === undefined) return []

  if (mode === 'calls') {
    const steps = Math.max(known.length - 1, 1)

    return known.map((call, index) => ({ call, x: index / steps, y: clamp01(call.share ?? 0) }))
  }

  const span = Math.max(last.at - first.at, 1)

  return known.map((call) => ({ call, x: clamp01((call.at - first.at) / span), y: clamp01(call.share ?? 0) }))
}

/** Where a compaction sits on the x axis: the first call the summary fed, or the end when it has not been read yet. */
function compactionX(points: readonly Point[], mode: ContextMode, at: number): number | null {
  const first = points[0]?.call.at
  const last = points.at(-1)?.call.at
  if (first === undefined || last === undefined) return null
  if (mode === 'calls') {
    const index = points.findIndex((point) => point.call.at >= at)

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
 * shows up as the cliff it was — with the window's room, the point where pi compacts, and one focusable dot per call.
 */
export function ContextChart({ calls, compactionShare, compactions }: ContextChartProps) {
  const [mode, setMode] = useState<ContextMode>('calls')
  const [active, setActive] = useState<number | null>(null)

  const points = pointsOf(calls, mode)
  const activePoint = active === null ? undefined : points[active]
  const line = points.map((point, index) => `${index === 0 ? 'M' : 'L'} ${(point.x * 100).toFixed(2)} ${(100 - point.y * 100).toFixed(2)}`).join(' ')
  const area = points.length === 0
    ? ''
    : `M ${(points[0]?.x ?? 0) * 100} 100 ${line.replace(/^M/, 'L')} L ${(points.at(-1)?.x ?? 0) * 100} 100 Z`

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-muted-foreground">
          {points.length === 0 ? 'No call has a known window yet' : `${points.length} calls`}
        </span>
        <fieldset className="m-0 flex items-center gap-1 border-0 p-0">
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

      <div className="min-h-16 rounded-md bg-secondary/40 px-1.5 py-1">
        {activePoint === undefined ? (
          <p className="text-[11px] text-muted-foreground">
            {points.length === 0
              ? 'A share of the window needs a model the catalog knows.'
              : 'Hover, or tab to, a point for that call’s usage.'}
          </p>
        ) : (
          <CallReadout call={activePoint.call} />
        )}
      </div>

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
            {compactions.map((compaction, index) => {
              const x = compactionX(points, mode, compaction.at)

              return x === null ? null : (
                <line
                  key={`${compaction.at}-${index}`}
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
              )
            })}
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

          {points.map((point, index) => (
            <button
              key={`${point.call.laneId}-${point.call.index}-${point.call.at}`}
              type="button"
              className={cn(
                'absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-background bg-chart-1 outline-none',
                active === index ? 'ring-2 ring-ring' : 'hover:ring-1 hover:ring-ring focus-visible:ring-2 focus-visible:ring-ring',
              )}
              style={{ left: `${point.x * 100}%`, top: `${100 - point.y * 100}%` }}
              aria-label={`Call ${point.call.index} at ${formatClock(point.call.at)}: ${formatTokens(point.call.contextTokens)} tokens, ${formatShare(point.call.share)} of the window, ${formatMoney(point.call.cost)}`}
              onMouseEnter={() => setActive(index)}
              onMouseLeave={() => setActive(null)}
              onFocus={() => setActive(index)}
              onBlur={() => setActive(null)}
            />
          ))}
        </figure>
      </div>

      <table className="sr-only">
        <caption>Context at each model call of this conversation</caption>
        <thead>
          <tr>
            <th scope="col">Call</th>
            <th scope="col">Time</th>
            <th scope="col">Model</th>
            <th scope="col">Context tokens</th>
            <th scope="col">Share of window</th>
            <th scope="col">Cost</th>
          </tr>
        </thead>
        <tbody>
          {calls.map((call) => (
            <tr key={`${call.laneId}-${call.index}`}>
              <td>{call.index}</td>
              <td>{new Date(call.at).toISOString()}</td>
              <td>{call.model}</td>
              <td>{call.contextTokens}</td>
              <td>{formatShare(call.share)}</td>
              <td>{formatMoney(call.cost)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/* ---------------------------------------------------------------------------------------------------------------- */
/* Activity lanes                                                                                                    */
/* ---------------------------------------------------------------------------------------------------------------- */

const MIN_SEGMENT_SHARE = 0.6

interface Bounds {
  readonly from: number
  readonly to: number
}

/** The span every lane shares, so two agents are drawn on one clock rather than two. */
function boundsOf(lanes: readonly InsightsLane[]): Bounds | null {
  const segments = lanes.flatMap((lane) => lane.segments)
  if (segments.length === 0) return null

  const from = Math.min(...segments.map((segment) => segment.start))
  const to = Math.max(...segments.map((segment) => segment.end))

  return { from, to: to > from ? to : from + 1 }
}

const ZOOM_STEPS = [1, 2, 4, 8, 16] as const

/**
 * One lane per agent, on one time axis: generation and tool calls as segments, coloured by what the tool does. Zoom
 * anchors at the right edge because a reader zooms in on what just happened, not on the start of the conversation.
 */
export function ActivityLanes({ lanes }: { lanes: readonly InsightsLane[] }) {
  const [zoom, setZoom] = useState<number>(ZOOM_STEPS[0])
  const [active, setActive] = useState<{ readonly segment: InsightsSegment } | null>(null)

  const bounds = boundsOf(lanes)
  const drawn = lanes.filter((lane) => lane.segments.length > 0)
  const from = bounds === null ? 0 : bounds.to - (bounds.to - bounds.from) / zoom
  const span = bounds === null ? 1 : Math.max(bounds.to - from, 1)
  const zoomIndex = ZOOM_STEPS.indexOf(zoom as (typeof ZOOM_STEPS)[number])

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-muted-foreground">
          {bounds === null ? 'Nothing has run yet' : `${formatClock(from)} – ${formatClock(bounds.to)}`}
        </span>
        <div className="flex items-center gap-1">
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

      <div className="flex min-h-16 flex-col gap-1 rounded-md bg-secondary/40 px-1.5 py-1">
        {active === null ? (
          <div className="flex flex-wrap gap-x-2 gap-y-0.5">
            {(['model', 'shell', 'edit', 'read', 'web', 'mcp', 'other'] as const).map((category) => (
              <span key={category} className="flex items-center gap-1 text-[10px] text-muted-foreground">
                <span className={cn('size-1.5 rounded-full', SEGMENT_CLASS[category])} />
                {SEGMENT_LABEL[category]}
              </span>
            ))}
          </div>
        ) : (
          <p className="text-[11px]">
            <span className={cn('mr-1 inline-block size-1.5 rounded-full align-middle', SEGMENT_CLASS[active.segment.category])} />
            {active.segment.name} · {SEGMENT_LABEL[active.segment.category]} ·{' '}
            {formatDuration(active.segment.end - active.segment.start)} · {formatClock(active.segment.start)}
          </p>
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        {drawn.length === 0 ? (
          <p className="text-[11px] text-muted-foreground">The first run draws its lanes here.</p>
        ) : (
          drawn.map((lane) => (
            <div key={lane.id} className="flex items-center gap-2">
              <span className="w-16 shrink-0 truncate text-[10px] text-muted-foreground" title={lane.name}>
                {lane.name}
              </span>
              <div className="relative h-2.5 min-w-0 flex-1 overflow-hidden rounded-sm bg-border/40">
                {lane.segments.map((segment, index) => {
                  const left = fraction(segment.start - from, span) * 100
                  const right = fraction(segment.end - from, span) * 100
                  if (right <= 0 || left >= 100) return null

                  const start = Math.max(left, 0)
                  const width = Math.max(Math.min(right, 100) - start, MIN_SEGMENT_SHARE)

                  return (
                    <button
                      key={`${segment.name}-${segment.start}-${index}`}
                      type="button"
                      className={cn(
                        'absolute inset-y-0 rounded-[1px] outline-none hover:opacity-80 focus-visible:ring-1 focus-visible:ring-ring',
                        SEGMENT_CLASS[segment.category],
                      )}
                      style={{ left: `${start}%`, width: `${width}%` }}
                      aria-label={`${lane.name}: ${segment.name}, ${SEGMENT_LABEL[segment.category]}, ${formatDuration(segment.end - segment.start)} at ${formatClock(segment.start)}`}
                      onMouseEnter={() => setActive({ segment })}
                      onMouseLeave={() => setActive(null)}
                      onFocus={() => setActive({ segment })}
                      onBlur={() => setActive(null)}
                    />
                  )
                })}
              </div>
            </div>
          ))
        )}
      </div>

      <table className="sr-only">
        <caption>Work each agent did, by segment</caption>
        <thead>
          <tr>
            <th scope="col">Agent</th>
            <th scope="col">Segment</th>
            <th scope="col">Start</th>
            <th scope="col">Duration</th>
          </tr>
        </thead>
        <tbody>
          {drawn.flatMap((lane) =>
            lane.segments.map((segment, index) => (
              <tr key={`${lane.id}-${segment.start}-${index}`}>
                <td>{lane.name}</td>
                <td>
                  {segment.name} ({SEGMENT_LABEL[segment.category]})
                </td>
                <td>{new Date(segment.start).toISOString()}</td>
                <td>{formatDuration(segment.end - segment.start)}</td>
              </tr>
            )),
          )}
        </tbody>
      </table>
    </div>
  )
}

/* ---------------------------------------------------------------------------------------------------------------- */
/* Budget                                                                                                            */
/* ---------------------------------------------------------------------------------------------------------------- */

/** Cumulative spend over the conversation, one step per call: the line a budget question is actually about. */
export function CostCurve({ calls }: { calls: readonly InsightsCall[] }) {
  const cumulative = calls.reduce<number[]>(
    (totals, call) => [...totals, (totals.at(-1) ?? 0) + call.cost],
    [],
  )
  const total = cumulative.at(-1) ?? 0
  const steps = Math.max(calls.length - 1, 1)
  const path = cumulative
    .map((value, index) => `${index === 0 ? 'M' : 'L'} ${((index / steps) * 100).toFixed(2)} ${(100 - (total <= 0 ? 0 : value / total) * 100).toFixed(2)}`)
    .join(' ')

  return (
    <div className="flex flex-col gap-1">
      <svg
        role="img"
        aria-label={`Cumulative cost across ${calls.length} model calls, reaching ${formatMoney(total)}`}
        className="h-14 w-full text-chart-1"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
      >
        <path d={`${path} L 100 100 L 0 100 Z`} fill="currentColor" opacity="0.14" />
        <path
          d={path}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <div className="flex justify-between text-[10px] text-muted-foreground">
        <span>{formatMoney(0)}</span>
        <span>{formatMoney(total)}</span>
      </div>
    </div>
  )
}

/** Where the prompted tokens went: cached reads are the cheap ones, and writing the cache is the expensive one. */
export function TokenMixBar({ totals }: { totals: InsightsTotals }) {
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
}
