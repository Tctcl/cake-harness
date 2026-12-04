import { describe, expect, it } from 'vitest'

import { blocks, quotaOfMeter, quotaOfResponse, REFUSAL_BACKOFF_MS, resetTimeOf, windowOf } from './quota.js'

const NOW = new Date('2026-05-01T12:00:00.000Z')

describe('quotaOfResponse', () => {
  it('reads `retry-after` seconds as a reset', () => {
    const observation = quotaOfResponse(429, { 'retry-after': '120' }, NOW)

    expect(observation).toMatchObject({ state: 'exhausted', source: 'error' })
    expect(observation?.resetsAt).toEqual(new Date(NOW.getTime() + 120_000))
  })

  it('falls back to the fifteen-minute backoff when a refusal names no reset', () => {
    const observation = quotaOfResponse(429, {}, NOW)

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
    })
    expect(quotaOfMeter({ window: 'monthly', percent: 100, resetsAt: null }, NOW)).toMatchObject({
      state: 'exhausted',
      resetsAt: new Date(NOW.getTime() + REFUSAL_BACKOFF_MS),
    })
  })
})

describe('blocks', () => {
  it('blocks only an exhausted window that has not reopened, and never an unknown one', () => {
    expect(blocks(undefined, NOW)).toBe(false)
    expect(blocks({ state: 'unknown', window: null, resetsAt: null, source: 'header', detail: null }, NOW)).toBe(false)
    expect(
      blocks({ state: 'exhausted', window: null, resetsAt: null, source: 'error', detail: null }, NOW),
    ).toBe(true)
    expect(
      blocks({ state: 'exhausted', window: null, resetsAt: new Date(NOW.getTime() - 1), source: 'error', detail: null }, NOW),
    ).toBe(false)
  })
})
