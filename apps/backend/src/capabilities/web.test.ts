import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { JsonValue } from '@earendil-works/chord/json'
import type { TaskId, ToolExecutionApi, ToolExecutionResult } from '@earendil-works/pi-durable'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { fetchWeb } from './web-fetch.js'
import { webFetchTool } from './web.js'

const CONTEXT = BACKGROUND_CONTEXT

// The page is not what this file tests: the tool's two modes are, so the read itself is stubbed.
vi.mock('./web-fetch.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./web-fetch.js')>()

  return { ...actual, fetchWeb: vi.fn(async () => 'the page text') }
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
