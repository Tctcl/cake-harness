import type { TriggerConfig } from './repository.js'
import type { PollEvent } from './template.js'

/** GitHub's REST host; a self-hosted GitHub is not a v1 poller, so the host is not configuration. */
const API = 'https://api.github.com'

/** The tag of the newest release the last check saw, and the ETag that makes the next unchanged check free. */
export const CURSOR_TAG = 'tag'
export const CURSOR_ETAG = 'etag'

/** Notes can be very long, and a poll's notes end up quoted in a message: cut them where the message is built. */
const BODY_CHARACTER_CAP = 4 * 1024

export type PollOutcome =
  | { readonly status: 'unchanged' }
  | { readonly status: 'new'; readonly event: PollEvent; readonly cursor: TriggerConfig }
  | { readonly status: 'failed'; readonly reason: string }

export interface PollInput {
  /** `owner/name`, already validated when the trigger was saved. */
  readonly repo: string
  readonly cursor: TriggerConfig
  readonly fetch: typeof globalThis.fetch
  readonly signal?: AbortSignal | undefined
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

/**
 * The newest release of `repo`, as an event, when it is one the trigger has not fired for yet.
 *
 * The `ETag` is the whole point of polling rather than webhooks here: an unchanged list answers `304`, which costs
 * nothing and cannot be mistaken for a release. The tag is checked as well, because an ETag may change for a release
 * that was edited rather than published.
 */
export const pollRelease = async (input: PollInput): Promise<PollOutcome> => {
  const etag = input.cursor[CURSOR_ETAG]
  const headers: Record<string, string> = {
    accept: 'application/vnd.github+json',
    'user-agent': 'cake-harness',
    'x-github-api-version': '2022-11-28',
  }
  if (etag !== undefined && etag !== '') headers['if-none-match'] = etag

  let response: Response
  try {
    response = await input.fetch(`${API}/repos/${input.repo}/releases?per_page=1`, {
      headers,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
  } catch (error) {
    return { status: 'failed', reason: error instanceof Error ? error.message : String(error) }
  }

  if (response.status === 304) return { status: 'unchanged' }
  if (!response.ok) return { status: 'failed', reason: `GitHub answered ${String(response.status)}` }

  let body: unknown
  try {
    body = await response.json()
  } catch {
    return { status: 'failed', reason: 'GitHub answered with something that is not JSON' }
  }
  const releases = Array.isArray(body) ? body : []
  const head: unknown = releases[0]
  if (typeof head !== 'object' || head === null || Array.isArray(head)) return { status: 'unchanged' }
  const release = head as Readonly<Record<string, unknown>>
  const tag = text(release['tag_name'])
  if (tag === '' || tag === input.cursor[CURSOR_TAG]) return { status: 'unchanged' }

  const nextEtag = response.headers.get('etag')
  const notes = text(release['body'])
  const cursor: Record<string, string> = { [CURSOR_TAG]: tag }
  if (nextEtag !== null) cursor[CURSOR_ETAG] = nextEtag

  return {
    status: 'new',
    event: {
      kind: 'poll',
      repo: input.repo,
      tag,
      name: text(release['name']) === '' ? tag : text(release['name']),
      url: text(release['html_url']),
      publishedAt: text(release['published_at']),
      body: notes.length > BODY_CHARACTER_CAP ? notes.slice(0, BODY_CHARACTER_CAP) : notes,
    },
    cursor,
  }
}
