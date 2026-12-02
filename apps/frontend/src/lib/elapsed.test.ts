import { describe, expect, it } from 'vitest'

import { elapsedLabel } from './elapsed.ts'

describe('elapsedLabel', () => {
  it('counts seconds, then minutes, then hours, without ever showing a negative', () => {
    expect(elapsedLabel(0)).toBe('0s')
    expect(elapsedLabel(42_900)).toBe('42s')
    expect(elapsedLabel(67_000)).toBe('1m 07s')
    expect(elapsedLabel(3_930_000)).toBe('1h 05m')
    // A clock skew between the browser and the frame that started it must not print "-3s".
    expect(elapsedLabel(-3_000)).toBe('0s')
  })
})
