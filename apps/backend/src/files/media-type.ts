import { sniffImage } from '../capabilities/render.js'

/**
 * What a file is, decided by its bytes rather than by its name. A `.png` a tool exported as JPEG, a `.log` that is
 * really a zip, an extension that is simply wrong: the name says what someone wanted, the magic bytes say what arrived.
 *
 * The preview and the download route both need this answer, and both must give the same one, so it lives here rather
 * than in either of them.
 */
export type FileContentKind = 'text' | 'image' | 'pdf' | 'binary'

export interface DetectedContent {
  readonly kind: FileContentKind
  /** What to send in `Content-Type`. Text is UTF-8; an unknown binary is `application/octet-stream`. */
  readonly mediaType: string
}

const OCTET_STREAM = 'application/octet-stream'
const PDF_MAGIC = '%PDF-'
/** A byte no UTF-8 text file contains; the classic `file(1)` binary tell, and it survives a truncated read. */
const NUL = 0x00
/** Enough of the head to hold every magic number here and the opening tag of an SVG. */
const SNIFF_BYTES = 8 * 1024

const startsWithAscii = (bytes: Uint8Array, magic: string): boolean => {
  if (bytes.length < magic.length) return false

  return [...magic].every((character, index) => bytes[index] === character.charCodeAt(0))
}

/** An SVG is text, so it is recognised by its opening tag, not by magic bytes; XML declarations and comments precede it. */
const looksLikeSvg = (bytes: Uint8Array): boolean => {
  const head = new TextDecoder().decode(bytes.subarray(0, SNIFF_BYTES)).trimStart()

  return head.startsWith('<') && /<svg[\s>]/i.test(head)
}

const isText = (bytes: Uint8Array): boolean => {
  if (bytes.includes(NUL)) return false

  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)

    return true
  } catch {
    // Invalid UTF-8 in a file the workspace calls text is a binary file with a misleading name, not a decode error.
    return false
  }
}

/**
 * Classify the bytes. Passing only a head is enough for the media type; whether the whole file decodes as UTF-8 is only
 * known from all of it, so the preview hands the whole file and the download route hands what it read first.
 */
export const detectContent = (bytes: Uint8Array): DetectedContent => {
  const image = sniffImage(bytes)
  if (image !== undefined) return { kind: 'image', mediaType: image }

  if (startsWithAscii(bytes, PDF_MAGIC)) return { kind: 'pdf', mediaType: 'application/pdf' }
  if (looksLikeSvg(bytes)) return { kind: 'image', mediaType: 'image/svg+xml' }
  if (isText(bytes)) return { kind: 'text', mediaType: 'text/plain; charset=utf-8' }

  return { kind: 'binary', mediaType: OCTET_STREAM }
}

/**
 * What the browser may render inline. Everything else is an attachment with an opaque type: an `.html` or `.svg` in a
 * workspace served inline from the app's own origin would run as the app, which is the one thing this route must not
 * allow.
 */
export const isInlineSafe = (detected: DetectedContent): boolean =>
  detected.kind === 'text' || detected.mediaType === 'application/pdf' || detected.mediaType === 'image/svg+xml'
    || detected.mediaType.startsWith('image/')
