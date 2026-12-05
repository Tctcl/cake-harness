import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Artifact } from '../../lib/artifact-api.ts'
import { ArtifactCard } from './artifact-card.tsx'

const artifactOf = (overrides: Partial<Artifact> = {}): Artifact => ({
  id: 'artifact-1',
  name: 'build.png',
  mimeType: 'image/png',
  kind: 'image',
  size: 1300,
  callId: 'call-1',
  createdBy: 'agent',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
})

/** A stub that answers any fetch with empty text: only the image card is rendered here. */
const stubFetch = () => {
  const fetch = vi.fn(() => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve('') }))
  vi.stubGlobal('fetch', fetch)

  return fetch
}

afterEach(() => vi.unstubAllGlobals())

describe('ArtifactCard', () => {
  it('shows the name and size and previews an image from its own content URL', () => {
    const fetch = stubFetch()

    render(<ArtifactCard artifact={artifactOf()} />)

    expect(screen.getByText('build.png')).toBeInTheDocument()
    expect(screen.getByText('1.3 KiB')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'build.png' })).toHaveAttribute(
      'src',
      '/artifacts/artifact-1/content',
    )
    // The image is the bytes: no text preview is fetched for it.
    expect(fetch).not.toHaveBeenCalled()
  })

  it('downloads under the artifact’s own name, and offers a share', () => {
    stubFetch()

    render(<ArtifactCard artifact={artifactOf()} />)

    const download = screen.getByRole('link', { name: /Download/ })
    expect(download).toHaveAttribute('href', '/artifacts/artifact-1/content')
    expect(download).toHaveAttribute('download', 'build.png')
    expect(screen.getByRole('button', { name: 'Share build.png' })).toBeInTheDocument()
  })

  it('previews a text artifact as its own characters', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve('all checks passed') })),
    )

    render(
      <ArtifactCard
        artifact={artifactOf({ id: 'artifact-2', name: 'build.log', kind: 'text', mimeType: 'text/plain', size: 18 })}
      />,
    )

    expect(await screen.findByText('all checks passed')).toBeInTheDocument()
  })

  it('offers a PDF as a download instead of embedding it, and says nothing extra for a type it cannot draw', () => {
    stubFetch()

    const { unmount } = render(
      <ArtifactCard
        artifact={artifactOf({ id: 'a-pdf', name: 'report.pdf', kind: 'pdf', mimeType: 'application/pdf' })}
      />,
    )
    const pdf = screen.getByRole('link', { name: 'Download the PDF' })
    expect(pdf).toHaveAttribute('href', '/artifacts/a-pdf/content')
    // The route answers a PDF as an attachment, so the card offers the download rather than a tab that would be blank.
    expect(pdf).toHaveAttribute('download', 'report.pdf')
    unmount()

    render(<ArtifactCard artifact={artifactOf({ id: 'a-zip', name: 'bundle.zip', kind: 'other', mimeType: 'application/zip' })} />)
    expect(screen.getByText('bundle.zip')).toBeInTheDocument()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })
})
