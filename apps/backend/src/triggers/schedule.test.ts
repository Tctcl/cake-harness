import { describe, expect, it } from 'vitest'

import { assertTimeZone, nextFire, parseCron } from './schedule.js'

const at = (iso: string): Date => new Date(iso)

describe('parseCron', () => {
  it('reads a five-field expression into its sets', () => {
    const fields = parseCron('*/15 9-17 * * 1-5')
    expect([...fields.minutes].sort((a, b) => a - b)).toEqual([0, 15, 30, 45])
    expect(fields.hours.size).toBe(9)
    expect(fields.daysOfWeek.has(1)).toBe(true)
    expect(fields.daysOfWeek.has(6)).toBe(false)
  })

  it('expands a range of months and a list of days', () => {
    const fields = parseCron('0 0 1,15 1-3 *')
    expect(fields.months.has(1)).toBe(true)
    expect(fields.months.has(3)).toBe(true)
    expect(fields.months.has(4)).toBe(false)
    expect([...fields.daysOfMonth].sort((a, b) => a - b)).toEqual([1, 15])
  })

  it('rejects an expression that is not five fields, and a field with no value in it', () => {
    expect(() => parseCron('0 0 * *')).toThrow(/five/)
    expect(() => parseCron('61 0 * * *')).toThrow(/minute/)
  })
})

describe('nextFire', () => {
  it('answers the next minute a schedule matches', () => {
    expect(nextFire('*/15 * * * *', 'UTC', at('2026-03-01T10:07:00Z'))?.toISOString()).toBe(
      '2026-03-01T10:15:00.000Z',
    )
  })

  it('never answers the instant it was asked about, so a tick cannot fire the same minute twice', () => {
    expect(nextFire('* * * * *', 'UTC', at('2026-03-01T10:07:00Z'))?.toISOString()).toBe(
      '2026-03-01T10:08:00.000Z',
    )
  })

  it('reads the expression in the zone it was given, not in the server\'s', () => {
    // 09:00 in Berlin is 08:00 UTC in March: the same expression lands on a different instant in another zone.
    expect(nextFire('0 9 * * *', 'Europe/Berlin', at('2026-03-01T00:00:00Z'))?.toISOString()).toBe(
      '2026-03-01T08:00:00.000Z',
    )
    expect(nextFire('0 9 * * *', 'UTC', at('2026-03-01T00:00:00Z'))?.toISOString()).toBe(
      '2026-03-01T09:00:00.000Z',
    )
  })

  it('skips the hour a zone does not have, instead of firing twice for it', () => {
    // Berlin jumps 02:00–03:00 on 29 March 2026, so that day has no 02:30: the next fire is the 30th, not a second one
    // in the same night.
    const next = nextFire('30 2 * * *', 'Europe/Berlin', at('2026-03-28T23:00:00Z'))
    expect(next?.toISOString()).toBe('2026-03-30T00:30:00.000Z')
  })

  it('honours a weekday set', () => {
    // 2026-03-01 is a Sunday; the next Saturday is the 7th.
    expect(nextFire('0 12 * * 6', 'UTC', at('2026-03-01T00:00:00Z'))?.toISOString()).toBe(
      '2026-03-07T12:00:00.000Z',
    )
  })

  it('answers nothing for a date that never comes', () => {
    expect(nextFire('0 0 31 2 *', 'UTC', at('2026-03-01T00:00:00Z'))).toBeUndefined()
  })
})

describe('assertTimeZone', () => {
  it('accepts a real zone and refuses a made-up one', () => {
    expect(() => assertTimeZone('Europe/Berlin')).not.toThrow()
    expect(() => assertTimeZone('Mars/Olympus')).toThrow(/time zone/)
  })
})
