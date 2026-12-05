import { PanelRightClose, PlusIcon, XIcon } from 'lucide-react'
import { Fragment, useRef, useState, type DragEvent, type ReactNode } from 'react'

import type { ChatThread } from '../../lib/chat-api.ts'
import type { Project } from '../../lib/project-api.ts'
import type { DropEdge, PanelGroup, PanelNode, PanelSplit, PanelTab } from '../../lib/panel-layout.ts'
import {
  PANEL_KINDS,
  PANEL_KIND_LABEL,
  PANEL_KIND_TITLE,
  activateTab,
  closeTab,
  makeTab,
  moveTab,
  openTab,
  resizeSplit,
  tabsOf,
} from '../../lib/panel-layout.ts'
import { Button } from '../ui/button.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu.tsx'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip.tsx'
import { PanelBody, PanelLauncher } from './panel-body.tsx'
import type { FileTarget } from './files-panel.tsx'
import { PANEL_KIND_ICON } from './panel-kinds.tsx'
import { SplitHandle } from './sidebar.tsx'

/** The drag payload's type. The tab id travels in it, and the shell tracks the drag in state for the drop highlights. */
const DRAG_TYPE = 'application/x-cake-panel-tab'

/** How far round the edge of a group counts as "split here" rather than "put it in this group". */
const EDGE_ZONE_CLASS: Readonly<Record<DropEdge, string>> = {
  top: 'inset-x-0 top-0 h-1/4',
  bottom: 'inset-x-0 bottom-0 h-1/4',
  left: 'inset-y-0 left-0 w-1/4',
  right: 'inset-y-0 right-0 w-1/4',
}

interface ViewProps {
  layout: PanelNode
  onChange: (layout: PanelNode) => void
  thread: ChatThread | null
  project: Project | null
  /** Where the open conversation runs, resolved by the shell; a tab may pin its own instead. */
  environmentId: string | null
  onRenamed: (thread: ChatThread) => void
  agentRun: string | null
  onSelectAgentRun: (runId: string) => void
  onWatchRun: ((runId: string) => void) | undefined
  /** What the last file link asked the files tab to reveal. */
  fileTarget?: FileTarget | null | undefined
  /** The tab being dragged, or null: the drop zones only exist while something is in the air. */
  dragging: string | null
  onDragChange: (tabId: string | null) => void
}

/**
 * What a tab is called. Several terminals may be open at once, so they are numbered in the order they are drawn; the
 * other kinds are one of each and go by their own name. `long` is the menu's name rather than the bar's.
 */
function tabName(layout: PanelNode, tab: PanelTab, long: boolean): string {
  if (tab.kind !== 'terminal') return long ? PANEL_KIND_LABEL[tab.kind] : PANEL_KIND_TITLE[tab.kind]

  const open = tabsOf(layout).filter((candidate) => candidate.kind === 'terminal')
  const ordinal = open.findIndex((candidate) => candidate.id === tab.id) + 1

  return ordinal <= 1 ? 'Terminal' : `Terminal ${ordinal}`
}

/**
 * Where in the tab bar a drop lands: after every tab whose middle is left of the pointer. A drop that carries no position
 * — a synthetic one, or one from a tool that does not report coordinates — appends, which is what "somewhere on the bar"
 * means when there is no "where".
 */
function dropIndexAt(bar: HTMLElement, clientX: number | undefined): number {
  const tabs = [...bar.querySelectorAll('[data-tab-id]')]
  if (clientX === undefined) return tabs.length

  return tabs.filter((element) => {
    const box = element.getBoundingClientRect()

    return clientX > box.left + box.width / 2
  }).length
}

/**
 * The tab bar of one group, and what the group shows. Tabs are buttons in a tablist; the x is its own button so closing
 * is a deliberate press rather than a stray click while reaching for the tab.
 */
function GroupView({ group, layout, onChange, dragging, onDragChange, ...rest }: ViewProps & { group: PanelGroup }) {
  const [edge, setEdge] = useState<DropEdge | null>(null)
  const active = group.tabs.find((tab) => tab.id === group.activeId) ?? group.tabs[0] ?? null

  const dropAtBar = (event: DragEvent<HTMLElement>): void => {
    if (dragging === null) return
    event.preventDefault()
    onChange(moveTab(layout, dragging, { at: 'bar', groupId: group.id, index: dropIndexAt(event.currentTarget, event.clientX) }))
    onDragChange(null)
  }

  const dropAtEdge = (side: DropEdge) => (event: DragEvent<HTMLElement>): void => {
    if (dragging === null) return
    event.preventDefault()
    event.stopPropagation()
    onChange(moveTab(layout, dragging, { at: 'edge', groupId: group.id, edge: side }))
    onDragChange(null)
    setEdge(null)
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div
        role="tablist"
        aria-label="Panel tabs"
        // The bar is a drop target, not a tab stop; its tabs are the tab stops. -1 keeps the ARIA role focusable.
        tabIndex={-1}
        // The right padding leaves the column's own hide button, which floats at the top-right corner, its space.
        className="flex h-9 shrink-0 items-center gap-0.5 border-b px-1 pr-9"
        onDragOver={(event) => {
          if (dragging === null) return
          event.preventDefault()
          event.dataTransfer.dropEffect = 'move'
        }}
        onDrop={dropAtBar}
      >
        {group.tabs.map((tab) => {
          const Icon = PANEL_KIND_ICON[tab.kind]
          const selected = active?.id === tab.id
          const title = tabName(layout, tab, false)

          return (
            <div
              key={tab.id}
              data-tab-id={tab.id}
              draggable
              onDragStart={(event) => {
                event.dataTransfer.setData(DRAG_TYPE, tab.id)
                event.dataTransfer.effectAllowed = 'move'
                onDragChange(tab.id)
              }}
              onDragEnd={() => onDragChange(null)}
              className={`flex h-7 max-w-44 min-w-0 items-center rounded-md border transition-colors ${
                selected
                  ? 'border-border bg-card text-foreground'
                  : 'border-transparent text-muted-foreground hover:bg-accent hover:text-accent-foreground'
              }`}
            >
              <button
                type="button"
                role="tab"
                aria-selected={selected}
                className="flex min-w-0 items-center gap-1.5 py-1 pl-2 text-xs"
                onClick={() => onChange(activateTab(layout, tab.id))}
              >
                <Icon className="size-3.5 shrink-0" />
                <span className="truncate">{title}</span>
              </button>
              <button
                type="button"
                aria-label={`Close ${tabName(layout, tab, true)}`}
                className="shrink-0 px-1 text-muted-foreground hover:text-foreground"
                onClick={() => onChange(closeTab(layout, tab.id))}
              >
                <XIcon className="size-3" />
              </button>
            </div>
          )
        })}

        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-xs" className="ml-auto shrink-0" aria-label="Add a panel">
                  <PlusIcon />
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent side="bottom">Open another panel here</TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuLabel>Add a panel</DropdownMenuLabel>
            {PANEL_KINDS.map((kind) => {
              const Icon = PANEL_KIND_ICON[kind]

              return (
                <DropdownMenuItem
                  key={kind}
                  onSelect={() => onChange(openTab(layout, group.id, makeTab(kind)))}
                >
                  <Icon />
                  {PANEL_KIND_LABEL[kind]}
                </DropdownMenuItem>
              )
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="relative flex min-h-0 flex-1 flex-col">
        {active === null ? (
          <PanelLauncher onOpen={(kind) => onChange(openTab(layout, group.id, makeTab(kind)))} />
        ) : (
          <PanelBody
            tab={active}
            thread={rest.thread}
            project={rest.project}
            environmentId={rest.environmentId}
            onRenamed={rest.onRenamed}
            agentRun={rest.agentRun}
            onSelectAgentRun={rest.onSelectAgentRun}
            onWatchRun={rest.onWatchRun}
            {...(rest.fileTarget === undefined ? {} : { fileTarget: rest.fileTarget })}
          />
        )}

        {dragging === null
          ? null
          : (Object.keys(EDGE_ZONE_CLASS) as DropEdge[]).map((side) => (
              <div
                key={side}
                aria-hidden
                data-drop-edge={side}
                className={`absolute z-10 transition-colors ${EDGE_ZONE_CLASS[side]} ${
                  edge === side ? 'bg-primary/20 ring-1 ring-ring' : 'bg-primary/5'
                }`}
                onDragOver={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  event.dataTransfer.dropEffect = 'move'
                  setEdge(side)
                }}
                onDragLeave={() => setEdge((current) => (current === side ? null : current))}
                onDrop={dropAtEdge(side)}
              />
            ))}
      </div>
    </div>
  )
}

/**
 * One split: its children side by side or stacked, with a grab strip between each pair. The shares are fractions of the
 * split, so handing `resizeSplit` a corrected first share is all a drag has to compute.
 */
function SplitView({ split, ...rest }: ViewProps & { split: PanelSplit }) {
  const container = useRef<HTMLDivElement>(null)
  const tug = useRef<{ lead: number; pair: number } | null>(null)
  const row = split.direction === 'row'

  const start = (index: number) => () => {
    const lead = split.sizes[index] ?? 0
    const next = split.sizes[index + 1] ?? 0
    tug.current = { lead, pair: lead + next }
  }

  const resize = (index: number, delta: number): void => {
    const element = container.current
    const anchor = tug.current
    if (element === null || anchor === null || anchor.pair <= 0) return

    const extent = row ? element.clientWidth : element.clientHeight
    if (extent <= 0) return

    // The pointer moved a fraction of the split, and the pair owns `pair` of that: its share is what the tree stores.
    const lead = anchor.lead + delta / extent
    rest.onChange(resizeSplit(rest.layout, split.id, index, lead / anchor.pair))
  }

  return (
    <div ref={container} className={`flex min-h-0 min-w-0 flex-1 ${row ? 'flex-row' : 'flex-col'}`}>
      {split.children.map((child, index) => (
        <Fragment key={child.id}>
          {index === 0 ? null : (
            <SplitHandle
              direction={split.direction}
              label={`Resize ${row ? 'panels' : 'stacked panels'}`}
              onStart={start(index - 1)}
              onResize={(delta) => resize(index - 1, delta)}
              onEnd={() => {
                tug.current = null
              }}
            />
          )}
          <div
            className="flex min-h-0 min-w-0"
            style={{ flexGrow: split.sizes[index] ?? 1, flexBasis: 0, flexShrink: 1 }}
          >
            <NodeView node={child} {...rest} />
          </div>
        </Fragment>
      ))}
    </div>
  )
}

function NodeView({ node, ...rest }: ViewProps & { node: PanelNode }): ReactNode {
  return node.type === 'group' ? (
    <GroupView group={node} {...rest} />
  ) : (
    <SplitView split={node} {...rest} />
  )
}

/**
 * The right column: a tabbed, splittable set of panels. It is drawn from a layout tree that lives in `lib/panel-layout`,
 * so a drag produces a new tree rather than a series of component states, and what it produces survives a reload.
 */
export function RightPanel({
  layout,
  onChange,
  thread,
  project,
  environmentId,
  onRenamed,
  fileTarget,
  onHide,
  agentRun = null,
  onSelectAgentRun = () => {},
  onWatchRun,
}: {
  layout: PanelNode
  onChange: (layout: PanelNode) => void
  thread: ChatThread | null
  project: Project | null
  /** Where the open conversation runs: its project's environment, or the one it named for itself. */
  environmentId: string | null
  onRenamed: (thread: ChatThread) => void
  /** What the last file link asked the files tab to reveal, when one did. */
  fileTarget?: FileTarget | null | undefined
  onHide: () => void
  /** The agent shell tab's selected run, and the two ways it changes: the picker, and a tool call's watch button. */
  agentRun?: string | null
  onSelectAgentRun?: (runId: string) => void
  onWatchRun?: ((runId: string) => void) | undefined
}) {
  const [dragging, setDragging] = useState<string | null>(null)

  return (
    <aside
      className="relative flex min-h-0 min-w-0 flex-1 flex-col border-l bg-background text-foreground"
      aria-label="Panels"
    >
      <div className="absolute top-1 right-1 z-30">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="Hide panels" onClick={onHide}>
              <PanelRightClose />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="left">Hide panels</TooltipContent>
        </Tooltip>
      </div>

      <div className="flex min-h-0 flex-1">
        <NodeView
          node={layout}
          layout={layout}
          onChange={onChange}
          thread={thread}
          project={project}
          environmentId={environmentId}
          onRenamed={onRenamed}
          agentRun={agentRun}
          onSelectAgentRun={onSelectAgentRun}
          onWatchRun={onWatchRun}
          {...(fileTarget === undefined ? {} : { fileTarget })}
          dragging={dragging}
          onDragChange={setDragging}
        />
      </div>
    </aside>
  )
}
