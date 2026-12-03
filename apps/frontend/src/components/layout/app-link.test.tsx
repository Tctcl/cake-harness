import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { AppLink } from './app-link.tsx'
import { PanelIntentContext } from './panel-intent.tsx'
import type { PanelIntent } from './panel-intent.tsx'

const intentOf = (): PanelIntent => ({ openPanel: vi.fn(), openFile: vi.fn() })

const link = (href: string, intent: PanelIntent | null = intentOf()) =>
  render(
    <PanelIntentContext.Provider value={intent}>
      <AppLink href={href}>app.ts</AppLink>
    </PanelIntentContext.Provider>,
  )

describe('AppLink', () => {
  it('opens a workspace path in the file browser at the line it names', () => {
    const intent = intentOf()
    link('src/app.ts#L10', intent)

    fireEvent.click(screen.getByRole('link', { name: 'app.ts' }))

    expect(intent.openFile).toHaveBeenCalledWith({ path: 'src/app.ts', line: 10 })
  })

  it('keeps the href the agent wrote, so copying the link does not lie', () => {
    link('src/app.ts#L10')

    expect(screen.getByRole('link', { name: 'app.ts' })).toHaveAttribute('href', 'src/app.ts#L10')
  })

  it('brings the Todos panel forward for a cake://todo link', () => {
    const intent = intentOf()
    link('cake://todo/12', intent)

    fireEvent.click(screen.getByRole('link', { name: 'app.ts' }))

    expect(intent.openPanel).toHaveBeenCalledWith('todos')
  })

  it('leaves an external URL to the browser', () => {
    link('https://example.com/docs')

    const anchor = screen.getByRole('link', { name: 'app.ts' })
    expect(anchor).toHaveAttribute('href', 'https://example.com/docs')
    expect(anchor).toHaveAttribute('target', '_blank')
    expect(anchor).toHaveAttribute('rel', 'noreferrer noopener')
  })

  it('behaves like plain HTML where no panel can be opened', () => {
    render(
      <PanelIntentContext.Provider value={null}>
        <AppLink href="src/app.ts">app.ts</AppLink>
      </PanelIntentContext.Provider>,
    )

    // Nothing to intercept with: the anchor keeps the workspace path and no click handler pretends otherwise.
    expect(screen.getByRole('link', { name: 'app.ts' })).toHaveAttribute('href', 'src/app.ts')
  })
})
