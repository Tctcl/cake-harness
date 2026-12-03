import type { Context } from '@earendil-works/chord/context'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'

import { fetchWeb } from '../capabilities/web-fetch.js'
import type { WebFetchInput } from '../capabilities/web-fetch.js'
import { runShell } from '../shells/run-shell.js'
import type { ShellInput } from '../shells/run-shell.js'
import type { ShellRuns } from '../shells/runs.js'

/** The command a `bash` job runs, as the tool accepts it: the environment's shell and an optional timeout in seconds. */
export type BashJobInput = ShellInput

/**
 * One unit of work a tool hands to the background. The tool's schema validated the arguments before the task was created,
 * so the job trusts them, exactly as a tool trusts its own `execute()` arguments.
 *
 * Only the tools whose work can outlast a call are here: `bash` for a build or a test suite, and `web_fetch` for a slow
 * page. The quick workspace tools answer inline, where a job would only add a round trip.
 */
export type JobSpec =
  | {
      readonly tool: 'bash'
      readonly label: string
      readonly args: BashJobInput
      /** The commit trailer this run's shell carries; absent when the install adds no co-author. */
      readonly coAuthor?: string | undefined
    }
  | { readonly tool: 'web_fetch'; readonly label: string; readonly args: WebFetchInput }

/** What a job produced: the text the model will read, and whether the work failed. */
export interface JobOutcome {
  readonly output: string
  readonly failed: boolean
}

/** The part of a durable task a job needs: the environment and the identity of the conversation it runs for. */
export interface JobRuntime {
  readonly conversationId: number
  readonly taskId: number
  env(context: Context): Promise<ExecutionEnv | undefined>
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
 * The work behind a job, with `bash`'s exit code turned into a failure. It runs inside the durable task, so it is off the
 * run's critical path: the model answered the tool call long before this finishes.
 */
export const runJob = async (
  spec: JobSpec,
  runtime: JobRuntime,
  context: Context,
  runs?: ShellRuns,
): Promise<JobOutcome> => {
  try {
    switch (spec.tool) {
      case 'bash': {
        const shell = await runShell(
          spec.args,
          await environment(runtime, context, spec.tool),
          context,
          {
            coAuthor: spec.coAuthor,
            channel: runs === undefined
              ? undefined
              : {
                runs,
                // The job id, prefixed so a background run is never mistaken for a tool call with the same number.
                runId: `job-${String(runtime.taskId)}`,
                conversationId: runtime.conversationId,
                kind: 'background',
              },
          },
        )

        return { output: shell.output, failed: shell.exitCode !== 0 }
      }
      case 'web_fetch':
        return { output: await fetchWeb(spec.args), failed: false }
    }
  } catch (error) {
    return { output: error instanceof Error ? error.message : String(error), failed: true }
  }
}
