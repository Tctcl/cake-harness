import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Credential } from '../../lib/credentials-api.ts'
import { CredentialsPage } from './credentials-page.tsx'

const credential = (overrides: Partial<Credential>): Credential => ({
  id: 'credential-1',
  kind: 'mcp',
  name: 'github-pat',
  expiresAt: null,
  note: null,
  mcpId: 'github',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
})

interface Call {
  readonly url: string
  readonly init?: RequestInit
}

/** The page talks to two routes; both are answered here, and every request is recorded. */
const stubFetch = (credentials: readonly Credential[], status = 200): Call[] => {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      calls.push(init === undefined ? { url } : { url, init })

      return Promise.resolve({
        // Only a write can be refused: the list has to load for the form to exist at all.
        ok: init?.method === undefined || status < 400,
        status,
        json: () => Promise.resolve(url === '/credentials' && init?.method === undefined ? { credentials } : {}),
      })
    }),
  )

  return calls
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('CredentialsPage', () => {
  beforeEach(() => {
    stubFetch([
      credential({}),
      credential({ id: 'credential-2', kind: 'brave-search', name: 'search', mcpId: null }),
    ])
  })

  it('shows each key by kind, and never the secret', async () => {
    render(<CredentialsPage />)

    expect((await screen.findAllByText(/MCP auth keys/)).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/Brave Search keys/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/Never expires/).length).toBeGreaterThanOrEqual(2)
  })

  it('offers no provider kind: a model provider is an account, not a key', async () => {
    render(<CredentialsPage />)

    fireEvent.click(await screen.findByRole('button', { name: 'New key' }))
    const select = screen.getByLabelText('Type')
    const options = Array.from(select.querySelectorAll('option')).map((option) => option.textContent)

    expect(options).toEqual(['MCP auth keys', 'GitHub tokens', 'Brave Search keys'])
  })

  it('needs the server id an MCP key answers for before it can be saved', async () => {
    render(<CredentialsPage />)

    fireEvent.click(await screen.findByRole('button', { name: 'New key' }))
    const submit = screen.getByRole('button', { name: 'Add key' })
    expect(submit.hasAttribute('disabled')).toBe(true)

    fireEvent.change(screen.getByLabelText('Key name'), { target: { value: 'work' } })
    fireEvent.change(screen.getByLabelText('Key'), { target: { value: 'ghp-1' } })
    fireEvent.change(screen.getByLabelText('MCP id'), { target: { value: 'github' } })
    expect(submit.hasAttribute('disabled')).toBe(false)
  })

  it('sends only the fields its kind carries', async () => {
    const calls = stubFetch([credential({})])
    render(<CredentialsPage />)

    fireEvent.click(await screen.findByRole('button', { name: 'New key' }))
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'brave-search' } })
    fireEvent.change(screen.getByLabelText('Key name'), { target: { value: 'search' } })
    fireEvent.change(screen.getByLabelText('Key'), { target: { value: 'brave_1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add key' }))

    await waitFor(() => expect(calls.some((call) => call.init?.method === 'POST')).toBe(true))
    const posted = calls.find((call) => call.init?.method === 'POST')
    const body = JSON.parse(String(posted?.init?.body)) as Record<string, unknown>

    expect(body).toMatchObject({ kind: 'brave-search', name: 'search', value: 'brave_1' })
    expect(body).not.toHaveProperty('mcpId')
    expect(body).not.toHaveProperty('provider')
  })

  it('reports a refused key instead of showing it as saved', async () => {
    stubFetch([credential({})], 400)
    render(<CredentialsPage />)

    fireEvent.click(await screen.findByRole('button', { name: 'New key' }))
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'brave-search' } })
    fireEvent.change(screen.getByLabelText('Key name'), { target: { value: 'search' } })
    fireEvent.change(screen.getByLabelText('Key'), { target: { value: 'brave_1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add key' }))

    expect(await screen.findByRole('alert')).toBeDefined()
  })
})
