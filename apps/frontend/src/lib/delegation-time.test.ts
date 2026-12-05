import { describe, expect, it } from 'vitest'

import { delegationElapsedOf } from './delegation-time.ts'

const START = Date.UTC(2026, 0, 1, 12, 0, 0)

describe('delegationElapsedOf', () => {
  it('measures a running child against the clock it is asked about', () => {
    expect(delegationElapsedOf({ startedAt: START, finishedAt: null }, START + 134_000)).toBe(134_000)
  })

  it('keeps a finished child’s own duration, whatever the clock says now', () => {
    const finished = { startedAt: START, finishedAt: START + 15_000 }

    expect(delegationElapsedOf(finished, START + 600_000)).toBe(15_000)
  })

  it('never reports a negative duration, even for a clock that runs behind the server', () => {
    expect(delegationElapsedOf({ startedAt: START, finishedAt: null }, START - 5_000)).toBe(0)
  })
})
