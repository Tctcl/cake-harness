import { Terminal } from '@xterm/xterm'
import { LoaderCircleIcon, LockIcon } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import '@xterm/xterm/css/xterm.css'

import type { AgentRun, AgentRunExit } from '../../lib/agent-runs-api.ts'
import { CLOSE_UNKNOWN_RUN, attachAgentRun, listAgentRuns } from '../../lib/agent-runs-api.ts'
import type { ChatThread } from '../../lib/chat-api.ts'
import { Badge } from '../ui/badge.tsx'

/**
 * The agent's own terminal: what its bash calls printed, while they print it.
 *
 * It is a viewer, not a shell. The program runs in a pty the backend opened for the call, and the tab cannot type into
 * it, resize it or answer it — the agent's stdin is at EOF, and a keystroke from here would race whatever the agent is
 * doing. The terminal is fixed at the pty's 120×32 and the panel scrolls instead of asking for a narrower one, because
 * a resize would reach the program and change the output the model already read.
 */

/** The pty's fixed size (`apps/backend/src/shells/runs.ts`): the tab draws it and cannot ask for another. */
const RUN_COLS = 120
const RUN_ROWS = 32

/** How often the run list is re-read while the tab is open: the registry is in memory, so this is cheap. */
const REFRESH_MS = 4000

const message = (failure: unknown) => (failure instanceof Error ? failure.message : String(failure))

/** The palette the emulator paints with: xterm draws on a canvas, so the CSS variables are read once at mount. */
function palette() {
  const styles = getComputedStyle(document.documentElement)

  return {
    background: styles.getPropertyValue('--background').trim() || '#191919',
    foreground: styles.getPropertyValue('--foreground').trim() || '#efefef',
  }
}

const elapsed = (durationMs: number | null): string =>
  durationMs === null ? '' : durationMs < 1000 ? `${String(Math.round(durationMs))} ms` : `${(durationMs / 1000).toFixed(1)} s`

/** Bytes, at the scale a command's output reaches: `812 B`, `45 kB`, `1.2 MB`. */
const size = (bytes: number): string =>
  bytes < 1024 ? `${String(bytes)} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(0)} kB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`

/** The one line under the terminal: how the run ended, or that it has not. */
function RunFooter({ run, exit }: { readonly run: AgentRun; readonly exit: AgentRunExit | null }) {
  if (run.status === 'running' && exit === null) {
    return (
      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <LoaderCircleIcon className="size-3 animate-spin" aria-hidden />
        running · {size(run.bytes)}
      </p>
    )
  }

  const code = exit?.code ?? run.exitCode
  const durationMs = exit?.durationMs ?? run.durationMs
  const bytes = exit?.bytes ?? run.bytes
  const error = exit?.error ?? run.error

  return (
    <output className="block text-xs text-muted-foreground">
      {error === null ? `exit ${code ?? '—'}` : `failed: ${error}`} · {elapsed(durationMs)} · {size(bytes)}
    </output>
  )
}

/**
 * One run's emulator and its socket, remounted when the selected run changes. The emulator is created at the pty's own
 * size: a replay is a screen's worth of cursor-addressed output, and starting at another width would break its lines.
 */
function RunTerminal({ threadId, runId, onExit }: { readonly threadId: string; readonly runId: string; readonly onExit: (exit: AgentRunExit) => void }) {
  const host = useRef<HTMLDivElement>(null)
  const latest = useRef(onExit)

  useEffect(() => {
    latest.current = onExit
  }, [onExit])

  useEffect(() => {
    const element = host.current
    if (element === null) return

    const terminal = new Terminal({
      fontFamily: "'JetBrains Mono Variable', ui-monospace, monospace",
      fontSize: 12,
      // The one setting that makes this a viewer: no key ever reaches the socket, and the socket takes none.
      disableStdin: true,
      // The pty's own size, from the first frame onwards: a replay is a screen's worth of cursor-addressed output, and
      // starting at another width would wrap the lines the command already laid out.
      cols: RUN_COLS,
      rows: RUN_ROWS,
      cursorBlink: false,
      scrollback: 5000,
      theme: palette(),
    })
    terminal.open(element)

    let attached: { close: () => void } | undefined
    let reattaching = false
    let disposed = false

    const connect = (): void => {
      attached?.close()
      attached = attachAgentRun(threadId, runId, {
        onReady: (run) => {
          terminal.resize(run.cols, run.rows)
        },
        onOutput: (bytes) => {
          terminal.write(bytes)
        },
        onExit: (exit) => {
          latest.current(exit)
        },
        // The backend dropped output this client was too slow to take: reattaching replays the ring, which is the
        // screen as it stands, rather than a queue that would only grow behind the program.
        onLagged: () => {
          if (disposed) return
          reattaching = true
          terminal.reset()
          connect()
        },
        onError: (failure) => {
          terminal.writeln(`\r\n\x1b[2m[${failure.code}] ${failure.message}\x1b[0m`)
        },
        onClosed: (event) => {
          if (reattaching) {
            reattaching = false

            return
          }
          // A run that ended, or one this backend no longer has, is already said in the footer.
          if (event.code === CLOSE_UNKNOWN_RUN || disposed) return
        },
      })
    }

    connect()

    return () => {
      disposed = true
      attached?.close()
      terminal.dispose()
    }
  }, [threadId, runId])

  return <div ref={host} className="min-h-0 flex-1 overflow-auto px-2 py-1" />
}

/** One entry of the run picker: what ran, and whether it is over. */
function RunChoice({ run, selected, onSelect }: { readonly run: AgentRun; readonly selected: boolean; readonly onSelect: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      title={run.command}
      className={`flex w-full min-w-0 items-center gap-1.5 rounded-sm px-1.5 py-1 text-left text-xs ${
        selected ? 'bg-secondary text-secondary-foreground' : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground'
      }`}
      onClick={onSelect}
    >
      {run.status === 'running' ? <LoaderCircleIcon className="size-3 shrink-0 animate-spin" aria-hidden /> : null}
      <span className="min-w-0 flex-1 truncate">{run.label}</span>
      <span className="shrink-0 tabular-nums">{run.status === 'running' ? 'running' : elapsed(run.durationMs)}</span>
    </button>
  )
}

/**
 * The picker's list: the conversation's own runs first, then one block per sub agent, because a delegation's child
 * conversation has no thread of its own and its runs are only reachable through the parent.
 */
function RunPicker({ runs, runId, onSelect }: { readonly runs: readonly AgentRun[]; readonly runId: string | null; readonly onSelect: (runId: string) => void }) {
  const groups = new Map<string, AgentRun[]>()
  for (const run of runs) {
    const key = run.subagentName ?? ''
    const group = groups.get(key)
    if (group === undefined) groups.set(key, [run])
    else group.push(run)
  }

  return (
    <div className="flex max-h-40 shrink-0 flex-col gap-1 overflow-y-auto border-b px-1.5 py-1">
      {[...groups.entries()].map(([subagentName, group]) => (
        <div key={subagentName === '' ? 'main' : subagentName} className="flex flex-col gap-0.5">
          <span className="px-1.5 text-[10px] uppercase tracking-wide text-muted-foreground">
            {subagentName === '' ? 'This conversation' : subagentName}
          </span>
          {group.map((run) => (
            <RunChoice key={run.id} run={run} selected={run.id === runId} onSelect={() => onSelect(run.id)} />
          ))}
        </div>
      ))}
    </div>
  )
}

export function AgentShellPanel({
  thread,
  runId,
  onSelectRun,
}: {
  readonly thread: ChatThread | null
  readonly runId: string | null
  readonly onSelectRun: (runId: string) => void
}) {
  const threadId = thread?.id ?? null
  // The list belongs to the conversation it was read for: switching conversations drops it rather than showing a
  // stranger's runs until the next frame arrives.
  const [listed, setListed] = useState<{ readonly threadId: string | null; readonly runs: AgentRun[]; readonly error: string | null }>({
    threadId: null,
    runs: [],
    error: null,
  })
  // The exit frame, tied to the run that sent it, so switching runs cannot show the wrong footer.
  const [exitFrame, setExit] = useState<{ readonly runId: string; readonly exit: AgentRunExit } | null>(null)
  const runs = listed.threadId === threadId ? listed.runs : []
  const error = listed.threadId === threadId ? listed.error : null

  // A run that ends asks for one more read; the interval covers the rest, which is how a new command appears at all.
  const [reloads, setReloads] = useState(0)

  useEffect(() => {
    if (threadId === null) return
    let cancelled = false
    const load = (): void => {
      void listAgentRuns(threadId).then(
        (loaded) => {
          if (!cancelled) setListed({ threadId, runs: loaded, error: null })
        },
        (failure: unknown) => {
          if (!cancelled) setListed({ threadId, runs: [], error: message(failure) })
        },
      )
    }

    load()
    const timer = setInterval(load, REFRESH_MS)

    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [threadId, reloads])

  // The run to show: the one asked for, else the one still going, else the newest. A picker choice outlives its run.
  const selected =
    runs.find((run) => run.id === runId) ??
    runs.find((run) => run.status === 'running') ??
    runs[0] ??
    null

  const onExit = useCallback((frame: AgentRunExit) => {
    if (selected === null) return
    setExit({ runId: selected.id, exit: frame })
    // The list is one frame behind a run that just ended; reading it now is what turns the picker's dot off.
    setReloads((current) => current + 1)
  }, [selected])

  if (threadId === null) {
    return <p className="px-3 py-2 text-xs text-muted-foreground">Open a conversation to watch its agent’s shell.</p>
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 flex-col gap-1 border-b px-2 py-1.5">
        <div className="flex min-w-0 items-center gap-1.5 text-xs">
          <span className="font-medium">Agent shell</span>
          <Badge variant="secondary" className="h-4 gap-1 px-1.5 text-[10px]">
            <LockIcon aria-hidden className="size-2.5" />
            read-only
          </Badge>
          <span className="ml-auto shrink-0 text-[10px] tabular-nums text-muted-foreground">
            {selected === null ? '' : `${String(selected.cols)}×${String(selected.rows)}`}
          </span>
        </div>
        {selected === null ? null : (
          <p className="min-w-0 truncate font-mono text-[11px] text-muted-foreground" title={selected.command}>
            {selected.subagentName === null ? '' : `${selected.subagentName} · `}
            {selected.command}
          </p>
        )}
      </header>

      {error === null ? null : (
        <p role="alert" className="shrink-0 px-2 py-1 text-xs text-destructive">
          {error}
        </p>
      )}

      {runs.length > 1 ? <RunPicker runs={runs} runId={selected?.id ?? null} onSelect={onSelectRun} /> : null}

      {selected === null ? (
        <p className="px-3 py-2 text-xs text-muted-foreground">
          Nothing has run yet. The agent’s shell appears here when it runs a command.
        </p>
      ) : (
        <>
          <RunTerminal threadId={threadId} runId={selected.id} onExit={onExit} />
          <footer className="shrink-0 border-t px-2 py-1">
            <RunFooter run={selected} exit={exitFrame?.runId === selected.id ? exitFrame.exit : null} />
          </footer>
        </>
      )}
    </div>
  )
}
