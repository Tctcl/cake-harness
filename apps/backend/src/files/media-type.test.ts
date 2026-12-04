import { Buffer } from 'node:buffer'

import { describe, expect, it } from 'vitest'

import { detectContent, isInlineSafe } from './media-type.js'

const bytes = (...values: readonly number[]): Uint8Array => Buffer.from(values)

describe('detectContent', () => {
  it('reads an image from its magic bytes, whatever the file is called', () => {
    expect(detectContent(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toEqual({
      kind: 'image',
      mediaType: 'image/png',
    })
    expect(detectContent(bytes(0xff, 0xd8, 0xff, 0xe0))).toEqual({ kind: 'image', mediaType: 'image/jpeg' })
  })

  it('recognises a PDF and an SVG', () => {
    expect(detectContent(bytes(0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37))).toEqual({
      kind: 'pdf',
      mediaType: 'application/pdf',
    })
    expect(detectContent(Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>'))).toEqual({
      kind: 'image',
      mediaType: 'image/svg+xml',
    })
  })

  it('treats a NUL byte or invalid UTF-8 as binary, not as a badly decoded text file', () => {
    expect(detectContent(Buffer.from('a\u0000b'))).toEqual({ kind: 'binary', mediaType: 'application/octet-stream' })
    expect(detectContent(bytes(0x61, 0xff, 0x62))).toEqual({ kind: 'binary', mediaType: 'application/octet-stream' })
  })

  it('answers UTF-8 text for everything else, including an empty file', () => {
    expect(detectContent(Buffer.from('hello\n'))).toEqual({ kind: 'text', mediaType: 'text/plain; charset=utf-8' })
    expect(detectContent(bytes()).kind).toBe('text')
  })
})

describe('isInlineSafe', () => {
  it('lets the browser render text, images and PDFs, and nothing else', () => {
    expect(isInlineSafe({ kind: 'text', mediaType: 'text/plain; charset=utf-8' })).toBe(true)
    expect(isInlineSafe({ kind: 'image', mediaType: 'image/png' })).toBe(true)
    expect(isInlineSafe({ kind: 'pdf', mediaType: 'application/pdf' })).toBe(true)
    // A page served inline from the app's own origin would run as the app.
    expect(isInlineSafe({ kind: 'binary', mediaType: 'application/octet-stream' })).toBe(false)
  })
})
