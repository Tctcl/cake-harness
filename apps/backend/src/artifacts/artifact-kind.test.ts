import { describe, expect, it } from 'vitest'

import { AppError } from '../errors.js'
import {
  artifactKind,
  artifactMimeType,
  artifactName,
  checkArtifactSize,
  MAX_ARTIFACT_BYTES,
} from './artifact-kind.js'

const bytes = (...values: number[]): Uint8Array => new Uint8Array(values)
const png = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0)
const text = new TextEncoder().encode('# Report\n\nAll good.\n')

describe('artifactMimeType', () => {
  it('believes the signature over the extension, so a PNG named otherwise still previews', () => {
    expect(artifactMimeType('report.txt', png)).toBe('image/png')
    expect(artifactKind(artifactMimeType('report.txt', png), 'report.txt')).toBe('image')
  })

  it('takes the extension for the formats the browser draws from it', () => {
    expect(artifactMimeType('notes.md', text)).toBe('text/markdown')
    expect(artifactMimeType('data.json', new TextEncoder().encode('{"a":1}'))).toBe('application/json')
    expect(artifactMimeType('archive.tar', bytes(0x1f, 0x8b))).toBe('application/x-tar')
  })

  it('falls back to text when the bytes decode, and to an opaque download when they do not', () => {
    expect(artifactMimeType('README', text)).toBe('text/plain')
    expect(artifactMimeType('blob.bin', bytes(0xff, 0xfe, 0x00, 0x01))).toBe('application/octet-stream')
  })
})

describe('artifactKind', () => {
  it('groups what a card can draw without fetching something clever', () => {
    expect(artifactKind('image/png', 'shot.png')).toBe('image')
    expect(artifactKind('application/pdf', 'report.pdf')).toBe('pdf')
    expect(artifactKind('text/markdown', 'notes.md')).toBe('markdown')
    expect(artifactKind('text/csv', 'rows.csv')).toBe('text')
    expect(artifactKind('application/zip', 'bundle.zip')).toBe('other')
  })
})

describe('artifactName', () => {
  it('keeps a label, not a path', () => {
    expect(artifactName('/home/dev/workspace/reports/build.png')).toBe('build.png')
    expect(artifactName('C:\\workspace\\a.txt')).toBe('a.txt')
    expect(artifactName('  report\u0000.md  ')).toBe('report.md')
    expect(artifactName('   ')).toBe('artifact')
    expect(artifactName('a'.repeat(400))).toHaveLength(200)
  })
})

describe('checkArtifactSize', () => {
  it('accepts the cap and refuses one byte more, naming both numbers', () => {
    expect(() => checkArtifactSize(MAX_ARTIFACT_BYTES)).not.toThrow()

    const failure = (() => {
      try {
        checkArtifactSize(MAX_ARTIFACT_BYTES + 1)

        return undefined
      } catch (error) {
        return error
      }
    })()

    expect(failure).toBeInstanceOf(AppError)
    expect((failure as AppError).code).toBe('ARTIFACT_TOO_LARGE')
    expect((failure as AppError).statusCode).toBe(413)
    expect((failure as AppError).message).toContain('25 MiB')
    expect((failure as AppError).message).toContain('25.0 MiB')
  })
})
