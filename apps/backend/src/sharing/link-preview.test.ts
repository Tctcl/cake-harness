import { describe, expect, it } from 'vitest'

import type { PublicShare } from './api.js'
import {
  DESCRIPTION_LIMIT,
  FALLBACK_TITLES,
  PREVIEW_IMAGE_PATH,
  escapeHtml,
  previewOf,
  shareHead,
  withHead,
} from './link-preview.js'

const ORIGIN = 'https://cake.example.test'
const TOKEN = 'A'.repeat(43)

const conversationOf = (overrides: Partial<Extract<PublicShare, { kind: 'conversation' }>> = {}): PublicShare => ({
  kind: 'conversation',
  title: 'Build the thing',
  messages: [
    { id: 1, role: 'user', text: 'Look at the build' },
    { id: 2, role: 'assistant', text: 'It failed.' },
  ],
  truncated: false,
  ...overrides,
})

const artifactOf = (overrides: Partial<Extract<PublicShare, { kind: 'artifact' }>> = {}): PublicShare => ({
  kind: 'artifact',
  name: 'build.png',
  mimeType: 'image/png',
  size: 1024,
  createdAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
})

describe('a share link preview', () => {
  it('uses the conversation title and the first words of the conversation', () => {
    const preview = previewOf(conversationOf(), ORIGIN, TOKEN)

    expect(preview).toEqual({
      title: 'Build the thing',
      description: 'Look at the build',
      image: `${ORIGIN}${PREVIEW_IMAGE_PATH}`,
      url: `${ORIGIN}/s/${TOKEN}`,
    })
  })

  it('falls back to a generic title rather than naming anything the link does not show', () => {
    expect(previewOf(conversationOf({ title: null }), ORIGIN, TOKEN).title).toBe(
      FALLBACK_TITLES.conversation,
    )
    expect(previewOf(conversationOf({ title: '   ' }), ORIGIN, TOKEN).title).toBe(
      FALLBACK_TITLES.conversation,
    )
    expect(previewOf(artifactOf({ name: '' }), ORIGIN, TOKEN).title).toBe(FALLBACK_TITLES.artifact)
  })

  it('cuts the description at the card limit, on one line, at a code point boundary', () => {
    const text = `first line\nsecond   line ${'😀'.repeat(400)}`
    const description = previewOf(
      conversationOf({ messages: [{ id: 1, role: 'user', text }] }),
      ORIGIN,
      TOKEN,
    ).description

    expect(description.startsWith('first line second line ')).toBe(true)
    expect(description).not.toContain('\n')
    expect([...description]).toHaveLength(DESCRIPTION_LIMIT)
    expect(description.endsWith('…')).toBe(true)
    // No lone surrogate: a cut inside an emoji would produce one.
    expect(description).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
  })

  it('describes a file by its type and size, and makes an image its own card', () => {
    const image = previewOf(artifactOf(), ORIGIN, TOKEN)
    expect(image.description).toBe('An image shared with a Cake link (1.0 KB).')
    expect(image.image).toBe(`${ORIGIN}/s/${TOKEN}/content`)

    const text = previewOf(artifactOf({ name: 'build.log', mimeType: 'text/plain', size: 42 }), ORIGIN, TOKEN)
    expect(text.description).toBe('A text file shared with a Cake link (42 B).')
    expect(text.image).toBe(`${ORIGIN}${PREVIEW_IMAGE_PATH}`)
  })

  it('escapes every value it puts in an attribute', () => {
    const preview = previewOf(
      conversationOf({
        title: `Build "v2" <script>alert('x')</script> & more`,
        messages: [{ id: 1, role: 'user', text: 'a < b & c > d' }],
      }),
      ORIGIN,
      TOKEN,
    )
    const head = shareHead(preview)

    expect(head).toContain('&quot;v2&quot;')
    expect(head).toContain('&lt;script&gt;')
    expect(head).toContain('&amp; more')
    expect(head).toContain('&#39;')
    expect(head).not.toContain('<script>')
    expect(escapeHtml('<b>&</b>')).toBe('&lt;b&gt;&amp;&lt;/b&gt;')
  })

  it('replaces the site-wide block, and falls back to inserting before the head ends', () => {
    const document = [
      '<html><head>',
      '  <!-- social-meta:start -->',
      '  <title>Cake</title>',
      '  <meta property="og:title" content="Cake" />',
      '  <!-- social-meta:end -->',
      '</head><body></body></html>',
    ].join('\n')

    const replaced = withHead(document, '<title>Share</title>')

    expect(replaced).toContain('<title>Share</title>')
    expect(replaced).not.toContain('<title>Cake</title>')
    expect(replaced).not.toContain('social-meta')
    expect(replaced).toContain('</head><body>')

    const plain = withHead('<html><head><title>Cake</title></head></html>', '<title>Share</title>')

    expect(plain).toContain('<title>Cake</title><title>Share</title>\n</head>')
  })
})
