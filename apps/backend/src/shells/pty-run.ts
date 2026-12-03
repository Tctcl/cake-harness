import type { Context } from '@earendil-works/chord/context'
import { openTerminal } from '@earendil-works/pi-env'
import type { RemoteExecutionEnv } from '@earendil-works/pi-env'

import { coAuthorEnv } from '../auth/co-author.js'
import { SHELL_RUN_COLS, SHELL_RUN_ROWS } from './runs.js'

/**
 * A command in a pty of the conversation's own pi-env daemon.
 *
 * The daemon is already open and holds the container connection the tools work through, so a pty costs one request on
 * that connection — no second exec, no second wire protocol, and the same environment the `exec` path would have used.
 * A pty is what makes the output watchable: a pipe buffers a progress bar into one lump, and a terminal redraws it.
 *
 * What comes back is not framed: stdout and stderr are merged, which is what a tty is and what the tool already
 * promised. The exit code stays the command's own, so the tool's success is decided exactly as before.
 */

/** What the program's data channel is handed, in order, before it stops. */
export type PtyShellOutcome =
  | { readonly type: 'exited'; readonly exitCode: number }
  /** The timer closed the terminal, so the command did not finish on its own. */
  | { readonly type: 'timeout' }
  /** The run was cancelled, so the command is gone and its output means nothing more. */
  | { readonly type: 'aborted' }

/** The terminal never started: an old daemon without the `pty` op, or a pty limit of the host. */
export class PtyStartError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PtyStartError'
  }
}

export interface PtyShellRequest {
  readonly env: RemoteExecutionEnv
  readonly command: string
  readonly timeout: number | undefined
  readonly context: Context
  /** The commit trailer the command's environment carries; absent when the install adds no co-author. */
  readonly coAuthor?: string | undefined
  readonly onData: (chunk: Uint8Array) => void
}

/**
 * The pair the user terminal sets, so a program decides colour and `isatty` the same way in both places, plus the
 * co-author variables when the install adds one. `openTerminal` adds this to the daemon's own environment rather than
 * replacing it, so PATH and the rest of the container's stay as they are.
 */
const terminalEnv = (coAuthor: string | undefined): Record<string, string> => {
  const terminal = { TERM: 'xterm-256color', COLORTERM: 'truecolor' }

  return { ...terminal, ...coAuthorEnv(coAuthor, terminal).env }
}

/**
 * Runs to completion, or until the timeout or the context's cancellation closes it. Rejects with a `PtyStartError`
 * when the terminal never started, which is the caller's cue to fall back to `exec`; anything else it throws happened
 * after the command ran, and falling back would run it twice.
 */
export const runInPty = async (request: PtyShellRequest): Promise<PtyShellOutcome> => {
  const { env, context } = request
  const terminal = await openTerminal(env.connection, {
    cwd: env.cwd,
    // `/bin/sh -c` rather than the environment's own shell: the daemon's login shell is not this command's parent.
    argv: ['/bin/sh', '-c', request.command],
    env: terminalEnv(request.coAuthor),
    cols: SHELL_RUN_COLS,
    rows: SHELL_RUN_ROWS,
    onData: request.onData,
  }).catch((error: unknown) => {
    throw new PtyStartError(error instanceof Error ? error.message : String(error))
  })

  // A pipe hands a command its stdin already at EOF; a pty would instead wait for input until the timeout. One EOT in
  // canonical mode is that EOF, and a program that reads raw bytes sees the same byte a terminal sends.
  terminal.write('\x04')

  let timedOut = false
  const timer = request.timeout === undefined
    ? undefined
    : setTimeout(() => {
      timedOut = true
      terminal.close()
    }, request.timeout * 1000)
  const onAbort = (): void => {
    terminal.close()
  }
  context.abortSignal?.addEventListener('abort', onAbort, { once: true })
  // A context cancelled before the pty existed still has to stop the program it just started.
  if (context.abortSignal?.aborted === true) terminal.close()

  try {
    return await settled(terminal.exited, context, () => timedOut)
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    context.abortSignal?.removeEventListener('abort', onAbort)
  }
}

/**
 * The exit code, or why there is none. `close()` aborts the daemon request, so an aborted or timed-out run rejects
 * rather than answering a code the program never chose.
 */
const settled = async (
  exited: Promise<number>,
  context: Context,
  timedOut: () => boolean,
): Promise<PtyShellOutcome> => {
  try {
    return { type: 'exited', exitCode: await exited }
  } catch (error) {
    if (context.abortSignal?.aborted === true) return { type: 'aborted' }
    if (timedOut()) return { type: 'timeout' }

    throw error instanceof Error ? error : new Error(String(error))
  }
}
