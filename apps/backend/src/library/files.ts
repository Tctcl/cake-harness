import { createHash } from 'node:crypto'

import { AppError } from '../errors.js'
import type { IndexFile } from './manifest.js'

export interface FileFetcherOptions {
  readonly fetch: typeof globalThis.fetch
  /** The repository's raw base, without a trailing slash: `<base>/<commit>/<item path>/<file>`. */
  readonly baseUrl: string
  readonly timeoutMs?: number | undefined
}

export interface FileRequest {
  readonly commit: string
  /** The item folder inside the repository, e.g. `agents/build`. */
  readonly path: string
  readonly files: readonly IndexFile[]
}

export interface ItemFiles {
  /** Path relative to the item folder, as the manifest names it, to the file's text. */
  read(path: string): string | undefined
  /** Every verified path, for a bundle that has to inline them. */
  paths(): readonly string[]
}

const integrity = (path: string, expected: string, actual: string): AppError =>
  new AppError(`the file ${path} does not match its recorded sha256 (expected ${expected}, got ${actual})`, {
    statusCode: 409,
    code: 'LIBRARY_INTEGRITY_FAILED',
  })

const unreachable = (url: string, detail: string): AppError =>
  new AppError(`the library file ${url} could not be read (${detail})`, {
    statusCode: 502,
    code: 'LIBRARY_FILE_UNAVAILABLE',
  })

const sha256Of = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

/**
 * Fetches an item's files at the commit its version pins and refuses the whole install if any of them does not hash to
 * what the index recorded. Verification happens here, before anything is written: a partially fetched item is never
 * installed, so a mismatch cannot leave half a skill behind.
 */
export const fetchItemFiles = async (options: FileFetcherOptions, request: FileRequest): Promise<ItemFiles> => {
  const texts = new Map<string, string>()

  for (const file of request.files) {
    const url = `${options.baseUrl}/${request.commit}/${request.path}/${file.path}`
    const response = await options.fetch(url, { signal: AbortSignal.timeout(options.timeoutMs ?? 10_000) })
    if (!response.ok) throw unreachable(url, `HTTP ${String(response.status)}`)
    const bytes = new Uint8Array(await response.arrayBuffer())
    const actual = sha256Of(bytes)
    if (actual !== file.sha256) throw integrity(file.path, file.sha256, actual)
    texts.set(file.path, new TextDecoder().decode(bytes))
  }

  return {
    read: (path) => texts.get(path),
    paths: () => [...texts.keys()],
  }
}

/** The hash a bundle carries for a file that arrived as text: the same bytes a fetch would have produced. */
export const sha256OfText = (text: string): string => sha256Of(new TextEncoder().encode(text))
