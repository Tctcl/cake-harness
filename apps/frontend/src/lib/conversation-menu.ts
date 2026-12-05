import type { MenuEntry } from './context-menu.ts'
import { separator } from './context-menu.ts'

/**
 * The items a conversation row offers, as data.
 *
 * The row shows them two ways — a right click and the ⋯ button on hover — and both render this array, so the two menus
 * cannot drift apart. Nothing that does not work is here: renaming goes through the rename route, sharing and managing
 * links through `/shares`, archiving through the archive route.
 */
export interface ConversationMenuActions {
  readonly rename: () => void
  readonly share: () => void
  readonly manageSharing: () => void
  readonly archive: () => void
}

export const conversationMenu = (actions: ConversationMenuActions): readonly MenuEntry[] => [
  { label: 'Rename', onSelect: actions.rename },
  { label: 'Share…', onSelect: actions.share },
  { label: 'Manage sharing…', onSelect: actions.manageSharing },
  separator,
  // Archiving is not deleting: the conversation stays readable until it is restored.
  { label: 'Archive', onSelect: actions.archive },
]
