import { describe, expect, it } from 'vitest'

import { RATE_LIMIT_RESET_MS } from './quota.js'
import { isThrottle, pause, throttledAccounts, WAIT_CAP_MS, WAIT_JITTER_MS, WAIT_ROUNDS, waitFor } from './rate-limit.js'

const NOW = new Date('2026-05-01T12:00:00.000Z')
const at = (ms: number): Date => new Date(NOW.getTime() + ms)

describe('isThrottle', () => {
  it('believes the provider that named a throttle, whatever the reset', () => {
    expect(isThrottle({ refusal: 'rate-limit', resetsAt: at(3_600_000), now: NOW })).toBe(true)
  })

  it('never calls a spent allowance a throttle, even one that reopens in a minute', () => {
    expect(isThrottle({ refusal: 'quota', resetsAt: at(30_000), now: NOW })).toBe(false)
  })

  it('decides on the reset when all it has is a stored row', () => {
    expect(isThrottle({ refusal: null, resetsAt: at(RATE_LIMIT_RESET_MS), now: NOW })).toBe(true)
    expect(isThrottle({ refusal: null, resetsAt: at(RATE_LIMIT_RESET_MS + 1), now: NOW })).toBe(false)
    expect(isThrottle({ refusal: null, resetsAt: null, now: NOW })).toBe(false)
  })
})

describe('waitFor', () => {
  it('waits the reset out, plus a jitter that keeps parallel sessions apart', () => {
    const wait = waitFor({ refusal: 'rate-limit', resetsAt: at(45_000), now: NOW, waited: 0, round: 0 })

    expect(wait).toBeGreaterThanOrEqual(45_000)
    expect(wait).toBeLessThanOrEqual(45_000 + WAIT_JITTER_MS)
  })

  it('does not wait for a reset too far away to be a throttle', () => {
    expect(waitFor({ refusal: null, resetsAt: at(30 * 60_000), now: NOW, waited: 0, round: 0 })).toBeUndefined()
    expect(waitFor({ refusal: 'quota', resetsAt: at(45_000), now: NOW, waited: 0, round: 0 })).toBeUndefined()
    expect(waitFor({ refusal: 'rate-limit', resetsAt: null, now: NOW, waited: 0, round: 0 })).toBeUndefined()
  })

  it('stops once the call has waited its cap, instead of sitting there for hours', () => {
    expect(waitFor({ refusal: 'rate-limit', resetsAt: at(45_000), now: NOW, waited: WAIT_CAP_MS - 40_000, round: 0 })).toBeUndefined()
    expect(waitFor({ refusal: 'rate-limit', resetsAt: at(45_000), now: NOW, waited: 60_000, round: 0 })).toBeDefined()
  })

  it('stops once the rounds are spent, so a throttle that never lifts is a refusal', () => {
    expect(waitFor({ refusal: 'rate-limit', resetsAt: at(1_000), now: NOW, waited: 0, round: WAIT_ROUNDS })).toBeUndefined()
    expect(waitFor({ refusal: 'rate-limit', resetsAt: at(1_000), now: NOW, waited: 0, round: WAIT_ROUNDS - 1 })).toBeDefined()
  })
})

describe('throttledAccounts', () => {
  it('names the accounts a call is about to wait for, and nothing else', () => {
    const quota = new Map([
      ['throttled', { accountId: 'throttled', state: 'exhausted' as const, resetsAt: at(45_000) }],
      ['spent', { accountId: 'spent', state: 'exhausted' as const, resetsAt: at(30 * 60_000) }],
      ['open', { accountId: 'open', state: 'exhausted' as const, resetsAt: at(-1_000) }],
      ['fine', { accountId: 'fine', state: 'unknown' as const, resetsAt: null }],
      ['never', { accountId: 'never', state: 'exhausted' as const, resetsAt: null }],
    ])

    // A spent allowance and a window that already reopened are not pauses: one refuses, the other is spendable.
    expect([...throttledAccounts(quota, NOW)]).toEqual(['throttled'])
  })
})

describe('pause', () => {
  it('resolves when the time is up', async () => {
    const started = Date.now()
    await pause(5)

    expect(Date.now() - started).toBeGreaterThanOrEqual(4)
  })

  it('gives up as soon as the call is aborted, which is what a stopped run needs', async () => {
    const controller = new AbortController()
    const started = Date.now()
    const slept = pause(30_000, controller.signal)
    controller.abort()
    await slept

    expect(Date.now() - started).toBeLessThan(1_000)
  })

  it('does not wait at all when the signal was already aborted', async () => {
    const started = Date.now()
    await pause(30_000, AbortSignal.abort())

    expect(Date.now() - started).toBeLessThan(1_000)
  })
})
