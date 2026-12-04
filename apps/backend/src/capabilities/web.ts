import { defineExtension, defineTool } from '@earendil-works/pi-durable'

import { calledByTool, startJob } from '../jobs/start-job.js'
import { jobLabel } from '../jobs/job-work.js'
import { fetchWeb, HARD_MAX_BYTES } from './web-fetch.js'
import type { WebFetchInput } from './web-fetch.js'
import { DEFAULT_RESULTS, FRESHNESS_VALUES, MAX_RESULTS, searchWeb } from './web-search.js'
import type { WebSearchBackend, WebSearchInput } from './web-search.js'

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

const webSearchParameters = {
  type: 'object',
  properties: {
    query: { type: 'string', description: 'What to search for, in words rather than a URL' },
    count: {
      type: 'integer',
      minimum: 1,
      maximum: MAX_RESULTS,
      default: DEFAULT_RESULTS,
      description: `How many results to return, 1 to ${String(MAX_RESULTS)} (default ${String(DEFAULT_RESULTS)})`,
    },
    freshness: {
      type: 'string',
      enum: [...FRESHNESS_VALUES],
      description: 'Only results no older than this, when the backend supports it',
    },
  },
  required: ['query'],
  additionalProperties: false,
} as const

/** Where the call searches. Read per call, so a backend switched on in Settings applies to the next search. */
export type WebSearchResolver = () => Promise<WebSearchBackend | undefined>

const NO_BACKEND = 'no web search backend is configured; choose Brave or SearXNG in Settings -> Application settings'

/**
 * Searches the web and answers what it found: a title, a URL and a snippet per result. The tool is only offered when a
 * backend is configured, so the missing-backend answer is what a run sees if the key is deleted mid-turn: an error the
 * model can report, not a failure that ends the turn.
 */
export const webSearchTool = (search: WebSearchResolver) =>
  defineTool({
    name: 'web_search',
    description: 'Search the web and return a title, a URL and a snippet for each result. Use it when you need pages,'
      + ' not when you already know the address: web_fetch reads a URL you have. Results are a starting point; fetch'
      + ' the pages worth reading.',
    parameters: webSearchParameters,
    replay: 'safe',
    outputLimits: { maxBytes: 16 * 1024, retain: 'head' },
    async execute(args) {
      // The harness validates this plain JSON schema before execute; its static type cannot infer schema properties.
      const input = args as WebSearchInput
      try {
        const backend = await search()
        if (backend === undefined) {
          return { output: [{ type: 'text' as const, text: `web_search failed: ${NO_BACKEND}` }], isError: true }
        }

        return { output: [{ type: 'text' as const, text: await searchWeb(input, backend) }] }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)

        return { output: [{ type: 'text' as const, text: `web_search failed: ${message}` }], isError: true }
      }
    },
  })

/** How the two backends are reached. The `web` extension is the only place either tool is defined. */
export interface WebExtensionOptions {
  /** The install's web-search backend, read per call; `undefined` until one is configured. */
  readonly webSearch: WebSearchResolver
}

/** Env-free by construction: this extension never reads ToolExecutionApi.env. */
export const createWebExtension = ({ webSearch }: WebExtensionOptions) =>
  defineExtension({ name: 'web', tools: [webFetchTool, webSearchTool(webSearch)] })
