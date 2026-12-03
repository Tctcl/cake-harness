import { useState } from 'react'

import type { ItemKind, OverviewItem, ProjectOverview } from '../../lib/project-api.ts'
import { addProjectItem, updateProjectItem } from '../../lib/project-api.ts'
import { Badge } from '../ui/badge.tsx'
import { Button } from '../ui/button.tsx'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '../ui/empty.tsx'
import { Input } from '../ui/input.tsx'

/** A lane is one kind of item, with the word its add button uses. */
const LANES = [
  { key: 'goals', kind: 'goal', label: 'Goals', placeholder: 'What this project is for' },
  { key: 'backlog', kind: 'backlog', label: 'Backlog', placeholder: 'Work that is not being done yet' },
  { key: 'ideas', kind: 'idea', label: 'Ideas', placeholder: 'Something worth trying' },
  { key: 'notes', kind: 'note', label: 'Notes', placeholder: 'What a decision was' },
  { key: 'releases', kind: 'release', label: 'Releases', placeholder: 'What shipped' },
  { key: 'tests', kind: 'test', label: 'Tests', placeholder: 'A suite and how it last went' },
] as const satisfies readonly {
  readonly key: keyof ProjectOverview['items']
  readonly kind: ItemKind
  readonly label: string
  readonly placeholder: string
}[]

/** What the row says happened: a test's result, a release's tag, or where the item is in its life. */
const statusLabel = (item: OverviewItem): string => {
  const tag = item.metadata['tag']
  if (item.status === 'shipped' && typeof tag === 'string' && tag !== '') return tag

  return item.status
}

const isOpen = (item: OverviewItem): boolean => item.status === 'open' || item.status === 'active'

/**
 * One project, as a page: what is being worked on in it on the left with its own live status, and what it has tracked on
 * the right in six lanes. Every lane adds inline — a goal that takes a dialog to record is a goal nobody records — and a
 * row that can be finished gets one button that finishes it.
 */
export function ProjectOverviewPane({
  overview,
  onOpenThread,
  onChanged,
}: {
  overview: ProjectOverview
  /** Open the conversation in the shell, which is the only way the page can show what it links to. */
  onOpenThread: (threadId: string) => void
  /** Ask for the page again after a write. */
  onChanged: () => void
}) {
  const [drafts, setDrafts] = useState<Partial<Record<ItemKind, string>>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function run(work: () => Promise<unknown>): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      await work()
      onChanged()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'the change was not saved')
    } finally {
      setBusy(false)
    }
  }

  async function add(kind: ItemKind): Promise<void> {
    const title = (drafts[kind] ?? '').trim()
    if (title === '') return
    await run(async () => {
      await addProjectItem(overview.project.id, { kind, title })
      setDrafts((current) => ({ ...current, [kind]: '' }))
    })
  }

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-center gap-2">
        <h2 className="truncate text-base font-semibold">{overview.project.name}</h2>
        <Badge variant="secondary" className="text-[10px]">
          {overview.project.folder}
        </Badge>
        <Badge variant="outline" className="text-[10px]">
          {overview.project.defaultBranch}
        </Badge>
        {overview.project.remoteUrl === null ? null : (
          <span className="truncate text-xs text-muted-foreground">{overview.project.remoteUrl}</span>
        )}
      </header>

      {error === null ? null : (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <section aria-label="Conversations" className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">Conversations</h3>
          {overview.conversations.length === 0 ? (
            <Empty className="p-4">
              <EmptyHeader>
                <EmptyTitle className="text-sm">Nothing running here yet.</EmptyTitle>
                <EmptyDescription className="text-xs">
                  A new conversation in this project starts in {overview.project.folder}.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <ul className="flex flex-col gap-1">
              {overview.conversations.map((conversation) => (
                <li key={conversation.threadId}>
                  <button
                    type="button"
                    className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted"
                    onClick={() => onOpenThread(conversation.threadId)}
                  >
                    <span
                      aria-label={conversation.status}
                      className={`size-2 shrink-0 rounded-full ${
                        conversation.status === 'running'
                          ? 'bg-primary'
                          : conversation.status === 'waiting'
                            ? 'bg-destructive'
                            : 'bg-muted-foreground/40'
                      }`}
                    />
                    <span className="min-w-0 flex-1 truncate">
                      {conversation.title ?? 'Untitled conversation'}
                    </span>
                    {conversation.areaName === null ? null : (
                      <Badge variant="outline" className="shrink-0 text-[10px]">
                        {conversation.areaName}
                      </Badge>
                    )}
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {conversation.agentName}
                      {conversation.todos.total === 0
                        ? ''
                        : ` · ${String(conversation.todos.done)}/${String(conversation.todos.total)}`}
                      {conversation.subagents.total === 0
                        ? ''
                        : ` · ${String(conversation.subagents.running)}/${String(conversation.subagents.total)} sub agents`}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-label="Tracking" className="flex flex-col gap-4">
          {LANES.map((lane) => {
            const items = overview.items[lane.key]

            return (
              <div key={lane.key} className="flex flex-col gap-1">
                <h3 className="text-sm font-medium">
                  {lane.label}
                  {items.length === 0 ? null : <span className="text-muted-foreground"> ({String(items.length)})</span>}
                </h3>
                {items.length === 0 ? null : (
                  <ul className="flex flex-col gap-0.5">
                    {items.map((item) => (
                      <li key={item.id} className="group flex items-center gap-2 rounded-md px-2 py-1 text-sm">
                        <span className="min-w-0 flex-1 truncate">{item.title}</span>
                        {item.areaName === null ? null : (
                          <Badge variant="outline" className="shrink-0 text-[10px]">
                            {item.areaName}
                          </Badge>
                        )}
                        {item.createdBy === null ? null : (
                          <Badge variant="ghost" className="shrink-0 text-[10px]" title="Written by an agent">
                            {item.createdBy}
                          </Badge>
                        )}
                        <Badge variant={item.status === 'failing' ? 'destructive' : 'secondary'} className="shrink-0 text-[10px]">
                          {statusLabel(item)}
                        </Badge>
                        {isOpen(item) ? (
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`Finish ${item.title}`}
                            disabled={busy}
                            onClick={() => {
                              void run(() => updateProjectItem(overview.project.id, item.id, { status: 'done' }))
                            }}
                          >
                            ✓
                          </Button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
                <form
                  className="flex items-center gap-1"
                  onSubmit={(event) => {
                    event.preventDefault()
                    void add(lane.kind)
                  }}
                >
                  <Input
                    aria-label={`New ${lane.label.toLowerCase()} item`}
                    placeholder={lane.placeholder}
                    value={drafts[lane.kind] ?? ''}
                    onChange={(event) => setDrafts((current) => ({ ...current, [lane.kind]: event.target.value }))}
                    className="h-7 text-sm"
                  />
                  <Button type="submit" variant="outline" size="sm" disabled={busy}>
                    Add
                  </Button>
                </form>
              </div>
            )
          })}
        </section>
      </div>
    </div>
  )
}
