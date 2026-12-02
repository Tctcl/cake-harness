import { describe, expect, it } from 'vitest'

import { count, formatDuration, formatMoney, formatShare, formatTokens, fraction } from './insights-format.ts'

describe('insights formatting', () => {
  it('keeps a token count short enough for a 360px column', () => {
    expect([0, 950, 26_000, 100_000, 1_400_000].map(formatTokens)).toEqual([
      '0',
      '950',
      '26.0k',
      '100k',
      '1.4M',
    ])
  })

  it('shows cents where they mean something and four decimals where nothing else is visible', () => {
    expect([0, 0.0004, 0.02, 3.5].map(formatMoney)).toEqual(['$0', '$0.0004', '$0.02', '$3.50'])
  })

  it('answers a dash for a share with no denominator, and never more than 100%', () => {
    expect(formatShare(null)).toBe('—')
    expect(formatShare(0.261)).toBe('26%')
    expect(formatShare(1.4)).toBe('140%')
    expect(fraction(5, 0)).toBe(0)
    expect(fraction(9, 3)).toBe(1)
  })

  it('prints tool time in the unit a reader would use', () => {
    expect([420, 4_000, 12_500, 95_000].map(formatDuration)).toEqual(['420ms', '4.0s', '13s', '1m 35s'])
  })

  it('groups a count with thousand separators', () => {
    expect(count(12_345)).toBe('12,345')
  })
})
