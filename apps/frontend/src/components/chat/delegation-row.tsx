import { ChevronRightIcon, GitBranchIcon, LoaderCircleIcon, WrenchIcon } from 'lucide-react'
import type { ReactNode } from 'react'

import type { ChatDelegation, ChatMessage } from '../../lib/chat-api.ts'
import { delegationElapsedOf } from '../../lib/delegation-time.ts'
import { delegationPhaseOf } from '../../lib/delegation-phase.ts'
import type { DelegationPhase } from '../../lib/delegation-phase.ts'
import { elapsedLabel } from '../../lib/elapsed.ts'
import { useNow } from '../../lib/use-now.ts'
import { cn } from '../../lib/utils.ts'
import { Badge } from '../ui/badge.tsx'
import { LiveRun } from './live-run.tsx'
import { Markdown } from './markdown.tsx'

const oneLine = (value: string): string => value.replaceAll(/\s+/g, ' ').trim()

const BADGE_VARIANT: Readonly<Record<DelegationPhase, 'default' | 'secondary' | 'destructive' | 'outline'>> = {
  running: 'default',
  waiting: 'outline',
  done: 'secondary',
  failed: 'destructive',
}

/**
 * The clock a running child's row shows. It owns the timer, so the second that moves the label re-renders this span and
 * nothing else: the transcript above it stays exactly as the last frame left it.
 */
function ElapsedClock({ delegation, className }: { readonly delegation: ChatDelegation; readonly className?: string }) {
  const running = delegation.finishedAt === null
  const now = useNow(running)

  return (
    <span className={cn('shrink-0 tabular-nums', className)} title={running ? 'Working for' : 'Took'}>
      {elapsedLabel(delegationElapsedOf(delegation, now))}
    </span>
  )
}

/**
 * One sub agent as one row: the name, its model, how long it has been working and where it got to, always visible; its
 * chat only once it is opened. Everything inside the row is bounded by the row, so a child that prints a long line wraps
 * or scrolls in its own block instead of widening the sidebar.
 */
export function DelegationRow({
  delegation,
  defaultModel,
  expanded,
  onToggle,
  threadId,
  onWatchRun,
}: {
  readonly delegation: ChatDelegation
  readonly defaultModel: string | undefined
  readonly expanded: boolean
  readonly onToggle: () => void
  readonly threadId: string
  readonly onWatchRun: ((runId: string) => void) | undefined
}) {
  const phase = delegationPhaseOf(delegation)

  return (
    <section
      aria-label={`Delegation to ${delegation.subagentName}`}
      className="min-w-0 overflow-hidden rounded-md border bg-muted/20"
    >
      <button
        type="button"
        aria-expanded={expanded}
        className="flex w-full min-w-0 items-center gap-2 p-2.5 text-left hover:bg-accent/40"
        onClick={onToggle}
      >
        <ChevronRightIcon
          className={cn('size-3 shrink-0 text-muted-foreground transition-transform', expanded && 'rotate-90')}
          aria-hidden
        />
        <span className="min-w-0 flex-1 truncate text-xs font-medium">{delegation.subagentName}</span>
        {defaultModel === undefined ? null : (
          <span className="hidden min-w-0 max-w-24 truncate font-mono text-[10px] text-muted-foreground sm:block">
            {defaultModel}
          </span>
        )}
        <ElapsedClock delegation={delegation} className="font-mono text-[10px] text-muted-foreground" />
        <Badge variant={BADGE_VARIANT[phase]} className="h-4 px-1.5 text-[10px]">
          {phase === 'running' ? <LoaderCircleIcon className="animate-spin" aria-hidden /> : null}
          {phase}
        </Badge>
      </button>
      {expanded ? (
        <div className="flex min-w-0 flex-col gap-2 border-t border-border/60 p-2.5">
          <DelegationMeta delegation={delegation} defaultModel={defaultModel} />
          <DelegationTranscript delegation={delegation} threadId={threadId} onWatchRun={onWatchRun} />
        </div>
      ) : null}
    </section>
  )
}

/** What the row cannot fit: the whole model name, and the worktree a child was given. */
function DelegationMeta({
  delegation,
  defaultModel,
}: {
  readonly delegation: ChatDelegation
  readonly defaultModel: string | undefined
}) {
  return (
    <div className="flex min-w-0 flex-wrap gap-x-3 gap-y-1 font-mono text-[10px] text-muted-foreground">
      <span className="min-w-0 [overflow-wrap:anywhere]" title={defaultModel}>
        Default model: {defaultModel ?? 'loading…'}
      </span>
      {delegation.finishedAt === null ? null : (
        <span className="min-w-0">
          Started {new Date(delegation.startedAt).toLocaleTimeString()} · took{' '}
          {elapsedLabel(delegationElapsedOf(delegation, delegation.finishedAt))}
        </span>
      )}
      {delegation.worktreeBranch === null ? null : (
        <span className="flex min-w-0 items-center gap-1" title={delegation.worktreePath ?? undefined}>
          <GitBranchIcon className="size-3 shrink-0" aria-hidden />
          <span className="truncate">{delegation.worktreeBranch}</span>
        </span>
      )}
    </div>
  )
}

/** The child's own chat, exactly as the panel showed it before there was a row to open. */
function DelegationTranscript({
  delegation,
  threadId,
  onWatchRun,
}: {
  readonly delegation: ChatDelegation
  readonly threadId: string
  readonly onWatchRun: ((runId: string) => void) | undefined
}) {
  return (
    <>
      {delegation.messages.length === 0 ? null : (
        <div className="flex min-w-0 flex-col gap-2">
          {delegation.messages.map((message) => <CompactMessage key={message.id} message={message} />)}
        </div>
      )}
      {delegation.status === 'running' ? (
        <div className="min-w-0 border-t border-border/60 pt-2 text-xs [&_pre]:text-[10px] [&_pre]:overflow-x-auto">
          <LiveRun live={delegation.live} streaming threadId={threadId} compact onWatchRun={onWatchRun} />
        </div>
      ) : null}
      {delegation.messages.length === 0 && delegation.status !== 'running' ? (
        <p className="text-xs text-muted-foreground">This child left no transcript lines behind.</p>
      ) : null}
    </>
  )
}

/** A block whose own content can be wider than the panel: it scrolls inside itself, never across the row. */
function ScrollBlock({ children, className }: { readonly children: ReactNode; readonly className?: string }) {
  return (
    <pre
      data-slot="delegation-pre"
      className={cn(
        'mt-1 max-h-32 min-w-0 overflow-x-auto overflow-y-auto rounded-sm bg-muted/40 p-1.5 font-mono',
        'whitespace-pre-wrap [overflow-wrap:anywhere]',
        className,
      )}
    >
      {children}
    </pre>
  )
}

/** A committed child line: small Markdown, closed reasoning, and one compact row per tool call. */
function CompactMessage({ message }: { readonly message: ChatMessage }) {
  if (message.role === 'user') {
    return (
      <div className="min-w-0">
        <p className="min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-xs text-muted-foreground">
          <span className="mr-1 font-medium text-foreground">User:</span>{message.text}
        </p>
        {/* The child's reminder is one more thing the model read, so the compact view shows it too. */}
        {message.reminder === undefined ? null : (
          <details className="min-w-0 text-[11px] text-muted-foreground">
            <summary className="cursor-pointer">Reminder</summary>
            <ScrollBlock>{message.reminder}</ScrollBlock>
          </details>
        )}
      </div>
    )
  }

  if (message.role === 'switch') {
    return (
      <p className="min-w-0 break-words text-[11px] text-muted-foreground">
        <span className="mr-1 font-medium text-foreground">Switched to</span>{message.text}
      </p>
    )
  }

  if (message.role !== 'assistant') {
    return (
      <details className="min-w-0 text-[11px] text-muted-foreground">
        <summary className="cursor-pointer">{message.role === 'compaction' ? 'Context compacted' : message.role}</summary>
        <ScrollBlock>{message.text}</ScrollBlock>
      </details>
    )
  }

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {message.errorMessage === null ? null : (
        <p role="alert" className="min-w-0 break-words text-xs text-destructive">{message.errorMessage}</p>
      )}
      {message.blocks.map((block, index) => {
        if (block.type === 'text') {
          return (
            <div
              key={`text-${String(index)}`}
              data-slot="delegation-text"
              className={
                'min-w-0 break-words [overflow-wrap:anywhere] text-xs leading-5 ' +
                '[&_p]:my-1 [&_pre]:my-1 [&_pre]:text-[10px] [&_pre]:overflow-x-auto'
              }
            >
              <Markdown text={block.text} />
            </div>
          )
        }
        if (block.type === 'thinking') {
          return (
            <details key={`thinking-${String(index)}`} className="min-w-0 text-[11px] text-muted-foreground">
              <summary className="cursor-pointer">Thinking</summary>
              <ScrollBlock>
                {block.redacted ? 'The provider did not release this reasoning.' : block.text}
              </ScrollBlock>
            </details>
          )
        }

        return (
          <div
            key={block.callId}
            className="flex min-w-0 items-start gap-1.5 font-mono text-[10px] text-muted-foreground"
          >
            <WrenchIcon className="mt-0.5 size-3 shrink-0" aria-hidden />
            <span className="shrink-0 text-foreground">{block.name}</span>
            {/* Wrapped rather than truncated: an argument is often the only place the child's intent is visible. */}
            <span data-slot="delegation-argument" className="min-w-0 flex-1 break-all" title={block.arguments}>
              {oneLine(block.arguments)}
            </span>
          </div>
        )
      })}
    </div>
  )
}
