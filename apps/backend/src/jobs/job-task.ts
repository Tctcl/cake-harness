import { defineExtension, defineTask } from '@earendil-works/pi-durable'

import { submitNotice } from '../agents/steering.js'
import { JobEntry, jobEntryData, jobMessage } from './job-entry.js'
import { runJob } from './job-work.js'
import type { JobSpec } from './job-work.js'
import type { ShellRuns } from '../shells/runs.js'

/** What the transcript and the log call the job's task. */
export const BACKGROUND_JOB_TASK = 'cake.background-job'

/**
 * One tool call, run off the run's critical path: the tool answered with a job id, this runs the work in the environment,
 * and then places the result in the conversation as a message the run reads at its next boundary.
 *
 * A job does not survive the backend it started on (`abandonOnRestart`): re-running a shell command after a crash could
 * repeat its side effects, and that is the guarantee durable's own `bash` gives. The phase is a single step, so a job
 * either places its result and ends, or is abandoned.
 */
export interface JobExtensionOptions {
  /** The runs the terminal tab watches; absent in a registry built without one, such as a test's. */
  readonly runs?: ShellRuns | undefined
}

export const createBackgroundJob = (options: JobExtensionOptions = {}) =>
  defineTask<JobSpec, { phase: 'work' }, null>({
  name: BACKGROUND_JOB_TASK,
  version: 1,
  initial: () => ({ phase: 'work' }),
  phases: {
    work: async (task, runtime, context) => {
      const outcome = await runJob(task.input, runtime, context, options.runs)
      const jobId = Number(runtime.taskId)

      try {
        const conversation = await runtime.conversation(runtime.conversationId, context)
        if (conversation !== undefined) {
          await submitNotice(
            conversation,
            jobMessage(jobId, task.input, outcome),
            { kind: JobEntry.kind, data: jobEntryData(jobId, task.input, outcome) },
            context,
          )
        }
      } catch (error) {
        // The work is done either way: reporting the failed notification leaves the job terminal instead of rerunning a
        // command whose side effects already happened.
        runtime.report(error)
      }

      await runtime.commit(
        () => ({ status: 'terminal', outcome: { status: 'completed', result: null } }),
        context,
      )
    },
  },
  abort: (_task, runtime, context) =>
    runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), context),
})

/**
 * The tasks the registry needs so a tool can start a job; installing this once per process is enough.
 *
 * The runs registry is threaded through rather than imported so a background job's output reaches the same agent
 * terminal tab its foreground sibling's does: one registry per process, owned where the process is built.
 */
export const createJobExtension = (options: JobExtensionOptions = {}) =>
  defineExtension({ name: 'background-jobs', tasks: [createBackgroundJob(options)] })

/**
 * The task on its own, for a caller that only needs to start one: durable resolves the handlers of a started task from
 * the registry by name, so this instance and the registry's are the same task.
 */
export const BackgroundJob = createBackgroundJob()
