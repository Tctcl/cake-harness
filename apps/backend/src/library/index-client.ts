import { AppError } from '../errors.js'
import { indexEnvelopeSchema, indexItemSchema } from './manifest.js'
import type { IndexItem, LibraryIndex } from './manifest.js'

/** How long a fetched index answers from memory before it is fetched again. */
export const DEFAULT_INDEX_TTL_MS = 300_000

export const DEFAULT_TIMEOUT_MS = 10_000

export interface IndexClientOptions {
  readonly fetch: typeof globalThis.fetch
  readonly ttlMs?: number | undefined
  readonly timeoutMs?: number | undefined
  readonly now?: (() => number) | undefined
  /** Where a dropped item is named: the install's logger, so an owner can see why something is missing. */
  readonly log?: ((message: string) => void) | undefined
}

export interface IndexClient {
  /** The index at `url`, from memory while it is fresh. Rejects rather than answering a stale copy on failure. */
  read(url: string): Promise<LibraryIndex>
  /** Forgets one url, or every url when none is named: what a settings change and a test both need. */
  forget(url?: string): void
}

const unavailable = (url: string, detail: string): AppError =>
  new AppError(`the library index at ${url} could not be read (${detail})`, {
    statusCode: 502,
    code: 'LIBRARY_INDEX_UNAVAILABLE',
  })

const invalid = (url: string): AppError =>
  new AppError(`the library index at ${url} is not a spec 1 index`, {
    statusCode: 502,
    code: 'LIBRARY_INDEX_INVALID',
  })

/**
 * Reads a generated index over HTTP. One retry, because the two hosts that serve one (a GitHub release asset and a
 * static file) drop the first connection of an idle keep-alive often enough to be worth it; a short timeout, because a
 * browse that hangs is worse than one that says it failed.
 */
export const createIndexClient = (options: IndexClientOptions): IndexClient => {
  const ttlMs = options.ttlMs ?? DEFAULT_INDEX_TTL_MS
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const now = options.now ?? (() => Date.now())
  const log = options.log ?? (() => undefined)
  const cache = new Map<string, { readonly readAt: number; readonly index: LibraryIndex }>()

  const fetchOnce = async (url: string): Promise<unknown> => {
    const response = await options.fetch(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) throw new Error(`HTTP ${String(response.status)}`)

    return await response.json()
  }

  const fetchAll = async (url: string): Promise<LibraryIndex> => {
    let last = 'no attempt'
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const parsed = indexEnvelopeSchema.safeParse(await fetchOnce(url))
        if (!parsed.success) throw invalid(url)

        return { spec: 1, generatedAt: parsed.data.generatedAt, commit: parsed.data.commit, items: validItems(url, parsed.data.items, log) }
      } catch (error) {
        // A definitive answer about the body is not retried: the same bytes would come back.
        if (error instanceof AppError) throw error
        last = error instanceof Error ? error.name === 'TimeoutError' ? 'timed out' : error.message : String(error)
      }
    }

    throw unavailable(url, last)
  }

  return {
    async read(url) {
      const cached = cache.get(url)
      if (cached !== undefined && now() - cached.readAt < ttlMs) return cached.index

      const index = await fetchAll(url)
      cache.set(url, { readAt: now(), index })

      return index
    },

    forget(url) {
      if (url === undefined) cache.clear()
      else cache.delete(url)
    },
  }
}

/**
 * One bad item must not take the whole catalogue down: an item that fails the schema is named in the log and left out,
 * which reads as "that item is missing" rather than "the library is broken".
 */
const validItems = (url: string, raw: readonly unknown[], log: (message: string) => void): IndexItem[] => {
  const items: IndexItem[] = []
  for (const candidate of raw) {
    const parsed = indexItemSchema.safeParse(candidate)
    if (!parsed.success) {
      const named = typeof candidate === 'object' && candidate !== null && 'name' in candidate ? String(candidate.name) : '(unnamed)'
      const issues = parsed.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`).join('; ')
      log(`library: dropped item ${named} from ${url}: ${issues}`)
      continue
    }

    items.push(parsed.data)
  }

  return items
}
