import { describe, expect, it, vi } from 'vitest'

import { createFrameLimiter, stableFrameKey } from './frames.js'

/** A hand-driven clock and timer queue, so a test says exactly when an interval opens. */
const harness = (intervalMs = 500) => {
  let clock = 0
  const timers: { at: number; callback: () => void }[] = []
  const sent: string[] = []
  const limiter = createFrameLimiter<string>({
    intervalMs,
    key: (update) => update,
    send: (update) => sent.push(update),
    now: () => clock,
    setTimer: (callback, delayMs) => {
      timers.push({ at: clock + delayMs, callback })

      return timers.length - 1
    },
    clearTimer: (timer) => {
      const entry = timers[timer as number]
      if (entry !== undefined) entry.at = Number.POSITIVE_INFINITY
    },
  })

  return {
    limiter,
    sent,
    advance(ms: number) {
      clock += ms
      for (const timer of [...timers].sort((left, right) => left.at - right.at)) {
        if (timer.at <= clock) {
          timer.at = Number.POSITIVE_INFINITY
          timer.callback()
        }
      }
    },
  }
}

describe('createFrameLimiter', () => {
  it('sends the first state at once, so a reader never waits for an interval', () => {
    const { limiter, sent } = harness()

    limiter.push('first')

    expect(sent).toEqual(['first'])
  })

  it('holds every commit inside the window and sends only the newest when it opens', () => {
    const { limiter, sent, advance } = harness()
    limiter.push('first')

    limiter.push('second')
    limiter.push('third')
    limiter.push('fourth')
    expect(sent).toEqual(['first'])

    advance(500)
    expect(sent).toEqual(['first', 'fourth'])
  })

  it('sends nothing when the newest state is the one already sent', () => {
    const { limiter, sent } = harness()
    limiter.push('same')
    limiter.push('same')

    expect(sent).toEqual(['same'])
  })

  it('opens a new window after a held frame, rather than sending a burst behind it', () => {
    const { limiter, sent, advance } = harness()
    limiter.push('first')
    limiter.push('held')
    advance(500)
    expect(sent).toEqual(['first', 'held'])

    limiter.push('next')
    expect(sent).toEqual(['first', 'held'])

    advance(500)
    expect(sent).toEqual(['first', 'held', 'next'])
  })

  it('sends nothing after stop, even for a frame that was already waiting', () => {
    const { limiter, sent, advance } = harness()
    limiter.push('first')
    limiter.push('held')
    limiter.stop()

    advance(5_000)
    limiter.push('late')

    expect(sent).toEqual(['first'])
  })

  it('uses the real timer by default', async () => {
    vi.useFakeTimers()
    try {
      const sent: string[] = []
      const limiter = createFrameLimiter<string>({
        intervalMs: 500,
        key: (update) => update,
        send: (update) => sent.push(update),
      })
      limiter.push('first')
      limiter.push('second')
      expect(sent).toEqual(['first'])

      vi.advanceTimersByTime(600)
      expect(sent).toEqual(['first', 'second'])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('stableFrameKey', () => {
  it('ignores the sequence and emit time, which differ on every emit', () => {
    expect(stableFrameKey({ sequence: 1, emittedAt: 1_000, messages: ['hello'] })).toBe(
      stableFrameKey({ sequence: 2, emittedAt: 2_000, messages: ['hello'] }),
    )
  })

  it('still tells two different states apart', () => {
    expect(stableFrameKey({ sequence: 1, emittedAt: 1_000, messages: ['hello'] })).not.toBe(
      stableFrameKey({ sequence: 1, emittedAt: 1_000, messages: ['hello', 'there'] }),
    )
  })

  it('lets the limiter drop a repeated state that only moved its own bookkeeping', () => {
    let clock = 0
    const timers: { at: number; callback: () => void }[] = []
    const sent: { sequence: number; emittedAt: number; messages: string[] }[] = []
    const limiter = createFrameLimiter<{ sequence: number; emittedAt: number; messages: string[] }>({
      intervalMs: 500,
      key: stableFrameKey,
      send: (update) => sent.push(update),
      now: () => clock,
      setTimer: (callback, delayMs) => {
        timers.push({ at: clock + delayMs, callback })

        return timers.length - 1
      },
      clearTimer: () => undefined,
    })

    limiter.push({ sequence: 1, emittedAt: 1_000, messages: ['hello'] })
    // The same transcript again: only the frame's own sequence number and timestamp moved.
    limiter.push({ sequence: 2, emittedAt: 2_000, messages: ['hello'] })
    clock += 500
    for (const timer of timers) timer.callback()

    expect(sent).toHaveLength(1)
  })
})
