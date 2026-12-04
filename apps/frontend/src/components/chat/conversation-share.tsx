import { Share2Icon } from 'lucide-react'
import { useCallback, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'

import type { ChatMessage } from '../../lib/chat-api.ts'
import { Button } from '../ui/button.tsx'
import { OverlayWindow } from '../layout/overlay-window.tsx'
import { ShareLinkDialog } from './share-link-dialog.tsx'

/**
 * The messages a person picked for one share. It lives outside React because the two halves are far apart in the tree:
 * the bar sits under the transcript and the checkboxes are on the lines above it, so a context would have to be provided
 * above the pane that owns neither.
 */
interface Selection {
  /** The conversation whose lines are selectable; a different one starts empty rather than inheriting a stale set. */
  readonly threadId: string | null
  readonly selected: ReadonlySet<number>
}

const NONE: Selection = { threadId: null, selected: new Set() }

let selection: Selection = NONE
const listeners = new Set<() => void>()

const publish = (next: Selection): void => {
  selection = next
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)

  return () => listeners.delete(listener)
}

const start = (threadId: string): void => publish({ threadId, selected: new Set() })

const toggle = (threadId: string, entryId: number): void => {
  if (selection.threadId !== threadId) {
    publish({ threadId, selected: new Set([entryId]) })

    return
  }
  const selected = new Set(selection.selected)
  if (selected.has(entryId)) selected.delete(entryId)
  else selected.add(entryId)
  publish({ threadId, selected })
}

export const stopSelecting = (): void => publish(NONE)

const isSelecting = (threadId: string | null): boolean => threadId !== null && selection.threadId === threadId

/**
 * One transcript line in selection mode. Outside it, the line is exactly what it was: the wrapper adds no element, so the
 * chat's markup and spacing do not change for everyone who is not sharing.
 */
export function SelectableLine({ threadId, entryId, children }: { threadId: string; entryId: number; children: ReactNode }) {
  const state = useSyncExternalStore(subscribe, () => selection)
  if (state.threadId !== threadId) return <>{children}</>

  const checked = state.selected.has(entryId)

  return (
    <div className="flex items-start gap-2">
      <label className="flex cursor-pointer items-center pt-1">
        <input
          type="checkbox"
          className="size-4"
          checked={checked}
          aria-label="Select this message"
          onChange={() => toggle(threadId, entryId)}
        />
      </label>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}

/**
 * Sharing a conversation: the whole of it, or the lines the person ticks. The bar is the state machine — choose, tick,
 * share — and the dialog behind it is the same one an artifact uses, so an expiry means the same thing in both places.
 */
export function ConversationShare({ threadId, messages }: { threadId: string; messages: readonly ChatMessage[] }) {
  const state = useSyncExternalStore(subscribe, () => selection)
  const selecting = isSelecting(threadId)
  const count = selecting ? state.selected.size : 0
  const [choosing, setChoosing] = useState(false)
  const [sharing, setSharing] = useState<'full' | 'selected' | null>(null)

  // The dialog is opened from a callback so Escape and the backdrop close the same state the buttons close.
  const close = useCallback(() => {
    setSharing(null)
    setChoosing(false)
    stopSelecting()
  }, [])

  if (sharing !== null) {
    const entryIds = [...state.selected].toSorted((left, right) => left - right)

    return (
      <ShareLinkDialog
        title={sharing === 'full' ? 'Share this conversation' : `Share ${String(entryIds.length)} messages`}
        input={{
          kind: 'conversation',
          targetId: threadId,
          ...(sharing === 'selected' ? { entryIds } : {}),
        }}
        onClose={close}
      />
    )
  }

  if (selecting) {
    return (
      <section
        aria-label="Message selection"
        className="mx-auto flex w-full max-w-3xl flex-wrap items-center gap-2 rounded-md border border-border/60 px-3 py-2 text-sm"
      >
        <span>
          {count === 0 ? 'Tick the messages to share' : `${String(count)} selected`}
        </span>
        <span className="ml-auto flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={stopSelecting}>
            Cancel
          </Button>
          <Button size="sm" disabled={count === 0} onClick={() => setSharing('selected')}>
            Share {count === 0 ? 'messages' : String(count)}
          </Button>
        </span>
      </section>
    )
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl items-center gap-2 px-1 text-xs">
      <Button variant="ghost" size="xs" onClick={() => setChoosing(true)}>
        <Share2Icon aria-hidden />
        Share
      </Button>
      {choosing ? (
        <OverlayWindow
          title="Share this conversation"
          label="Share this conversation"
          onClose={() => setChoosing(false)}
        >
          <div className="flex flex-col gap-4 p-4 text-sm">
            <p className="text-muted-foreground">
              A shared conversation carries only the messages: no system prompt, no tool calls and nothing about the
              workspace or the agent.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button onClick={() => setSharing('full')}>The whole conversation</Button>
              <Button
                variant="secondary"
                // The transcript is below this bar, so the mode starts on the lines the pane already has.
                onClick={() => start(threadId)}
              >
                Select messages
              </Button>
              <Button variant="ghost" onClick={() => setChoosing(false)}>
                Cancel
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {messages.length === 0
                ? 'This conversation has no messages yet.'
                : `The ${String(messages.length)} loaded messages can be chosen one by one.`}
            </p>
          </div>
        </OverlayWindow>
      ) : null}
    </div>
  )
}
