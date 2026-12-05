import { MoreHorizontalIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import type { ChatThread } from '../../lib/chat-api.ts'
import { archiveThread, renameThread } from '../../lib/chat-api.ts'
import type { MenuEntry } from '../../lib/context-menu.ts'
import { conversationMenu } from '../../lib/conversation-menu.ts'
import { CreateShareDialog } from '../share/create-share-dialog.tsx'
import { ManageSharingDialog } from '../share/manage-sharing-dialog.tsx'
import { Button } from '../ui/button.tsx'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '../ui/context-menu.tsx'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '../ui/dropdown-menu.tsx'
import { ContextMenuEntries, DropdownMenuEntries } from '../ui/menu-entries.tsx'

/**
 * One conversation line in the sidebar.
 *
 * The row is a link to the conversation and a menu about it: a right click opens the menu where the pointer is, and the ⋯
 * button that appears on hover opens the same one, from the same `conversationMenu` array. Renaming happens in the row —
 * the input replaces the title, `Enter` or leaving it saves through the rename route, `Escape` puts the old name back.
 */
export function ConversationRow({
  thread,
  selected,
  onSelect,
  onRenamed,
  onArchived,
}: {
  thread: ChatThread
  selected: boolean
  onSelect: (threadId: string) => void
  /** The renamed conversation, so the list shows the new name without a reload. */
  onRenamed: (thread: ChatThread) => void
  /** The conversation left the live list: it was archived. */
  onArchived: (threadId: string) => void
}) {
  const title = thread.title ?? 'Untitled conversation'
  const [renaming, setRenaming] = useState(false)
  const [draft, setDraft] = useState('')
  const [dialog, setDialog] = useState<'share' | 'manage' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const field = useRef<HTMLInputElement>(null)

  // The person chose Rename, so the field is what they came for: focus and select it rather than making them find it.
  useEffect(() => {
    if (!renaming) return
    field.current?.focus()
    field.current?.select()
  }, [renaming])

  const save = (): void => {
    if (!renaming) return
    const next = draft.trim()
    setRenaming(false)
    setBusy(true)
    void renameThread(thread.id, next === '' ? null : next).then(
      (renamed) => {
        setBusy(false)
        onRenamed(renamed)
      },
      (failure: unknown) => {
        setBusy(false)
        setError(failure instanceof Error ? failure.message : 'the title could not be saved')
      },
    )
  }

  const archive = (): void => {
    setBusy(true)
    setError(null)
    void archiveThread(thread.id).then(
      () => {
        setBusy(false)
        onArchived(thread.id)
      },
      (failure: unknown) => {
        setBusy(false)
        setError(failure instanceof Error ? failure.message : 'the conversation was not archived')
      },
    )
  }

  const items: readonly MenuEntry[] = conversationMenu({
    rename: () => {
      setDraft(thread.title ?? '')
      setRenaming(true)
    },
    share: () => setDialog('share'),
    manageSharing: () => setDialog('manage'),
    archive,
  })

  return (
    <li className="group relative flex flex-col">
      {renaming ? (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            save()
          }}
        >
          <input
            ref={field}
            aria-label="Conversation title"
            className="w-full rounded-md border border-input bg-background px-2 py-1 pl-5 text-sm"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={save}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setRenaming(false)
            }}
          />
        </form>
      ) : (
        <div className="flex items-center">
          <ContextMenu>
            <ContextMenuTrigger asChild>
              <button
                type="button"
                title={title}
                aria-current={selected ? 'true' : undefined}
                className="w-full min-w-0 truncate rounded-md px-2 py-1.5 pl-5 pr-8 text-left text-sm hover:bg-sidebar-accent hover:text-sidebar-accent-foreground aria-[current=true]:bg-sidebar-accent aria-[current=true]:text-sidebar-accent-foreground"
                onClick={() => onSelect(thread.id)}
              >
                {title}
              </button>
            </ContextMenuTrigger>
            <ContextMenuContent aria-label={`${title} menu`}>
              <ContextMenuEntries items={items} />
            </ContextMenuContent>
          </ContextMenu>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="absolute right-1 size-6 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
                aria-label={`${title} menu`}
              >
                <MoreHorizontalIcon className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-48">
              <DropdownMenuEntries items={items} />
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}

      {error === null ? null : (
        <p role="alert" className="px-2 pl-5 text-xs text-destructive">
          {error}
        </p>
      )}
      {busy ? <output className="sr-only">Saving {title}</output> : null}

      {dialog === 'share' ? (
        <CreateShareDialog threadId={thread.id} title={thread.title} onClose={() => setDialog(null)} />
      ) : null}
      {dialog === 'manage' ? (
        <ManageSharingDialog threadId={thread.id} title={thread.title} onClose={() => setDialog(null)} />
      ) : null}
    </li>
  )
}
