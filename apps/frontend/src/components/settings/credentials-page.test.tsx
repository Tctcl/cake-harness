import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Credential } from '../../lib/credentials-api.ts'
import type { ProviderDescriptor } from '../../lib/provider-api.ts'
import { CredentialsPage } from './credentials-page.tsx'

const credential = (overrides: Partial<Credential>): Credential => ({
  id: 'credential-1',
  kind: 'provider',
  name: 'work',
  expiresAt: null,
  provider: 'anthropic',
  config: {},
  billing: 'metered',
  note: null,
  mcpId: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
})

const BASE_URL = {
  name: 'baseUrl',
  label: 'Base URL',
  required: false,
  help: 'Point this login at a gateway or proxy.',
}

/** A slice of the catalogue: two key providers, one that needs settings, and one that cannot be added yet. */
const CATALOG: readonly ProviderDescriptor[] = [
  {
    id: 'opencode-go',
    name: 'OpenCode Go',
    login: { kind: 'api-key', keyLabel: 'OpenCode API key' },
    oauth: null,
    billing: 'subscription',
    fields: [BASE_URL],
    modelCount: 31,
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    login: { kind: 'api-key', keyLabel: 'Anthropic API key' },
    oauth: {
      name: 'Anthropic (Claude Pro/Max)',
      subscription: true,
      reason: 'pi-ai’s OAuth flow needs an interactive prompt channel, and Cake has no login session yet.',
    },
    billing: 'metered',
    fields: [BASE_URL],
    modelCount: 18,
  },
  {
    id: 'cloudflare-ai-gateway',
    name: 'Cloudflare AI Gateway',
    login: { kind: 'api-key', keyLabel: 'Cloudflare API key' },
    oauth: null,
    billing: 'metered',
    fields: [
      { name: 'accountId', label: 'Account ID', required: true, help: 'The Cloudflare account the gateway belongs to.' },
      { name: 'gatewayId', label: 'Gateway ID', required: true, help: 'The AI Gateway requests are routed through.' },
    ],
    modelCount: 56,
  },
  {
    id: 'openai-codex',
    name: 'OpenAI Codex',
    login: { kind: 'unsupported', reason: 'OpenAI Codex is OAuth only: pi-ai offers no API key for it.' },
    oauth: null,
    billing: 'metered',
    fields: [],
    modelCount: 10,
  },
]

/** Only the list and the catalogue are stubbed by default: a write is asserted by the request the page sends. */
const stubFetch = (credentials: readonly Credential[], status = 200) => {
  const calls: { url: string; init?: RequestInit }[] = []
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    calls.push(init === undefined ? { url } : { url, init })

    return Promise.resolve({
      ok: status < 400,
      status,
      json: () =>
        Promise.resolve(
          url === '/providers' ? { providers: CATALOG } : url === '/credentials' && init === undefined ? { credentials } : {},
        ),
    })
  })
  vi.stubGlobal('fetch', fetchMock)

  return calls
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('CredentialsPage', () => {
  beforeEach(() => {
    stubFetch([
      credential({}),
      credential({
        id: 'credential-2',
        kind: 'mcp',
        name: 'github-pat',
        provider: null,
        billing: null,
        mcpId: 'github',
      }),
    ])
  })

  it('shows each credential by kind and provider, and never the secret', async () => {
    render(<CredentialsPage />)

    expect(await screen.findByText('Anthropic')).toBeDefined()
    expect(screen.getByText(/MCP auth keys/)).toBeDefined()
    expect(screen.getAllByText('work')).not.toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: /github-pat/ }))
    expect(await screen.findByText('github')).toBeDefined()
    expect(screen.getAllByText(/Never expires/).length).toBeGreaterThanOrEqual(2)
  })

  it('offers every provider pi-ai ships, and marks the ones that cannot be added yet', async () => {
    render(<CredentialsPage />)

    fireEvent.click(await screen.findByRole('button', { name: 'New credential' }))
    const select = screen.getByLabelText('Provider')
    const options = within(select).getAllByRole('option')

    expect(options.map((option) => option.textContent)).toEqual([
      'OpenCode Go',
      'Anthropic',
      'Cloudflare AI Gateway',
      'OpenAI Codex (not yet supported)',
    ])
    expect(within(select).getByRole('option', { name: 'OpenAI Codex (not yet supported)' })).toHaveProperty(
      'disabled',
      true,
    )
    // The ones that cannot be added are named, with the catalogue saying why when one is chosen.
    expect(screen.getByText(/Not yet: OpenAI Codex\./)).toBeDefined()
    expect(screen.getByText('31 models · billed as a subscription')).toBeDefined()

    fireEvent.change(select, { target: { value: 'anthropic' } })
    expect(screen.getByText('18 models · billed per token')).toBeDefined()
    expect(screen.getByText(/\(Claude Pro\/Max\) sign-in is also offered by pi-ai and not started here yet/)).toBeDefined()
  })

  it('asks a provider key for that provider s own settings, and sends them', async () => {
    const calls = stubFetch([])

    render(<CredentialsPage />)

    fireEvent.click(await screen.findByRole('button', { name: 'New credential' }))
    fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'cloudflare-ai-gateway' } })
    expect(screen.getByLabelText('Account ID')).toBeDefined()
    expect(screen.getByLabelText('Gateway ID')).toBeDefined()
    expect(screen.queryByLabelText('Base URL (optional)')).toBeNull()

    fireEvent.change(screen.getByLabelText('Key name'), { target: { value: 'gateway' } })
    fireEvent.change(screen.getByLabelText('Account ID'), { target: { value: 'acct-1' } })
    fireEvent.change(screen.getByLabelText('Gateway ID'), { target: { value: 'gw-1' } })
    fireEvent.change(screen.getByLabelText('Cloudflare API key'), { target: { value: 'cf-key' } })
    fireEvent.change(screen.getByLabelText('Expiration date'), { target: { value: '2027-01-31' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add credential' }))

    await waitFor(() => expect(calls.some((call) => call.init?.method === 'POST')).toBe(true))
    const posted = calls.find((call) => call.init?.method === 'POST')
    expect(JSON.parse(String(posted?.init?.body))).toMatchObject({
      kind: 'provider',
      provider: 'cloudflare-ai-gateway',
      name: 'gateway',
      value: 'cf-key',
      config: { accountId: 'acct-1', gatewayId: 'gw-1' },
      // A key that expires on a day lasts through it.
      expiresAt: '2027-01-31T23:59:59.999Z',
    })
  })

  it('will not submit a provider whose required settings are still empty', async () => {
    stubFetch([])
    render(<CredentialsPage />)

    fireEvent.click(await screen.findByRole('button', { name: 'New credential' }))
    fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'cloudflare-ai-gateway' } })
    fireEvent.change(screen.getByLabelText('Key name'), { target: { value: 'gateway' } })
    fireEvent.change(screen.getByLabelText('Cloudflare API key'), { target: { value: 'cf-key' } })

    expect(screen.getByRole('button', { name: 'Add credential' })).toHaveProperty('disabled', true)

    fireEvent.change(screen.getByLabelText('Account ID'), { target: { value: 'acct-1' } })
    fireEvent.change(screen.getByLabelText('Gateway ID'), { target: { value: 'gw-1' } })
    expect(screen.getByRole('button', { name: 'Add credential' })).toHaveProperty('disabled', false)
  })

  it('asks an mcp key for the server id and a note, and leaves the expiry open', async () => {
    const calls = stubFetch([])

    render(<CredentialsPage />)

    fireEvent.click(await screen.findByRole('button', { name: 'New credential' }))
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'mcp' } })
    expect(screen.queryByLabelText('Provider')).toBeNull()

    fireEvent.change(screen.getByLabelText('Key name'), { target: { value: 'github-pat' } })
    fireEvent.change(screen.getByLabelText('MCP id'), { target: { value: 'github' } })
    fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'personal' } })
    fireEvent.change(screen.getByLabelText('Key'), { target: { value: 'ghp_1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add credential' }))

    await waitFor(() => expect(calls.some((call) => call.init?.method === 'POST')).toBe(true))
    const posted = calls.find((call) => call.init?.method === 'POST')
    expect(JSON.parse(String(posted?.init?.body))).toMatchObject({
      kind: 'mcp',
      mcpId: 'github',
      note: 'personal',
      expiresAt: null,
    })
  })

  it('adds a GitHub token without asking for MCP or provider metadata', async () => {
    const calls = stubFetch([])
    render(<CredentialsPage />)

    fireEvent.click(await screen.findByRole('button', { name: 'New credential' }))
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'github-token' } })
    expect(screen.queryByLabelText('MCP id')).toBeNull()
    expect(screen.queryByLabelText('Provider')).toBeNull()
    fireEvent.change(screen.getByLabelText('Key name'), { target: { value: 'github' } })
    fireEvent.change(screen.getByLabelText('Key'), { target: { value: 'ghp_secret' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add credential' }))

    await waitFor(() => expect(calls.some((call) => call.init?.method === 'POST')).toBe(true))
    const posted = calls.find((call) => call.init?.method === 'POST')
    expect(JSON.parse(String(posted?.init?.body))).toMatchObject({ kind: 'github-token', name: 'github', value: 'ghp_secret' })
    expect(JSON.parse(String(posted?.init?.body))).not.toHaveProperty('mcpId')
  })

  it('adds a Brave Search key without asking for anything but the key itself', async () => {
    const calls = stubFetch([])
    render(<CredentialsPage />)

    fireEvent.click(await screen.findByRole('button', { name: 'New credential' }))
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'brave-search' } })
    expect(screen.queryByLabelText('MCP id')).toBeNull()
    expect(screen.queryByLabelText('Account email')).toBeNull()
    expect(screen.getByText(/The newest Brave key is what web_search spends/)).toBeDefined()
    fireEvent.change(screen.getByLabelText('Key name'), { target: { value: 'search' } })
    fireEvent.change(screen.getByLabelText('Key'), { target: { value: 'brave_secret' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add credential' }))

    await waitFor(() => expect(calls.some((call) => call.init?.method === 'POST')).toBe(true))
    const posted = calls.find((call) => call.init?.method === 'POST')
    expect(JSON.parse(String(posted?.init?.body))).toEqual({
      kind: 'brave-search',
      name: 'search',
      value: 'brave_secret',
      expiresAt: null,
    })
  })

  it('deletes a key from its own row', async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        calls.push(init === undefined ? { url } : { url, init })

        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve(url === '/providers' ? { providers: CATALOG } : { credentials: [credential({})] }),
        })
      }),
    )

    render(<CredentialsPage />)

    fireEvent.click(await screen.findByRole('button', { name: 'Delete work' }))

    await waitFor(() => expect(calls.some((call) => call.init?.method === 'DELETE')).toBe(true))
    expect(calls.find((call) => call.init?.method === 'DELETE')?.url).toBe('/credentials/credential-1')
  })
})
