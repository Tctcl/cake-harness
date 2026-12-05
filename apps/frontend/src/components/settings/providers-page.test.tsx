import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ProvidersPage } from './providers-page.tsx'

const ACCOUNTS = [
  {
    id: 'account-1',
    provider: 'opencode-go',
    providerName: 'OpenCode Go',
    label: 'Work key',
    authMethod: 'api-key' as const,
    billing: 'subscription' as const,
    status: 'ok' as const,
    statusReason: null,
    config: {},
    expiresAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    modelCount: 31,
    costClass: 'exact' as const,
    quota: {
      accountId: 'account-1',
      modelKey: '',
      state: 'ok' as const,
      window: 'monthly',
      resetsAt: null,
      source: 'meter' as const,
      detail: '62%',
    },
  },
]

const SPEND = [
  {
    accountId: 'account-1',
    provider: 'opencode-go',
    label: 'Work key',
    calls: 12,
    costUsd: 1.5,
    estimatedCostUsd: 0.5,
    pricedCalls: 12,
  },
]

const model = (overrides: Record<string, unknown> = {}) => ({
  key: 'claude:claude-fable-5',
  name: 'Claude Fable 5',
  vendor: 'anthropic',
  active: true,
  contextWindow: 200_000,
  maxOutput: 8_000,
  costClass: 'exact',
  offerings: [
    {
      accountId: 'account-1',
      label: 'Work key',
      provider: 'opencode-go',
      billing: 'subscription',
      costClass: 'exact',
      cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.2 },
    },
  ],
  route: { tiers: [], isDefault: true },
  ...overrides,
})

interface Call {
  readonly url: string
  readonly init?: RequestInit
}

const stubFetch = (models: readonly unknown[] = [model()], status = 200): Call[] => {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      calls.push(init === undefined ? { url } : { url, init })

      let body: unknown = {}
      if (url === '/provider-accounts') body = { accounts: ACCOUNTS }
      if (url === '/provider-accounts/spend') body = { accounts: SPEND }
      if (url.startsWith('/provider-accounts/') && init?.method === 'PUT') body = { ...ACCOUNTS[0], label: 'Renamed' }
      if (url === '/models') body = { models }
      if (url === '/providers') body = { providers: [] }
      if (url === '/providers/logins') body = { methods: [] }

      return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) })
    }),
  )

  return calls
}

afterEach(() => vi.unstubAllGlobals())

describe('ProvidersPage', () => {
  it('lists the accounts with what they are billed as and what they last reported', async () => {
    stubFetch()
    render(<ProvidersPage />)

    expect(await screen.findByText('OpenCode Go · Work key')).toBeInTheDocument()
    expect(screen.getByText(/exact cost/)).toBeInTheDocument()
    expect(screen.getByText(/within limits/)).toBeInTheDocument()
  })

  it("shows this month's spend per account, with the part of it that is an estimate", async () => {
    stubFetch()
    render(<ProvidersPage />)

    expect(await screen.findByText('$1.50 this month · 12 calls · $0.50 of it estimated')).toBeInTheDocument()
  })

  it('renames an account inline and saves the new label', async () => {
    const calls = stubFetch()
    render(<ProvidersPage />)

    fireEvent.click(await screen.findByRole('button', { name: 'Rename Work key' }))
    const field = screen.getByRole('textbox', { name: 'Rename Work key' })
    fireEvent.change(field, { target: { value: 'Side project' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(calls.some((call) => call.url === '/provider-accounts/account-1' && call.init?.method === 'PUT')).toBe(true),
    )
    const put = calls.find((call) => call.url === '/provider-accounts/account-1')
    expect(JSON.parse(String(put?.init?.body))).toEqual({ label: 'Side project' })
  })

  it('lists the one model list with the policy that decides who pays', async () => {
    stubFetch()
    render(<ProvidersPage />)

    fireEvent.click(await screen.findByRole('tab', { name: /Models/ }))
    expect(screen.getByText('Claude Fable 5')).toBeInTheDocument()
    expect(screen.getByText(/this account only/)).toBeInTheDocument()
    expect(screen.getByText(/exact cost/)).toBeInTheDocument()
  })

  it('turns a model off with the icon on its row', async () => {
    const calls = stubFetch()
    render(<ProvidersPage />)

    fireEvent.click(await screen.findByRole('tab', { name: /Models/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Deactivate Claude Fable 5' }))

    await waitFor(() =>
      expect(calls.some((call) => call.url === '/models/claude%3Aclaude-fable-5' && call.init?.method === 'PUT')).toBe(true),
    )
    const put = calls.find((call) => call.url === '/models/claude%3Aclaude-fable-5')
    expect(JSON.parse(String(put?.init?.body))).toEqual({ active: false })
  })

  it('edits a route and saves the tiers the sheet shows', async () => {
    const calls = stubFetch()
    render(<ProvidersPage />)

    fireEvent.click(await screen.findByRole('tab', { name: /Models/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit the route of Claude Fable 5' }))

    const sheet = screen.getByRole('region', { name: 'Route Claude Fable 5' })
    fireEvent.click(within(sheet).getByRole('button', { name: /Add tier/ }))
    fireEvent.click(within(sheet).getByRole('checkbox', { name: /Work key/ }))
    fireEvent.click(within(sheet).getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(calls.some((call) => call.url === '/models/claude%3Aclaude-fable-5/route')).toBe(true))
    const put = calls.find((call) => call.url === '/models/claude%3Aclaude-fable-5/route')
    expect(JSON.parse(String(put?.init?.body))).toEqual({
      tiers: [{ strategy: 'failover', accountIds: ['account-1'] }],
    })
  })

  it('reports a provider that needs connecting again', async () => {
    stubFetch([model()])
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        const body =
          url === '/provider-accounts'
            ? { accounts: [{ ...ACCOUNTS[0], status: 'needs-reauth', statusReason: 'the token expired' }] }
            : url === '/provider-accounts/spend'
              ? { accounts: [] }
              : url === '/models'
              ? { models: [model()] }
              : url === '/providers'
                ? { providers: [] }
                : url === '/providers/logins'
                  ? { methods: [] }
                  : {}

        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) })
      }),
    )
    render(<ProvidersPage />)

    expect(await screen.findByRole('alert')).toHaveTextContent('Work key needs to be connected again.')
  })
})
