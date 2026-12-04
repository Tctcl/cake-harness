import { describe, expect, it } from 'vitest'

import { formatCap, formatCost, formatMeter, formatReset, formatTokens, formatTurnSpend } from './usage-format.ts'

describe('formatTokens', () => {
  it('abbreviates only once a digit stops being read', () => {
    expect(formatTokens(0)).toBe('0')
    expect(formatTokens(940)).toBe('940')
    expect(formatTokens(1_200)).toBe('1.2k')
    expect(formatTokens(26_000)).toBe('26k')
    expect(formatTokens(1_400_000)).toBe('1.4M')
  })
})

describe('formatCost', () => {
  it('keeps four decimals below a cent and cents above it', () => {
    expect(formatCost(0)).toBe('$0')
    expect(formatCost(0.004)).toBe('$0.004')
    expect(formatCost(0.0061)).toBe('$0.0061')
    expect(formatCost(0.5)).toBe('$0.50')
    expect(formatCost(1.5)).toBe('$1.50')
  })
})

describe('formatTurnSpend', () => {
  it('reads as the line under an answer', () => {
    expect(formatTurnSpend({ input: 1_200, output: 340, billedTokens: 1_540, costUsd: 0.004 }))
      .toBe('1.2k in · 340 out · $0.004')
  })

  it('says a call was unpriced rather than calling it free', () => {
    expect(formatTurnSpend({ input: 1_200, output: 340, billedTokens: 1_540, costUsd: null }))
      .toBe('1.2k in · 340 out · unpriced')
  })
})

describe('formatMeter', () => {
  it('names the window and its percentage, never a dollar figure', () => {
    expect(formatMeter('rolling', 30)).toBe('5-hour 30%')
    expect(formatMeter('weekly', 100)).toBe('Weekly 100%')
    expect(formatMeter('monthly', 47.6)).toBe('Monthly 48%')
    // A window this code has not met is passed through rather than guessed at.
    expect(formatMeter('daily', 5)).toBe('daily 5%')
  })
})

describe('formatReset', () => {
  it('writes the reset instant in UTC, and nothing when the provider did not say', () => {
    expect(formatReset('2026-11-21T15:00:00.000Z')).toBe('resets 2026-11-21 15:00 UTC')
    expect(formatReset(null)).toBeNull()
  })
})

describe('formatCap', () => {
  it('writes the unit the cap is in', () => {
    expect(formatCap('usd', 12.4, 20)).toBe('$12.40 of $20.00')
    expect(formatCap('tokens', 1_240_000, 2_000_000)).toBe('1.2M of 2.0M tokens')
  })
})
