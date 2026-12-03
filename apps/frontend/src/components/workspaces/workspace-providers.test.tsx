import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ProviderDescriptor, ProviderLogin, ProviderModel } from '../../lib/provider-api.ts'
import { WorkspaceProviders } from './workspace-providers.tsx'

const workspace = {
  id: 'workspace-1',
  name: 'Platform',
  description: '',
  isDefault: false,
  allowAll: false,
  position: 0,
  approvalPolicy: { tools: {}, commands: [] },
}

const catalog = (overrides: Partial<ProviderDescriptor> = {}): ProviderDescriptor => ({
  id: 'anthropic',
  name: 'Anthropic',
  login: { kind: 'api-key', keyLabel: 'Anthropic API key' },
  oauth: null,
  billing: 'metered',
  fields: [],
  modelCount: 18,
  ...overrides,
})

const CATALOG: readonly ProviderDescriptor[] = [
  catalog({ id: 'opencode-go', name: 'OpenCode Go', billing: 'subscription', modelCount: 31 }),
  catalog(),
  catalog({
    id: 'openai-codex',
    name: 'OpenAI Codex',
    login: { kind: 'unsupported', reason: 'OpenAI Codex is OAuth only.' },
    modelCount: 10,
  }),
]

const logins: readonly ProviderLogin[] = [
  {
    id: 'login-go',
    provider: 'opencode-go',
    label: 'Go key',
    config: {},
    billing: 'subscription',
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'login-claude',
    provider: 'anthropic',
    label: 'Claude key',
    config: {},
    billing: 'metered',
    createdAt: '2026-01-02T00:00:00.000Z',
  },
]

const models: readonly ProviderModel[] = [
  {
    id: 'opencode-go/deepseek-v4.1-flash',
    provider: 'opencode-go',
    name: 'DeepSeek Flash',
    contextWindow: 100_000,
    maxOutput: 8_000,
    inputUsdPerMillion: 0.1,
    outputUsdPerMillion: 0.5,
    supportsReasoning: true,
    supportsTools: true,
  },
  {
    id: 'anthropic/claude-sonnet-5',
    provider: 'anthropic',
    name: 'Claude Sonnet 5',
    contextWindow: 200_000,
    maxOutput: 64_000,
    inputUsdPerMillion: 3,
    outputUsdPerMillion: 15,
    supportsReasoning: true,
    supportsTools: true,
  },
]

/** The provider routes this tab reads, answered from the fixtures above; a refresh is recorded, not performed. */
const stubRoutes = (given: { logins?: readonly ProviderLogin[]; models?: readonly ProviderModel[] } = {}) => {
  const calls: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      calls.push(`${init?.method ?? 'GET'} ${url}`)

      if (url === '/providers') return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ providers: CATALOG }) })
      if (url === '/providers/logins') {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ logins: given.logins ?? logins }) })
      }
      if (url === '/providers/models') {
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ models: given.models ?? models }) })
      }
      if (url === '/workspaces/workspace-1/providers') {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              loginIds: (given.logins ?? logins).map((login) => login.id),
              allowedModels: (given.models ?? models).map((model) => model.id),
              allowAllModels: false,
            }),
        })
      }

      return Promise.resolve({ ok: true, status: 204, json: () => Promise.resolve({}) })
    }),
  )

  return calls
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('WorkspaceProviders', () => {
  beforeEach(() => {
    stubRoutes()
  })

  it('lists every login with the provider that serves it', async () => {
    render(<WorkspaceProviders workspace={workspace} onOpenCredentials={() => undefined} />)

    expect(await screen.findByText('Go key')).toBeDefined()
    expect(screen.getByText('Claude key')).toBeDefined()
    // The provider shows once per login and once per model it serves.
    expect(screen.getAllByText('OpenCode Go').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Anthropic').length).toBeGreaterThan(0)
  })

  it('labels every model with its provider and its provider-qualified id', async () => {
    render(<WorkspaceProviders workspace={workspace} onOpenCredentials={() => undefined} />)

    expect(await screen.findByText('DeepSeek Flash')).toBeDefined()
    expect(screen.getByText('opencode-go/deepseek-v4.1-flash')).toBeDefined()
    expect(screen.getByText('anthropic/claude-sonnet-5')).toBeDefined()
  })

  it('re-reads the providers it can offer when there is no key yet', async () => {
    stubRoutes({ logins: [], models: [] })
    render(<WorkspaceProviders workspace={workspace} onOpenCredentials={() => undefined} />)

    expect(await screen.findByText('No provider key yet')).toBeDefined()
    // Two of the three providers in the catalogue can be added; the OAuth-only one cannot.
    expect(screen.getByText(/2 providers can be added/)).toBeDefined()
  })

  it('refreshes the catalog from the providers and shows what came back', async () => {
    const calls = stubRoutes()
    render(<WorkspaceProviders workspace={workspace} onOpenCredentials={() => undefined} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Refresh from providers' }))

    await waitFor(() => expect(calls).toContain('POST /providers/refresh'))
    await waitFor(() => expect(calls.filter((call) => call === 'GET /providers/models')).toHaveLength(2))
  })
})
