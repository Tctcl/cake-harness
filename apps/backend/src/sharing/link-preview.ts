import type { PublicShare } from './api.js'

/**
 * The card a chat client draws for a share link.
 *
 * Crawlers do not run JavaScript, so these values end up in the HTML that `GET /s/:token` answers rather than in something
 * the app renders. Every value is derived from the public view alone — the scope has already removed what the link does not
 * show — so a preview can never say more than the page it describes.
 */
export interface SharePreview {
  readonly title: string
  readonly description: string
  /** Absolute URL of the card image. */
  readonly image: string
  /** Absolute URL of the page itself. */
  readonly url: string
}

/** The one static card, emitted from `apps/frontend/public/` and therefore reachable without a session. */
export const PREVIEW_IMAGE_PATH = '/og-image.png'

/** How much of the conversation a card shows. Discord and Slack both fold over roughly this much. */
export const DESCRIPTION_LIMIT = 200

export const FALLBACK_TITLES = { conversation: 'Shared conversation', artifact: 'Shared file' } as const

/** The markers `apps/frontend/index.html` wraps its site-wide defaults in, so a share page can replace them. */
export const SOCIAL_BLOCK_START = '<!-- social-meta:start -->'
export const SOCIAL_BLOCK_END = '<!-- social-meta:end -->'

/**
 * Escapes a value for use either in an attribute or as element text: the five characters that end a tag or an attribute
 * early. The ampersand goes first, or the escapes written after it would be escaped again.
 */
export const escapeHtml = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')

/** One line of text: a card has a single line for the description, whatever the transcript did. */
const oneLine = (value: string): string => value.replaceAll(/\s+/g, ' ').trim()

/** The text cut at `limit` code points, so a cut never splits a surrogate pair, with an ellipsis saying it was cut. */
const shortened = (value: string, limit: number): string => {
  const characters = [...value]
  if (characters.length <= limit) return value

  return `${characters.slice(0, limit - 1).join('').trimEnd()}…`
}

/** Bytes as a card can show them: no more precision than the difference between two files needs. */
const sizeLabel = (bytes: number): string => {
  if (bytes < 1024) return `${String(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`

  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** What a file is, in the words a description uses. The recorded type is the only thing this reads. */
const artifactLabel = (mimeType: string): string => {
  const type = mimeType.toLowerCase()
  if (type.startsWith('image/')) return 'An image'
  if (type === 'application/pdf') return 'A PDF'
  if (type === 'text/markdown') return 'A Markdown document'
  if (type.startsWith('text/')) return 'A text file'

  return 'A file'
}

/** The first thing the conversation says, in one line, cut at the card's limit. */
const excerptOf = (share: Extract<PublicShare, { kind: 'conversation' }>): string => {
  for (const message of share.messages) {
    const text = oneLine(message.text)
    if (text !== '') return shortened(text, DESCRIPTION_LIMIT)
  }

  return 'A conversation shared with a Cake link.'
}

/**
 * The card for one share and one token.
 *
 * The title is the conversation's or the file's own name, and its fallback is the generic one, never the project or the
 * agent: those are the owner's business and the link does not show them. The description is built from the conversation's
 * words — the part every link always carries — or from a file's type and size, so a part the scope left out can never
 * arrive by card. An image artifact is its own card; everything else gets the static one.
 */
export const previewOf = (share: PublicShare, origin: string, token: string): SharePreview => {
  const url = `${origin}/s/${encodeURIComponent(token)}`

  if (share.kind === 'artifact') {
    const name = oneLine(share.name)

    return {
      title: name === '' ? FALLBACK_TITLES.artifact : name,
      description: `${artifactLabel(share.mimeType)} shared with a Cake link (${sizeLabel(share.size)}).`,
      image: share.mimeType.toLowerCase().startsWith('image/') ? `${url}/content` : `${origin}${PREVIEW_IMAGE_PATH}`,
      url,
    }
  }

  const name = share.title === null ? '' : oneLine(share.title)

  return {
    title: name === '' ? FALLBACK_TITLES.conversation : name,
    description: excerptOf(share),
    image: `${origin}${PREVIEW_IMAGE_PATH}`,
    url,
  }
}

/**
 * The tags, as the string that replaces the site-wide block. The `<title>` and the description are part of it because the
 * card and the browser tab have to agree on what the page is.
 */
export const shareHead = (preview: SharePreview): string => {
  const title = escapeHtml(preview.title)
  const description = escapeHtml(preview.description)

  return [
    `<title>${title}</title>`,
    `<meta name="description" content="${description}" />`,
    '<meta property="og:type" content="website" />',
    '<meta property="og:site_name" content="Cake" />',
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description" content="${description}" />`,
    `<meta property="og:url" content="${escapeHtml(preview.url)}" />`,
    `<meta property="og:image" content="${escapeHtml(preview.image)}" />`,
    '<meta name="twitter:card" content="summary_large_image" />',
  ].join('\n')
}

/**
 * The built page with `head` in place of its site-wide block.
 *
 * `apps/frontend/index.html` marks the block it wants replaced, so a share page holds one `og:title` rather than the app's
 * and the share's (crawlers take the first). A page without the markers — an older build — has the tags inserted before
 * `</head>` instead, which still answers a crawler correctly.
 */
export const withHead = (document: string, head: string): string => {
  const start = document.indexOf(SOCIAL_BLOCK_START)
  const end = document.indexOf(SOCIAL_BLOCK_END)
  if (start !== -1 && end > start) {
    // Keep the page's own indentation: the block is indented in `<head>`, and tags flush against column zero are hard to
    // read in view-source next to everything around them.
    const lineStart = document.lastIndexOf('\n', start) + 1
    const before = document.slice(lineStart, start)
    const padding = before.trim() === '' ? before : ''

    return `${document.slice(0, start)}${head.replaceAll('\n', `\n${padding}`)}\n${document.slice(end + SOCIAL_BLOCK_END.length)}`
  }

  const closing = document.indexOf('</head>')

  return closing === -1 ? `${document}${head}` : `${document.slice(0, closing)}${head}\n${document.slice(closing)}`
}
