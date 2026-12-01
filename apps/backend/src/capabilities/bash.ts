import { defineTool } from '@earendil-works/pi-durable'

import { calledByTool, startJob } from '../jobs/start-job.js'
import { jobLabel, runShell } from '../jobs/job-work.js'
import type { BashJobInput } from '../jobs/job-work.js'

const bashParameters = {
  type: 'object',
  properties: {
    command: { type: 'string', description: 'Bash command to execute' },
    timeout: { type: 'number', description: 'Timeout in seconds (optional, no default timeout)' },
  },
  required: ['command'],
  additionalProperties: false,
} as const

const failed = (message: string) => ({
  output: [{ type: 'text' as const, text: `bash failed: ${message}` }],
  isError: true,
})

/**
 * The shell, handed to a background job: the model is told a job started and reads the output later, as a message. It
 * replaces the coding tools' own `bash`, which waits for the command — that wait is what a job exists to remove.
 *
 * A program calling this tool (a code mode script) gets the command's output instead, because it cannot do anything with
 * a job id: it is already the thing the model is waiting on.
 */
export const bashTool = defineTool({
  name: 'bash',
  description: 'Start a bash command in the workspace container. It runs in the background: this returns at once and the'
    + " command's output (stdout and stderr together) arrives as a message when it finishes, so keep working meanwhile."
    + ' Optionally give a timeout in seconds.',
  parameters: bashParameters,
  replay: 'safe',
  async execute(args, api, context) {
    // The harness validates this plain JSON schema before execute; its static type cannot infer schema properties.
    const input = args as BashJobInput
    if (!(await calledByTool(api, context))) {
      return await startJob(api, context, { tool: 'bash', label: jobLabel('bash', input.command), args: input })
    }

    if (api.env === undefined) return failed('this conversation has no workspace environment')

    try {
      const shell = await runShell(input, api.env, context)

      return {
        output: [{ type: 'text' as const, text: shell.output }],
        ...(shell.exitCode === 0 ? {} : { isError: true }),
      }
    } catch (error) {
      return failed(error instanceof Error ? error.message : String(error))
    }
  },
})
