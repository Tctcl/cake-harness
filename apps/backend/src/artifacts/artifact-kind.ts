import { AppError } from '../errors.js'

/**
 * The largest file one artifact may hold. A blob lives in Postgres beside Cake's own tables, so the cap is what keeps one
 * send from filling a database with something nobody asked to back up: 25 MiB covers a screenshot, a PDF report or a log,
 * and refuses a build output.
 */
export const MAX_ARTIFACT_BYTES = 25 * 1024 * 1024

/** What a card can show without fetching anything clever: a picture, a page, prose, or nothing but a download. */
export type ArtifactKind = 'image' | 'pdf' | 'markdown' | 'text' | 'other'

/** A name is a label on a card and one download header, not a path: it is shortened and stripped of separators. */
export const ARTIFACT_NAME_LIMIT = 200

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  apng: 'image/apng',
  avif: 'image/avif',
  bmp: 'image/bmp',
  css: 'text/css',
  csv: 'text/csv',
  gif: 'image/gif',
  gz: 'application/gzip',
  htm: 'text/html',
  html: 'text/html',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  js: 'text/javascript',
  json: 'application/json',
  log: 'text/plain',
  md: 'text/markdown',
  mjs: 'text/javascript',
  patch: 'text/plain',
  pdf: 'application/pdf',
  png: 'image/png',
  py: 'text/x-python',
  sh: 'text/x-shellscript',
  svg: 'image/svg+xml',
  tar: 'application/x-tar',
  toml: 'application/toml',
  ts: 'text/typescript',
  tsx: 'text/typescript',
  txt: 'text/plain',
  webp: 'image/webp',
  xml: 'application/xml',
  yaml: 'application/yaml',
  yml: 'application/yaml',
  zip: 'application/zip',
}

/** A signature is more honest than an extension for the four formats whose preview depends on it. */
const sniffs = (bytes: Uint8Array): string | undefined => {
  const starts = (...signature: readonly number[]): boolean =>
    signature.every((byte, index) => bytes[index] === byte)

  if (starts(0x89, 0x50, 0x4e, 0x47)) return 'image/png'
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (starts(0x47, 0x49, 0x46, 0x38)) return 'image/gif'
  if (starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45) return 'image/webp'
  if (starts(0x25, 0x50, 0x44, 0x46)) return 'application/pdf'

  return undefined
}

/** Whether the bytes decode as UTF-8: a text preview is offered only for text that really is text. */
const isUtf8 = (bytes: Uint8Array): boolean => {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)

    return true
  } catch {
    return false
  }
}

/**
 * The mime type to record. The signature wins where it is known, because a `.png` holding a PDF should preview as a PDF;
 * otherwise the extension decides, and the content decides between text and an opaque binary.
 */
export const artifactMimeType = (name: string, bytes: Uint8Array): string => {
  const sniffed = sniffs(bytes)
  if (sniffed !== undefined) return sniffed

  const extension = name.slice(name.lastIndexOf('.') + 1).toLowerCase()
  const named = name.includes('.') ? MIME_BY_EXTENSION[extension] : undefined
  // A known text type stays what the extension says; an unknown one is text only when the bytes are.
  if (named !== undefined && !named.startsWith('text/') && named !== 'application/json') return named
  if (isUtf8(bytes)) return named ?? 'text/plain'

  return 'application/octet-stream'
}

/** What the card draws for a recorded type; the name is the fallback for a type that says nothing useful. */
export const artifactKind = (mimeType: string, name: string): ArtifactKind => {
  if (mimeType.startsWith('image/')) return 'image'
  if (mimeType === 'application/pdf') return 'pdf'
  if (mimeType === 'text/markdown') return 'markdown'
  if (mimeType.startsWith('text/')) return 'text'
  if (mimeType === 'application/json' || mimeType === 'application/yaml' || mimeType === 'application/xml') {
    return 'text'
  }

  const extension = name.slice(name.lastIndexOf('.') + 1).toLowerCase()

  return extension === 'md' ? 'markdown' : 'other'
}

/** A label safe to store and to put in a `Content-Disposition`: no directories, no control characters. */
export const artifactName = (raw: string): string => {
  const base = raw.split(/[\\/]/).at(-1) ?? raw
  const cleaned = [...base]
    .filter((character) => {
      const code = character.codePointAt(0) ?? 0

      return code >= 0x20 && code !== 0x7f
    })
    .join('')
    .trim()

  return (cleaned === '' ? 'artifact' : cleaned).slice(0, ARTIFACT_NAME_LIMIT)
}

/** Refuses a blob over the cap before anything is stored, naming both numbers so the caller can shrink it. */
export const checkArtifactSize = (size: number): void => {
  if (size <= MAX_ARTIFACT_BYTES) return

  throw new AppError(
    `an artifact may hold at most ${String(MAX_ARTIFACT_BYTES / (1024 * 1024))} MiB, `
      + `and this one is ${(size / (1024 * 1024)).toFixed(1)} MiB`,
    { statusCode: 413, code: 'ARTIFACT_TOO_LARGE' },
  )
}
