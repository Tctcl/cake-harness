/**
 * Web search, over one of two backends the install chooses in Settings: Brave's Search API with a stored key, or a
 * self-hosted SearXNG instance with no key. Both are a `fetch` and a JSON body, so nothing here is a dependency.
 *
 * What leaves this module is the text the model reads: one numbered block per result. Everything a backend can get
 * wrong (a refused key, a rate limit, a body that is not the shape it promises) becomes an `Error` whose message names
 * the backend and the status, because that sentence is what the tool result says.
 */

/** Which backend the install uses; `none` means `web_search` is not offered at all. */
export type WebSearchBackendKind = 'none' | 'brave' | 'searxng'

export const WEB_SEARCH_BACKENDS: readonly WebSearchBackendKind[] = ['none', 'brave', 'searxng']

export const DEFAULT_RESULTS = 5
export const MAX_RESULTS = 10
export const MAX_SNIPPET_CHARS = 300
export const MAX_TITLE_CHARS = 200
export const MAX_URL_CHARS = 512
const TIMEOUT_MS = 10_000

const BRAVE_ENDPOINT = 'https://api.search.brave.com/res/v1/web/search'

/** How far back a result may reach. Brave's `freshness` is two letters, SearXNG's `time_range` a word. */
export type WebSearchFreshness = 'day' | 'week' | 'month' | 'year'

const BRAVE_FRESHNESS: Readonly<Record<WebSearchFreshness, string>> = {
  day: 'pd',
  week: 'pw',
  month: 'pm',
  year: 'py',
}

export const FRESHNESS_VALUES: readonly WebSearchFreshness[] = ['day', 'week', 'month', 'year']

/** Where a search goes. The key is read for the call, never stored here. */
export type WebSearchBackend =
  | { readonly kind: 'brave'; readonly key: string }
  | { readonly kind: 'searxng'; readonly baseUrl: string }

export interface WebSearchInput {
  readonly query: string
  readonly count?: number | undefined
  readonly freshness?: WebSearchFreshness | undefined
}

export interface WebSearchDependencies {
  readonly fetch: (url: URL, init: RequestInit) => Promise<Response>
  readonly timeoutMs: number
}

const defaultDependencies: WebSearchDependencies = {
  fetch: globalThis.fetch,
  timeoutMs: TIMEOUT_MS,
}

/** One backend's results, before they are text. */
export interface WebSearchHit {
  readonly title: string
  readonly url: string
  readonly snippet: string
}

const json = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined

const texts = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : [])

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

const clip = (value: string, limit: number): string => {
  const collapsed = value.replace(/\s+/g, ' ').trim()

  return collapsed.length <= limit ? collapsed : `${collapsed.slice(0, limit - 1).trimEnd()}…`
}

const readJson = async (response: Response, name: string): Promise<Record<string, unknown>> => {
  const body = await response.json().catch(() => undefined)
  const parsed = json(body)
  if (parsed === undefined) throw new Error(`${name} returned a body that is not JSON`)

  return parsed
}

/**
 * The message for a status the backend refused with. The three that mean something specific say what to do about
 * them; every other status is reported as itself rather than guessed at.
 */
const statusProblem = (name: string, status: number, keyBackend: boolean): string => {
  if (keyBackend && (status === 401 || status === 403)) {
    return `${name} refused the key (${status}); replace the brave-search credential`
  }
  if (status === 429) return `${name} is rate limiting this install (429); try again later`
  if (keyBackend && status === 422) return `${name} rejected the query (422)`

  return `${name} answered ${status}`
}

const request = async (
  url: URL,
  init: RequestInit,
  name: string,
  dependencies: WebSearchDependencies,
  keyBackend: boolean,
): Promise<Record<string, unknown>> => {
  let response: Response
  try {
    response = await dependencies.fetch(url, { ...init, signal: AbortSignal.timeout(dependencies.timeoutMs) })
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    if (error instanceof Error && error.name === 'TimeoutError') {
      throw new Error(`${name} did not answer within ${String(Math.round(dependencies.timeoutMs / 1000))}s`)
    }

    throw new Error(`${name} could not be reached: ${reason}`)
  }
  if (!response.ok) throw new Error(statusProblem(name, response.status, keyBackend))

  return await readJson(response, name)
}

const braveHits = (body: Record<string, unknown>): readonly WebSearchHit[] =>
  texts(json(body['web'])?.['results']).flatMap((entry) => {
    const source = json(entry)
    const url = text(source?.['url'])
    if (url === '') return []

    return [{ title: text(source?.['title']), url, snippet: text(source?.['description']) }]
  })

const searxngHits = (body: Record<string, unknown>): readonly WebSearchHit[] =>
  texts(body['results']).flatMap((entry) => {
    const source = json(entry)
    const url = text(source?.['url'])
    if (url === '') return []

    return [{ title: text(source?.['title']), url, snippet: text(source?.['content']) }]
  })

/** What the tool answers: the query, then one block per hit. A search that found nothing says so in words. */
export const formatHits = (query: string, hits: readonly WebSearchHit[]): string => {
  const shown = hits.slice(0, MAX_RESULTS)
  if (shown.length === 0) return `No results for "${clip(query, MAX_TITLE_CHARS)}".`

  const blocks = shown.map((hit, index) =>
    [
      `${String(index + 1)}. ${clip(hit.title === '' ? hit.url : hit.title, MAX_TITLE_CHARS)}`,
      `   ${clip(hit.url, MAX_URL_CHARS)}`,
      ...(hit.snippet === '' ? [] : [`   ${clip(hit.snippet, MAX_SNIPPET_CHARS)}`]),
    ].join('\n'),
  )

  return `${String(shown.length)} result${shown.length === 1 ? '' : 's'} for "${clip(query, MAX_TITLE_CHARS)}":\n\n${blocks.join('\n\n')}`
}

const resultCount = (input: WebSearchInput): number => {
  const count = input.count ?? DEFAULT_RESULTS
  if (!Number.isInteger(count) || count < 1) return DEFAULT_RESULTS

  return Math.min(count, MAX_RESULTS)
}

const queryOf = (input: WebSearchInput): string => {
  const query = input.query.trim()
  if (query === '') throw new Error('web_search needs a query')

  return query
}

const braveUrl = (query: string, count: number, freshness: WebSearchFreshness | undefined): URL => {
  const url = new URL(BRAVE_ENDPOINT)
  url.searchParams.set('q', query)
  url.searchParams.set('count', String(count))
  if (freshness !== undefined) url.searchParams.set('freshness', BRAVE_FRESHNESS[freshness])

  return url
}

/** SearXNG pages its results, so `count` is not sent: surplus rows are dropped after parsing, which bounds it too. */
const searxngUrl = (
  baseUrl: string,
  query: string,
  freshness: WebSearchFreshness | undefined,
): URL => {
  const url = new URL(`${baseUrl.replace(/\/+$/, '')}/search`)
  // SearXNG only answers JSON when its own settings enable the format; anything else is an HTML page this cannot read.
  url.searchParams.set('q', query)
  url.searchParams.set('format', 'json')
  if (freshness !== undefined) url.searchParams.set('time_range', freshness)

  return url
}

/**
 * Why a SearXNG base URL cannot be used, or `undefined` when it can. Validated where it is written so a saved setting
 * is one the tool can spend; the same function decides whether the backend counts as configured.
 */
export const searxngUrlProblem = (value: string): string | undefined => {
  const trimmed = value.trim()
  if (trimmed === '') return 'A SearXNG backend needs the base URL of the instance'

  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return 'The SearXNG base URL is not a URL'
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'The SearXNG base URL must be http or https'
  if (url.username !== '' || url.password !== '') return 'The SearXNG base URL cannot carry credentials'

  return undefined
}

/** What the settings rows say, plus the key the install holds: enough to decide the backend, and nothing else. */
export interface WebSearchChoice {
  readonly backend: WebSearchBackendKind
  readonly searxngUrl: string
  readonly braveKey: string | undefined
}

/**
 * The backend a call would use, or `undefined` when the install has not made one usable. One answer for the offer (is
 * the tool selected?) and for the call (where does it search?), so a tool is never offered when it could not run.
 */
export const resolveWebSearchBackend = (choice: WebSearchChoice): WebSearchBackend | undefined => {
  if (choice.backend === 'brave') {
    const key = choice.braveKey?.trim() ?? ''

    return key === '' ? undefined : { kind: 'brave', key }
  }

  if (choice.backend === 'searxng') {
    return searxngUrlProblem(choice.searxngUrl) === undefined
      ? { kind: 'searxng', baseUrl: choice.searxngUrl.trim() }
      : undefined
  }

  return undefined
}

/** Searches with `backend` and answers the text the model reads. */
export const searchWeb = async (
  input: WebSearchInput,
  backend: WebSearchBackend,
  dependencies: WebSearchDependencies = defaultDependencies,
): Promise<string> => {
  const query = queryOf(input)
  const count = resultCount(input)

  if (backend.kind === 'brave') {
    const body = await request(
      braveUrl(query, count, input.freshness),
      { method: 'GET', headers: { accept: 'application/json', 'x-subscription-token': backend.key } },
      'Brave Search',
      dependencies,
      true,
    )

    return formatHits(query, braveHits(body).slice(0, count))
  }

  const body = await request(
    searxngUrl(backend.baseUrl, query, input.freshness),
    { method: 'GET', headers: { accept: 'application/json' } },
    'The SearXNG instance',
    dependencies,
    false,
  )

  // The count is asked for upstream and applied again here: a backend that ignores it must not change what is offered.
  return formatHits(query, searxngHits(body).slice(0, count))
}

/** What checking a Brave key upstream said: a refused key is the user's to fix, an unreachable provider is not. */
export type SearchKeyCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly problem: 'invalid' | 'unavailable'; readonly message: string }

/**
 * Checks a Brave key by asking for one result, the same request `web_search` makes: a key that answers a search is a key
 * that works, and nothing cheaper tells the difference between a valid key and a rate-limited account.
 */
export const probeBraveKey = async (
  key: string,
  dependencies: WebSearchDependencies = defaultDependencies,
): Promise<SearchKeyCheck> => {
  try {
    await searchWeb({ query: 'cake harness', count: 1 }, { kind: 'brave', key }, dependencies)

    return { ok: true }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // Only the two statuses that name the key itself are the user's to fix; a rate limit or an outage is not.
    const invalid = /\((401|403)\)/.test(message)

    return { ok: false, problem: invalid ? 'invalid' : 'unavailable', message }
  }
}
