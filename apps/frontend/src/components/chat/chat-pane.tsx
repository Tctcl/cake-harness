import { ArrowDownIcon } from 'lucide-react'
import { Fragment, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'

import type { ChatAgent, ChatMessage, ChatThread, ChatToolCall } from '../../lib/chat-api.ts'
import { listAgents, readThread } from '../../lib/chat-api.ts'
import { listProviderModels } from '../../lib/provider-api.ts'
import { listSubagents } from '../../lib/subagent-api.ts'
import { useThreadSnapshot } from '../../lib/use-thread-snapshot.ts'
import type { TurnChangeMap } from '../../lib/use-turn-changes.ts'
import { useTurnChanges } from '../../lib/use-turn-changes.ts'
import { TodoProgress } from './todo-progress.tsx'
import { useNow } from '../../lib/use-now.ts'
import { choicesOf } from '../../lib/model-choices.ts'
import type { Choices } from '../../lib/model-choices.ts'
import type { PendingInput, StreamStatus, ThreadSnapshot } from '../../lib/chat-store.ts'
import {
  KEY_PROBLEMS,
  liveIsActive,
  loadOlder,
  openThread,
  retry,
  send,
  stop,
} from '../../lib/chat-store.ts'
import { messageMenu, quoted } from '../../lib/context-menu.ts'
import { Bubble, BubbleContent } from '../ui/bubble.tsx'
import { ContextArea } from '../ui/context-area.tsx'
import { Button } from '../ui/button.tsx'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '../ui/empty.tsx'
import { Message, MessageContent } from '../ui/message.tsx'
import {
  MessageScroller,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
} from '../ui/message-scroller.tsx'
import { Spinner } from '../ui/spinner.tsx'
import { runningBashRuns, useAgentShellAutoOpen } from '../../lib/agent-shell-tabs.ts'
import { ArtifactOrToolCall, ArtifactProvider } from './artifact-context.tsx'
import { Markdown } from './markdown.tsx'
import { BudgetBanner } from './budget-banner.tsx'
import { PromptInput } from './prompt-input.tsx'
import { PendingApprovals } from './pending-approvals.tsx'
import { StopBanner } from './stop-banner.tsx'
import { TurnSpend } from './turn-spend.tsx'
import { LiveRun } from './live-run.tsx'
import { RunControls } from './run-controls.tsx'
import { ThinkingBlock } from './thinking-block.tsx'
import { ToolTrace } from './tool-trace.tsx'
import { TurnChanges } from './turn-changes.tsx'

interface RunControlState {
  readonly thread: ChatThread
  readonly agent: ChatAgent
  /** Every live agent the conversation may use, so the composer can switch between them without another request. */
  readonly agents: readonly ChatAgent[]
  readonly choices: Choices
  readonly subagentNames: ReadonlyMap<string, string>
}

/** How close to the top the viewport has to be before older lines are asked for. */
const LOAD_OLDER_THRESHOLD = 160
const EMPTY_SUBAGENT_NAMES: ReadonlyMap<string, string> = new Map()

/**
 * How long a connected stream may say nothing before the pane says so. The backend pings every 15 s, so this is three
 * missed pings: silence for that long is a real symptom, not an idle conversation.
 */
const SILENT_STREAM_MS = 45_000

/**
 * One conversation. The transcript comes from the thread store rather than from this component, so a run keeps going
 * when another conversation is opened and this pane is rebuilt.
 */

export function ChatPane({
  threadId,
  onSetUpKeys,
  onOpenTodos,
  onWatchRun,
  agentShellOpen = false,
}: {
  threadId: string | null
  /** Where the fix for a missing key or model lives: Settings → Providers. */
  onSetUpKeys?: (() => void) | undefined
  /** Opens (or focuses) the Todos tab without moving the chat. */
  onOpenTodos?: (() => void) | undefined
  /** Opens the agent terminal on one of this conversation's runs, and selects it. */
  onWatchRun?: ((runId: string) => void) | undefined
  /** Whether the agent terminal is already open, which decides whether the pane follows a run or waits first. */
  agentShellOpen?: boolean
}) {
  const state = useThreadSnapshot(threadId)
  // Which turn changed files behind which line, so a turn that did can say so under its own answer.
  const turnChanges = useTurnChanges(threadId)
  const [runControls, setRunControls] = useState<RunControlState | null>(null)
  const [runSettingsFailure, setRunSettingsFailure] = useState<{
    readonly threadId: string
    readonly message: string
  } | null>(null)

  useEffect(() => {
    if (threadId !== null) openThread(threadId)
  }, [threadId])

  // A run that is still going after a few seconds is worth watching, so the tab opens itself the first time in a
  // conversation; afterwards it only follows the agent if it is already open.
  useAgentShellAutoOpen({
    threadId,
    runId: runningBashRuns(state.live.tools)[0] ?? null,
    open: agentShellOpen,
    onOpen: onWatchRun ?? (() => {}),
  })

  useEffect(() => {
    if (threadId === null) return

    let cancelled = false
    const load = async (): Promise<void> => {
      const thread = await readThread(threadId)
      const [agents, models, subagents, archivedSubagents] = await Promise.all([
        listAgents(thread.projectId),
        listProviderModels(),
        listSubagents(),
        listSubagents(true),
      ])
      const agent = agents.find((candidate) => candidate.id === thread.agentId)
      if (agent === undefined) throw new Error('the conversation’s agent could not be loaded')
      if (cancelled) return

      setRunControls({
        thread,
        agent,
        agents,
        choices: choicesOf(models),
        subagentNames: new Map([...subagents, ...archivedSubagents].map((subagent) => [subagent.id, subagent.name])),
      })
    }
    void load().catch((failure: unknown) => {
      if (!cancelled) {
        setRunSettingsFailure({
          threadId,
          message: failure instanceof Error ? failure.message : 'the run settings failed to load',
        })
      }
    })

    return () => {
      cancelled = true
    }
  }, [threadId])

  if (threadId === null) return <NoConversation />

  // A live frame is proof of a run in flight even before its first entry commits, so the view keeps saying so. A stream
  // that is down proves nothing: the frame saying `running` may be minutes old, so the spinner stops while it is stale.
  const streaming = state.status !== 'error' && liveIsActive(state.live)
  const visibleRunControls = runControls?.thread.id === threadId ? runControls : null
  const runSettingsError = runSettingsFailure?.threadId === threadId ? runSettingsFailure.message : null
  const chatError = runSettingsError ?? state.error
  // The line a budget refusal named: retrying it is what the banner's override does, so it must be the same row.
  const refusedBudget = state.errorCode === 'BUDGET_EXCEEDED'
    ? state.pending.filter((item) => item.state === 'failed').at(-1)
    : undefined
  const reportRunSettingsError = (message: string | null): void =>
    setRunSettingsFailure(message === null ? null : { threadId, message })

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 py-4">
      <MessageScrollerProvider>
        <ArtifactProvider threadId={threadId} sentCalls={artifactSends(state)}>
          <MessageScroller>
            {/* Keyed: a new conversation starts at its newest line rather than inheriting where the last one was read. */}
            <Transcript
              key={threadId}
              threadId={threadId}
              state={state}
              streaming={streaming}
              turnChanges={turnChanges}
              subagentNames={visibleRunControls?.subagentNames ?? EMPTY_SUBAGENT_NAMES}
              onWatchRun={onWatchRun}
            />
          </MessageScroller>
        </ArtifactProvider>
      </MessageScrollerProvider>

      {chatError === null ? null : (
        <p role="alert" className="mx-auto w-full max-w-3xl px-4 text-sm text-destructive">
          {chatError}
          {onSetUpKeys !== undefined && state.errorCode !== null && KEY_PROBLEMS.has(state.errorCode) ? (
            <>
              {' '}
              <button type="button" className="font-medium underline" onClick={onSetUpKeys}>
                Set up a key
              </button>
            </>
          ) : null}
        </p>
      )}

      <StreamHealth status={state.status} lastFrameAt={state.lastFrameAt} />

      {state.stop === null ? null : (
        <StopBanner threadId={threadId} stop={state.stop} onOpenCheck={onOpenTodos} />
      )}

      {/* A sub agent's call waiting at its gate is answerable here: its card is in its own transcript too, which is not
          where somebody reading the chat is looking. */}
      <PendingApprovals threadId={threadId} delegations={state.delegations} />

      <TodoProgress threadId={threadId} onOpen={onOpenTodos} />

      <BudgetBanner
        projectId={visibleRunControls?.thread.projectId ?? null}
        running={streaming}
        refused={refusedBudget !== undefined}
        onContinue={refusedBudget === undefined
          ? undefined
          : () => retry(threadId, refusedBudget.localId, { budgetOverride: true })}
      />

      <div className="px-4">
        <PromptInput
          label="Message"
          running={streaming}
          onSend={(text) => send(threadId, text)}
          onStop={() => stop(threadId)}
        >
          {/* The composer keeps its height before the controls load: growing later would shrink the transcript under the
              reader and leave it scrolled off its newest line, which stops it following the conversation. */}
          {visibleRunControls === null ? (
            <div className="h-7 w-full" aria-hidden />
          ) : (
            <RunControls
              key={threadId}
              value={visibleRunControls}
              onError={reportRunSettingsError}
              onChange={(next) =>
                setRunControls((current) =>
                  current?.thread.id === next.thread.id
                    ? { ...current, thread: next.thread, agent: next.agent }
                    : current,
                )
              }
            />
          )}
        </PromptInput>
      </div>
    </div>
  )
}

/**
 * Whether the transcript on screen can be trusted: a dropped stream says so, and a connected one that has gone quiet says
 * how long. Both are quiet lines of their own rather than an error: the run may well be fine.
 */
function StreamHealth({ status, lastFrameAt }: { status: StreamStatus; lastFrameAt: number | null }) {
  const connected = status === 'live'
  const now = useNow(true, 1000)
  const silentMs = lastFrameAt === null ? 0 : now - lastFrameAt

  if (status === 'error') {
    return (
      <output className="mx-auto block w-full max-w-3xl px-4 text-xs text-muted-foreground">
        Reconnecting — the transcript may be out of date
      </output>
    )
  }

  if (!connected || silentMs <= SILENT_STREAM_MS) return null

  return (
    <output className="mx-auto block w-full max-w-3xl px-4 text-xs text-muted-foreground">
      No update for {Math.floor(silentMs / 1000)}s
    </output>
  )
}

/** How close to the bottom the viewport has to be before the newest line counts as in view. */const NEAR_BOTTOM_THRESHOLD = 64

/** How long after a wheel, touch, pointer or key event a scroll still counts as the reader's own. */
const GESTURE_WINDOW_MS = 1000

/**
 * The transcript, and whether it is following the newest line. Following is the default; scrolling up stops it, because a
 * reader who went looking for something older is not asking to be dragged back down. The button is the way back to
 * following: it scrolls to the end, and from there the next line is followed again.
 */
function Transcript({
  threadId,
  state,
  streaming,
  turnChanges,
  subagentNames,
  onWatchRun,
}: {
  threadId: string
  state: ThreadSnapshot
  streaming: boolean
  turnChanges: TurnChangeMap
  subagentNames: ReadonlyMap<string, string>
  onWatchRun: ((runId: string) => void) | undefined
}) {
  const { scrollToEnd } = useMessageScroller()
  const [pinned, setPinned] = useState(true)
  // Anything that makes the transcript taller, so growth is followed without measuring it.
  const size = transcriptSize(state)
  const toolsById = new Map(state.tools.map((call) => [call.id, call]))
  const positionedCallIds = new Set(
    state.messages.flatMap((message) =>
      message.blocks.flatMap((block) => (block.type === 'toolCall' ? [block.callId] : [])),
    ),
  )
  const trailingTools = state.tools.filter((call) => !positionedCallIds.has(call.id))
  const firstContextId = state.messages.find((message) => message.role === 'context')?.id

  // Read by the resize observer, which is attached once and would otherwise see the value of its first render.
  const following = useRef(pinned)
  // When the reader last scrolled on purpose. Only that may stop following: off-screen lines are laid out at an
  // estimated height until they render (`content-visibility`), and the browser's correction afterwards also arrives
  // as a scroll event, which would otherwise read as the reader leaving the newest line.
  const gestureAt = useRef(0)
  const markGesture = (): void => {
    gestureAt.current = Date.now()
  }
  const content = useRef<HTMLDivElement>(null)

  useEffect(() => {
    following.current = pinned
    if (pinned) scrollToEnd({ behavior: 'auto' })
  }, [pinned, size, scrollToEnd])

  // Lines also grow after they arrive (code highlighting, tables, a thinking block opening), which `size` cannot see.
  useEffect(() => {
    const element = content.current
    if (element === null || typeof ResizeObserver !== 'function') return

    const observer = new ResizeObserver(() => {
      if (following.current) scrollToEnd({ behavior: 'auto' })
    })
    observer.observe(element)

    return () => observer.disconnect()
  }, [scrollToEnd])

  return (
    <>
      <MessageScrollerViewport
        preserveScrollOnPrepend
        aria-label="Transcript"
        className="px-4"
        onWheel={markGesture}
        onTouchMove={markGesture}
        onPointerDown={markGesture}
        onKeyDown={markGesture}
        onScroll={(event) => {
          const viewport = event.currentTarget
          const fromBottom = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight
          if (fromBottom < NEAR_BOTTOM_THRESHOLD) setPinned(true)
          else if (Date.now() - gestureAt.current < GESTURE_WINDOW_MS) setPinned(false)
          if (viewport.scrollTop < LOAD_OLDER_THRESHOLD) loadOlder(threadId)
        }}
      >
        <MessageScrollerContent className="mx-auto w-full max-w-3xl pb-2">
          <div ref={content} className="flex flex-col gap-6">
          {/* A pending line sits after the entry that was newest when it was sent, and before every line if there was
              none: a failure belongs where the person typed it, not under whatever arrived since. */}
          {leadingPending(state.pending).map((item) => (
            <PendingLine key={item.localId} item={item} threadId={threadId} />
          ))}

          {inReceivedOrder(state.messages).map((message) => (
            <Fragment key={message.id}>
              <MessageScrollerItem messageId={String(message.id)}>
                <Line
                  message={message}
                  tools={toolsById}
                  streaming={streaming}
                  firstContext={message.id === firstContextId}
                  threadId={threadId}
                  turnChanges={turnChanges}
                  subagentNames={subagentNames}
                />
              </MessageScrollerItem>

              {state.pending
                .filter((item) => item.afterId === message.id)
                .map((item) => (
                  <PendingLine key={item.localId} item={item} threadId={threadId} />
                ))}
            </Fragment>
          ))}

          {/* A line whose anchor is not loaded (a long thread keeps only its newest window) still has to show somewhere. */}
          {unanchoredPending(state).map((item) => (
            <PendingLine key={item.localId} item={item} threadId={threadId} />
          ))}

          {trailingTools.length === 0 ? null : (
            <MessageScrollerItem messageId="tools">
              <ToolTrace
                calls={trailingTools}
                active={streaming}
                threadId={threadId}
                subagentNames={subagentNames}
              />
            </MessageScrollerItem>
          )}

          <MessageScrollerItem messageId="live">
            <LiveRun
              live={state.live}
              streaming={streaming}
              // The same rule as the spinner: a frame from a stream that is down may be minutes old, so the clock it
              // started stops rather than counting up on a run that is probably over.
              startedAt={state.status === 'error' ? null : state.runStartedAt}
              threadId={threadId}
              failureShown={newestLineFailed(state.messages)}
              toolStartedAt={state.toolStartedAt}
              onWatchRun={onWatchRun}
            />
          </MessageScrollerItem>
          </div>
        </MessageScrollerContent>
      </MessageScrollerViewport>

      {pinned ? null : (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="absolute bottom-4 left-1/2 -translate-x-1/2 gap-2"
          onClick={() => {
            scrollToEnd({ behavior: 'smooth' })
            setPinned(true)
          }}
        >
          <ArrowDownIcon className="size-4" aria-hidden />
          Jump to newest
        </Button>
      )}
    </>
  )
}

/** How many calls in this conversation sent an artifact: the number the artifact list is read again for. */
function artifactSends(state: ThreadSnapshot): number {
  return state.tools.filter((call) => call.name === 'artifact_send').length
}

/** Everything that makes the transcript taller, in one comparable value: new lines, and the live turn growing. */function transcriptSize(state: ThreadSnapshot): string {
  const live = state.live.blocks
    .map((block) => (block.type === 'toolCall' ? `t${block.callId}` : `${block.type[0]}${block.text.length}`))
    .join('.')

  return `${state.messages.length}|${state.pending.length}|${state.tools.length}|${state.live.compacting}|${live}`
}

/** The quiet card the context line and a turn's reminder share: a title and small, collapsed detail rows. */
function ContextCard({ title, children }: { title?: string | undefined; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 rounded-sm border border-border/60 px-3 py-2 text-xs">
      {title === undefined ? null : (
        <span className="font-medium text-muted-foreground">{title}</span>
      )}
      {children}
    </div>
  )
}

/** One collapsed row of a context card, opening to the exact text the model read. */
function ContextRow({ summary, text }: { summary: string; text: string }) {
  return (
    <details className="min-w-0">
      <summary className="cursor-pointer text-muted-foreground">{summary}</summary>
      <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-words rounded-sm bg-muted p-2 font-mono">
        {text}
      </pre>
    </details>
  )
}

const copyText = (text: string): void => {
  void navigator.clipboard?.writeText(text).catch(() => {
    // A clipboard the browser refuses shows nothing: the text is still on screen.
  })
}

/** What the two line menus offer: the message as written, or the same text ready to be quoted in a reply. */
const lineMenuOf = (message: ChatMessage) =>
  messageMenu(
    {
      copy: () => {
        copyText(message.text)
      },
      copyQuote: () => {
        copyText(quoted(message.text))
      },
    },
    message,
  )

/** A transcript line: user input, an ordered assistant turn, or a visible context boundary. */
function Line({
  message,
  tools,
  streaming,
  firstContext,
  threadId,
  turnChanges,
  subagentNames,
}: {
  message: ChatMessage
  tools: ReadonlyMap<string, ChatToolCall>
  streaming: boolean
  firstContext: boolean
  threadId: string
  turnChanges: TurnChangeMap
  subagentNames: ReadonlyMap<string, string>
}) {
  if (message.role === 'user') {
    return (
      <ContextArea label="your message" items={lineMenuOf(message)}>
      <Message align="end">
        <MessageContent>
          <Bubble align="end" variant="raised">
            <BubbleContent>{message.text}</BubbleContent>
          </Bubble>
          {/* The reminder is not the person's words: it sits under their line, collapsed, never inside the bubble. */}
          {message.reminder === undefined ? null : (
            <ContextCard>
              <ContextRow summary="Reminder" text={message.reminder} />
            </ContextCard>
          )}
        </MessageContent>
      </Message>
      </ContextArea>
    )
  }

  if (message.role === 'switch') {
    return (
      <div className="flex items-center gap-3 text-xs text-muted-foreground">
        <hr className="flex-1 border-border" />
        <span className="text-center">Switched to {message.text}</span>
        <hr className="flex-1 border-border" />
      </div>
    )
  }

  // A decision at a tool call's gate: a divider, like a switch, because it is neither the person's words nor the
  // model's, and the transcript is where the audit trail is readable.
  if (message.role === 'approval') {
    return (
      <div className="flex items-center gap-3 text-xs text-muted-foreground">
        <hr className="flex-1 border-border" />
        <span className="text-center">{message.text}</span>
        <hr className="flex-1 border-border" />
      </div>
    )
  }

  // A change of the auto-approve setting: a divider, so the transcript says from where calls ran unasked. Amber while it
  // is on, because those calls did not ask.
  if (message.role === 'permission') {
    const on = message.text.startsWith('Auto-approve on')

    return (
      <div className={`flex items-center gap-3 text-xs ${on ? 'text-amber-700 dark:text-amber-300' : 'text-muted-foreground'}`}>
        <hr className={`flex-1 border-border ${on ? 'border-amber-500/40' : ''}`} />
        <span className="text-center">{message.text}</span>
        <hr className={`flex-1 border-border ${on ? 'border-amber-500/40' : ''}`} />
      </div>
    )
  }

  // A job posted its result back into the conversation, so the model read it as an input. It is not the person's words:
  // it shows as a card naming the job, with the output it brought collapsed under it.
  if (message.role === 'job') {
    const job = message.job

    return (
      <ContextCard>
        <ContextRow
          summary={job === undefined
            ? 'Background job'
            : `Background job ${String(job.id)} ${job.failed ? 'failed' : 'finished'} · ${job.label}`}
          text={message.text}
        />
      </ContextCard>
    )
  }

  // A check run posted its result back into the conversation, so the model read it as an input. Like a job line it is
  // not the person's words: it names the item and the checks, with the failing output collapsed under it.
  if (message.role === 'check') {
    const check = message.check
    const failed = check?.checks.filter((candidate) => !candidate.passed) ?? []
    const summary = check === undefined
      ? 'Checks'
      : check.passed
        ? `Checks passed · ${check.title}`
        : `Checks failed · ${check.title} · ${failed
          .map((candidate) => `${candidate.name} (${candidate.exitCode === null ? 'no exit code' : `exit ${String(candidate.exitCode)}`})`)
          .join(', ')}`

    return (
      <ContextCard>
        <ContextRow summary={summary} text={message.text} />
      </ContextCard>
    )
  }

  if (message.role === 'compaction') {
    return (
      <details className="rounded-sm border border-border/60 px-3 py-2 text-sm">
        <summary className="cursor-pointer text-muted-foreground">
          Context compacted{message.reason === null ? '' : ` (${message.reason})`}
        </summary>
        <div className="mt-3">
          <Markdown text={message.text} />
        </div>
      </details>
    )
  }

  if (message.role === 'context') {
    const sections = message.sections ?? []
    const added = message.toolsAdded ?? []
    const removed = message.toolsRemoved ?? []

    return (
      <ContextCard title={firstContext ? 'Context sent' : 'Context updated'}>
        {sections.map(({ key, text }) => (
          <ContextRow
            key={key}
            summary={key === 'cake-system' ? 'System prompt' : key === 'instructions' ? 'Agent instructions' : key}
            text={text ?? 'Removed'}
          />
        ))}
        {added.length > 0 || removed.length > 0 ? (
          <ContextRow
            summary={added.length > 0 ? `Tools offered: ${added.join(', ')}` : `Tools removed: ${removed.join(', ')}`}
            text={[
              ...(added.length > 0 ? [`Added: ${added.join(', ')}`] : []),
              ...(removed.length > 0 ? [`Removed: ${removed.join(', ')}`] : []),
            ].join('\n')}
          />
        ) : null}
      </ContextCard>
    )
  }

  if (message.role === 'reset') {
    if (message.text === '') {
      return (
        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          <hr className="flex-1 border-border" />
          <span>Context reset</span>
          <hr className="flex-1 border-border" />
        </div>
      )
    }

    return (
      <details className="border-y border-border/60 px-3 py-2 text-sm">
        <summary className="cursor-pointer text-muted-foreground">Context reset</summary>
        <div className="mt-3">
          <Markdown text={message.text} />
        </div>
      </details>
    )
  }

  const turn = turnChanges.get(message.id)

  return (
    <ContextArea label="message" items={lineMenuOf(message)}>
    <Message>
      <MessageContent>
        {message.stopReason === 'error' || message.errorMessage !== null ? (
          <div role="alert" className="rounded-sm border border-destructive/40 px-3 py-2 text-sm text-destructive">
            {message.errorMessage ?? 'The assistant response ended with an error.'}
          </div>
        ) : null}

        {message.blocks.map((block, index) => {
          if (block.type === 'text') return <Markdown key={`text-${String(index)}`} text={block.text} />
          if (block.type === 'thinking') {
            return (
              <ThinkingBlock
                key={`thinking-${String(index)}`}
                text={block.text}
                redacted={block.redacted}
              />
            )
          }

          const settled = tools.get(block.callId)
          const call: ChatToolCall =
            settled === undefined
              ? {
                  id: block.callId,
                  entryId: message.id,
                  name: block.name,
                  arguments: block.arguments,
                  status: 'running',
                  result: null,
                  durationMs: null,
                  truncated: false,
                  fullByteLength: 0,
                }
              : { ...settled, arguments: block.arguments }

          return (
            <ArtifactOrToolCall
              key={block.callId}
              call={call}
              active={streaming}
              threadId={threadId}
              subagentNames={subagentNames}
            />
          )
        })}

        {/* The turn's changes sit under its answer, where the person reads what happened, not only what was said. */}
        {turn === undefined ? null : <TurnChanges threadId={threadId} snapshot={turn} />}
        {message.spend === undefined ? null : <TurnSpend spend={message.spend} />}
      </MessageContent>
    </Message>
    </ContextArea>
  )
}

/** Whether the newest line is an answer that ended in an error, which already shows the run's failure on the line. */
function newestLineFailed(messages: readonly ChatMessage[]): boolean {
  const newest = messages.at(-1)

  return newest?.role === 'assistant' && (newest.stopReason === 'error' || newest.errorMessage !== null)
}

/**
 * The transcript in the order the model receives it. Durable writes a request's system entry (the system prompt, the
 * agent's part, the offered tools) in the same commit as the request, so after the person's line that triggered it;
 * the model reads that context first. A context line right after a person's line is shown before it.
 */
function inReceivedOrder(messages: readonly ChatMessage[]): ChatMessage[] {
  const ordered: ChatMessage[] = []
  for (const message of messages) {
    const previous = ordered.at(-1)
    if (message.role === 'context' && previous?.role === 'user') ordered.splice(ordered.length - 1, 0, message)
    else ordered.push(message)
  }

  return ordered
}

/** The optimistic lines sent before anything was stored: they precede every message. */
function leadingPending(pending: readonly PendingInput[]): readonly PendingInput[] {
  return pending.filter((item) => item.afterId === null)
}

/** Optimistic lines anchored to an entry that is not among the loaded messages: they go after everything. */
function unanchoredPending(state: ThreadSnapshot): readonly PendingInput[] {
  const loaded = new Set(state.messages.map((message) => message.id))

  return state.pending.filter((item) => item.afterId !== null && !loaded.has(item.afterId))
}

/** One line still on its way, or one that failed and offers the retry. Retry reuses this row, so it does not move. */
function PendingLine({ threadId, item }: { threadId: string; item: PendingInput }) {
  return (
    <MessageScrollerItem messageId={String(item.localId)}>
      <Message align="end">
        <MessageContent>
          <Bubble align="end" variant="raised">
            <BubbleContent>{item.text}</BubbleContent>
          </Bubble>
          <div className="flex items-center justify-end gap-2 text-xs text-muted-foreground">
            {item.state === 'sending' ? (
              <>
                <Spinner className="size-3" />
                <span>Sending</span>
              </>
            ) : (
              <>
                <span role="alert">Not sent</span>
                <Button variant="ghost" size="sm" onClick={() => retry(threadId, item.localId)}>
                  Retry
                </Button>
              </>
            )}
          </div>
        </MessageContent>
      </Message>
    </MessageScrollerItem>
  )
}

function NoConversation() {
  return (
    <Empty className="h-full">
      <EmptyHeader>
        <EmptyTitle>No conversation open</EmptyTitle>
        <EmptyDescription>
          Open one from the conversation list, or start a new one with the + next to a project. Agents answer through a
          provider account: add one in Settings → Providers if you have not yet.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  )
}
