import { describe, expect, it } from 'vitest'

import {
  DEFAULT_RESULTS,
  MAX_RESULTS,
  MAX_SNIPPET_CHARS,
  MAX_TITLE_CHARS,
  MAX_URL_CHARS,
  probeBraveKey,
  resolveWebSearchBackend,
  searchWeb,
  searxngUrlProblem,
} from './web-search.js'
import type { WebSearchDependencies } from './web-search.js'

const BRAVE = { kind: 'brave', key: 'brave-key' } as const
const SEARXNG = { kind: 'searxng', baseUrl: 'https://search.example.com' } as const

/** A backend that answers one body, and records the one request it was asked to make. */
const backend = (body: unknown, status = 200): WebSearchDependencies & { readonly calls: URL[] } => {
  const calls: URL[] = []

  return {
    calls,
    timeoutMs: 1000,
    fetch: async (url) => {
      calls.push(url)

      return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })
    },
  }
}

const braveBody = (results: readonly { title: string; url: string; description: string }[]) => ({
  web: { results },
})

const searxngBody = (results: readonly { title: string; url: string; content: string }[]) => ({ results })

describe('the Brave backend', () => {
  it('sends the query, the count and the key, and formats what came back', async () => {
    const dependencies = backend(braveBody([
      { title: 'Cake', url: 'https://example.com/cake', description: 'A harness.' },
      { title: 'Pi', url: 'https://example.com/pi', description: 'An agent.' },
    ]))

    const text = await searchWeb({ query: 'cake harness' }, BRAVE, dependencies)

    const [requested] = dependencies.calls
    expect(requested?.href.startsWith('https://api.search.brave.com/res/v1/web/search?')).toBe(true)
    expect(requested?.searchParams.get('q')).toBe('cake harness')
    expect(requested?.searchParams.get('count')).toBe(String(DEFAULT_RESULTS))
    expect(requested?.searchParams.get('freshness')).toBeNull()
    expect(text).toBe(
      '2 results for "cake harness":\n\n1. Cake\n   https://example.com/cake\n   A harness.\n\n'
      + '2. Pi\n   https://example.com/pi\n   An agent.',
    )
  })

  it('asks for a bounded count and maps freshness to the two-letter windows Brave uses', async () => {
    const dependencies = backend(braveBody([]))

    await searchWeb({ query: 'rust', count: 99, freshness: 'week' }, BRAVE, dependencies)

    const [requested] = dependencies.calls
    expect(requested?.searchParams.get('count')).toBe(String(MAX_RESULTS))
    expect(requested?.searchParams.get('freshness')).toBe('pw')
  })

  it('says so in words when nothing matched, which is not a failure', async () => {
    const text = await searchWeb({ query: 'no such thing' }, BRAVE, backend(braveBody([])))

    expect(text).toBe('No results for "no such thing".')
  })

  it('drops surplus rows and clips every field a backend can make unbounded', async () => {
    const long = 'x'.repeat(4_000)
    const rows = Array.from({ length: 20 }, (_, index) => ({
      title: `title ${String(index)} ${long}`,
      url: `https://example.com/${String(index)}/${long}`,
      description: long,
    }))

    const text = await searchWeb({ query: 'long', count: 3 }, BRAVE, backend(braveBody(rows)))

    expect(text.startsWith('3 results for "long":')).toBe(true)
    expect(text).toContain('1. title 0')
    // The backend sent twenty rows; three were asked for, so the other seventeen never reach the model.
    expect(text).not.toContain('title 3')
    const lines = text.split('\n')
    // Each line is one field, clipped: a title to 200, a URL to 512 and a snippet to 300 characters.
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(3 + MAX_URL_CHARS)
    expect(lines.filter((line) => line.startsWith('   https://')).every((line) => line.length <= 3 + MAX_URL_CHARS))
      .toBe(true)
    expect(lines.filter((line) => line.startsWith('   ') && !line.startsWith('   https://'))
      .every((line) => line.length <= 3 + MAX_SNIPPET_CHARS)).toBe(true)
    expect(lines.filter((line) => /^\d+\. /.test(line)).every((line) => line.length <= 4 + MAX_TITLE_CHARS))
      .toBe(true)
  })

  it('refuses an empty query without calling anything', async () => {
    const dependencies = backend(braveBody([]))

    await expect(searchWeb({ query: '   ' }, BRAVE, dependencies)).rejects.toThrow('web_search needs a query')
    expect(dependencies.calls).toEqual([])
  })
})

describe('the SearXNG backend', () => {
  it('asks the instance for JSON at its own /search path, and formats what came back', async () => {
    const dependencies = backend(searxngBody([
      { title: 'Cake', url: 'https://example.com/cake', content: 'A harness.' },
    ]))

    const text = await searchWeb({ query: 'cake', freshness: 'month' }, SEARXNG, dependencies)

    const [requested] = dependencies.calls
    expect(requested?.href.startsWith('https://search.example.com/search?')).toBe(true)
    expect(requested?.searchParams.get('q')).toBe('cake')
    expect(requested?.searchParams.get('format')).toBe('json')
    expect(requested?.searchParams.get('time_range')).toBe('month')
    expect(text).toBe('1 result for "cake":\n\n1. Cake\n   https://example.com/cake\n   A harness.')
  })

  it('keeps a base URL with a path, and trims the trailing slash', async () => {
    const dependencies = backend(searxngBody([]))

    await searchWeb({ query: 'cake' }, { kind: 'searxng', baseUrl: 'https://example.com/searxng/' }, dependencies)

    expect(dependencies.calls[0]?.pathname).toBe('/searxng/search')
  })

  it('reports the status an instance refused with', async () => {
    await expect(searchWeb({ query: 'cake' }, SEARXNG, backend({}, 502)))
      .rejects.toThrow('The SearXNG instance answered 502')
  })
})

describe('backend errors become sentences the model can act on', () => {
  it.each([
    [401, 'Brave Search refused the key (401); replace the brave-search credential'],
    [403, 'Brave Search refused the key (403); replace the brave-search credential'],
    [429, 'Brave Search is rate limiting this install (429); try again later'],
    [422, 'Brave Search rejected the query (422)'],
    [500, 'Brave Search answered 500'],
  ])('maps %i to its own message', async (status, message) => {
    await expect(searchWeb({ query: 'cake' }, BRAVE, backend({}, status))).rejects.toThrow(message)
  })

  it('names a body that is not JSON instead of throwing a parse error at the model', async () => {
    await expect(searchWeb({ query: 'cake' }, BRAVE, backend('<!doctype html>')))
      .rejects.toThrow('Brave Search returned a body that is not JSON')
    await expect(searchWeb({ query: 'cake' }, SEARXNG, backend('<html>')))
      .rejects.toThrow('The SearXNG instance returned a body that is not JSON')
  })

  it('reads a body with no results list as no results rather than as a crash', async () => {
    await expect(searchWeb({ query: 'cake' }, BRAVE, backend({ unexpected: true })))
      .resolves.toBe('No results for "cake".')
    await expect(searchWeb({ query: 'cake' }, SEARXNG, backend({ results: 'nope' })))
      .resolves.toBe('No results for "cake".')
  })

  it('reports a timeout as a timeout, not as an empty result', async () => {
    const dependencies: WebSearchDependencies = {
      timeoutMs: 25,
      fetch: async (_url, init) =>
        await new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason))
        }),
    }

    await expect(searchWeb({ query: 'cake' }, SEARXNG, dependencies))
      .rejects.toThrow('The SearXNG instance did not answer within')
  })

  it('reports an unreachable host with the reason it failed', async () => {
    const dependencies: WebSearchDependencies = {
      timeoutMs: 1000,
      fetch: async () => await Promise.reject(new Error('getaddrinfo ENOTFOUND')),
    }

    await expect(searchWeb({ query: 'cake' }, BRAVE, dependencies))
      .rejects.toThrow('Brave Search could not be reached: getaddrinfo ENOTFOUND')
  })
})

describe('resolveWebSearchBackend', () => {
  it('answers no backend until one is chosen and usable', () => {
    expect(resolveWebSearchBackend({ backend: 'none', searxngUrl: 'https://s.example', braveKey: 'k' })).toBeUndefined()
    expect(resolveWebSearchBackend({ backend: 'brave', searxngUrl: '', braveKey: undefined })).toBeUndefined()
    expect(resolveWebSearchBackend({ backend: 'brave', searxngUrl: '', braveKey: '   ' })).toBeUndefined()
    expect(resolveWebSearchBackend({ backend: 'searxng', searxngUrl: '', braveKey: undefined })).toBeUndefined()
    expect(resolveWebSearchBackend({ backend: 'searxng', searxngUrl: 'not a url', braveKey: undefined }))
      .toBeUndefined()
    expect(resolveWebSearchBackend({ backend: 'searxng', searxngUrl: 'ftp://s.example', braveKey: undefined }))
      .toBeUndefined()
  })

  it('answers the chosen backend once it can run', () => {
    expect(resolveWebSearchBackend({ backend: 'brave', searxngUrl: '', braveKey: 'k' }))
      .toEqual({ kind: 'brave', key: 'k' })
    expect(resolveWebSearchBackend({ backend: 'searxng', searxngUrl: ' https://s.example ', braveKey: 'k' }))
      .toEqual({ kind: 'searxng', baseUrl: 'https://s.example' })
  })
})

describe('searxngUrlProblem', () => {
  it('accepts an absolute http(s) URL and refuses everything a fetch could not use', () => {
    expect(searxngUrlProblem('https://search.example.com')).toBeUndefined()
    expect(searxngUrlProblem('http://192.168.1.10:8888/searxng')).toBeUndefined()
    expect(searxngUrlProblem('')).toBe('A SearXNG backend needs the base URL of the instance')
    expect(searxngUrlProblem('search.example.com')).toBe('The SearXNG base URL is not a URL')
    expect(searxngUrlProblem('ftp://search.example.com')).toBe('The SearXNG base URL must be http or https')
    expect(searxngUrlProblem('https://user:secret@search.example.com'))
      .toBe('The SearXNG base URL cannot carry credentials')
  })
})

describe('probeBraveKey', () => {
  it('accepts a key that answers one search', async () => {
    expect(await probeBraveKey('good-key', backend(braveBody([])))).toEqual({ ok: true })
  })

  it('refuses a key Brave rejects, and calls an outage an outage', async () => {
    expect(await probeBraveKey('bad-key', backend({}, 401))).toMatchObject({ ok: false, problem: 'invalid' })
    expect(await probeBraveKey('busy-key', backend({}, 429))).toMatchObject({ ok: false, problem: 'unavailable' })
  })

  it('asks for a single result, so checking a key spends as little of its quota as possible', async () => {
    const dependencies = backend(braveBody([]))

    await probeBraveKey('good-key', dependencies)

    expect(dependencies.calls[0]?.searchParams.get('count')).toBe('1')
  })
})
