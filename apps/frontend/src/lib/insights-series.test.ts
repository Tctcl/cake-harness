import { describe, expect, it } from 'vitest'

import type { InsightsSegment } from './insights-api.ts'
import {
  areaOf,
  bucketAt,
  bucketSegments,
  bucketSeries,
  boundsOf,
  cumulativeSeries,
  MAX_CHART_POINTS,
  pathOf,
  seriesPaper,
  type Plotted,
} from './insights-series.ts'

/** A rising, spiky series: enough points to force the downsample, with one peak that must not be averaged away. */
const spikeAt = 2_000
const series = (count: number): Plotted<number>[] =>
  Array.from({ length: count }, (_, index) => ({
    x: count === 1 ? 0 : index / (count - 1),
    y: index === spikeAt ? 1 : (index % 100) / 1_000,
    sample: index,
  }))

/** One tool segment, a second apart, so a lane of thousands is a lane of seconds. */
const segment = (index: number, name = `tool-${index}`): InsightsSegment => ({
  kind: 'tool',
  category: 'shell',
  name,
  start: index * 1_000,
  end: index * 1_000 + 500,
})

describe('bucketSeries', () => {
  it('keeps a short series exactly', () => {
    const points = series(7)
    const buckets = bucketSeries(points)

    expect(buckets).toHaveLength(7)
    expect(buckets.map((bucket) => bucket.sample)).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(buckets.every((bucket) => bucket.count === 1)).toBe(true)
  })

  it('bounds five thousand points and keeps the peak of every chunk', () => {
    const buckets = bucketSeries(series(5_000))

    expect(buckets.length).toBeLessThanOrEqual(MAX_CHART_POINTS)
    expect(buckets.reduce((sum, bucket) => sum + bucket.count, 0)).toBe(5_000)
    // The one spike survives the downsample as a bucket that still reaches 1.
    expect(Math.max(...buckets.map((bucket) => bucket.high))).toBe(1)
    expect(buckets.some((bucket) => bucket.low !== bucket.high)).toBe(true)
  })

  it('walks the plot left to right and never leaves it', () => {
    const buckets = bucketSeries(series(5_000))

    for (const [index, bucket] of buckets.entries()) {
      expect(bucket.x0).toBeLessThanOrEqual(bucket.middle)
      expect(bucket.middle).toBeLessThanOrEqual(bucket.x1)
      expect(bucket.low).toBeGreaterThanOrEqual(0)
      expect(bucket.high).toBeLessThanOrEqual(1)
      const previous = buckets[index - 1]
      if (previous !== undefined) expect(previous.x1).toBeLessThanOrEqual(bucket.x0)
    }
  })

  it('has nothing to draw for an empty series', () => {
    expect(bucketSeries([])).toEqual([])
    expect(pathOf(seriesPaper(bucketSeries([])))).toBe('')
    expect(areaOf(seriesPaper(bucketSeries([])))).toBe('')
  })
})

describe('the path of a series', () => {
  it('is one string with one move, whatever the bucket count', () => {
    const path = pathOf(seriesPaper(bucketSeries(series(5_000))))

    expect(path.match(/M/g)).toHaveLength(1)
    expect(path.startsWith('M ')).toBe(true)
    // Two vertices per bucket at most, so a five thousand point series is still a few hundred segments.
    expect(path.split('L').length - 1).toBeLessThanOrEqual(MAX_CHART_POINTS * 2)
  })

  it('closes the area down to the floor', () => {
    const area = areaOf(seriesPaper(bucketSeries(series(3))))

    expect(area.startsWith('M ')).toBe(true)
    expect(area.endsWith('L 100.00 100 Z')).toBe(true)
  })

  it('draws a flat series on the floor rather than nothing', () => {
    const flat = pathOf(
      seriesPaper(
        bucketSeries(
          Array.from({ length: 3 }, (_, index) => ({ x: index / 2, y: 0, sample: index })),
        ),
      ),
    )

    expect(flat).toBe('M 0.00 100.00 L 50.00 100.00 L 100.00 100.00')
  })
})

describe('bucketAt', () => {
  const buckets = bucketSeries(series(1_000))

  it('picks the bucket a position falls in', () => {
    const middle = buckets[Math.floor(buckets.length / 2)]
    expect(middle).toBeDefined()
    if (middle === undefined) return

    expect(bucketAt(buckets, middle.middle)).toBe(middle)
  })

  it('clamps past either end and between two spans', () => {
    expect(bucketAt(buckets, -5)).toBe(buckets[0])
    expect(bucketAt(buckets, 5)).toBe(buckets.at(-1))

    const first = buckets[0]
    const second = buckets[1]
    if (first === undefined || second === undefined) return
    // A position in the gap between two buckets resolves to the nearer of the two rather than to nothing.
    expect(bucketAt(buckets, first.x1)).toBe(first)
    expect(bucketAt(buckets, second.x0)).toBe(second)
  })

  it('has no bucket for an empty series', () => {
    expect(bucketAt([], 0.5)).toBeNull()
  })
})

describe('cumulativeSeries', () => {
  it('adds the spend up and normalises it to the total', () => {
    const { total, points } = cumulativeSeries([{ cost: 1 }, { cost: 1 }, { cost: 2 }])

    expect(total).toBe(4)
    expect(points.map((point) => point.y)).toEqual([0.25, 0.5, 1])
    expect(points.map((point) => point.sample)).toEqual([{ cost: 1 }, { cost: 1 }, { cost: 2 }])
  })

  it('stays flat when nothing cost anything', () => {
    const { total, points } = cumulativeSeries([{ cost: 0 }, { cost: 0 }])

    expect(total).toBe(0)
    expect(points.every((point) => point.y === 0)).toBe(true)
  })
})

describe('bucketSegments', () => {
  it('keeps a short lane exactly', () => {
    const bands = bucketSegments([segment(0), segment(1)])

    expect(bands).toHaveLength(2)
    expect(bands[1]).toMatchObject({ name: 'tool-1', start: 1_000, end: 1_500, count: 1 })
  })

  it('merges a long lane into bounded bands that still span the clock', () => {
    const segments = Array.from({ length: 5_000 }, (_, index) => segment(index))
    const bands = bucketSegments(segments)

    expect(bands.length).toBeLessThanOrEqual(MAX_CHART_POINTS)
    expect(bands.reduce((sum, band) => sum + band.count, 0)).toBe(5_000)
    expect(bands[0]?.start).toBe(0)
    expect(bands.at(-1)?.end).toBe(segments.at(-1)?.end)
  })

  it('colours a merged band by its longest segment', () => {
    const long: InsightsSegment = { kind: 'tool', category: 'edit', name: 'apply_patch', start: 0, end: 9_000 }
    const segments = [segment(0), long, ...Array.from({ length: 400 }, (_, index) => segment(index + 1))]
    const bands = bucketSegments(segments, 2)

    expect(bands).toHaveLength(2)
    expect(bands[0]?.name).toBe('apply_patch')
    expect(bands[0]?.category).toBe('edit')
  })
})

describe('boundsOf', () => {
  it('folds the span of every lane without spreading its segments', () => {
    const lanes = [
      { segments: [segment(2), segment(0)] },
      { segments: [{ ...segment(5), start: 10_000, end: 12_000 }] },
    ]

    expect(boundsOf(lanes)).toEqual({ from: 0, to: 12_000 })
  })

  it('has no bounds when nothing has run', () => {
    expect(boundsOf([])).toBeNull()
    expect(boundsOf([{ segments: [] }])).toBeNull()
  })

  it('gives a single instant a span to draw', () => {
    expect(boundsOf([{ segments: [{ ...segment(0), start: 500, end: 500 }] }])).toEqual({ from: 500, to: 501 })
  })
})
