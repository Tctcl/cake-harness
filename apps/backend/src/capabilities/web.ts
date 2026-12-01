import { defineExtension, defineTool } from '@earendil-works/pi-durable'

import { calledByTool, startJob } from '../jobs/start-job.js'
import { jobLabel } from '../jobs/job-work.js'
import { fetchWeb, HARD_MAX_BYTES } from './web-fetch.js'
import type { WebFetchInput } from './web-fetch.js'

const webFetchParameters = {
  type: 'object',
  properties: {
    url: { type: 'string', description: 'Public http:// or https:// URL to read' },
    maxBytes: { type: 'number', minimum: 1, maximum: HARD_MAX_BYTES },
  },
  required: ['url'],
  additionalProperties: false,
} as const

/**
 * A fetch handed to a background job: a slow page does not hold the run. A program calling the tool waits for the answer
 * itself, because a job id is no use to it.
 */
export const webFetchTool = defineTool({
  name: 'web_fetch',
  description: 'Fetch a public web page or text resource. Runs in the background: the call returns at once and the page'
    + ' arrives as a message when it has been read, so keep working meanwhile. HTML is reduced to readable text; redirects'
    + ' and private addresses are refused.',
  parameters: webFetchParameters,
  replay: 'safe',
  outputLimits: { maxBytes: HARD_MAX_BYTES, retain: 'head' },
  async execute(args, api, context) {
    // The harness validates this plain JSON schema before execute; its static type cannot infer schema properties.
    const input = args as WebFetchInput
    if (!(await calledByTool(api, context))) {
      return await startJob(api, context, {
        tool: 'web_fetch',
        label: jobLabel('web_fetch', input.url),
        args: input,
      })
    }

    try {
      return { output: [{ type: 'text' as const, text: await fetchWeb(input) }] }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)

      return { output: [{ type: 'text' as const, text: `web_fetch failed: ${message}` }], isError: true }
    }
  },
})

/** Env-free by construction: this extension never reads ToolExecutionApi.env. */
export const createWebExtension = () =>
  defineExtension({ name: 'web', tools: [webFetchTool] })
