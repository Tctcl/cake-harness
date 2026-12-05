import type { ComponentType } from 'react'

import type { MenuEntry } from '../../lib/context-menu.ts'
import { ContextMenuItem, ContextMenuSeparator, ContextMenuShortcut } from './context-menu.tsx'
import { DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut } from './dropdown-menu.tsx'

/**
 * One array of items, two surfaces. A row offers the same menu on a right click and from its ⋯ button, and both are drawn
 * from the same `MenuEntry[]`, so an item added to one is added to the other and neither can list something the other
 * does not.
 */

/** A lucide icon is a component; the menu data carries it untyped so that the list stays plain data. */
const Icon = ({ entry }: { entry: MenuEntry }) => {
  if ('separator' in entry || entry.icon === undefined) return null
  const Resolved = entry.icon as ComponentType<{ className?: string }>

  return <Resolved />
}

const isSeparator = (entry: MenuEntry): entry is { readonly separator: true } => 'separator' in entry

export function ContextMenuEntries({ items }: { items: readonly MenuEntry[] }) {
  return items.map((entry, index) => {
    if (isSeparator(entry)) return <ContextMenuSeparator key={`separator-${String(index)}`} />
    const shortcut = entry.shortcut

    return (
      <ContextMenuItem
        key={entry.label}
        disabled={entry.disabled === true}
        variant={entry.danger === true ? 'destructive' : 'default'}
        onSelect={() => {
          entry.onSelect()
        }}
      >
        <Icon entry={entry} />
        {entry.label}
        {shortcut === undefined ? null : <ContextMenuShortcut>{shortcut}</ContextMenuShortcut>}
      </ContextMenuItem>
    )
  })
}

export function DropdownMenuEntries({ items }: { items: readonly MenuEntry[] }) {
  return items.map((entry, index) => {
    if (isSeparator(entry)) return <DropdownMenuSeparator key={`separator-${String(index)}`} />
    const shortcut = entry.shortcut

    return (
      <DropdownMenuItem
        key={entry.label}
        disabled={entry.disabled === true}
        variant={entry.danger === true ? 'destructive' : 'default'}
        onSelect={() => {
          entry.onSelect()
        }}
      >
        <Icon entry={entry} />
        {entry.label}
        {shortcut === undefined ? null : <DropdownMenuShortcut>{shortcut}</DropdownMenuShortcut>}
      </DropdownMenuItem>
    )
  })
}
