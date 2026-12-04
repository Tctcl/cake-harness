import { afterEach, describe, expect, it, vi } from 'vitest'

import { fetchMeters } from './provider-client.js'

/** The endpoint is answered here; nothing in this suite reaches the network, and no key is real. */
const answer = (body: unknown, ok = true, status = ok ? 200 : 500) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve({ ok, status, json: () => Promise.resolve(body) })),
  )

afterEach(() => {
  vi.unstubAllGlobals()
})

const usageOf = (usage: unknown) => ({ usage })

describe('fetchMeters', () => {
  it('reads the three windows in the order a reader expects them', async () => {
    answer(usageOf({
      monthly: { status: 'ok', percent: 50, resetsAt: '2026-12-01T00:00:00.000Z' },
      rolling: { status: 'ok', percent: 30, resetsAt: '2026-11-21T15:00:00.000Z' },
      weekly: { status: 'rate-limited', percent: 100, resetsAt: '2026-11-23T00:00:00.000Z' },
    }))

    await expect(fetchMeters('sk-test')).resolves.toEqual([
      { meter: 'rolling', percent: 30, status: 'ok', resetsAt: '2026-11-21T15:00:00.000Z' },
      { meter: 'weekly', percent: 100, status: 'rate-limited', resetsAt: '2026-11-23T00:00:00.000Z' },
      { meter: 'monthly', percent: 50, status: 'ok', resetsAt: '2026-12-01T00:00:00.000Z' },
    ])
  })

  it('drops a window it cannot read rather than inventing a percentage', async () => {
    answer(usageOf({
      rolling: { status: 'ok', percent: '30' },
      weekly: { percent: 100 },
      monthly: { status: 'ok', percent: 50 },
    }))

    await expect(fetchMeters('sk-test')).resolves.toEqual([
      { meter: 'monthly', percent: 50, status: 'ok', resetsAt: null },
    ])
  })

  it('says it could not read a meter when the key is refused or the body has no usage', async () => {
    answer({ error: { type: 'EntitlementError' } }, false, 403)
    await expect(fetchMeters('sk-test')).resolves.toBeUndefined()

    answer({ not: 'usage' })
    await expect(fetchMeters('sk-test')).resolves.toEqual([])
  })

  it('reports no meters for a plan that has no windows', async () => {
    answer(usageOf({}))
    await expect(fetchMeters('sk-test')).resolves.toEqual([])
  })
})
