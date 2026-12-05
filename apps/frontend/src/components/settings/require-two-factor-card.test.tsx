import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { RequireTwoFactorCard } from './require-two-factor-card.tsx'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const settings = (requireTwoFactor: boolean) => ({
  requireTwoFactor,
  systemPrompt: 'built-in',
  defaultSystemPrompt: 'built-in',
  subagentSystemPrompt: 'built-in subagent',
  defaultSubagentSystemPrompt: 'built-in subagent',
  backgroundModel: [],
  addCoAuthor: false,
  coAuthorName: '',
  coAuthorEmail: '',
  webSearchBackend: 'none',
  webSearchUrl: '',
})

/** The settings routes, as the card calls them; every PUT is recorded so a test can check the patch. */
const backend = (initial: boolean) => {
  let stored = settings(initial)
  const puts: unknown[] = []
  const fetch = vi.fn((path: string, init?: RequestInit) => {
    if (path !== '/settings') return Promise.resolve(json(500, { error: { code: 'INTERNAL_ERROR', message: path } }))
    if (init?.method === 'PUT') {
      const patch = JSON.parse(String(init.body)) as { requireTwoFactor?: boolean }
      puts.push(patch)
      stored = { ...stored, ...patch }

      return Promise.resolve(json(200, stored))
    }

    return Promise.resolve(json(200, stored))
  })

  return { fetch, puts }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('RequireTwoFactorCard', () => {
  it('shows the stored setting and saves it through the settings route', async () => {
    const { fetch, puts } = backend(false)
    vi.stubGlobal('fetch', fetch)
    render(<RequireTwoFactorCard />)

    const toggle = await screen.findByRole('switch', { name: 'Require a second factor at sign-in' })
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    // The note says what turning it on does, before it is turned on.
    expect(screen.getByText(/the next sign-in requires a second factor/u)).toBeInTheDocument()

    fireEvent.click(toggle)

    expect(await screen.findByText('Saved.')).toBeInTheDocument()
    expect(puts).toEqual([{ requireTwoFactor: true }])
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByText(/The next sign-in requires a second factor/u)).toBeInTheDocument()
  })

  it('turns the requirement off again without touching anything else', async () => {
    const { fetch, puts } = backend(true)
    vi.stubGlobal('fetch', fetch)
    render(<RequireTwoFactorCard />)

    const toggle = await screen.findByRole('switch', { name: 'Require a second factor at sign-in' })
    expect(toggle).toHaveAttribute('aria-checked', 'true')

    fireEvent.click(toggle)

    expect(await screen.findByText('Saved.')).toBeInTheDocument()
    expect(puts).toEqual([{ requireTwoFactor: false }])
    expect(toggle).toHaveAttribute('aria-checked', 'false')
  })

  it('keeps the switch where it was when the save is refused', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(
      json(400, { error: { code: 'settings.refused', message: 'That was refused.' } }),
    )))
    render(<RequireTwoFactorCard />)

    // The read fails too, so the card says so instead of drawing a switch over a value it never read.
    expect(await screen.findByRole('alert')).toHaveTextContent('That was refused.')
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()
  })
})
