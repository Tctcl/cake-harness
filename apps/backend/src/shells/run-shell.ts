import { randomUUID } from 'node:crypto'

import type { Context } from '@earendil-works/chord/context'
import { RemoteExecutionEnv } from '@earendil-works/pi-env'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'

import { coAuthorEnv } from '../auth/co-author.js'
import { Scrollback } from '../scrollback.js'
import { PtyStartError, runInPty } from './pty-run.js'
import { SHELL_RUN_COLS, SHELL_RUN_ROWS } from './runs.js'
import type { ShellRunHandle, ShellRunKind, ShellRuns } from './runs.js'
import { StreamText } from './stream-text.js'

/** What a shell command accepts: the command itself and an optional timeout in seconds. */
export interface ShellInput {
  readonly command: string
  readonly timeout?: number | undefined
}

/** Where a run is published, when a conversation has an agent terminal tab that may watch it. */
export interface ShellRunChannel {
  readonly runs: ShellRuns
  readonly conversationId: number
  /** The tool call or the background job the run belongs to, stable across a retry of the same call. */
  readonly runId: string
  readonly kind: ShellRunKind
}

export interface ShellResult {
  readonly output: string
  readonly exitCode: number
}

/** What a run carries besides its command: the settings that reach its environment, and where it is published. */
export interface ShellRunOptions {
  /**
   * The commit trailer this run's shell carries, absent when the install adds no co-author. Both paths add it to the
   * command's environment, because the workspace image's git hook reads it there and nowhere else.
   */
  readonly coAuthor?: string | undefined
  /** Where the run is published for the agent terminal tab, when this conversation has one watching. */
  readonly channel?: ShellRunChannel | undefined
}

/**
 * How much shell output the model keeps: below the note that names the spilled file, so the note survives the clip the
 * message applies afterwards. It keeps the tail, because the reason a command failed is at its end.
 */
const SHELL_LIMIT_BYTES = 14 * 1024
const SHELL_LIMIT_LINES = 400

/**
 * What a run spills when it writes more than the model keeps. `exec` asks the daemon to spill; a pty has no such
 * option, so the run keeps the start and the end itself — the head is what a command announced, the tail is how it
 * ended — and writes them out once, at exit.
 */
const SPILL_HEAD_BYTES = 1024 * 1024
const SPILL_TAIL_BYTES = 7 * 1024 * 1024

/** The end of the output within the limits, and whether anything before it was dropped. */
const tailOf = (text: string): { readonly text: string; readonly dropped: boolean } => {
  const lines = text.split('\n')
  const lastLines = lines.length > SHELL_LIMIT_LINES ? lines.slice(lines.length - SHELL_LIMIT_LINES) : lines
  let kept = lastLines.join('\n')
  if (Buffer.byteLength(kept) > SHELL_LIMIT_BYTES) {
    kept = kept.slice(kept.length - SHELL_LIMIT_BYTES)
    // A cut can land inside a surrogate pair, which would leave half a character at the front.
    if (/^[\uDC00-\uDFFF]/.test(kept)) kept = kept.slice(1)
  }

  return { text: kept, dropped: kept.length !== text.length }
}

const truncatedNote = (): string =>
  `[output truncated: showing the last ${String(SHELL_LIMIT_LINES)} lines or ${String(SHELL_LIMIT_BYTES / 1024)}KB]`

const timeoutNote = (timeout: number | undefined): string =>
  `the command timed out${timeout === undefined ? '' : ` after ${String(timeout)}s`}`

/** A run's spill file, named after the run so two parallel commands cannot overwrite each other's. */
export const spillPathOf = (runId: string): string => `/tmp/cake-shell-${runId.replaceAll(/[^\w.-]/g, '-')}.log`

/** The first megabyte and the last few of a run, with the gap between them counted. */
export class Spill {
  #head = Buffer.alloc(0)
  readonly #tail = new Scrollback(SPILL_TAIL_BYTES)
  #total = 0

  write(chunk: Buffer): void {
    this.#total += chunk.length
    const room = SPILL_HEAD_BYTES - this.#head.length
    if (room > 0) {
      this.#head = Buffer.concat([this.#head, chunk.subarray(0, room)])
      chunk = chunk.subarray(room)
    }
    if (chunk.length > 0) this.#tail.write(chunk)
  }

  /** Nothing was dropped, so a file would only repeat what the result already carries. */
  get sparse(): boolean {
    return this.#total > this.#head.length + this.#tail.read().length
  }

  contents(): string {
    const tail = this.#tail.read()
    const dropped = this.#total - this.#head.length - tail.length

    return [
      this.#head.toString('utf8'),
      `[... ${String(dropped)} bytes of output dropped ...]`,
      tail.toString('utf8'),
    ].join('\n')
  }
}

/** What the tool answers with once the command is over. */
const resultOf = (text: string, exitCode: number, notes: readonly string[]): ShellResult => {
  const kept = tailOf(text)

  return {
    output: [
      kept.text.replace(/\n+$/, ''),
      ...(kept.dropped ? [truncatedNote()] : []),
      ...notes,
    ].filter((part) => part !== '').join('\n'),
    exitCode,
  }
}

/**
 * Run a shell command to completion, keeping the end of its output for the model and streaming every byte of it to the
 * agent terminal tab when one is watching.
 *
 * Two paths, one contract. In a workspace container the command runs in a pty of the daemon, so its output can be
 * watched as it happens and a progress bar costs one line instead of a thousand frames; anywhere else — a local
 * environment, or a daemon too old to open a pty — it runs through `exec`, and the same reducer turns its text into
 * the same shape of answer. Throws when the command could not be started, timed out or was aborted.
 */
export const runShell = async (
  input: ShellInput,
  env: ExecutionEnv,
  context: Context,
  options: ShellRunOptions = {},
): Promise<ShellResult> => {
  const { coAuthor, channel } = options
  const handle = channel?.runs.start({
    id: channel.runId,
    conversationId: channel.conversationId,
    kind: channel.kind,
    command: input.command,
    cols: SHELL_RUN_COLS,
    rows: SHELL_RUN_ROWS,
  })
  const spillId = channel?.runId ?? randomUUID()

  let failure: string | undefined
  let exitCode: number | undefined

  try {
    const result = env instanceof RemoteExecutionEnv
      ? await throughPty(input, env, context, coAuthor, handle, spillId).catch(async (error: unknown) => {
        // The command never started, so the pipe is a retry of nothing rather than a second run of it.
        if (!(error instanceof PtyStartError)) throw error

        return await throughPipe(input, env, context, coAuthor, handle)
      })
      : await throughPipe(input, env, context, coAuthor, handle)

    exitCode = result.exitCode

    return result
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error)
    throw error
  } finally {
    if (failure !== undefined) handle?.finish({ error: failure })
    else if (exitCode !== undefined) handle?.finish({ exitCode })
  }
}

/** The container path: one pty per call, the command's own exit code, and a spill file the run writes itself. */
const throughPty = async (
  input: ShellInput,
  env: RemoteExecutionEnv,
  context: Context,
  coAuthor: string | undefined,
  handle: ShellRunHandle | undefined,
  spillId: string,
): Promise<ShellResult> => {
  const text = new StreamText()
  const spill = new Spill()
  const outcome = await runInPty({
    env,
    context,
    coAuthor,
    timeout: input.timeout,
    command: input.command,
    onData: (chunk) => {
      text.push(chunk)
      spill.write(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength))
      handle?.output(chunk)
    },
  })

  if (outcome.type === 'timeout') throw new Error(timeoutNote(input.timeout))
  if (outcome.type === 'aborted') throw new Error('the command was aborted')

  return resultOf(text.read(), outcome.exitCode, await spillNotes(spill, env, context, spillId))
}

/** A run that wrote more than the model keeps leaves a file with its start and its end, and the result names it. */
export const spillNotes = async (
  spill: Spill,
  env: Pick<ExecutionEnv, 'writeFile'>,
  context: Context,
  spillId: string,
): Promise<string[]> => {
  if (!spill.sparse) return []

  const path = spillPathOf(spillId)
  const written = await env.writeFile(path, spill.contents(), context)

  // A container whose `/tmp` is not writable loses the file, not the command's result.
  return written.ok ? [`[full output: ${path}]`] : []
}

/** The pipe path, which is what every environment that is not a container uses and what a pty falls back to. */
const throughPipe = async (
  input: ShellInput,
  env: ExecutionEnv,
  context: Context,
  coAuthor: string | undefined,
  handle: ShellRunHandle | undefined,
): Promise<ShellResult> => {
  const text = new StreamText()
  const result = await env.exec(input.command, {
    cwd: env.cwd,
    ...(input.timeout === undefined ? {} : { timeout: input.timeout }),
    ...coAuthorEnv(coAuthor),
    // The daemon's own spill, which is where a pipe's dropped output goes.
    spill: { afterBytes: SHELL_LIMIT_BYTES, afterLines: SHELL_LIMIT_LINES },
    onOutput(chunk) {
      text.pushText(chunk)
      handle?.output(new TextEncoder().encode(chunk))
    },
  }, context)

  if (!result.ok) {
    const error = result.error
    if (error.code === 'timeout') throw new Error(timeoutNote(input.timeout))
    if (error.code === 'aborted') throw new Error('the command was aborted')

    throw new Error(error.message)
  }

  const spillPath = result.value.spillPath

  return resultOf(text.read(), result.value.exitCode, spillPath === undefined ? [] : [`[full output: ${spillPath}]`])
}
