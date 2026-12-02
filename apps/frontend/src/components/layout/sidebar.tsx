import { PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen } from 'lucide-react'
import { useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'

import { Button } from '../ui/button.tsx'
import { ScrollArea } from '../ui/scroll-area.tsx'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip.tsx'

type SidebarSide = 'left' | 'right'

const MAIN_MIN_WIDTH = 320

/**
 * What a sidebar's resize is allowed to produce and what it opens at. Each sidebar names its own: a terminal wants room
 * the conversation list does not, and the width it opens at is a decision of the screen that owns it, not of the handle.
 */
type SidebarWidths = {
  readonly min: number
  readonly max: number
  readonly open: number
}

type WidthProps = {
  side: SidebarSide
  widths: SidebarWidths
  width: number
  otherWidth: number
  onWidthChange: (width: number) => void
}

function clampWidth(next: number, otherWidth: number, widths: SidebarWidths) {
  const available = window.innerWidth - otherWidth - MAIN_MIN_WIDTH

  return Math.round(Math.min(widths.max, Math.max(widths.min, next, Math.min(next, available))))
}

type SidebarProps = {
  side: SidebarSide
  /** What the column is called: its landmark name, and what the button that hides it says it hides. */
  label: string
  width: number
  children: ReactNode
  /** Pinned below the scrolling list: the control that belongs to the sidebar as a whole, not to its contents. */
  footer?: ReactNode
  onCollapse: () => void
}

/**
 * A column of the shell. It has no title and no rail: the only thing in its header is the button that hides it, and a
 * hidden sidebar leaves nothing behind — the button that brings it back floats over the chat.
 */
function Sidebar({ side, label, children, footer, width, onCollapse }: SidebarProps) {
  const border = side === 'left' ? 'border-r' : 'border-l'

  return (
    <aside
      className={`flex shrink-0 flex-col ${border} bg-sidebar text-sidebar-foreground`}
      style={{ width }}
      aria-label={label}
    >
      <div className="flex h-9 shrink-0 items-center px-1">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Hide ${label.toLowerCase()}`}
              onClick={onCollapse}
            >
              {side === 'left' ? <PanelLeftClose /> : <PanelRightClose />}
            </Button>
          </TooltipTrigger>
          <TooltipContent side={side === 'left' ? 'right' : 'left'}>Hide {label.toLowerCase()}</TooltipContent>
        </Tooltip>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col p-2">{children}</div>
      </ScrollArea>
      {footer === undefined ? null : <div className="shrink-0 border-t p-2">{footer}</div>}
    </aside>
  )
}

/** The button that brings a hidden sidebar back: it floats over the chat, where the column would have been. */
function SidebarToggle({
  side,
  label,
  onExpand,
}: {
  side: SidebarSide
  /** What the button opens, in the words the column uses, e.g. `conversations`. */
  label: string
  onExpand: () => void
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="outline"
          size="icon-sm"
          className={`absolute top-2 z-20 bg-card/90 backdrop-blur ${side === 'left' ? 'left-2' : 'right-2'}`}
          aria-label={`Show ${label}`}
          onClick={onExpand}
        >
          {side === 'left' ? <PanelLeftOpen /> : <PanelRightOpen />}
        </Button>
      </TooltipTrigger>
      <TooltipContent side={side === 'left' ? 'right' : 'left'}>Show {label}</TooltipContent>
    </Tooltip>
  )
}

function ResizeHandle({
  side,
  widths,
  width,
  otherWidth,
  onWidthChange,
  onCollapse,
}: WidthProps & { onCollapse: () => void }) {
  const dragStart = useRef<{ x: number; width: number } | null>(null)

  function handlePointerDown(event: PointerEvent<HTMLButtonElement>) {
    event.currentTarget.setPointerCapture(event.pointerId)
    dragStart.current = { x: event.clientX, width }
  }

  function handlePointerMove(event: PointerEvent<HTMLButtonElement>) {
    const start = dragStart.current
    if (!start) return

    const delta = event.clientX - start.x
    const next = side === 'left' ? start.width + delta : start.width - delta
    onWidthChange(clampWidth(next, otherWidth, widths))
  }

  function handlePointerUp(event: PointerEvent<HTMLButtonElement>) {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    dragStart.current = null
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    const step = event.key === 'ArrowLeft' ? -16 : event.key === 'ArrowRight' ? 16 : 0
    if (step === 0) return

    event.preventDefault()
    // ArrowRight always grows the left sidebar and shrinks the right one.
    const grows = side === 'left' ? step > 0 : step < 0
    onWidthChange(clampWidth(width + (grows ? 16 : -16), otherWidth, widths))
  }

  return (
    <button
      type="button"
      aria-label={`Resize ${side} sidebar`}
      // The line itself is the 1px border of the sidebar it borders on; this strip is only the grab area, so dragging
      // is comfortable without the separator growing to the width of the handle.
      className="m-0 h-full w-1 shrink-0 cursor-col-resize touch-none border-0 bg-transparent transition-colors hover:bg-primary/40 focus-visible:bg-primary/60 focus-visible:outline-none"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onKeyDown={handleKeyDown}
      onDoubleClick={onCollapse}
    />
  )
}

/** The grab strip between two panels of the right sidebar; it resizes the pair it sits between. */
function SplitHandle({
  direction,
  label,
  onStart,
  onResize,
  onEnd,
}: {
  direction: 'row' | 'column'
  label: string
  /** A drag began: the caller remembers the shares it is about to change. */
  onStart: () => void
  /** How far the pointer moved since the drag started, in pixels. */
  onResize: (delta: number) => void
  onEnd: () => void
}) {
  const start = useRef<number | null>(null)
  const row = direction === 'row'

  return (
    <button
      type="button"
      aria-label={label}
      className={`${
        row ? 'h-full w-1 cursor-col-resize' : 'h-1 w-full cursor-row-resize'
      } m-0 shrink-0 touch-none border-0 bg-transparent p-0 transition-colors hover:bg-primary/40 focus-visible:bg-primary/60 focus-visible:outline-none`}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId)
        start.current = row ? event.clientX : event.clientY
        onStart()
      }}
      onPointerMove={(event) => {
        if (start.current === null) return
        const position = row ? event.clientX : event.clientY
        onResize(position - start.current)
      }}
      onPointerUp={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId)
        }
        start.current = null
        onEnd()
      }}
      onPointerCancel={() => {
        start.current = null
        onEnd()
      }}
      onKeyDown={(event) => {
        const back = row ? 'ArrowLeft' : 'ArrowUp'
        const forward = row ? 'ArrowRight' : 'ArrowDown'
        if (event.key !== back && event.key !== forward) return

        event.preventDefault()
        // A key press is a whole drag of its own, so the pair is re-read from the tree rather than from a stale start.
        onStart()
        onResize(event.key === forward ? 16 : -16)
        onEnd()
      }}
    />
  )
}

export { ResizeHandle, Sidebar, SidebarToggle, SplitHandle }
export type { SidebarWidths }
