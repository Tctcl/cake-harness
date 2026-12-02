import { defineExtension, defineTool } from '@earendil-works/pi-durable'

import { calledByTool, startJob } from '../jobs/start-job.js'
import { jobLabel } from '../jobs/job-work.js'
import { fetchWeb, HARD_MAX_BYTES } from './web-fetch.js'
import type { WebFetchInput } from './web-fetch.js'

/** What the tool accepts: the page to read, and whether to wait for it. */
interface WebFetchToolInput extends WebFetchInput {
  readonly background?: boolean | undefined
}

const webFetchParameters = {
  type: 'object',
  properties: {
    url: { type: 'string', description: 'Public http:// or https:// URL to read' },
    maxBytes: { type: 'number', minimum: 1, maximum: HARD_MAX_BYTES },
    background: {
      type: 'boolean',
      default: false,
      description: 'Answer with a job id at once and read the page later, instead of waiting (default false)',
    },
  },
  required: ['url'],
  additionalProperties: false,
} as const

/**
 * Reads one public resource, in two modes. By default the call waits and the page's text is its result. With
 * `background: true` a slow page does not hold the run: the work becomes a job and its text arrives as a message.
 *
 * A program calling the tool always waits for the answer itself, because a job id is no use to it.
 */
export const webFetchTool = defineTool({
  name: 'web_fetch',
  description: 'Fetch a public web page or text resource and return its text. By default it waits for the page. Set'
    + ' background to true to keep working while a slow page loads: the call then returns a job id at once and the text'
    + ' arrives as a message when the page has been read. HTML is reduced to readable text; redirects and private'
    + ' addresses are refused.',
  parameters: webFetchParameters,
  replay: 'safe',
  outputLimits: { maxBytes: HARD_MAX_BYTES, retain: 'head' },
  async execute(args, api, context) {
    // The harness validates this plain JSON schema before execute; its static type cannot infer schema properties.
    const input = args as WebFetchToolInput
    if (input.background === true && !(await calledByTool(api, context))) {
      return await startJob(api, context, {
        tool: 'web_fetch',
        label: jobLabel('web_fetch', input.url),
        args: { url: input.url, maxBytes: input.maxBytes },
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
