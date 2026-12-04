import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ApplicationSettings } from '../../lib/settings-api.ts'
import { WebSearchSettings } from './web-search-settings.tsx'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const settingsOf = (overrides: Partial<ApplicationSettings> = {}): ApplicationSettings => ({
  singleUser: true,
  requireTwoFactor: false,
  systemPrompt: 'The built-in prompt.',
  defaultSystemPrompt: 'The built-in prompt.',
  subagentSystemPrompt: 'Report results tersely.',
  defaultSubagentSystemPrompt: 'Report results tersely.',
  backgroundModel: [],
  addCoAuthor: false,
  coAuthorName: '',
  coAuthorEmail: '',
  webSearchBackend: 'none',
  webSearchUrl: '',
  ...overrides,
})

/** Answers `PUT /settings` and records the patch, so a test can check what the screen asked to store. */
const backend = (initial: ApplicationSettings = settingsOf(), failure?: { status: number; message: string }) => {
  const patches: Record<string, unknown>[] = []
  let current = initial
  const fetch = vi.fn(async (_path: string, init?: RequestInit) => {
    const patch = JSON.parse(String(init?.body)) as Record<string, unknown>
    patches.push(patch)
    if (failure !== undefined) {
      return json(failure.status, { error: { code: 'WEB_SEARCH_URL_INVALID', message: failure.message } })
    }
    current = { ...current, ...patch }

    return json(200, current)
  })
  vi.stubGlobal('fetch', fetch)

  return { patches }
}

const renderSettings = (overrides: Partial<ApplicationSettings> = {}) =>
  render(<WebSearchSettings initial={settingsOf(overrides)} onSaved={() => {}} />)

const chooseBackend = (label: string) => fireEvent.change(screen.getByLabelText('Backend'), { target: { value: label } })
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save web search' }))

afterEach(() => vi.unstubAllGlobals())

describe('the web search setting', () => {
  it('starts off, with no address to fill in', () => {
    renderSettings()

    expect(screen.getByLabelText('Backend')).toHaveValue('none')
    expect(screen.queryByLabelText('SearXNG base URL')).toBeNull()
  })

  it('asks for the base URL only for SearXNG, and stores it with the backend', async () => {
    const { patches } = backend()
    renderSettings()

    chooseBackend('searxng')
    fireEvent.change(screen.getByLabelText('SearXNG base URL'), {
      target: { value: ' https://search.example.com ' },
    })
    save()

    await waitFor(() => expect(patches).toEqual([
      { webSearchBackend: 'searxng', webSearchUrl: 'https://search.example.com' },
    ]))
    expect(screen.getByText('Saved. It applies to the next search, with no restart.')).toBeDefined()
  })

  it('stores the Brave choice without an address, and says where the key goes', async () => {
    const { patches } = backend()
    renderSettings()

    chooseBackend('brave')
    expect(screen.queryByLabelText('SearXNG base URL')).toBeNull()
    expect(screen.getByText(/Needs a Brave Search key on the Credentials page/)).toBeDefined()
    save()

    await waitFor(() => expect(patches).toEqual([{ webSearchBackend: 'brave', webSearchUrl: '' }]))
  })

  it('refuses an address a fetch could not use, without asking the backend', async () => {
    const { patches } = backend()
    renderSettings()

    chooseBackend('searxng')
    save()

    expect((await screen.findByRole('alert')).textContent).toBe('Enter the base URL of your SearXNG instance.')
    expect(patches).toEqual([])
  })

  it('shows what the backend refused', async () => {
    backend(settingsOf(), { status: 400, message: 'The SearXNG base URL must be http or https' })
    renderSettings({ webSearchBackend: 'searxng', webSearchUrl: 'https://search.example.com' })

    save()

    expect((await screen.findByRole('alert')).textContent).toBe('The SearXNG base URL must be http or https')
  })
})
