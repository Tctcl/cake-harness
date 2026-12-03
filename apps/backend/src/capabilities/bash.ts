import { defineTool } from '@earendil-works/pi-durable'

import { calledByTool, startJob } from '../jobs/start-job.js'
import { jobLabel } from '../jobs/job-work.js'
import type { BashJobInput } from '../jobs/job-work.js'
import { runShell } from '../shells/run-shell.js'
import type { ShellRuns } from '../shells/runs.js'

/** What the tool accepts: the shell command a job would run, plus whether to hand it to one. */
interface BashInput extends BashJobInput {
  readonly background?: boolean | undefined
}

const bashParameters = {
  type: 'object',
  properties: {
    command: { type: 'string', description: 'Bash command to execute' },
    timeout: { type: 'number', description: 'Timeout in seconds (optional, no default timeout)' },
    background: {
      type: 'boolean',
      default: false,
      description: 'Answer with a job id at once and read the output later, instead of waiting (default false)',
    },
  },
  required: ['command'],
  additionalProperties: false,
} as const

const failed = (message: string) => ({
  output: [{ type: 'text' as const, text: `bash failed: ${message}` }],
  isError: true,
})

export interface BashToolOptions {
  /** Where a run is published for the agent terminal tab. Absent in a registry built without one, such as a test's. */
  readonly runs?: ShellRuns | undefined
  /**
   * The co-author line a commit this shell makes carries, read once per call so an admin's edit applies to the next
   * command rather than to the next container. `undefined` leaves the image's hook inert, which is what a person's own
   * terminal has too.
   */
  readonly coAuthor: () => Promise<string | undefined>
}

/**
 * The shell, in two modes. By default it waits for the command and its output is the call's result, exactly as the coding
 * tools' own `bash` behaves. With `background: true` the work becomes a durable job and the call answers with its id: the
 * command keeps running while the model does something else, and its output arrives as a message.
 *
 * A program calling this tool (a code mode script) always waits: it reads this result and goes on, so it cannot do
 * anything with a job id. It is already the thing the model is waiting on.
 */
export const createBashTool = (options: BashToolOptions) =>
  defineTool({
    name: 'bash',
    description: 'Execute a bash command in the workspace container. Returns combined stdout and stderr, and a nonzero'
      + ' exit is an error result. By default it waits for the command to finish. stdin is at EOF: nothing you run can'
      + ' read input or answer a prompt, so pass flags that make a program non-interactive. Set background to true for'
      + ' work that takes a while — a build, a test suite, a dev server, anything over about 30 seconds: the call then'
      + ' returns a job id at once, the command keeps running while you do something else, and its output arrives as a'
      + ' message when it finishes. Optionally give a timeout in seconds.',
    parameters: bashParameters,
    // Not 'safe': an interrupted command may have had side effects (a push, a delete), so recovery must not rerun it.
    replay: 'unsafe',
    async execute(args, api, context) {
      // The harness validates this plain JSON schema before execute; its static type cannot infer schema properties.
      const input = args as BashInput
      const coAuthor = await options.coAuthor()
      if (input.background === true && !(await calledByTool(api, context))) {
        return await startJob(api, context, {
          tool: 'bash',
          label: jobLabel('bash', input.command),
          args: { command: input.command, timeout: input.timeout },
          ...(coAuthor === undefined ? {} : { coAuthor }),
        })
      }

      if (api.env === undefined) return failed('this conversation has no workspace environment')

      try {
        const shell = await runShell(input, api.env, context, {
          coAuthor,
          channel: options.runs === undefined
            ? undefined
            : {
              runs: options.runs,
              // The call's own id, prefixed: the tab opens this run from the tool row that produced it.
              runId: `call-${api.callId}`,
              conversationId: Number(api.conversationId),
              kind: 'foreground',
            },
        })

        return {
          output: [{ type: 'text' as const, text: shell.output }],
          ...(shell.exitCode === 0 ? {} : { isError: true }),
        }
      } catch (error) {
        return failed(error instanceof Error ? error.message : String(error))
      }
    },
  })
