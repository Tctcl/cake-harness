import type { Context } from '@earendil-works/chord/context'
import type { ToolExecutionApi, ToolExecutionResult } from '@earendil-works/pi-durable'

import { BackgroundJob } from './job-task.js'
import type { JobSpec } from './job-work.js'

/** What a tool needs from its execution api to hand its work to the background. */
type JobStarter = Pick<ToolExecutionApi, 'callId' | 'createTask' | 'env' | 'getTask' | 'taskId'>

/** The tools whose work needs the conversation's environment, and so cannot start without a container. */
const NEEDS_ENVIRONMENT: ReadonlySet<JobSpec['tool']> = new Set(['bash', 'grep', 'find', 'ls', 'git'])

/**
 * Whether the caller is another tool rather than the model — a code mode script, say. A program reads this call's result
 * and goes on, so it needs the answer itself, not a job id; those calls run inline.
 *
 * The call's own task records what it is: `kind: "model"` for a call read from the transcript, `kind: "nested"` for one a
 * running tool made through `executeTool()`.
 */
export const calledByTool = async (api: JobStarter, context: Context): Promise<boolean> => {
  const task = await api.getTask(api.taskId, context)
  const input = task?.input
  if (typeof input !== 'object' || input === null || Array.isArray(input) || !('kind' in input)) return false

  return input['kind'] === 'nested'
}

const failedJobStart = (tool: JobSpec['tool'], message: string): ToolExecutionResult => ({
  output: [{ type: 'text', text: `${tool} did not start: ${message}` }],
  isError: true,
})

/**
 * Start `spec` as a durable background job and answer the model at once. The key is the tool call's own id, so a rerun
 * of this call after a crash finds the job it already started instead of starting a second one.
 */
export const startJob = async (
  api: JobStarter,
  context: Context,
  spec: JobSpec,
): Promise<ToolExecutionResult> => {
  if (NEEDS_ENVIRONMENT.has(spec.tool) && api.env === undefined) {
    return failedJobStart(spec.tool, 'this conversation has no workspace environment')
  }

  const id = await api.createTask(
    BackgroundJob,
    spec,
    { ownership: { kind: 'conversation' }, background: true, abandonOnRestart: true, key: api.callId },
    context,
  )

  return {
    output: [{
      type: 'text',
      text: `Started background job ${String(Number(id))}: ${spec.label}\n`
        + 'It runs while you keep working; its output arrives as a message when it finishes.',
    }],
  }
}
