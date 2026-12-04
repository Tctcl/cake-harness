import { posix as path } from 'node:path'

import type { Context } from '@earendil-works/chord/context'
import type { BinaryReader, FileError, FileInfo, FileKind } from '@earendil-works/pi-durable/env'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'

import type { ReadonlyEnvironment } from '../capabilities/workspace-work.js'
import { WorkspacePathError, resolveWorkspacePath } from '../capabilities/workspace-work.js'
import { AppError } from '../errors.js'
import { detectContent, isInlineSafe } from './media-type.js'
import type { FileContentKind } from './media-type.js'

/**
 * What the file browser needs from a workspace container: canonical paths for containment, directory paging, and
 * positional reads. Narrower than `ExecutionEnv` on purpose, so a test can answer for it without a daemon.
 */
export type FileEnvironment = ReadonlyEnvironment
  & Pick<ExecutionEnv, 'fileInfo' | 'openDirReader' | 'openBinaryReader'>

/** One page of a directory. `node_modules` is the reason there is a limit at all: a tree is not a listing. */
export const ENTRY_LIMIT = 500

/** Past this, the answer is "download it": a preview is a glance, and two million bytes is already a long scroll. */
export const PREVIEW_LIMIT_BYTES = 2 * 1024 * 1024

/** Lines a text preview carries, and the most a caller may ask for. A `#L4200` link lands mid-file, not on line 1. */
export const PREVIEW_MAX_LINES = 2000

/** Above this the client must say it meant it (`large=true`): the stream would be hours long on a slow link. */
export const DOWNLOAD_LIMIT_BYTES = 50 * 1024 * 1024

const CHUNK_BYTES = 256 * 1024
const HEAD_BYTES = 8 * 1024

export interface ResolvedFile {
  /** The canonical workspace root, so a relative path can be taken from either side of it. */
  readonly root: string
  /** The canonical path: what containment was decided on. */
  readonly path: string
  /**
   * The path as the caller spelled it. Reading goes through this one, not `path`, so the final component is still the
   * file the tree shows: a symlink stays a symlink (`noFollow` refuses it) instead of silently becoming its target.
   */
  readonly requested: string
  /** The path as the tree names it: relative to the root, `.` for the root itself. */
  readonly relative: string
}

const isInside = (root: string, candidate: string): boolean =>
  candidate === root || candidate.startsWith(root === '/' ? '/' : `${root}/`)

export interface DirectoryEntry {
  readonly name: string
  /** Relative to the workspace root, `/`-separated. A link in a reply names this. */
  readonly path: string
  readonly kind: FileKind
  readonly size: number
  readonly mtimeMs: number
}

export interface DirectoryPage {
  readonly path: string
  readonly entries: readonly DirectoryEntry[]
  /** False when the directory holds more than one page; the tab asks for it again rather than paging (v1). */
  readonly done: boolean
}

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
  | {
    readonly kind: Extract<FileContentKind, 'image' | 'pdf' | 'binary'>
    readonly path: string
    readonly size: number
    readonly mediaType: string
  }
  | { readonly kind: 'too-large'; readonly path: string; readonly size: number; readonly limitBytes: number }
  | { readonly kind: 'symlink'; readonly path: string }

export interface OpenDownload {
  readonly path: string
  readonly size: number
  /** What the route sends in `Content-Type`; a binary type is forced to `application/octet-stream`. */
  readonly mediaType: string
  /** Whether the browser may render it in place instead of saving it. */
  readonly inline: boolean
  /** Open, positioned nowhere: the route reads it in chunks and closes it. */
  readonly reader: BinaryReader
}

const relativePath = (root: string, path: string): string =>
  path === root ? '.' : path.slice(root.length + 1)

/** A file system failure, told to HTTP as the status and the stable code the frontend already switches on. */
export const fileSystemError = (error: FileError, relative: string): AppError => {
  const message = error.code === 'not_found' ? `${relative} does not exist` : `${relative}: ${error.message}`

  switch (error.code) {
    case 'not_found':
      return new AppError(message, { statusCode: 404, code: 'FILE_NOT_FOUND', cause: error })
    case 'not_directory':
      return new AppError(message, { statusCode: 400, code: 'FILE_NOT_DIRECTORY', cause: error })
    case 'is_directory':
      return new AppError(message, { statusCode: 400, code: 'FILE_IS_DIRECTORY', cause: error })
    case 'permission_denied':
      return new AppError(message, { statusCode: 403, code: 'FILE_PERMISSION_DENIED', cause: error })
    case 'aborted':
      return new AppError(message, { statusCode: 504, code: 'FILE_TIMEOUT', cause: error })
    default:
      return new AppError(message, { statusCode: 502, code: 'FILE_UNREADABLE', cause: error })
  }
}

/**
 * The one place a request path becomes a container path. Containment is `resolveWorkspacePath`'s decision (canonical
 * on both sides, so a symlink cannot walk out of the tree); this only names the reasons HTTP cares about.
 */
export const resolveFile = async (env: FileEnvironment, inputPath: string, context: Context): Promise<ResolvedFile> => {
  if (inputPath.includes('\u0000')) {
    throw new AppError('a file path cannot contain a null byte', { statusCode: 400, code: 'FILE_INVALID_PATH' })
  }

  try {
    const resolved = await resolveWorkspacePath(env, inputPath, context)
    const { root } = resolved
    const requested = inputPath.startsWith('/') ? path.normalize(inputPath) : path.resolve(root, inputPath)
    // The canonical path decided containment; this refuses a literal path that only reaches the workspace through a
    // link from outside it, which the tree never shows anyway.
    if (!isInside(root, requested)) {
      throw new AppError('Path must remain inside /home/dev/workspace', {
        statusCode: 403,
        code: 'FILE_PATH_OUTSIDE_WORKSPACE',
      })
    }

    return { root, path: resolved.path, requested, relative: relativePath(root, requested) }
  } catch (error) {
    if (!(error instanceof WorkspacePathError)) throw error
    if (error.code === 'outside') {
      throw new AppError(error.message, { statusCode: 403, code: 'FILE_PATH_OUTSIDE_WORKSPACE', cause: error })
    }
    if (error.code === 'unresolved') {
      throw new AppError('that path does not exist in this workspace', {
        statusCode: 404,
        code: 'FILE_NOT_FOUND',
        cause: error,
      })
    }
    throw new AppError(error.message, { statusCode: 502, code: 'FILE_UNREADABLE', cause: error })
  }
}

/** Directories first, then names, so the tree opens the way a person scans it rather than the way the file system lists. */
const byKindThenName = (left: FileInfo, right: FileInfo): number => {
  const rank = (kind: FileKind): number => (kind === 'directory' ? 0 : kind === 'file' ? 1 : 2)
  const difference = rank(left.kind) - rank(right.kind)
  if (difference !== 0) return difference

  return left.name.localeCompare(right.name, 'en', { sensitivity: 'base' })
}

export const listDirectory = async (
  env: FileEnvironment,
  inputPath: string,
  options: { readonly hidden: boolean },
  context: Context,
): Promise<DirectoryPage> => {
  const target = await resolveFile(env, inputPath, context)
  const opened = await env.openDirReader(target.requested, context)
  if (!opened.ok) throw fileSystemError(opened.error, target.relative)

  const reader = opened.value
  try {
    const page = await reader.next(ENTRY_LIMIT, context)
    if (!page.ok) throw fileSystemError(page.error, target.relative)

    const entries = page.value.entries
      .filter((entry) => options.hidden || !entry.name.startsWith('.'))
      .sort(byKindThenName)
      .map((entry) => ({
        name: entry.name,
        path: relativePath(target.root, entry.path),
        kind: entry.kind,
        size: entry.size,
        mtimeMs: entry.mtimeMs,
      }))

    return { path: target.relative, entries, done: page.value.done }
  } finally {
    await reader.close(context)
  }
}

/** Exactly `length` bytes from `offset`. Short only at end of file, which the caller treats as the end of the stream. */
const readAll = async (reader: BinaryReader, size: number, context: Context): Promise<Uint8Array> => {
  const bytes = new Uint8Array(size)
  let offset = 0

  while (offset < size) {
    const chunk = await reader.read(offset, Math.min(CHUNK_BYTES, size - offset), context)
    if (!chunk.ok) throw fileSystemError(chunk.error, 'the file')
    if (chunk.value.byteLength === 0) break
    bytes.set(chunk.value, offset)
    offset += chunk.value.byteLength
  }

  return offset === size ? bytes : bytes.subarray(0, offset)
}

/**
 * A file's content, classified by its bytes. The reader refuses to follow a symlink, so a preview shows what is inside
 * the workspace or says it is a link — it never reads the target, which is how a workspace path would escape the tree.
 */
export const previewFile = async (
  env: FileEnvironment,
  inputPath: string,
  options: { readonly startLine?: number | undefined; readonly maxLines?: number | undefined },
  context: Context,
): Promise<FilePreview> => {
  const target = await resolveFile(env, inputPath, context)
  const opened = await env.openBinaryReader(target.requested, { noFollow: true }, context)

  if (!opened.ok) {
    if (opened.error.code === 'invalid') {
      const info = await env.fileInfo(target.requested, context)
      if (info.ok && info.value.kind === 'symlink') return { kind: 'symlink', path: target.relative }
    }

    throw fileSystemError(opened.error, target.relative)
  }

  const reader = opened.value
  try {
    const info = await reader.info(context)
    if (!info.ok) throw fileSystemError(info.error, target.relative)
    const size = info.value.size

    if (size > PREVIEW_LIMIT_BYTES) {
      return { kind: 'too-large', path: target.relative, size, limitBytes: PREVIEW_LIMIT_BYTES }
    }

    const bytes = await readAll(reader, size, context)
    const detected = detectContent(bytes)
    if (detected.kind !== 'text') {
      return { kind: detected.kind, path: target.relative, size, mediaType: detected.mediaType }
    }

    const all = new TextDecoder().decode(bytes).replace(/^\uFEFF/, '').split('\n')
    // A file that ends with a newline has one line more than it has newlines; the empty tail is not a line.
    if (all.length > 1 && all.at(-1) === '') all.pop()

    const totalLines = all.length
    const firstLine = Math.max(1, Math.min(options.startLine ?? 1, Math.max(totalLines, 1)))
    const maxLines = Math.max(1, Math.min(options.maxLines ?? PREVIEW_MAX_LINES, PREVIEW_MAX_LINES))
    const lines = all.slice(firstLine - 1, firstLine - 1 + maxLines)

    return {
      kind: 'text',
      path: target.relative,
      size,
      mediaType: detected.mediaType,
      lines,
      firstLine,
      totalLines,
      truncated: firstLine - 1 + lines.length < totalLines,
    }
  } finally {
    await reader.close(context)
  }
}

/**
 * Open a file for the download route. The reader stays open on purpose: the route streams it in chunks and closes it,
 * which is the only way a 2 GiB file leaves the container without the backend holding it.
 */
export const openDownload = async (
  env: FileEnvironment,
  inputPath: string,
  options: { readonly large: boolean },
  context: Context,
): Promise<OpenDownload> => {
  const target = await resolveFile(env, inputPath, context)
  const opened = await env.openBinaryReader(target.requested, { noFollow: true }, context)
  if (!opened.ok) throw fileSystemError(opened.error, target.relative)

  const reader = opened.value
  try {
    const info = await reader.info(context)
    if (!info.ok) throw fileSystemError(info.error, target.relative)
    const size = info.value.size

    if (size > DOWNLOAD_LIMIT_BYTES && !options.large) {
      throw new AppError(
        `${target.relative} is ${String(Math.round(size / 1024 / 1024))} MiB, over the ${String(DOWNLOAD_LIMIT_BYTES / 1024 / 1024)} MiB download limit. Ask for it with the large-file confirmation.`,
        { statusCode: 413, code: 'FILE_TOO_LARGE' },
      )
    }

    const headRead = size === 0 ? undefined : await reader.read(0, Math.min(size, HEAD_BYTES), context)
    if (headRead !== undefined && !headRead.ok) throw fileSystemError(headRead.error, target.relative)

    const detected = detectContent(headRead === undefined ? new Uint8Array() : headRead.value)
    const inline = isInlineSafe(detected)

    return {
      path: target.relative,
      size,
      // A type the browser would render is only honest if it is one; anything unknown is bytes, saved not run.
      mediaType: inline ? detected.mediaType : 'application/octet-stream',
      inline,
      reader,
    }
  } catch (error) {
    await reader.close(context)
    throw error
  }
}
