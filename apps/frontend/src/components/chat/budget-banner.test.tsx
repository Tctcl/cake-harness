import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { BudgetBanner } from './budget-banner.tsx'

const usageOf = (level: 'none' | 'ok' | 'warn' | 'exceeded', used: number) => ({
  workspaceId: 'workspace-1',
  since: '2026-05-01T00:00:00.000Z',
  totals: {
    calls: 3,
    input: 4_000,
    output: 900,
    cacheRead: 0,
    cacheWrite: 0,
    billedTokens: 4_900,
    costUsd: used,
    pricedCalls: 3,
  },
  models: [],
  agents: [],
  budget: level === 'none' ? null : { kind: 'usd', limit: 20 },
  assessment: {
    level,
    kind: level === 'none' ? null : 'usd',
    limit: level === 'none' ? null : 20,
    used,
    share: level === 'none' ? null : Math.min(used / 20, 1),
  },
})

const stubUsage = (body: unknown) =>
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) })))

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('BudgetBanner', () => {
  it('says nothing while the month is under 80 %', async () => {
    stubUsage(usageOf('ok', 4))
    const { container } = render(<BudgetBanner workspaceId="workspace-1" running={false} refused={false} />)

    // The read is what decides, so wait for it to have happened before reading the panel.
    await vi.waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalled()
    })
    expect(container).toBeEmptyDOMElement()
  })

  it('warns from 80 % without refusing anything', async () => {
    stubUsage(usageOf('warn', 16.8))
    render(<BudgetBanner workspaceId="workspace-1" running={false} refused={false} />)

    expect(await screen.findByRole('status')).toHaveTextContent(
      'This workspace has used $16.80 of $20.00 of its monthly budget.',
    )
    // A warning is not an alert: nothing is being refused yet.
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says the cap is reached and offers the one turn that may still be sent', async () => {
    stubUsage(usageOf('exceeded', 20))
    const onContinue = vi.fn()
    render(<BudgetBanner workspaceId="workspace-1" running={false} refused onContinue={onContinue} />)

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This workspace has reached its monthly budget ($20.00 of $20.00).',
    )
    screen.getByRole('button', { name: 'Send this one anyway' }).click()
    expect(onContinue).toHaveBeenCalledTimes(1)
  })

  it('renders nothing for a workspace without a cap, and nothing bad when the read fails', async () => {
    stubUsage(usageOf('none', 0))
    const { container } = render(<BudgetBanner workspaceId="workspace-1" running={false} refused={false} />)
    await vi.waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalled()
    })
    expect(container).toBeEmptyDOMElement()

    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({}) })))
    const failed = render(<BudgetBanner workspaceId="workspace-2" running={false} refused={false} />)
    await vi.waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalled()
    })
    expect(failed.container).toBeEmptyDOMElement()
  })
})
