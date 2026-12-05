import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { PublicShare } from '../../lib/share-api.ts'
import { SharePage } from './share-page.tsx'

const stubFetch = (body: unknown, ok = true, text = '') => {
  const fetch = vi.fn((input: RequestInfo | URL) =>
    Promise.resolve({
      requested: String(input),
      ok,
      status: ok ? 200 : 404,
      json: () => Promise.resolve(body),
      text: () => Promise.resolve(text),
    }),
  )
  vi.stubGlobal('fetch', fetch)

  return fetch
}

const conversation: PublicShare = {
  kind: 'conversation',
  title: 'Build the thing',
  messages: [
    { id: 1, role: 'user', text: 'Look at the build' },
    { id: 2, role: 'assistant', text: 'It failed.' },
  ],
  truncated: false,
}

/** A token of the shape minting produces: 43 base64url characters, one letter for each case below. */
const tokenOf = (letter: string): string => letter.repeat(43)

afterEach(() => vi.unstubAllGlobals())

describe('SharePage', () => {
  it('reads the shared conversation from its token and draws only those messages', async () => {
    const fetch = stubFetch(conversation)

    render(<SharePage token={tokenOf('A')} />)

    expect(await screen.findByText('Build the thing')).toBeInTheDocument()
    expect(screen.getByText('Look at the build')).toBeInTheDocument()
    expect(screen.getByText('It failed.')).toBeInTheDocument()
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(String(fetch.mock.calls[0]?.[0])).toContain('/s/')
    // A share is a document: nothing here navigates into the app or names the project.
    expect(screen.queryByRole('link', { name: /Cake/ })).not.toBeInTheDocument()
  })

  it('says nothing is there for a link that was revoked, expired or never existed', async () => {
    stubFetch({ error: { code: 'SHARE_NOT_FOUND', message: 'gone' } }, false)

    render(<SharePage token={tokenOf('B')} />)

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This link does not work. It was revoked, it expired, or it never existed.',
    )
    expect(screen.queryByText('Build the thing')).not.toBeInTheDocument()
  })

  it('shows an artifact with its size and a download under its own token', async () => {
    stubFetch({ kind: 'artifact', name: 'build.png', mimeType: 'image/apng', size: 2048, createdAt: '2026-01-01T00:00:00.000Z' })

    render(<SharePage token={tokenOf('C')} />)

    expect(await screen.findByText('build.png')).toBeInTheDocument()
    expect(screen.getByText('2.0 KiB')).toBeInTheDocument()
    const download = screen.getByRole('link', { name: /Download/ })
    expect(download).toHaveAttribute('href', `/s/${tokenOf('C')}/content`)
    await waitFor(() => expect(download).toHaveAttribute('download', 'build.png'))
  })

  it('draws a tool call under the answer that made it, and the files under the conversation', async () => {
    stubFetch({
      ...conversation,
      tools: [
        {
          entryId: 2,
          name: 'bash',
          arguments: '{"command":"pnpm build"}',
          result: 'error TS2304',
          status: 'error',
          truncated: false,
        },
      ],
      artifacts: [
        {
          id: '5d4e3f60-7b8c-4d1e-9f2a-3b4c5d6e7f80',
          name: 'build.png',
          mimeType: 'image/png',
          size: 2048,
          kind: 'image',
        },
      ],
    })

    render(<SharePage token={tokenOf('E')} />)

    expect(await screen.findByText(/Tool call · bash · error/)).toBeInTheDocument()
    expect(screen.getByText('error TS2304')).toBeInTheDocument()
    // The file is fetched under this link's token, and only while the scope includes it.
    expect(screen.getByRole('link', { name: 'build.png' })).toHaveAttribute(
      'href',
      `/s/${tokenOf('E')}/artifacts/5d4e3f60-7b8c-4d1e-9f2a-3b4c5d6e7f80/content`,
    )
    expect(screen.getByText('2.0 KiB')).toBeInTheDocument()
  })

  it('draws a sub agent’s own transcript when the link carries one', async () => {
    stubFetch({
      ...conversation,
      subagents: [
        { name: 'Reviewer', status: 'done', messages: [{ id: 9, role: 'assistant', text: 'Looks fine to me.' }] },
      ],
    })

    render(<SharePage token={tokenOf('F')} />)

    expect(await screen.findByText('Reviewer · done')).toBeInTheDocument()
    expect(screen.getByText('Looks fine to me.')).toBeInTheDocument()
  })

  it('draws nothing the link did not carry: no files, no sub agents, no tool calls', async () => {
    stubFetch(conversation)

    render(<SharePage token={tokenOf('G')} />)

    expect(await screen.findByText('Build the thing')).toBeInTheDocument()
    expect(screen.queryByText('Files')).not.toBeInTheDocument()
    expect(screen.queryByText('Sub agents')).not.toBeInTheDocument()
    expect(screen.queryByText(/Tool call/)).not.toBeInTheDocument()
  })

  it('offers a PDF as a download, because a sandboxed page cannot draw one everywhere', async () => {
    stubFetch({
      kind: 'artifact',
      name: 'report.pdf',
      mimeType: 'application/pdf',
      size: 100,
      createdAt: '2026-01-01T00:00:00.000Z',
    })

    render(<SharePage token={tokenOf('D')} />)

    const download = await screen.findByRole('link', { name: 'download report.pdf' })

    expect(download).toHaveAttribute('href', `/s/${tokenOf('D')}/content`)
    expect(download).toHaveAttribute('download', 'report.pdf')
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })

  it('shows a shared HTML file as its source text, never as a document of this origin', async () => {
    stubFetch(
      {
        kind: 'artifact',
        name: 'report.html',
        mimeType: 'text/html',
        size: 41,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      true,
      '<h1>Hello</h1><script>alert(1)</script>',
    )

    render(<SharePage token={tokenOf('H')} />)

    const source = await screen.findByText('<h1>Hello</h1><script>alert(1)</script>')

    // The file's own text, in a `pre`: nothing in it became part of this page.
    expect(source.tagName).toBe('PRE')
    expect(screen.queryByRole('heading', { name: 'Hello' })).not.toBeInTheDocument()
  })
})
