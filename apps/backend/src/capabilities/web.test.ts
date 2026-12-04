import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { JsonValue } from '@earendil-works/chord/json'
import type { TaskId, ToolExecutionApi, ToolExecutionResult } from '@earendil-works/pi-durable'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { WebSearchBackend } from './web-search.js'
import { searchWeb } from './web-search.js'
import { fetchWeb } from './web-fetch.js'
import { webFetchTool, webSearchTool } from './web.js'

const CONTEXT = BACKGROUND_CONTEXT

/** What the stubbed search answers: the shape `formatHits` produces, which the tool passes through untouched. */
const { SEARCH_TEXT } = vi.hoisted(() => ({
  SEARCH_TEXT: '1 result for "cake":\n\n1. Cake\n   https://example.com/cake',
}))

// The page and the index are not what this file tests: how the two tools wrap a result is, so both reads are stubbed.
vi.mock('./web-fetch.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./web-fetch.js')>()

  return { ...actual, fetchWeb: vi.fn(async () => 'the page text') }
})

vi.mock('./web-search.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./web-search.js')>()

  return { ...actual, searchWeb: vi.fn(async () => SEARCH_TEXT) }
})

const apiOf = (nested: boolean): { api: ToolExecutionApi; started: JsonValue[] } => {
  const started: JsonValue[] = []
  const api = {
    callId: 'tool:1:abc',
    taskId: 3 as TaskId,
    getTask: async () => ({ input: { kind: nested ? 'nested' : 'model' } }),
    createTask: async (_task: unknown, input: JsonValue) => {
      started.push(input)

      return 9 as TaskId
    },
  } as unknown as ToolExecutionApi

  return { api, started }
}

beforeEach(() => {
  vi.mocked(fetchWeb).mockClear()
  vi.mocked(searchWeb).mockClear()
})

const outputText = (result: { readonly output?: ToolExecutionResult['output'] }): string =>
  (result.output ?? []).flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')

describe('web_fetch without background', () => {
  it('waits for the page and returns its text', async () => {
    const { api, started } = apiOf(false)
    const result = await webFetchTool.execute({ url: 'https://example.com' }, api, CONTEXT)

    expect(outputText(result)).toBe('the page text')
    expect(result.isError).toBeUndefined()
    expect(started).toEqual([])
  })

  it('turns a refused page into an error result', async () => {
    vi.mocked(fetchWeb).mockRejectedValueOnce(new Error('web_fetch refused the non-public address for example.com'))
    const { api } = apiOf(false)
    const result = await webFetchTool.execute({ url: 'https://example.com' }, api, CONTEXT)

    expect(result.isError).toBe(true)
    expect(outputText(result)).toContain('non-public address')
  })
})

describe('web_fetch with background', () => {
  it('starts a job and answers with its id instead of the page', async () => {
    const { api, started } = apiOf(false)
    const result = await webFetchTool.execute(
      { url: 'https://example.com', maxBytes: 2048, background: true },
      api,
      CONTEXT,
    )

    expect(outputText(result)).toContain('Started background job 9: web_fetch: https://example.com')
    expect(result.isError).toBeUndefined()
    expect(started).toEqual([
      { tool: 'web_fetch', label: 'web_fetch: https://example.com', args: { url: 'https://example.com', maxBytes: 2048 } },
    ])
    // Nothing was read yet: the job reads it.
    expect(fetchWeb).not.toHaveBeenCalled()
  })

  it('reads inline when a program asked for it, because a job id is no use to a program', async () => {
    const { api, started } = apiOf(true)
    const result = await webFetchTool.execute({ url: 'https://example.com', background: true }, api, CONTEXT)

    expect(outputText(result)).toBe('the page text')
    expect(started).toEqual([])
  })
})

describe('the web_fetch schema', () => {
  it('defaults background to false', () => {
    expect(webFetchTool.parameters.properties?.['background']).toMatchObject({ type: 'boolean', default: false })
  })
})

describe('web_search', () => {
  const API = apiOf(false).api
  const brave: WebSearchBackend = { kind: 'brave', key: 'brave-key' }

  it('returns what the configured backend found', async () => {
    const tool = webSearchTool(async () => brave)
    const result = await tool.execute({ query: 'cake', count: 3, freshness: 'week' }, API, CONTEXT)

    expect(outputText(result)).toBe(SEARCH_TEXT)
    expect(result.isError).toBeUndefined()
    expect(searchWeb).toHaveBeenCalledWith({ query: 'cake', count: 3, freshness: 'week' }, brave)
  })

  it('offers one to ten results, defaulting to five', () => {
    const properties = webSearchTool(async () => brave).parameters.properties

    expect(properties?.['count']).toMatchObject({ type: 'integer', minimum: 1, maximum: 10, default: 5 })
    expect(properties?.['query']).toBeDefined()
    expect(properties?.['freshness']).toMatchObject({ type: 'string', enum: ['day', 'week', 'month', 'year'] })
  })

  it('fails the call, not the turn, when no backend is configured', async () => {
    vi.mocked(searchWeb).mockClear()
    const tool = webSearchTool(async () => undefined)
    const result = await tool.execute({ query: 'cake' }, API, CONTEXT)

    expect(result.isError).toBe(true)
    expect(outputText(result)).toContain('no web search backend is configured')
    expect(searchWeb).not.toHaveBeenCalled()
  })

  it('turns a refused backend into an error result the model can report', async () => {
    vi.mocked(searchWeb).mockRejectedValueOnce(new Error('Brave Search refused the key (401)'))
    const tool = webSearchTool(async () => brave)
    const result = await tool.execute({ query: 'cake' }, API, CONTEXT)

    expect(result.isError).toBe(true)
    expect(outputText(result)).toBe('web_search failed: Brave Search refused the key (401)')
  })
})
