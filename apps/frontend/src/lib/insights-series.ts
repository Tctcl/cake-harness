import type { InsightsSegment, InsightsSegmentCategory } from './insights-api.ts'

/**
 * How a chart turns a conversation into a drawing.
 *
 * A long conversation has thousands of model calls and tens of thousands of segments, and one element or one path
 * vertex per item is what made the Insights tab lag the page. Everything here is a pure function over the payload, so
 * the downsample is unit-tested without a component and the chart components only memoise the answer.
 */

/**
 * The most points a chart draws. A panel 360px wide cannot show more, and 200 is small enough that a chart is one path
 * and one hover resolution however long the conversation behind it got.
 */
export const MAX_CHART_POINTS = 200

/** One item placed in the plot: `x` and `y` are 0..1, `sample` is what a tooltip reads out of it. */
export interface Plotted<TSample> {
  readonly x: number
  readonly y: number
  readonly sample: TSample
}

/**
 * A slice of the series standing in for one or more items. The bucket keeps both ends of what it swallowed — `low` and
 * `high` — so a peak, or the cliff a compaction leaves, survives the downsample instead of being averaged away.
 */
export interface Bucket<TSample> {
  /** The left and right edge of the items the bucket stands for, 0..1 across the plot. */
  readonly x0: number
  readonly x1: number
  readonly low: number
  readonly high: number
  /** Where the bucket is drawn on the x axis. */
  readonly middle: number
  /** The item closest to `middle`: what a tooltip describes when the bucket holds many. */
  readonly sample: TSample
  readonly count: number
}

/** A point in plot space, where both axes run 0..1 from the bottom left. */
export interface Vertex {
  readonly x: number
  readonly y: number
}

/**
 * The series, in at most `max` buckets. A series that already fits keeps one bucket per item, so a short conversation is
 * drawn exactly; a longer one is chunked, and every chunk keeps its min and max.
 */
export function bucketSeries<TSample>(points: readonly Plotted<TSample>[], max = MAX_CHART_POINTS): Bucket<TSample>[] {
  const limit = Math.max(1, Math.floor(max))
  if (points.length === 0) return []
  if (points.length <= limit) {
    return points.map((point) => ({
      x0: point.x,
      x1: point.x,
      low: point.y,
      high: point.y,
      middle: point.x,
      sample: point.sample,
      count: 1,
    }))
  }

  const size = Math.ceil(points.length / limit)
  const buckets: Bucket<TSample>[] = []

  for (let start = 0; start < points.length; start += size) {
    const chunk = points.slice(start, start + size)
    const first = chunk[0]
    const last = chunk.at(-1)
    if (first === undefined || last === undefined) continue

    let low = first.y
    let high = first.y
    let middleItem = first
    for (const point of chunk) {
      if (point.y < low) low = point.y
      if (point.y > high) high = point.y
    }

    const middle = (first.x + last.x) / 2
    for (const point of chunk) {
      if (Math.abs(point.x - middle) < Math.abs(middleItem.x - middle)) middleItem = point
    }

    buckets.push({ x0: first.x, x1: last.x, low, high, middle, sample: middleItem.sample, count: chunk.length })
  }

  return buckets
}

/**
 * The vertices of one line through the buckets. A bucket that swallowed several items contributes two vertices, `low`
 * and `high`, ordered so the line travels the way it was already going: the vertical stroke that keeps a spike visible
 * never doubles back over itself.
 */
export function seriesPaper<TSample>(buckets: readonly Bucket<TSample>[]): Vertex[] {
  const vertices: Vertex[] = []
  let previous: number | null = null

  for (const bucket of buckets) {
    if (bucket.low === bucket.high) {
      vertices.push({ x: bucket.middle, y: bucket.low })
      previous = bucket.low
      continue
    }

    // Enter the bucket through the end nearer the last value drawn, so the envelope reads as one continuous line.
    const descend: boolean = previous === null || Math.abs(previous - bucket.high) <= Math.abs(previous - bucket.low)
    const first: number = descend ? bucket.high : bucket.low
    const second: number = descend ? bucket.low : bucket.high
    vertices.push({ x: bucket.middle, y: first }, { x: bucket.middle, y: second })
    previous = second
  }

  return vertices
}

const plot = (value: number): string => (Number.isFinite(value) ? value.toFixed(2) : '0')

/**
 * One `d` for one `<path>`. The plot is a `0 0 100 100` viewBox stretched over the panel, and `y` runs up, so a value is
 * flipped into viewBox space here rather than in each component.
 */
export function pathOf(vertices: readonly Vertex[]): string {
  return vertices
    .map((vertex, index) => `${index === 0 ? 'M' : 'L'} ${plot(vertex.x * 100)} ${plot(100 - vertex.y * 100)}`)
    .join(' ')
}

/** The same line closed down to the floor, for the wash under it. Empty when there is nothing to fill. */
export function areaOf(vertices: readonly Vertex[]): string {
  const first = vertices[0]
  const last = vertices.at(-1)
  if (first === undefined || last === undefined) return ''

  const line = pathOf(vertices).replace(/^M/, 'L')

  return `M ${plot(first.x * 100)} 100 ${line} L ${plot(last.x * 100)} 100 Z`
}

/**
 * The bucket a position belongs to: the one whose span contains `x`, or the nearest one when `x` falls between two spans
 * (or past either end). Hovering a chart goes through here, so crossing a wide chart moves one bucket at a time instead
 * of picking whichever item happens to be closest on screen.
 */
export function bucketAt<TSample>(buckets: readonly Bucket<TSample>[], x: number): Bucket<TSample> | null {
  const first = buckets[0]
  const last = buckets.at(-1)
  if (first === undefined || last === undefined) return null
  if (x <= first.x1) return first
  if (x >= last.x0) return last

  let nearest = first
  let distance = Number.POSITIVE_INFINITY
  for (const bucket of buckets) {
    if (x >= bucket.x0 && x <= bucket.x1) return bucket

    const gap = x < bucket.x0 ? bucket.x0 - x : x - bucket.x1
    if (gap < distance) {
      distance = gap
      nearest = bucket
    }
  }

  return nearest
}

/**
 * Cumulative spend: each item's cost added to everything before it, as a share of the whole. Two passes rather than a
 * running total inside a `map`, so the whole derivation is a plain function a test can call and a render cannot mutate.
 */
export function cumulativeSeries<TSample extends { readonly cost: number }>(
  items: readonly TSample[],
): { readonly total: number; readonly points: readonly Plotted<TSample>[] } {
  let total = 0
  for (const item of items) total += item.cost

  const steps = Math.max(items.length - 1, 1)
  const points: Plotted<TSample>[] = []
  let running = 0
  for (const [index, item] of items.entries()) {
    running += item.cost
    points.push({ x: index / steps, y: total > 0 ? running / total : 0, sample: item })
  }

  return { total, points }
}

/** A lane's work as the bands it is drawn with: one segment, or however many were merged into it. */
export interface SegmentBand {
  readonly category: InsightsSegmentCategory
  readonly name: string
  readonly start: number
  readonly end: number
  /** How many segments the band stands for. One means the band is a segment; more means it was merged. */
  readonly count: number
}

/**
 * A lane in at most `max` bands. Consecutive segments are merged rather than sampled, so the row still spans the same
 * clock and a long run of small tool calls reads as the busy block it was; the longest segment names the band and gives
 * it its colour, because that is what the reader would have hovered.
 */
export function bucketSegments(
  segments: readonly InsightsSegment[],
  max = MAX_CHART_POINTS,
): SegmentBand[] {
  const limit = Math.max(1, Math.floor(max))
  if (segments.length === 0) return []
  if (segments.length <= limit) {
    return segments.map((segment) => ({
      category: segment.category,
      name: segment.name,
      start: segment.start,
      end: segment.end,
      count: 1,
    }))
  }

  const size = Math.ceil(segments.length / limit)
  const bands: SegmentBand[] = []

  for (let start = 0; start < segments.length; start += size) {
    const chunk = segments.slice(start, start + size)
    const first = chunk[0]
    const last = chunk.at(-1)
    if (first === undefined || last === undefined) continue

    let longest = first
    for (const segment of chunk) {
      if (segment.end - segment.start > longest.end - longest.start) longest = segment
    }

    bands.push({
      category: longest.category,
      name: longest.name,
      start: first.start,
      end: Math.max(last.end, first.start),
      count: chunk.length,
    })
  }

  return bands
}

/** The span every lane shares, so two agents are drawn on one clock rather than two. */
export function boundsOf(
  lanes: readonly { readonly segments: readonly InsightsSegment[] }[],
): { readonly from: number; readonly to: number } | null {
  let from = Number.POSITIVE_INFINITY
  let to = Number.NEGATIVE_INFINITY

  for (const lane of lanes) {
    for (const segment of lane.segments) {
      if (segment.start < from) from = segment.start
      if (segment.end > to) to = segment.end
    }
  }

  if (from === Number.POSITIVE_INFINITY || to === Number.NEGATIVE_INFINITY) return null

  return { from, to: to > from ? to : from + 1 }
}
