import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { DirectoryPage, FilePreview } from '../../lib/files-api.ts'
import { FilesPanel } from './files-panel.tsx'

const ENVIRONMENT_ID = '2f1c1f9e-3f6d-4b0a-9d1e-1a2b3c4d5e6f'
/** Not the default `/home/dev/workspace`, so a copy built from the wrong root is visible in the assertion. */
const ENVIRONMENT_FOLDER = '/srv/work'
const ROOT = '.'

const entry = (name: string, kind: 'file' | 'directory' | 'symlink', size = 12) => ({
  name,
  path: name,
  kind,
  size,
  mtimeMs: 1_700_000_000_000,
})

const pages: Record<string, DirectoryPage> = {
  [ROOT]: {
    path: ROOT,
    done: true,
    entries: [
      entry('src', 'directory', 0),
      entry('README.md', 'file', 120),
      entry('shot.png', 'file', 2048),
      entry('report.pdf', 'file', 900),
    ],
  },
  src: {
    path: 'src',
    done: true,
    entries: [entry('src/app.ts', 'file', 340)],
  },
}

const previews: Record<string, FilePreview> = {
  'README.md': {
    kind: 'text',
    path: 'README.md',
    size: 120,
    mediaType: 'text/plain; charset=utf-8',
    lines: ['# Cake', '', 'An agent harness.'],
    firstLine: 1,
    totalLines: 3,
    truncated: false,
  },
  'src/app.ts': {
    kind: 'text',
    path: 'src/app.ts',
    size: 340,
    mediaType: 'text/plain; charset=utf-8',
    lines: ['export const app = 1'],
    firstLine: 1,
    totalLines: 1,
    truncated: false,
  },
  'shot.png': { kind: 'image', path: 'shot.png', size: 2048, mediaType: 'image/png' },
  'report.pdf': { kind: 'pdf', path: 'report.pdf', size: 900, mediaType: 'application/pdf' },
}

const json = (body: unknown, status = 200) =>
  Promise.resolve({ status, ok: status < 400, json: () => Promise.resolve(body) } as Response)

/** The whole surface the panel talks to: one directory page per path, one preview per path, and the git markers. */
const stubBackend = (overrides: { readonly failList?: string } = {}) => {
  const asked: string[] = []
  const stub = vi.fn((input: string | URL | Request) => {
    const url = new URL(String(input), 'http://localhost')
    const path = url.searchParams.get('path') ?? ROOT
    asked.push(url.pathname + url.search)

    if (url.pathname === `/environments/${ENVIRONMENT_ID}`) {
      return json({ id: ENVIRONMENT_ID, name: 'Test', folder: ENVIRONMENT_FOLDER })
    }
    if (url.pathname.endsWith('/git-status')) return json({ statuses: { 'src/app.ts': 'M', 'README.md': '?' } })
    if (url.pathname.endsWith('/content')) {
      const preview = previews[path]

      return preview === undefined ? json({ error: { code: 'FILE_NOT_FOUND', message: 'no' } }, 404) : json(preview)
    }
    if (overrides.failList === path) return json({ error: { code: 'FILE_UNREADABLE', message: 'the daemon is gone' } }, 502)

    return json(pages[path] ?? { path, done: true, entries: [] })
  })

  return { stub, asked }
}

const renderPanel = (target?: { path: string; line?: number; nonce: number }) =>
  render(<FilesPanel environmentId={ENVIRONMENT_ID} target={target ?? null} />)

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('FilesPanel', () => {
  it('lists the workspace root as a tree, with git markers', async () => {
    const { stub } = stubBackend()
    vi.stubGlobal('fetch', stub)
    renderPanel()

    const tree = await screen.findByRole('tree', { name: 'Workspace files' })
    expect(within(tree).getByRole('treeitem', { name: /src/ })).toHaveAttribute('aria-expanded', 'false')
    expect(within(tree).getByRole('treeitem', { name: /README\.md/ })).toBeInTheDocument()
    await waitFor(() => {
      expect(within(tree).getByTitle('untracked')).toHaveTextContent('?')
    })
  })

  it('opens a folder on click and previews a file into the pane', async () => {
    const { stub, asked } = stubBackend()
    vi.stubGlobal('fetch', stub)
    renderPanel()

    fireEvent.click(await screen.findByRole('treeitem', { name: /src/ }))
    const file = await screen.findByRole('treeitem', { name: /app\.ts/ })
    fireEvent.click(file)

    await screen.findByText('export const app = 1')
    expect(asked.some((url) => url.includes('/content?') && url.includes('path=src%2Fapp.ts'))).toBe(true)
    expect(file).toHaveAttribute('aria-selected', 'true')
    // The viewer's highlighter is loaded lazily, so the tokens arrive after the text does.
    await waitFor(() => {
      expect(document.querySelector('[data-highlighted="typescript"]')).toBeInTheDocument()
    }, { timeout: 5000 })
  })

  it('previews a Markdown file rendered, and keeps its source one press away', async () => {
    const { stub } = stubBackend()
    vi.stubGlobal('fetch', stub)
    renderPanel()

    fireEvent.click(await screen.findByRole('treeitem', { name: /README\.md/ }))

    expect(await screen.findByRole('heading', { name: 'Cake' }, { timeout: 5000 })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Source' }))

    expect(document.querySelector('[data-line="1"] [data-line-text]')).toHaveTextContent('# Cake')
  })

  it('renders an image preview through the raw URL rather than inline bytes', async () => {
    const { stub } = stubBackend()
    vi.stubGlobal('fetch', stub)
    renderPanel()

    const tree = await screen.findByRole('tree', { name: 'Workspace files' })
    fireEvent.click(within(tree).getByRole('treeitem', { name: /shot\.png/ }))

    const image = await screen.findByRole('img', { name: 'shot.png' })
    expect(image).toHaveAttribute(
      'src',
      `/environments/${ENVIRONMENT_ID}/files/raw?path=shot.png`,
    )
  })

  it('previews a PDF as a download rather than a frame the sandbox would leave blank', async () => {
    const { stub } = stubBackend()
    vi.stubGlobal('fetch', stub)
    renderPanel()

    const tree = await screen.findByRole('tree', { name: 'Workspace files' })
    fireEvent.click(within(tree).getByRole('treeitem', { name: /report\.pdf/ }))

    expect(await screen.findByText('A PDF is served as a download rather than drawn here.')).toBeInTheDocument()
    expect(screen.queryByTitle('report.pdf')).toBeNull()
    expect(screen.getByRole('link', { name: 'Download' })).toHaveAttribute(
      'href',
      `/environments/${ENVIRONMENT_ID}/files/raw?path=report.pdf&download=true`,
    )
  })

  it('reveals the path and line a link named, opening the folders on the way', async () => {
    const { stub } = stubBackend()
    vi.stubGlobal('fetch', stub)
    renderPanel({ path: 'src/app.ts', line: 1, nonce: 1 })

    const line = await screen.findByText('export const app = 1')
    expect(line.closest('[data-line="1"]')).toHaveAttribute('aria-current', 'true')
  })

  it('filters the loaded tree, keeping the ancestors of a match', async () => {
    const { stub } = stubBackend()
    vi.stubGlobal('fetch', stub)
    renderPanel()

    await screen.findByRole('treeitem', { name: /README\.md/ })
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter files' }), { target: { value: 'read' } })

    await waitFor(() => {
      expect(screen.queryByRole('treeitem', { name: /shot\.png/ })).toBeNull()
    })
    expect(screen.getByRole('treeitem', { name: /README\.md/ })).toBeInTheDocument()
  })

  it('reports a folder that failed to load instead of showing an empty tree', async () => {
    const { stub } = stubBackend({ failList: ROOT })
    vi.stubGlobal('fetch', stub)
    renderPanel()

    expect(await screen.findByRole('alert')).toHaveTextContent('the daemon is gone')
  })

  it('copies the absolute path of a file under the environment folder it browsed', async () => {
    const { stub } = stubBackend()
    const writeText = vi.fn(() => Promise.resolve())
    vi.stubGlobal('fetch', stub)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    renderPanel()

    fireEvent.click(await screen.findByRole('treeitem', { name: /README\.md/ }))
    // The folder is the panel's own read; a copy before it lands would name the default root instead.
    await act(async () => undefined)
    fireEvent.click(await screen.findByRole('button', { name: 'Copy path' }))

    expect(writeText).toHaveBeenCalledWith(`${ENVIRONMENT_FOLDER}/README.md`)
  })
})
