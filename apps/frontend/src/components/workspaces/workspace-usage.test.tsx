import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { WorkspaceUsagePanel } from './workspace-usage.tsx'

const usage = {
  workspaceId: 'workspace-1',
  since: '2026-05-01T00:00:00.000Z',
  totals: {
    calls: 3,
    input: 120_000,
    output: 8_000,
    cacheRead: 40_000,
    cacheWrite: 0,
    billedTokens: 168_000,
    costUsd: 16.8,
    pricedCalls: 3,
  },
  models: [
    {
      provider: 'opencode-go',
      model: 'kimi-k3',
      calls: 2,
      input: 100_000,
      output: 6_000,
      cacheRead: 40_000,
      cacheWrite: 0,
      billedTokens: 146_000,
      costUsd: 14.8,
      pricedCalls: 2,
    },
  ],
  agents: [
    {
      agentId: 'agent-1',
      name: 'General',
      calls: 3,
      input: 120_000,
      output: 8_000,
      cacheRead: 40_000,
      cacheWrite: 0,
      billedTokens: 168_000,
      costUsd: 16.8,
      pricedCalls: 3,
    },
  ],
  budget: { kind: 'usd', limit: 20 },
  assessment: { level: 'warn', kind: 'usd', limit: 20, used: 16.8, share: 0.84 },
}

const stubFetch = (body: unknown, ok = true) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve({ ok, status: ok ? 200 : 500, json: () => Promise.resolve(body) })),
  )

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('WorkspaceUsagePanel', () => {
  it('reads the month, splits it by agent and model, and says where the cap stands', async () => {
    stubFetch(usage)
    render(<WorkspaceUsagePanel workspaceId="workspace-1" />)

    expect(await screen.findByText('$16.80')).toBeInTheDocument()
    expect(screen.getByText('168k')).toBeInTheDocument()
    expect(screen.getByText('120k / 8.0k')).toBeInTheDocument()
    expect(screen.getByText('General')).toBeInTheDocument()
    expect(screen.getByText('kimi-k3')).toBeInTheDocument()
    expect(screen.getByText('Used $16.80 of $20.00 (84%).')).toBeInTheDocument()
  })

  it('says which calls had no price instead of counting them as free', async () => {
    stubFetch({ ...usage, totals: { ...usage.totals, calls: 3, pricedCalls: 1 } })
    render(<WorkspaceUsagePanel workspaceId="workspace-1" />)

    expect(await screen.findByText(/2 of 3 calls have no catalog price/)).toBeInTheDocument()
  })

  it('saves a cap and clears one', async () => {
    const calls: unknown[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn((_path: string, init?: RequestInit) => {
        calls.push(init?.body === undefined ? undefined : JSON.parse(String(init.body)))

        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(usage) })
      }),
    )
    render(<WorkspaceUsagePanel workspaceId="workspace-1" />)

    const limit = await screen.findByLabelText('Budget limit')
    fireEvent.change(limit, { target: { value: '35' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save cap' }))

    await vi.waitFor(() => {
      expect(calls).toContainEqual({ kind: 'usd', limit: 35 })
    })

    // The save is still in flight until it resolves, and a busy form must not accept a second click.
    await vi.waitFor(() => {
      expect(screen.getByRole('button', { name: 'Remove cap' })).toBeEnabled()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Remove cap' }))
    await vi.waitFor(() => {
      expect(calls).toContainEqual({ kind: null, limit: null })
    })
  })

  it('reports a failed read', async () => {
    stubFetch({ error: { message: 'usage unavailable' } }, false)
    render(<WorkspaceUsagePanel workspaceId="workspace-1" />)

    expect(await screen.findByRole('alert')).toHaveTextContent('usage unavailable')
  })
})
