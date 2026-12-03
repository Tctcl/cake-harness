import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ApplicationSettings } from '../../lib/settings-api.ts'
import { CoAuthorSettings } from './co-author-settings.tsx'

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
    if (failure !== undefined) return json(failure.status, { error: { code: 'settings.invalid_co_author', message: failure.message } })
    current = { ...current, ...patch }

    return json(200, current)
  })
  vi.stubGlobal('fetch', fetch)

  return { patches }
}

const renderSettings = (overrides: Partial<ApplicationSettings> = {}) => {
  const settings = settingsOf(overrides)

  return render(<CoAuthorSettings initial={settings} onSaved={() => {}} />)
}

const checkbox = (name: string) => screen.getByRole('checkbox', { name })
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save co-author' }))

afterEach(() => vi.unstubAllGlobals())

describe('the co-author setting', () => {
  it('is one switch while it is off, with no second checkbox and no fields to fill in', () => {
    renderSettings()

    expect(checkbox('Add Cake as co-author')).not.toBeChecked()
    expect(screen.queryByRole('checkbox', { name: 'Use a custom co-author' })).toBeNull()
    expect(screen.queryByLabelText('Co-author name')).toBeNull()
  })

  it('reveals the custom checkbox when it is on, and the two fields only when that one is too', () => {
    renderSettings()

    fireEvent.click(checkbox('Add Cake as co-author'))
    expect(checkbox('Use a custom co-author')).not.toBeChecked()
    expect(screen.queryByLabelText('Co-author name')).toBeNull()
    // The default address is named, so nobody has to look it up before leaving the box off.
    expect(screen.getByText(/364573380\+Cake-harness@users\.noreply\.github\.com/)).toBeDefined()

    fireEvent.click(checkbox('Use a custom co-author'))
    expect(screen.getByLabelText('Co-author name')).toBeDefined()
    expect(screen.getByLabelText('Co-author email')).toBeDefined()
  })

  it('saves the switch on its own, without a custom pair', async () => {
    const { patches } = backend()
    renderSettings()

    fireEvent.click(checkbox('Add Cake as co-author'))
    save()

    await waitFor(() => expect(patches).toEqual([{ addCoAuthor: true, coAuthorName: '', coAuthorEmail: '' }]))
    expect(await screen.findByText(/It applies to the next command/)).toBeDefined()
  })

  it('saves the trimmed custom pair an admin typed', async () => {
    const { patches } = backend()
    renderSettings()

    fireEvent.click(checkbox('Add Cake as co-author'))
    fireEvent.click(checkbox('Use a custom co-author'))
    fireEvent.change(screen.getByLabelText('Co-author name'), { target: { value: '  Acme Bot ' } })
    fireEvent.change(screen.getByLabelText('Co-author email'), { target: { value: ' bot@acme.dev  ' } })
    save()

    await waitFor(() =>
      expect(patches).toEqual([{ addCoAuthor: true, coAuthorName: 'Acme Bot', coAuthorEmail: 'bot@acme.dev' }]),
    )
  })

  it('turns the feature off without sending the pair again, so it survives to be turned back on', async () => {
    const { patches } = backend(settingsOf({ addCoAuthor: true, coAuthorName: 'Acme Bot', coAuthorEmail: 'bot@acme.dev' }))
    renderSettings({ addCoAuthor: true, coAuthorName: 'Acme Bot', coAuthorEmail: 'bot@acme.dev' })

    fireEvent.click(checkbox('Add Cake as co-author'))
    save()

    await waitFor(() => expect(patches).toEqual([{ addCoAuthor: false }]))
  })

  it('refuses half a pair before asking the backend to store it', async () => {
    const { patches } = backend()
    renderSettings()

    fireEvent.click(checkbox('Add Cake as co-author'))
    fireEvent.click(checkbox('Use a custom co-author'))
    fireEvent.change(screen.getByLabelText('Co-author name'), { target: { value: 'Acme Bot' } })
    save()

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Enter both a name and an email, or turn the custom co-author off.',
    )
    expect(patches).toEqual([])
  })

  it('refuses an address that is not one, and a name that would break the trailer apart', async () => {
    const { patches } = backend()
    renderSettings()

    fireEvent.click(checkbox('Add Cake as co-author'))
    fireEvent.click(checkbox('Use a custom co-author'))
    fireEvent.change(screen.getByLabelText('Co-author name'), { target: { value: 'Acme Bot' } })
    fireEvent.change(screen.getByLabelText('Co-author email'), { target: { value: 'not-an-address' } })
    save()
    expect((await screen.findByRole('alert')).textContent).toBe('Enter a valid email address.')

    fireEvent.change(screen.getByLabelText('Co-author email'), { target: { value: 'bot@acme.dev' } })
    fireEvent.change(screen.getByLabelText('Co-author name'), { target: { value: 'Acme <bot>' } })
    save()
    expect((await screen.findByRole('alert')).textContent).toBe('A name cannot contain line breaks, < or >.')
    expect(patches).toEqual([])
  })

  it('shows what the backend refused, when its rules are the stricter ones', async () => {
    backend(settingsOf(), { status: 400, message: 'Enter a valid email address for the custom co-author.' })
    renderSettings()

    fireEvent.click(checkbox('Add Cake as co-author'))
    fireEvent.click(checkbox('Use a custom co-author'))
    fireEvent.change(screen.getByLabelText('Co-author name'), { target: { value: 'Acme Bot' } })
    fireEvent.change(screen.getByLabelText('Co-author email'), { target: { value: 'bot@acme' } })
    save()

    expect((await screen.findByRole('alert')).textContent).toBe('Enter a valid email address for the custom co-author.')
  })
})
