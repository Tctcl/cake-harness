import type { Context } from '@earendil-works/chord/context'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'

import { fetchWeb } from '../capabilities/web-fetch.js'
import type { WebFetchInput } from '../capabilities/web-fetch.js'
import {
  findInWorkspace,
  gitInWorkspace,
  grepInWorkspace,
  listWorkspaceDirectory,
} from '../capabilities/workspace-work.js'
import type { FindInput, GitInput, GrepInput, LsInput } from '../capabilities/workspace-work.js'

/** The command a `bash` job runs, as the tool accepts it: the environment's shell and an optional timeout in seconds. */
export interface BashJobInput {
  readonly command: string
  readonly timeout?: number | undefined
}

/**
 * One unit of work a tool hands to the background. The tool's schema validated the arguments before the task was created,
 * so the job trusts them, exactly as a tool trusts its own `execute()` arguments.
 */
export type JobSpec =
  | { readonly tool: 'bash'; readonly label: string; readonly args: BashJobInput }
  | { readonly tool: 'grep'; readonly label: string; readonly args: GrepInput }
  | { readonly tool: 'find'; readonly label: string; readonly args: FindInput }
  | { readonly tool: 'ls'; readonly label: string; readonly args: LsInput }
  | { readonly tool: 'git'; readonly label: string; readonly args: GitInput }
  | { readonly tool: 'web_fetch'; readonly label: string; readonly args: WebFetchInput }

/** What a job produced: the text the model will read, and whether the work failed. */
export interface JobOutcome {
  readonly output: string
  readonly failed: boolean
}

/** The part of a durable task a job needs: the environment of the conversation it runs for. */
export interface JobRuntime {
  env(context: Context): Promise<ExecutionEnv | undefined>
}

/**
 * How much shell output a job keeps: below `JOB_OUTPUT_LIMIT`, so the note naming the spilled file survives the clip the
 * message applies afterwards. It keeps the tail, because the reason a command failed is at its end.
 */
const SHELL_LIMIT_BYTES = 14 * 1024
const SHELL_LIMIT_LINES = 400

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

/** A job's label is the line the transcript shows: short enough to read at a glance. */
const LABEL_LIMIT = 120

export const jobLabel = (tool: JobSpec['tool'], detail: string): string => {
  const text = `${tool}: ${detail.replace(/\s+/g, ' ').trim()}`

  return text.length <= LABEL_LIMIT ? text : `${text.slice(0, LABEL_LIMIT - 1)}…`
}

const environment = async (
  runtime: JobRuntime,
  context: Context,
  tool: JobSpec['tool'],
): Promise<ExecutionEnv> => {
  const env = await runtime.env(context)
  // General workspaces have a container but no environment for their tools; a job cannot run without one.
  if (env === undefined) throw new Error(`${tool} needs a workspace container, and this conversation has none`)

  return env
}

/**
 * Run a shell command to completion, keeping the end of its output and spilling the rest to the environment's file, so a
 * long build is still readable in full. Throws when the command could not be started, timed out or was aborted.
 */
export const runShell = async (
  input: BashJobInput,
  env: ExecutionEnv,
  context: Context,
): Promise<{ readonly output: string; readonly exitCode: number }> => {
  let collected = ''

  const result = await env.exec(input.command, {
    cwd: env.cwd,
    ...(input.timeout === undefined ? {} : { timeout: input.timeout }),
    spill: { afterBytes: SHELL_LIMIT_BYTES, afterLines: SHELL_LIMIT_LINES },
    onOutput(text) {
      collected += text
      // Trim once the buffer is well past the limit rather than on every chunk, so a chatty command stays cheap.
      if (collected.length > SHELL_LIMIT_BYTES * 2) collected = tailOf(collected).text
    },
  }, context)

  if (!result.ok) {
    const error = result.error
    if (error.code === 'timeout') {
      throw new Error(`the command timed out${input.timeout === undefined ? '' : ` after ${String(input.timeout)}s`}`)
    }
    if (error.code === 'aborted') throw new Error('the command was aborted')

    throw new Error(error.message)
  }

  const kept = tailOf(collected)
  const spillPath = result.value.spillPath
  const notes = [
    ...(kept.dropped ? [`[output truncated: showing the last ${String(SHELL_LIMIT_LINES)} lines or ${String(SHELL_LIMIT_BYTES / 1024)}KB]`] : []),
    ...(spillPath === undefined ? [] : [`[full output: ${spillPath}]`]),
  ]

  return {
    output: [kept.text.replace(/\n+$/, ''), ...notes].filter((part) => part !== '').join('\n'),
    exitCode: result.value.exitCode,
  }
}

/**
 * The work behind a job, with `bash`'s exit code turned into a failure. It runs inside the durable task, so it is off the
 * run's critical path: the model answered the tool call long before this finishes.
 */
export const runJob = async (
  spec: JobSpec,
  runtime: JobRuntime,
  context: Context,
): Promise<JobOutcome> => {
  try {
    switch (spec.tool) {
      case 'bash': {
        const shell = await runShell(spec.args, await environment(runtime, context, spec.tool), context)

        return { output: shell.output, failed: shell.exitCode !== 0 }
      }
      case 'grep': {
        const env = await environment(runtime, context, spec.tool)

        return { output: await grepInWorkspace(spec.args, env, context), failed: false }
      }
      case 'find': {
        const env = await environment(runtime, context, spec.tool)

        return { output: await findInWorkspace(spec.args, env, context), failed: false }
      }
      case 'ls': {
        const env = await environment(runtime, context, spec.tool)

        return { output: await listWorkspaceDirectory(spec.args, env, context), failed: false }
      }
      case 'git': {
        const env = await environment(runtime, context, spec.tool)

        return { output: await gitInWorkspace(spec.args, env, context), failed: false }
      }
      case 'web_fetch':
        return { output: await fetchWeb(spec.args), failed: false }
    }
  } catch (error) {
    return { output: error instanceof Error ? error.message : String(error), failed: true }
  }
}
