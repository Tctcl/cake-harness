import { describe, expect, it } from 'vitest'

import {
  blocks,
  quotaOfMeter,
  quotaOfResponse,
  RATE_LIMIT_BACKOFF_MS,
  RATE_LIMIT_RESET_MS,
  REFUSAL_BACKOFF_MS,
  refusalKind,
  resetTimeOf,
  windowOf,
} from './quota.js'

const NOW = new Date('2026-05-01T12:00:00.000Z')

/** What OpenCode Go answered on staging when a burst of six sessions hit one key. */
const RATE_LIMIT_BODY = '{"type":"rate_limit_error","message":"Rate limit exceeded. Please try again later."}'

/** What the same provider answers when the plan's own window is spent. */
const QUOTA_BODY = '{"type":"GoUsageLimitError","message":"Monthly usage limit reached"}'

describe('quotaOfResponse', () => {
  it('reads `retry-after` seconds as a reset', () => {
    const observation = quotaOfResponse(429, { 'retry-after': '120' }, NOW)

    expect(observation).toMatchObject({ state: 'exhausted', source: 'error' })
    expect(observation?.resetsAt).toEqual(new Date(NOW.getTime() + 120_000))
  })

  it('calls a 429 with a short reset a rate limit and blocks only until it', () => {
    const observation = quotaOfResponse(429, { 'retry-after': '45' }, NOW, RATE_LIMIT_BODY)

    expect(observation).toMatchObject({ state: 'exhausted', refusal: 'rate-limit' })
    expect(observation?.resetsAt).toEqual(new Date(NOW.getTime() + 45_000))
    expect(blocks(observation, NOW)).toBe(true)
    // The block ends at the reset: one second later the account is spendable again, not fifteen minutes later.
    expect(blocks(observation, new Date(NOW.getTime() + 45_001))).toBe(false)
  })

  it('reads the throttle from the body even when the provider names no reset', () => {
    const observation = quotaOfResponse(429, {}, NOW, RATE_LIMIT_BODY)

    expect(observation).toMatchObject({ refusal: 'rate-limit' })
    // The throttle's own short floor, not the fifteen-minute allowance backoff.
    expect(observation?.resetsAt).toEqual(new Date(NOW.getTime() + RATE_LIMIT_BACKOFF_MS))
  })

  it('never calls a used-up plan a rate limit, whatever its reset hint says', () => {
    const observation = quotaOfResponse(429, { 'retry-after': '30' }, NOW, QUOTA_BODY)

    expect(observation).toMatchObject({ state: 'exhausted', refusal: 'quota' })
    expect(observation?.resetsAt).toEqual(new Date(NOW.getTime() + 30_000))
  })

  it('treats 402 as the plan, not as a pace', () => {
    const observation = quotaOfResponse(402, { 'retry-after': '10' }, NOW)

    expect(observation).toMatchObject({ state: 'exhausted', refusal: 'quota' })
  })

  it('falls back to the fifteen-minute backoff when a bare refusal names no reset', () => {
    const observation = quotaOfResponse(429, {}, NOW)

    expect(observation).toMatchObject({ refusal: 'quota' })
    expect(observation?.resetsAt).toEqual(new Date(NOW.getTime() + REFUSAL_BACKOFF_MS))
  })

  it('reads an Anthropic bucket that is empty, with its own reset', () => {
    const observation = quotaOfResponse(
      200,
      {
        'anthropic-ratelimit-requests-remaining': '0',
        'anthropic-ratelimit-requests-reset': '2026-05-01T13:00:00.000Z',
      },
      NOW,
    )

    expect(observation).toMatchObject({ state: 'exhausted', source: 'header', window: 'requests' })
    expect(observation?.resetsAt).toEqual(new Date('2026-05-01T13:00:00.000Z'))
  })

  it('reads an OpenAI-style empty bucket and its reset header', () => {
    const observation = quotaOfResponse(
      200,
      { 'x-ratelimit-remaining-tokens': '0', 'x-ratelimit-reset-tokens': '60' },
      NOW,
    )

    expect(observation).toMatchObject({ state: 'exhausted', window: 'tokens' })
    expect(observation?.resetsAt).toEqual(new Date(NOW.getTime() + 60_000))
  })

  it('does not call a bucket that still has room exhaustion', () => {
    expect(quotaOfResponse(200, { 'anthropic-ratelimit-requests-remaining': '17' }, NOW)).toBeUndefined()
  })

  it('says nothing about a successful response with no rate-limit headers', () => {
    expect(quotaOfResponse(200, {}, NOW)).toBeUndefined()
  })

  it('is not exhaustion for an auth failure: that is a re-sign-in, not a window', () => {
    expect(quotaOfResponse(401, {}, NOW)).toBeUndefined()
    expect(quotaOfResponse(403, {}, NOW)).toBeUndefined()
  })
})

describe('refusalKind', () => {
  it('reads the wording of both refusals before the reset', () => {
    const now = NOW

    expect(refusalKind({ status: 429, body: QUOTA_BODY, resetsAt: new Date(NOW.getTime() + 5_000), now })).toBe('quota')
    expect(refusalKind({ status: 429, body: RATE_LIMIT_BODY, resetsAt: new Date(NOW.getTime() + 3_600_000), now })).toBe(
      'rate-limit',
    )
    expect(refusalKind({ status: 429, body: 'Too many requests', resetsAt: null, now })).toBe('rate-limit')
  })

  it('reads a close reset as a throttle and a far one as the plan when the body says nothing', () => {
    expect(refusalKind({ status: 429, body: null, resetsAt: new Date(NOW.getTime() + RATE_LIMIT_RESET_MS), now: NOW })).toBe(
      'rate-limit',
    )
    expect(
      refusalKind({ status: 429, body: null, resetsAt: new Date(NOW.getTime() + RATE_LIMIT_RESET_MS + 1), now: NOW }),
    ).toBe('quota')
    expect(refusalKind({ status: 429, body: null, resetsAt: null, now: NOW })).toBe('quota')
  })
})

describe('resetTimeOf', () => {
  it('reads seconds, epoch seconds, milliseconds and dates', () => {
    expect(resetTimeOf('30', NOW)).toEqual(new Date(NOW.getTime() + 30_000))
    expect(resetTimeOf('1767225600', NOW)).toEqual(new Date(1_767_225_600_000))
    expect(resetTimeOf('1767225600000', NOW)).toEqual(new Date(1_767_225_600_000))
    expect(resetTimeOf('2026-05-01T13:00:00.000Z', NOW)).toEqual(new Date('2026-05-01T13:00:00.000Z'))
    expect(resetTimeOf('not a time', NOW)).toBeUndefined()
  })
})

describe('windows and meters', () => {
  it('names the windows the providers meter', () => {
    expect(windowOf('requests')).toBe('requests')
    expect(windowOf('monthly')).toBe('monthly')
    expect(windowOf('week')).toBe('weekly')
    expect(windowOf('something')).toBeNull()
  })

  it('turns a meter into a window, exhausted only at 100 %', () => {
    expect(quotaOfMeter({ window: 'monthly', percent: 62, resetsAt: null }, NOW)).toMatchObject({
      state: 'ok',
      source: 'meter',
      refusal: null,
    })
    expect(quotaOfMeter({ window: 'monthly', percent: 100, resetsAt: null }, NOW)).toMatchObject({
      state: 'exhausted',
      refusal: 'quota',
      resetsAt: new Date(NOW.getTime() + REFUSAL_BACKOFF_MS),
    })
  })
})

describe('blocks', () => {
  it('blocks only an exhausted window that has not reopened, and never an unknown one', () => {
    expect(blocks(undefined, NOW)).toBe(false)
    expect(blocks({ state: 'unknown', window: null, resetsAt: null, source: 'header', refusal: null, detail: null }, NOW)).toBe(
      false,
    )
    expect(
      blocks({ state: 'exhausted', window: null, resetsAt: null, source: 'error', refusal: 'quota', detail: null }, NOW),
    ).toBe(true)
    expect(
      blocks(
        {
          state: 'exhausted',
          window: null,
          resetsAt: new Date(NOW.getTime() - 1),
          source: 'error',
          refusal: 'rate-limit',
          detail: null,
        },
        NOW,
      ),
    ).toBe(false)
  })
})
