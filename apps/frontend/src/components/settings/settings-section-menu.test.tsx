import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SettingsSectionMenu } from './settings-section-menu.tsx'

/**
 * The layout is a media query, and jsdom answers every query the same way unless it is told not to: only the narrow one
 * matches here, so the theme's preference is not dragged along with it.
 */
const stubNarrow = (narrow: boolean): void => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: narrow && query === '(max-width: 767px)',
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
}

afterEach(() => vi.unstubAllGlobals())

describe('SettingsSectionMenu', () => {
  it('is just the word on a wide screen, where the sections have a column of their own', () => {
    stubNarrow(false)
    render(<SettingsSectionMenu section="mcp" onSelect={() => {}} />)

    expect(screen.getByText('Settings')).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('is the current section, and the way to the others, on a narrow screen', async () => {
    stubNarrow(true)
    const onSelect = vi.fn()
    render(<SettingsSectionMenu section="mcp" onSelect={onSelect} />)

    const trigger = screen.getByRole('button', { name: 'MCP' })
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu')

    fireEvent.pointerDown(trigger)

    const items = await screen.findAllByRole('menuitemradio')
    expect(items.map((item) => item.textContent)).toEqual([
      'Account',
      'Providers',
      'Keys',
      'MCP',
      'Environments',
      'SSH',
      'Agents & prompts',
      'Library',
      'Appearance',
      'Application',
      'Background jobs',
      'Shared links',
    ])
    expect(screen.getByRole('menuitemradio', { name: 'MCP' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('menuitemradio', { name: 'SSH' })).toHaveAttribute('aria-checked', 'false')

    fireEvent.click(screen.getByRole('menuitemradio', { name: 'SSH' }))

    expect(onSelect).toHaveBeenCalledWith('ssh')
  })

  it('names the section it was told to show', () => {
    stubNarrow(true)
    render(<SettingsSectionMenu section="account" onSelect={() => {}} />)

    expect(screen.getByRole('button', { name: 'Account' })).toBeInTheDocument()
  })
})
