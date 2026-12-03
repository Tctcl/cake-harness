import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import type { MenuEntry } from '../../lib/context-menu.ts'
import { ContextArea } from './context-area.tsx'

const items: readonly MenuEntry[] = [
  { label: 'Copy path', onSelect: vi.fn() },
  { separator: true },
  { label: 'Download', onSelect: vi.fn() },
]

/** `fireEvent` answers false when the event was cancelled, which is exactly "our menu opened, not the browser's". */
const contextMenuCancelled = (element: Element): boolean => !fireEvent.contextMenu(element)

const area = (children: React.ReactElement) =>
  render(<ContextArea items={items} label="file src/app.ts">{children}</ContextArea>)

describe('ContextArea', () => {
  it('takes the right-click for its own menu', () => {
    area(<div data-testid="row">app.ts</div>)

    expect(contextMenuCancelled(screen.getByTestId('row'))).toBe(true)
  })

  it('leaves the browser its menu inside a text field', () => {
    area(
      <div>
        <input aria-label="rename" />
        <textarea aria-label="notes" />
      </div>,
    )

    expect(contextMenuCancelled(screen.getByLabelText('rename'))).toBe(false)
    expect(contextMenuCancelled(screen.getByLabelText('notes'))).toBe(false)
  })

  it('leaves the browser its menu when something is selected', () => {
    area(<div data-testid="row">selected words</div>)
    const row = screen.getByTestId('row')
    const range = document.createRange()
    range.selectNodeContents(row)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)

    expect(contextMenuCancelled(row)).toBe(false)

    selection?.removeAllRanges()
  })

  it('leaves the browser its menu on Shift+right-click, so nobody is trapped', () => {
    area(<div data-testid="row">app.ts</div>)

    expect(!fireEvent.contextMenu(screen.getByTestId('row'), { shiftKey: true })).toBe(false)
  })
})
