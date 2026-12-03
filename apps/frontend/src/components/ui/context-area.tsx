import type { ReactElement, ComponentType } from 'react'

import type { MenuEntry } from '../../lib/context-menu.ts'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from './context-menu.tsx'

/**
 * Where the browser's own menu is the right menu, and ours would be a downgrade: a text field has cut/copy/paste with
 * the platform's own behaviour, a selection has "search the web for this" and "translate", and `Shift`+right-click is
 * the escape hatch for everything else. Never fight the platform for text.
 */
const keepsNativeMenu = (event: React.MouseEvent): boolean => {
  if (event.shiftKey) return true

  const target = event.target
  if (
    target instanceof Element &&
    target.closest('input, textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]') !== null
  ) {
    return true
  }

  const selection = window.getSelection()

  return selection !== null && !selection.isCollapsed
}

export interface ContextAreaProps {
  readonly items: readonly MenuEntry[]
  /** What the menu is about, for a screen reader: "message", "file src/app.ts". */
  readonly label: string
  readonly children: ReactElement
}

/**
 * One area whose right-click is our menu, and whose keyboard invocation (`Shift`+`F10`, the menu key) is the same menu
 * through Radix's trigger. The handler is in the capture phase so a refusal reaches the browser intact: stopping
 * propagation is what keeps Radix from calling `preventDefault` on an event we want the platform to handle.
 */
export function ContextArea({ items, label, children }: ContextAreaProps) {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div className="contents" onContextMenuCapture={(event) => {
          if (keepsNativeMenu(event)) event.stopPropagation()
        }}>
          {children}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent aria-label={label}>
        {items.map((entry, index) => {
          if ('separator' in entry) return <ContextMenuSeparator key={`separator-${String(index)}`} />

          const Icon = entry.icon as ComponentType<{ className?: string }> | undefined

          return (
            <ContextMenuItem
              key={entry.label}
              disabled={entry.disabled === true}
              variant={entry.danger === true ? 'destructive' : 'default'}
              onSelect={() => {
                entry.onSelect()
              }}
            >
              {Icon === undefined ? null : <Icon />}
              {entry.label}
              {entry.shortcut === undefined ? null : <ContextMenuShortcut>{entry.shortcut}</ContextMenuShortcut>}
            </ContextMenuItem>
          )
        })}
      </ContextMenuContent>
    </ContextMenu>
  )
}
