import { defineEntry } from '@earendil-works/pi-durable'
import type { JsonValue } from '@earendil-works/chord/json'

import type { JobOutcome, JobSpec } from './job-work.js'

/**
 * The line a finished background job leaves in the transcript. Durable delivers every input as a user message, so the
 * kind is what tells the transcript that the person did not write these words: the model reads them as an input, the
 * chat shows them as a job.
 */
export type JobLine = {
  readonly jobId: number
  readonly tool: string
  readonly label: string
  readonly failed: boolean
}

/** What a job line says, and what its entry records. The alias, not an interface: entry data must be structural JSON. */
export const JobEntry = defineEntry<JobLine>('cake.job')

/** The job a `cake.job` entry records, if it carries one. */
export const jobLineOf = (data: JsonValue | undefined): JobLine | undefined => {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return undefined
  const jobId = data['jobId']
  const tool = data['tool']
  const label = data['label']
  const failed = data['failed']
  if (typeof jobId !== 'number' || typeof tool !== 'string' || typeof label !== 'string') return undefined
  if (typeof failed !== 'boolean') return undefined

  return { jobId, tool, label, failed }
}

/** How much of a job's output the message carries: a context is not a log, and a job can print more than it can afford. */
export const JOB_OUTPUT_LIMIT = 16_384

const clippedOutput = (output: string): string =>
  output.length <= JOB_OUTPUT_LIMIT
    ? output
    : `${output.slice(0, JOB_OUTPUT_LIMIT)}\n[output truncated: ${output.length - JOB_OUTPUT_LIMIT} more characters]`

/**
 * The words the model reads when a job settles. It names the job, says what it did, and then carries the output, so a
 * run in flight can act on it without asking what arrived.
 */
export const jobMessage = (jobId: number, spec: JobSpec, outcome: JobOutcome): string => {
  const heading = `Background job ${jobId} ${outcome.failed ? 'failed' : 'finished'}: ${spec.label}`
  const output = clippedOutput(outcome.output)

  return output === '' ? heading : `${heading}\n\n${output}`
}

/** The `data` a job's entry carries, derived from the name it was started under. */
export const jobEntryData = (jobId: number, spec: JobSpec, outcome: JobOutcome): JobLine => ({
  jobId,
  tool: spec.tool,
  label: spec.label,
  failed: outcome.failed,
})
