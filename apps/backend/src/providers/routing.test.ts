import { describe, expect, it } from 'vitest'

import type { ModelRoute, QuotaState } from './routing.js'
import { defaultRoute, pointerAfter, route, SKEW_MS } from './routing.js'

const NOW = new Date('2026-05-01T12:00:00.000Z')
const later = (ms: number): Date => new Date(NOW.getTime() + ms)

const failover = (accountIds: readonly string[]): ModelRoute => ({
  modelKey: 'anthropic:claude-fable-5',
  tiers: [{ strategy: 'failover', accountIds }],
})

const quota = (entries: readonly { accountId: string; state: QuotaState['state']; resetsAt?: Date | null }[]): ReadonlyMap<string, QuotaState> =>
  new Map(
    entries.map((entry) => [
      entry.accountId,
      { accountId: entry.accountId, state: entry.state, resetsAt: entry.resetsAt ?? null },
    ]),
  )

describe('defaultRoute', () => {
  it('is one failover tier over every offering account, in the order they were added', () => {
    expect(defaultRoute('anthropic:claude-fable-5', ['new', 'old'])).toEqual(
      failover(['new', 'old']),
    )
  })

  it('has no tier when no account offers the model', () => {
    expect(defaultRoute('gone:model', []).tiers).toEqual([])
  })
})

describe('route', () => {
  it('emits the first tier’s accounts in order when nothing is exhausted', () => {
    const decision = route({ route: failover(['a', 'b', 'c']), quota: new Map(), now: NOW })

    expect(decision).toEqual({
      attempts: [
        { accountId: 'a', tier: 0 },
        { accountId: 'b', tier: 0 },
        { accountId: 'c', tier: 0 },
      ],
      mode: 'normal',
      resetsAt: null,
    })
  })

  it('skips an account whose window is still closed, and keeps the rest', () => {
    const decision = route({
      route: failover(['a', 'b']),
      quota: quota([{ accountId: 'a', state: 'exhausted', resetsAt: later(60 * 60_000) }]),
      now: NOW,
    })

    expect(decision.attempts).toEqual([{ accountId: 'b', tier: 0 }])
    expect(decision.mode).toBe('normal')
  })

  it('treats a window that expired within the skew as open, so no write is needed for it', () => {
    const decision = route({
      route: failover(['a', 'b']),
      quota: quota([{ accountId: 'a', state: 'exhausted', resetsAt: later(-SKEW_MS / 2) }]),
      now: NOW,
    })

    expect(decision.attempts.map((attempt) => attempt.accountId)).toEqual(['a', 'b'])
  })

  it('does not block on an unknown window: no news is not proof of an empty allowance', () => {
    const decision = route({
      route: failover(['a']),
      quota: quota([{ accountId: 'a', state: 'unknown' }]),
      now: NOW,
    })

    expect(decision.attempts).toEqual([{ accountId: 'a', tier: 0 }])
  })

  it('advances to the next tier only when every account of the earlier one is dead', () => {
    const decision = route({
      route: {
        modelKey: 'anthropic:claude-fable-5',
        tiers: [
          { strategy: 'failover', accountIds: ['a', 'b'] },
          { strategy: 'failover', accountIds: ['c'] },
        ],
      },
      quota: quota([
        { accountId: 'a', state: 'exhausted', resetsAt: later(3_600_000) },
        { accountId: 'b', state: 'exhausted', resetsAt: later(3_600_000) },
        { accountId: 'c', state: 'ok' },
      ]),
      now: NOW,
    })

    expect(decision.attempts).toEqual([{ accountId: 'c', tier: 1 }])
  })

  it('stops at a single tier whose account is exhausted instead of falling over', () => {
    const decision = route({
      route: {
        modelKey: 'anthropic:claude-fable-5',
        tiers: [
          { strategy: 'single', accountIds: ['a'] },
          { strategy: 'failover', accountIds: ['b'] },
        ],
      },
      quota: quota([{ accountId: 'a', state: 'exhausted', resetsAt: later(1_800_000) }, { accountId: 'b', state: 'ok' }]),
      now: NOW,
    })

    expect(decision.attempts).toEqual([])
    expect(decision.mode).toBe('exhausted')
    expect(decision.resetsAt).toEqual(later(1_800_000))
  })

  it('starts a round-robin tier after the account it served last time, and wraps', () => {
    const modelRoute: ModelRoute = {
      modelKey: 'anthropic:claude-fable-5',
      tiers: [{ strategy: 'round-robin', accountIds: ['a', 'b', 'c'] }],
    }
    const pointers = { 'anthropic:claude-fable-5:0': 'b' }

    expect(route({ route: modelRoute, quota: new Map(), now: NOW, pointers }).attempts.map((a) => a.accountId)).toEqual([
      'c',
      'a',
      'b',
    ])
    expect(pointerAfter(pointers, 'anthropic:claude-fable-5', 0, 'c')).toEqual({ 'anthropic:claude-fable-5:0': 'c' })
  })

  it('makes one Extra-Usage attempt past a reported allowance, because a plan may still honour it', () => {
    const decision = route({
      route: failover(['a', 'b']),
      quota: quota([
        { accountId: 'a', state: 'exhausted', resetsAt: later(3_600_000) },
        { accountId: 'b', state: 'exhausted', resetsAt: later(1_800_000) },
      ]),
      now: NOW,
    })

    // The account that ran out most recently is the one tried, and the earliest reset is what the refusal names.
    expect(decision.attempts).toEqual([{ accountId: 'a', tier: 0 }])
    expect(decision.mode).toBe('extra-usage')
    expect(decision.resetsAt).toEqual(later(1_800_000))
  })

  it('withholds the Extra-Usage attempt from an account inside its refusal backoff', () => {
    const decision = route({
      route: failover(['a', 'b']),
      quota: quota([
        { accountId: 'a', state: 'exhausted', resetsAt: later(3_600_000) },
        { accountId: 'b', state: 'exhausted', resetsAt: later(1_800_000) },
      ]),
      now: NOW,
      backedOff: new Set(['a', 'b']),
    })

    expect(decision.attempts).toEqual([])
    expect(decision.mode).toBe('exhausted')
    // The refusal still says when the account reopens, even though it was not spent again.
    expect(decision.resetsAt).toEqual(later(1_800_000))
  })

  it('skips an account a call is about to wait a throttle out, and names its reset', () => {
    const decision = route({
      route: failover(['a']),
      quota: quota([{ accountId: 'a', state: 'exhausted', resetsAt: later(45_000) }]),
      now: NOW,
      paused: new Set(['a']),
    })

    // The reset is inside the skew, so the account would otherwise be spent; a pause is not a reason to ask again.
    expect(decision.attempts).toEqual([])
    expect(decision.mode).toBe('exhausted')
    expect(decision.resetsAt).toEqual(later(45_000))
  })
})
