import { describe, expect, it } from 'vitest'

import {
  abandonedOf,
  belongsToRun,
  caseNameOf,
  databaseUrlOf,
  runIdOf,
  TEMPLATE_COUNT,
  templateNameOf,
  workerTemplateOf,
} from './template.js'

const BASE = 'postgres://test:test@127.0.0.1:5432/cake_test'
const HOUR = 60 * 60 * 1000

describe('the Postgres test naming scheme', () => {
  it('names a run after its process and the moment it started', () => {
    expect(runIdOf(1_700_000_000_000, 4321)).toBe('4321_1700000000000')
  })

  it('keeps a run’s cases apart and inside its own names', () => {
    const run = runIdOf(1_700_000_000_000, 4321)
    const first = caseNameOf(run)
    const second = caseNameOf(run)

    expect(first).not.toBe(second)
    expect(first).toMatch(/^cake_t_4321_1700000000000_[0-9a-f]{8}$/)
    expect(templateNameOf(run)).toBe('cake_t_4321_1700000000000_tpl0')
    expect(templateNameOf(run, 7)).toBe('cake_t_4321_1700000000000_tpl7')
    expect(belongsToRun(first, run)).toBe(true)
    expect(belongsToRun(templateNameOf(run), run)).toBe(true)
    // Another run's database, and a table prefix of the old style, are neither.
    expect(belongsToRun(caseNameOf(runIdOf(1_700_000_000_001, 4321)), run)).toBe(false)
    expect(belongsToRun('abc123_0_users', run)).toBe(false)
  })

  it('spreads a run’s workers over its templates, and keeps every one inside the run', () => {
    const run = runIdOf(1_700_000_000_000, 4321)
    const names = new Set(
      Array.from({ length: 64 }, (_, pid) => workerTemplateOf(run, 4000 + pid)),
    )

    // Every worker copies from one of the run's own templates, and the templates are shared rather than one per worker.
    expect(names.size).toBe(TEMPLATE_COUNT)
    for (const name of names) expect(name).toMatch(/^cake_t_4321_1700000000000_tpl[0-7]$/)
    expect(workerTemplateOf(run, 4000)).toBe(workerTemplateOf(run, 4000 + TEMPLATE_COUNT))
  })

  it('leaves an abandoned run’s databases to the next run, and a live one’s alone', () => {
    const now = 1_700_000_000_000 + HOUR
    const abandoned = runIdOf(now - 2 * HOUR, 11)
    const live = runIdOf(now - 60_000, 22)
    const names = [
      templateNameOf(abandoned),
      caseNameOf(abandoned),
      caseNameOf(abandoned),
      templateNameOf(live),
      caseNameOf(live),
      'cake_test',
      'cake_agent_0hf2cn',
    ]

    expect(abandonedOf(names, now, HOUR)).toEqual([templateNameOf(abandoned), ...names.slice(1, 3)])
  })

  it('builds a connection string for one database of the same server', () => {
    expect(databaseUrlOf(BASE, 'cake_t_1_2_tpl')).toBe('postgres://test:test@127.0.0.1:5432/cake_t_1_2_tpl')
  })
})
