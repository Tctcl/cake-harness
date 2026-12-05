import { ChevronDownIcon, ChevronRightIcon, MoreHorizontalIcon, PlusIcon } from 'lucide-react'
import { useState, type DragEvent } from 'react'

import type { ChatThread } from '../../lib/chat-api.ts'
import type { Project } from '../../lib/project-api.ts'
import { Button } from '../ui/button.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu.tsx'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '../ui/empty.tsx'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip.tsx'
import { ConversationRow } from './conversation-row.tsx'

/** The group of conversations filed under no project. It is a group like the others, and always the last one. */
const NO_PROJECT = 'no-project'

type SessionListProps = {
  /** The live projects, in the order the sidebar shows them: the owner's arrangement, not recency. */
  projects: Project[]
  threads: ChatThread[]
  selectedId: string | null
  loading: boolean
  /** Project ids and `no-project`: a folded group hides its conversations until it is opened again. */
  collapsed: ReadonlySet<string>
  onToggle: (key: string) => void
  /** Opens the dialog that creates a project, which then appears as a heading here. */
  onNewProject: () => void
  /** Start a conversation in a project, or under no project when `null` is given. */
  onCreate: (projectId: string | null) => void
  onOpenProject: (project: Project) => void
  onProjectSettings: (project: Project) => void
  onArchiveProject: (project: Project) => void
  onSelect: (threadId: string) => void
  onReorder: (ids: string[]) => void
  /** A conversation whose name changed, so every list showing it can draw the new one. */
  onRenamed: (thread: ChatThread) => void
  /** A conversation left the live list: it was archived. */
  onArchived: (threadId: string) => void
}

/** Where the dragged project lands: the target's own index, or the one after it. */
function moveInto(ids: readonly string[], movedId: string, targetId: string, after: boolean): string[] {
  const without = ids.filter((id) => id !== movedId)
  const target = without.indexOf(targetId)
  if (target === -1) return [...ids]

  const at = after ? target + 1 : target

  return [...without.slice(0, at), movedId, ...without.slice(at)]
}

/**
 * Every conversation, grouped under the project it is about, with "No project" last.
 *
 * A project is a heading, not a filter: it folds to hide its conversations, carries the + that starts one there, and its
 * ⋯ menu reaches the page and the settings that belong to it. The order is the user's — dragging a heading rewrites it,
 * and the backend is the record, so the arrangement survives the browser. "No project" is a group like the others but
 * cannot be moved, renamed or archived: it is where a conversation goes when it is about nothing in particular.
 */
function SessionList({
  projects,
  threads,
  selectedId,
  loading,
  collapsed,
  onToggle,
  onNewProject,
  onCreate,
  onOpenProject,
  onProjectSettings,
  onArchiveProject,
  onSelect,
  onReorder,
  onRenamed,
  onArchived,
}: SessionListProps) {
  const [dragging, setDragging] = useState<string | null>(null)
  const [dropAt, setDropAt] = useState<{ id: string; after: boolean } | null>(null)

  const order = projects.map((project) => project.id)
  const loose = threads.filter((thread) => thread.projectId === null)

  function handleDragOver(event: DragEvent<HTMLDivElement>, projectId: string) {
    if (dragging === null || dragging === projectId) return

    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    const box = event.currentTarget.getBoundingClientRect()
    const after = event.clientY > box.top + box.height / 2
    setDropAt((current) =>
      current?.id === projectId && current.after === after ? current : { id: projectId, after },
    )
  }

  function handleDrop(event: DragEvent<HTMLDivElement>, projectId: string) {
    event.preventDefault()
    const moved = dragging
    const after = dropAt?.id === projectId ? dropAt.after : false
    setDragging(null)
    setDropAt(null)
    if (moved === null || moved === projectId) return

    const next = moveInto(order, moved, projectId, after)
    if (next.some((id, index) => id !== order[index])) onReorder(next)
  }

  const empty = projects.length === 0 && loose.length === 0

  return (
    <>
      {loading ? <p className="px-2 pb-2 text-xs text-muted-foreground">Loading…</p> : null}
      <Button
        variant="ghost"
        size="sm"
        className="mb-1 w-full justify-start text-xs text-muted-foreground"
        onClick={onNewProject}
      >
        <PlusIcon /> New project
      </Button>
      {!loading && empty ? (
        <Empty className="p-2">
          <EmptyHeader>
            <EmptyTitle className="text-sm">No conversations yet.</EmptyTitle>
            <EmptyDescription className="text-xs">
              A project is a folder a conversation works in; create one above, then start a conversation from its +, or
              from the one below for a chat about nothing in particular.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : null}

      <ul className="flex flex-col gap-1">
        {projects.map((project) => {
          const sessions = threads.filter((thread) => thread.projectId === project.id)
          const folded = collapsed.has(project.id)
          const listId = `sessions-of-${project.id}`
          const mark = dropAt?.id === project.id ? (dropAt.after ? 'border-b' : 'border-t') : null

          return (
            <li key={project.id} className="flex flex-col">
              <div
                draggable
                className={`flex items-center gap-1 rounded-md ${mark ?? 'border-y border-transparent'} ${
                  dragging === project.id ? 'opacity-50' : ''
                }`}
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = 'move'
                  // Some browsers cancel a drag that sets no payload at all.
                  event.dataTransfer.setData('text/plain', project.id)
                  setDragging(project.id)
                }}
                onDragEnd={() => {
                  setDragging(null)
                  setDropAt(null)
                }}
                onDragOver={(event) => handleDragOver(event, project.id)}
                onDrop={(event) => handleDrop(event, project.id)}
              >
                <button
                  type="button"
                  aria-expanded={!folded}
                  aria-controls={listId}
                  className="flex min-w-0 flex-1 items-center gap-1 rounded-md px-2 py-1 text-left text-xs font-medium hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
                  onClick={() => onToggle(project.id)}
                >
                  {folded ? (
                    <ChevronRightIcon className="size-3 shrink-0" />
                  ) : (
                    <ChevronDownIcon className="size-3 shrink-0" />
                  )}
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="truncate">{project.name}</span>
                    </TooltipTrigger>
                    <TooltipContent side="right">{project.name}</TooltipContent>
                  </Tooltip>
                </button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-6 shrink-0"
                  aria-label={`New conversation in ${project.name}`}
                  onClick={() => onCreate(project.id)}
                >
                  <PlusIcon className="size-3.5" />
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-6 shrink-0"
                      aria-label={`${project.name} menu`}
                    >
                      <MoreHorizontalIcon className="size-3.5" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="w-48">
                    <DropdownMenuItem onSelect={() => onOpenProject(project)}>Open project</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => onCreate(project.id)}>New conversation</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => onProjectSettings(project)}>Settings</DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => onArchiveProject(project)}>Archive</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>

              {folded ? null : (
                <ul id={listId} className="mt-0.5 flex flex-col gap-0.5">
                  {sessions.length === 0 ? (
                    <li className="px-2 py-1 pl-5 text-xs text-muted-foreground/70">No conversations yet</li>
                  ) : null}
                  {sessions.map((thread) => (
                    <ConversationRow
                      key={thread.id}
                      thread={thread}
                      selected={thread.id === selectedId}
                      onSelect={onSelect}
                      onRenamed={onRenamed}
                      onArchived={onArchived}
                    />
                  ))}
                </ul>
              )}
            </li>
          )
        })}

        {/* Last, always: a conversation about nothing in particular is still a conversation. */}
        <li className="flex flex-col">
          <div className="flex items-center gap-1 rounded-md border-y border-transparent">
            <button
              type="button"
              aria-expanded={!collapsed.has(NO_PROJECT)}
              aria-controls="sessions-without-project"
              className="flex min-w-0 flex-1 items-center gap-1 rounded-md px-2 py-1 text-left text-xs font-medium text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
              onClick={() => onToggle(NO_PROJECT)}
            >
              {collapsed.has(NO_PROJECT) ? (
                <ChevronRightIcon className="size-3 shrink-0" />
              ) : (
                <ChevronDownIcon className="size-3 shrink-0" />
              )}
              <span className="truncate">No project</span>
            </button>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-6 shrink-0"
                  aria-label="New conversation with no project"
                  onClick={() => onCreate(null)}
                >
                  <PlusIcon className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="right">Start a conversation about nothing in particular</TooltipContent>
            </Tooltip>
          </div>

          {collapsed.has(NO_PROJECT) ? null : (
            <ul id="sessions-without-project" className="mt-0.5 flex flex-col gap-0.5">
              {loose.length === 0 ? (
                <li className="px-2 py-1 pl-5 text-xs text-muted-foreground/70">No conversations yet</li>
              ) : null}
              {loose.map((thread) => (
                <ConversationRow
                  key={thread.id}
                  thread={thread}
                  selected={thread.id === selectedId}
                  onSelect={onSelect}
                  onRenamed={onRenamed}
                  onArchived={onArchived}
                />
              ))}
            </ul>
          )}
        </li>
      </ul>
    </>
  )
}

export { SessionList, NO_PROJECT }
