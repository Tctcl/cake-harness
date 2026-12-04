/**
 * The files of an environment's container, as read-only views: what the tree lists, what the preview shows, and the URLs
 * the browser fetches bytes from directly.
 *
 * Paths are relative to the environment's folder (`/home/dev/workspace` by default), the same spelling a reply links
 * with, so a path from a link and a path from the tree are interchangeable.
 */

import { request } from './http.ts'

export type FileKind = 'file' | 'directory' | 'symlink'

export interface FileEntry {
  readonly name: string
  readonly path: string
  readonly kind: FileKind
  readonly size: number
  readonly mtimeMs: number
}

export interface DirectoryPage {
  readonly path: string
  readonly entries: readonly FileEntry[]
  /** False when the directory has more entries than one page; the tab reloads rather than pages (v1). */
  readonly done: boolean
}

/** How a preview ended: the file's own bytes decide, never its name. */
export type FilePreview =
  | {
    readonly kind: 'text'
    readonly path: string
    readonly size: number
    readonly mediaType: string
    readonly lines: readonly string[]
    readonly firstLine: number
    readonly totalLines: number
    readonly truncated: boolean
  }
  | { readonly kind: 'image' | 'pdf' | 'binary'; readonly path: string; readonly size: number; readonly mediaType: string }
  | { readonly kind: 'too-large'; readonly path: string; readonly size: number; readonly limitBytes: number }
  | { readonly kind: 'symlink'; readonly path: string }

/** What git says about one path, as the tree shows it: changed, added, deleted, conflicted, untracked. */
export type GitMarker = 'M' | 'A' | 'D' | 'U' | '?'

const filesBase = (environmentId: string): string => `/environments/${environmentId}/files`

export const listFiles = (
  environmentId: string,
  path: string,
  options: { readonly hidden?: boolean } = {},
): Promise<DirectoryPage> => {
  const query = new URLSearchParams({ path })
  if (options.hidden === true) query.set('hidden', 'true')

  return request<DirectoryPage>(`${filesBase(environmentId)}?${query.toString()}`)
}

export const previewFile = (
  environmentId: string,
  path: string,
  options: { readonly line?: number | undefined } = {},
): Promise<FilePreview> => {
  const query = new URLSearchParams({ path })
  // A preview starts at the line a link named, and runs to the backend's own line limit after it.
  if (options.line !== undefined) query.set('startLine', String(options.line))

  return request<FilePreview>(`${filesBase(environmentId)}/content?${query.toString()}`)
}

export const gitStatus = async (environmentId: string): Promise<Readonly<Record<string, GitMarker>>> =>
  (await request<{ statuses: Readonly<Record<string, GitMarker>> }>(`${filesBase(environmentId)}/git-status`)).statuses

export const fileUrl = (
  environmentId: string,
  path: string,
  options: { readonly download?: boolean; readonly large?: boolean } = {},
): string => {
  const query = new URLSearchParams({ path })
  if (options.download === true) query.set('download', 'true')
  // The route refuses a file over its cap unless the caller says so: this is that "yes".
  if (options.large === true) query.set('large', 'true')

  return `${filesBase(environmentId)}/raw?${query.toString()}`
}

/** The cap the backend applies to a download without the explicit confirmation, kept here to name it in the prompt. */
export const DOWNLOAD_LIMIT_BYTES = 50 * 1024 * 1024

/** A size a person can read: `512 B`, `1.4 KB`, `12 MiB`. */
export const formatSize = (bytes: number): string => {
  if (bytes < 1024) return `${String(bytes)} B`
  const units = ['KB', 'MB', 'GB'] as const
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }

  return `${value < 10 ? value.toFixed(1) : String(Math.round(value))} ${units[unit] ?? 'KB'}`
}
