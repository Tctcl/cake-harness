import { ChevronRightIcon } from 'lucide-react'
import { useEffect, useState } from 'react'

import type { ChatDelegation, ChatThread } from '../../lib/chat-api.ts'
import { delegationIsFinished } from '../../lib/delegation-phase.ts'
import { listSubagents } from '../../lib/subagent-api.ts'
import { useThreadSnapshot } from '../../lib/use-thread-snapshot.ts'
import { cn } from '../../lib/utils.ts'
import { ScrollArea } from '../ui/scroll-area.tsx'
import { DelegationRow } from './delegation-row.tsx'

const EMPTY_MODELS: ReadonlyMap<string, string> = new Map()

/**
 * The conversation's throwaway children. Each one is a single row until it is opened — name, model, how long it has been
 * working, where it got to — and a child that has finished moves out of the working list into a folded section at the
 * bottom, so what is still moving is always at the top. Opening a child is remembered for as long as the panel is open,
 * by delegation id, which is what lets one move between the two lists without closing.
 */
export function DelegationsPanel({
  thread,
  onWatchRun,
}: {
  readonly thread: ChatThread | null
  /** Opens the agent terminal on one of a child's running commands: a sub agent's shell is worth watching too. */
  readonly onWatchRun?: ((runId: string) => void) | undefined
}) {
  const state = useThreadSnapshot(thread?.id ?? null)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const [finishedOpen, setFinishedOpen] = useState(false)
  const [models, setModels] = useState<{
    readonly projectId: string
    readonly bySubagent: ReadonlyMap<string, string>
  } | null>(null)
  const [modelError, setModelError] = useState<{ readonly projectId: string; readonly message: string } | null>(null)

  useEffect(() => {
    const projectId = thread?.projectId ?? null
    if (projectId === null) return
    let cancelled = false
    void Promise.all([listSubagents(), listSubagents(true)]).then(
      ([live, archived]) => {
        if (cancelled) return
        setModels({
          projectId,
          bySubagent: new Map([...archived, ...live].map((subagent) => [subagent.id, subagent.modelId])),
        })
        setModelError(null)
      },
      (failure: unknown) => {
        if (!cancelled) {
          setModelError({
            projectId,
            message: failure instanceof Error ? failure.message : 'the sub agent models failed to load',
          })
        }
      },
    )

    return () => {
      cancelled = true
    }
  }, [thread?.projectId])

  const toggle = (id: string): void => {
    setExpanded((current) => {
      const next = new Set(current)
      if (!next.delete(id)) next.add(id)

      return next
    })
  }

  const projectId = thread?.projectId ?? null
  const modelMap = models !== null && models.projectId === projectId ? models.bySubagent : EMPTY_MODELS
  const visibleModelError = modelError !== null && modelError.projectId === projectId ? modelError.message : null
  const newestFirst = [...state.delegations].reverse()
  const working = newestFirst.filter((delegation) => !delegationIsFinished(delegation))
  const finished = newestFirst.filter((delegation) => delegationIsFinished(delegation))

  const rows = (threadId: string, delegations: readonly ChatDelegation[]) =>
    delegations.map((delegation) => (
      <DelegationRow
        key={delegation.id}
        delegation={delegation}
        defaultModel={modelMap.get(delegation.subagentId)}
        expanded={expanded.has(delegation.id)}
        onToggle={() => toggle(delegation.id)}
        threadId={threadId}
        onWatchRun={onWatchRun}
      />
    ))

  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="flex min-w-0 flex-col gap-2 p-3">
        <div className="min-w-0">
          <h2 className="text-sm font-medium">Sub agents</h2>
          <p className="text-xs text-muted-foreground">
            Newest delegation first. Each child runs once and is not continued.
          </p>
        </div>
        {visibleModelError === null ? null : (
          <p role="alert" className="min-w-0 break-words text-xs text-destructive">{visibleModelError}</p>
        )}
        {thread === null ? (
          <p className="text-xs text-muted-foreground">Open a conversation to see its delegations.</p>
        ) : working.length === 0 && finished.length === 0 ? (
          <p className="text-xs text-muted-foreground">No sub agents have been called in this conversation.</p>
        ) : (
          <>
            {working.length === 0 ? (
              <p className="text-xs text-muted-foreground">Nothing is running right now.</p>
            ) : (
              <div className="flex min-w-0 flex-col gap-2">{rows(thread.id, working)}</div>
            )}
            {finished.length === 0 ? null : (
              <section aria-label="Finished sub agents" className="flex min-w-0 flex-col gap-2">
                <button
                  type="button"
                  aria-expanded={finishedOpen}
                  className={
                    'flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs ' +
                    'font-medium text-muted-foreground hover:bg-accent/40'
                  }
                  onClick={() => setFinishedOpen((open) => !open)}
                >
                  <ChevronRightIcon
                    className={cn('size-3 shrink-0 transition-transform', finishedOpen && 'rotate-90')}
                    aria-hidden
                  />
                  Finished ({finished.length})
                </button>
                {finishedOpen ? (
                  <div className="flex min-w-0 flex-col gap-2">{rows(thread.id, finished)}</div>
                ) : null}
              </section>
            )}
          </>
        )}
      </div>
    </ScrollArea>
  )
}
