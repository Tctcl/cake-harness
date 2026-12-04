import { describe, expect, it } from 'vitest'

import { admitsTurn, assessBudget, BUDGET_WARN_SHARE, describeBudget } from './budget.js'

const usd = 10
const month = (tokens: number, costUsd: number) => ({ tokens, costUsd })

describe('assessBudget', () => {
  it('has nothing to say for a workspace without a cap', () => {
    expect(assessBudget(null, month(1_000_000, 4))).toEqual({
      level: 'none',
      kind: null,
      limit: null,
      used: 0,
      share: null,
    })
  })

  it('counts dollars for a dollar cap and tokens for a token cap', () => {
    expect(assessBudget({ kind: 'usd', limit: usd }, month(9_000_000, 4)).used).toBe(4)
    expect(assessBudget({ kind: 'tokens', limit: usd }, month(4, 9_000_000)).used).toBe(4)
  })

  it('stays ok below 80 %, warns at 80 % and refuses only at the cap', () => {
    const budget = { kind: 'usd' as const, limit: usd }

    expect(assessBudget(budget, month(0, 7.99)).level).toBe('ok')
    expect(assessBudget(budget, month(0, 8)).level).toBe('warn')
    expect(BUDGET_WARN_SHARE).toBe(0.8)
    // One cent short of the cap is still only a warning: the turn is admitted.
    expect(assessBudget(budget, month(0, 9.99)).level).toBe('warn')
    expect(assessBudget(budget, month(0, usd)).level).toBe('exceeded')
    expect(assessBudget(budget, month(0, 12)).level).toBe('exceeded')
  })

  it('clamps the share so a bar cannot draw past full', () => {
    expect(assessBudget({ kind: 'usd', limit: usd }, month(0, 4)).share).toBe(0.4)
    expect(assessBudget({ kind: 'usd', limit: usd }, month(0, 25)).share).toBe(1)
  })

  it('refuses a turn only when the cap is reached', () => {
    expect(admitsTurn(assessBudget({ kind: 'tokens', limit: 1_000 }, month(999, 0)))).toBe(true)
    expect(admitsTurn(assessBudget({ kind: 'tokens', limit: 1_000 }, month(1_000, 0)))).toBe(false)
    expect(admitsTurn(assessBudget(null, month(1_000_000, 1_000)))).toBe(true)
  })
})

describe('describeBudget', () => {
  it('writes the figure in the unit the cap is in', () => {
    expect(describeBudget(assessBudget({ kind: 'usd', limit: 20 }, month(0, 12.4)))).toBe('$12.40 of $20.00')
    expect(describeBudget(assessBudget({ kind: 'tokens', limit: 2_000_000 }, month(1_240_000, 0))))
      .toBe('1,240,000 of 2,000,000 tokens')
  })
})
