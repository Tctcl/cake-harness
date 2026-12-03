import { Scrollback } from '../scrollback.js'

/**
 * The agent's shell runs, in this process and nowhere else. A run is what the agent terminal tab watches: one command
 * the model asked for, its bytes as they arrive, and the exit code once they stop. It is deliberately not a durable
 * record — the transcript already keeps the bounded output, and a run that outlived its process would be a second
 * history that could disagree with it.
 *
 * Every run is keyed by its conversation, because that is what the tab is opened for: a conversation's own runs and its
 * sub agents' runs (each in a child conversation) are the ones it shows.
 */

export type ShellRunKind = 'foreground' | 'background'
export type ShellRunStatus = 'running' | 'done' | 'failed'

/** A run's terminal is one fixed size: the agent never resizes it, and a viewer scales or scrolls instead. */
export const SHELL_RUN_COLS = 120
export const SHELL_RUN_ROWS = 32

/** Bytes replayed to a client that attaches late. One command's tail, not a shell's history, so well under a terminal's. */
const RING_BYTES = 256 * 1024

/** Finished runs kept per conversation, and how long one is kept after it stopped. */
const KEEP_PER_CONVERSATION = 20
const RETENTION_MS = 30 * 60 * 1000

const LABEL_LIMIT = 120

export interface ShellRunStart {
  readonly id: string
  readonly conversationId: number
  readonly kind: ShellRunKind
  readonly command: string
  /** The size of the pty the command runs in; recorded so the tab can draw a footer that matches the stream. */
  readonly cols: number
  readonly rows: number
}

export interface ShellRunView {
  readonly id: string
  readonly conversationId: number
  readonly kind: ShellRunKind
  readonly label: string
  readonly command: string
  readonly status: ShellRunStatus
  readonly startedAt: string
  readonly endedAt: string | null
  readonly exitCode: number | null
  /** Why the run failed to start or was stopped, when it was not the program's own exit code. */
  readonly error: string | null
  readonly durationMs: number | null
  readonly cols: number
  readonly rows: number
  /** Bytes the command wrote, which is how a viewer says how much it missed. */
  readonly bytes: number
}

/** What a run tells an attached viewer. One sink per socket; the run fans out to as many as are attached. */
export interface ShellRunSink {
  emit(chunk: Buffer): void
  ended(view: ShellRunView): void
}

export interface ShellRunAttachment {
  readonly run: ShellRunView
  /** Output produced before the attach, oldest first, so a late viewer is not a blank screen. */
  readonly replay: Buffer
  /** True when the run already finished: there will be no further output and no `ended`. */
  readonly done: boolean
  detach(): void
}

export type ShellRunOutcome = { readonly exitCode: number } | { readonly error: string }

/** The producer's end of a started run: the bytes the command writes, and the one call that ends it. */
export interface ShellRunHandle {
  readonly id: string
  output(chunk: Uint8Array): void
  finish(outcome: ShellRunOutcome): void
}

export interface ShellRunsOptions {
  readonly now?: (() => number) | undefined
  readonly ringBytes?: number | undefined
  readonly keepPerConversation?: number | undefined
  readonly retentionMs?: number | undefined
}

interface RunRecord {
  readonly id: string
  readonly conversationId: number
  readonly kind: ShellRunKind
  readonly label: string
  readonly command: string
  readonly cols: number
  readonly rows: number
  readonly startedAt: number
  readonly scrollback: Scrollback
  readonly sinks: Set<ShellRunSink>
  bytes: number
  status: ShellRunStatus
  endedAt: number | null
  exitCode: number | null
  error: string | null
}

/** The label the tab and the run picker show: the command, one line, clipped like a job's. */
export const runLabel = (command: string): string => {
  const text = `bash: ${command.replaceAll(/\s+/g, ' ').trim()}`

  return text.length <= LABEL_LIMIT ? text : `${text.slice(0, LABEL_LIMIT - 1)}…`
}

/**
 * The runs of every conversation in the process, with the retention that keeps an idle backend from collecting them.
 *
 * No timer arms here: the sweep runs when a run starts and when the list is read, which is exactly when a stale record
 * would be visible, and a process with no shell activity costs nothing to keep.
 */
export class ShellRuns {
  readonly #runs = new Map<string, RunRecord>()
  readonly #now: () => number
  readonly #ringBytes: number
  readonly #keep: number
  readonly #retentionMs: number

  constructor(options: ShellRunsOptions = {}) {
    this.#now = options.now ?? Date.now
    this.#ringBytes = options.ringBytes ?? RING_BYTES
    this.#keep = options.keepPerConversation ?? KEEP_PER_CONVERSATION
    this.#retentionMs = options.retentionMs ?? RETENTION_MS
  }

  start(input: ShellRunStart): ShellRunHandle {
    this.#sweep()

    // A run id is the call or the job it belongs to, so a rerun of the same call replaces what it did before rather than
    // leaving a second record with the same name in the picker.
    this.#runs.delete(input.id)

    const record: RunRecord = {
      id: input.id,
      conversationId: input.conversationId,
      kind: input.kind,
      label: runLabel(input.command),
      command: input.command,
      cols: input.cols,
      rows: input.rows,
      startedAt: this.#now(),
      scrollback: new Scrollback(this.#ringBytes),
      sinks: new Set(),
      bytes: 0,
      status: 'running',
      endedAt: null,
      exitCode: null,
      error: null,
    }
    this.#runs.set(record.id, record)

    return {
      id: record.id,
      output: (chunk) => {
        this.#output(record, chunk)
      },
      finish: (outcome) => {
        this.#finish(record, outcome)
      },
    }
  }

  /** One run, or `undefined` when this process never saw it: a restarted backend has no memory of an older one. */
  view(id: string): ShellRunView | undefined {
    const record = this.#runs.get(id)

    return record === undefined ? undefined : this.#view(record)
  }

  /** The runs of these conversations, newest first. */
  list(conversationIds: readonly number[]): ShellRunView[] {
    this.#sweep()
    const wanted = new Set(conversationIds)

    return [...this.#runs.values()]
      .filter((record) => wanted.has(record.conversationId))
      .sort((left, right) => right.startedAt - left.startedAt)
      .map((record) => this.#view(record))
  }

  /**
   * Show one run to one viewer. A finished run stays attachable so the tab can open its last screen after the fact; a
   * running one adds the sink before anything else can end it, because nothing here awaits.
   */
  attach(id: string, sink: ShellRunSink): ShellRunAttachment | undefined {
    const record = this.#runs.get(id)
    if (record === undefined) return undefined

    const replay = record.scrollback.read()
    if (record.status === 'running') record.sinks.add(sink)

    return {
      run: this.#view(record),
      replay,
      done: record.status !== 'running',
      detach: () => {
        record.sinks.delete(sink)
      },
    }
  }

  #output(record: RunRecord, chunk: Uint8Array): void {
    if (record.status !== 'running' || chunk.length === 0) return

    const bytes = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    record.scrollback.write(bytes)
    record.bytes += bytes.length
    for (const sink of record.sinks) {
      try {
        sink.emit(bytes)
      } catch {
        // A viewer that cannot take a chunk loses it rather than stopping the command that produced it.
        record.sinks.delete(sink)
      }
    }
  }

  #finish(record: RunRecord, outcome: ShellRunOutcome): void {
    if (record.status !== 'running') return

    record.endedAt = this.#now()
    if ('error' in outcome) {
      record.status = 'failed'
      record.error = outcome.error
    } else {
      record.exitCode = outcome.exitCode
      record.status = outcome.exitCode === 0 ? 'done' : 'failed'
    }

    const view = this.#view(record)
    const sinks = [...record.sinks]
    record.sinks.clear()
    for (const sink of sinks) {
      try {
        sink.ended(view)
      } catch {
        // The same: one viewer's failure is not the run's.
      }
    }
  }

  /** Keep the newest finished runs of a conversation and forget the rest; a running one is never swept away. */
  #sweep(): void {
    const now = this.#now()
    const byConversation = new Map<number, RunRecord[]>()

    for (const record of this.#runs.values()) {
      if (record.status !== 'running' && now - (record.endedAt ?? record.startedAt) >= this.#retentionMs) {
        this.#runs.delete(record.id)
        continue
      }
      const group = byConversation.get(record.conversationId)
      if (group === undefined) byConversation.set(record.conversationId, [record])
      else group.push(record)
    }

    for (const group of byConversation.values()) {
      const finished = group
        .filter((record) => record.status !== 'running')
        .sort((left, right) => right.startedAt - left.startedAt)
      for (const stale of finished.slice(this.#keep)) this.#runs.delete(stale.id)
    }
  }

  #view(record: RunRecord): ShellRunView {
    return {
      id: record.id,
      conversationId: record.conversationId,
      kind: record.kind,
      label: record.label,
      command: record.command,
      status: record.status,
      startedAt: new Date(record.startedAt).toISOString(),
      endedAt: record.endedAt === null ? null : new Date(record.endedAt).toISOString(),
      exitCode: record.exitCode,
      error: record.error,
      durationMs: record.endedAt === null ? null : record.endedAt - record.startedAt,
      cols: record.cols,
      rows: record.rows,
      bytes: record.bytes,
    }
  }
}

/** One run as a conversation shows it, with the sub agent it belongs to when it came from a delegation's child. */
export interface AgentRunView extends ShellRunView {
  readonly scope: 'main' | 'subagent'
  readonly subagentName: string | null
  readonly delegationId: string | null
}

export const agentRunViewOf = (
  run: ShellRunView,
  delegation: { readonly id: string; readonly subagentName: string } | undefined,
): AgentRunView => ({
  ...run,
  scope: delegation === undefined ? 'main' : 'subagent',
  subagentName: delegation?.subagentName ?? null,
  delegationId: delegation?.id ?? null,
})
