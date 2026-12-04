import type { EntryRecord } from '@earendil-works/pi-durable'
import type { AssistantMessage, Usage } from '@earendil-works/pi-ai'
import { describe, expect, it } from 'vitest'

import { callsOfEntry, isPriced, monthStart, totalsOf, turnSpendOf } from './accounting.js'

/** A fixture `Usage` as pi-ai reports one, with the parts a case does not care about left at zero. */
const usageOf = (overrides: Partial<Usage> = {}): Usage => ({
  input: 1_000,
  output: 200,
  cacheRead: 4_000,
  cacheWrite: 100,
  totalTokens: 5_300,
  cost: { input: 0.003, output: 0.003, cacheRead: 0, cacheWrite: 0, total: 0.006 },
  ...overrides,
})

const answerOf = (overrides: Partial<AssistantMessage> = {}): AssistantMessage =>
  ({
    role: 'assistant',
    provider: 'opencode-go',
    model: 'deepseek-v4.1-flash',
    content: [{ type: 'text', text: 'done' }],
    stopReason: 'stop',
    timestamp: Date.UTC(2026, 4, 12, 9, 30),
    usage: usageOf(),
    ...overrides,
  }) as AssistantMessage

const entryOf = (overrides: Partial<EntryRecord> = {}): EntryRecord =>
  ({
    id: 7,
    conversationId: 3,
    kind: 'cake.assistant',
    model: [answerOf()],
    ...overrides,
  }) as EntryRecord

describe('callsOfEntry', () => {
  it('turns one answer into one call, splitting the counters the provider reported', () => {
    const calls = callsOfEntry(entryOf())

    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      callIndex: 1,
      provider: 'opencode-go',
      model: 'deepseek-v4.1-flash',
      spend: {
        input: 1_000,
        output: 200,
        cacheRead: 4_000,
        cacheWrite: 100,
        // The request's size: both cache sides count, output does not.
        tokens: 5_100,
        // The sum pi-ai reports as totalTokens, which a token budget counts.
        billedTokens: 5_300,
        costUsd: 0.006,
      },
    })
    expect(calls[0]?.at.getTime()).toBe(Date.UTC(2026, 4, 12, 9, 30))
  })

  it('counts nothing for an entry no model answered', () => {
    const userEntry = entryOf({ model: [{ role: 'user', content: 'hi', timestamp: 1 }] } as Partial<EntryRecord>)
    const toolEntry = entryOf({ model: [] })

    expect(callsOfEntry(userEntry)).toEqual([])
    expect(callsOfEntry(toolEntry)).toEqual([])
  })

  it('numbers two answers in one entry by their position, so a row is unique without a counter', () => {
    const calls = callsOfEntry(entryOf({ model: [answerOf(), answerOf({ timestamp: 2 })] } as Partial<EntryRecord>))

    expect(calls.map((call) => call.callIndex)).toEqual([1, 2])
  })

  it('leaves the cost empty for a model nothing can price, and keeps the tokens', () => {
    const unpriced = entryOf({
      model: [answerOf({ usage: usageOf({ cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }) })],
    } as Partial<EntryRecord>)

    expect(callsOfEntry(unpriced)[0]?.spend).toMatchObject({ costUsd: null, billedTokens: 5_300 })
  })

  it('keeps a billed cost the provider reported, and reasoning tokens apart from output', () => {
    const billed = entryOf({
      model: [
        answerOf({
          usage: usageOf({
            reasoning: 120,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, totalFromProvider: true },
          }),
        }),
      ],
    } as Partial<EntryRecord>)

    const [call] = callsOfEntry(billed)

    expect(call?.spend.costUsd).toBe(0)
    expect(call?.spend.reasoning).toBe(120)
    expect(call?.spend.output).toBe(200)
  })

  it('reports no reasoning when the provider does not split it', () => {
    expect(callsOfEntry(entryOf())[0]?.spend.reasoning).toBeNull()
  })
})

describe('isPriced', () => {
  it('treats a zero the catalog produced as unpriced and a zero the provider billed as priced', () => {
    const zeros = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }

    expect(isPriced(usageOf({ cost: zeros }))).toBe(false)
    expect(isPriced(usageOf({ cost: { ...zeros, totalFromProvider: true } }))).toBe(true)
    expect(isPriced(usageOf())).toBe(true)
  })
})

describe('turnSpendOf', () => {
  it('is absent for a message with no usage rather than zero spend', () => {
    expect(turnSpendOf(undefined)).toBeUndefined()
    // Only what the transcript prints: the cache split stays in the ledger, not in every frame.
    expect(turnSpendOf(usageOf())).toEqual({ input: 1_000, output: 200, billedTokens: 5_300, costUsd: 0.006 })
  })
})

describe('totalsOf', () => {
  it('adds every row, so the total is the sum of what is shown under it', () => {
    const totals = totalsOf([
      { calls: 2, input: 10, output: 4, cacheRead: 6, cacheWrite: 1, billedTokens: 21, costUsd: 0.5, estimatedCostUsd: 0, pricedCalls: 2 },
      { calls: 1, input: 5, output: 2, cacheRead: 0, cacheWrite: 0, billedTokens: 7, costUsd: 0, estimatedCostUsd: 0, pricedCalls: 0 },
    ])

    expect(totals).toEqual({
      calls: 3,
      input: 15,
      output: 6,
      cacheRead: 6,
      cacheWrite: 1,
      billedTokens: 28,
      costUsd: 0.5,
      estimatedCostUsd: 0,
      pricedCalls: 2,
    })
  })

  it('is all zeroes for a workspace that has spent nothing', () => {
    expect(totalsOf([])).toMatchObject({ calls: 0, billedTokens: 0, costUsd: 0 })
  })
})

describe('monthStart', () => {
  it('is the first instant of the month in UTC', () => {
    expect(monthStart(new Date('2026-05-31T23:59:59.000Z')).toISOString()).toBe('2026-05-01T00:00:00.000Z')
    expect(monthStart(new Date('2026-01-01T00:00:00.000Z')).toISOString()).toBe('2026-01-01T00:00:00.000Z')
  })
})
