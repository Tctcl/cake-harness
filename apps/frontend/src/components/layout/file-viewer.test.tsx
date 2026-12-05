import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import type { FilePreview } from '../../lib/files-api.ts'
import { FileViewer } from './file-viewer.tsx'

type TextPreview = Extract<FilePreview, { readonly kind: 'text' }>

const textFile = (path: string, lines: readonly string[], overrides: Partial<TextPreview> = {}): TextPreview => ({
  kind: 'text',
  path,
  size: lines.join('\n').length,
  mediaType: 'text/plain; charset=utf-8',
  lines,
  firstLine: 1,
  totalLines: lines.length,
  truncated: false,
  ...overrides,
})

/** The highlighted block, once the grammar has arrived: the attribute the viewer sets only then. */
const highlighted = (language: string): HTMLElement => {
  const node = document.querySelector(`[data-highlighted="${language}"]`)

  if (!(node instanceof HTMLElement)) throw new Error(`nothing highlighted as ${language} yet`)

  return node
}

const lineText = (number = 1): string | null | undefined =>
  document.querySelector(`[data-line="${String(number)}"] [data-line-text]`)?.textContent

describe('FileViewer', () => {
  it('highlights a TypeScript file once its grammar has loaded, keeping the line intact', async () => {
    render(
      <FileViewer
        preview={textFile('src/app.ts', ['export const app: number = 1', 'console.log(app)'])}
        currentLine={undefined}
      />,
    )

    // The text is on screen before the highlighter is: nothing waits for a download to be readable.
    expect(lineText(1)).toBe('export const app: number = 1')

    // A real grammar download under a full suite is slower than the default second a `waitFor` gives it.
    await waitFor(() => {
      expect(highlighted('typescript')).toBeInTheDocument()
    }, { timeout: 5000 })
    const block = highlighted('typescript')
    // `const` is its own coloured run, which is what "highlighted" means: the line is split into tokens, not wrapped once.
    const keyword = within(block).getAllByText('const')[0]
    expect(keyword).toBeDefined()
    expect(keyword?.getAttribute('style')).toContain('color')
    // …and the line still reads the way the file does, with its number in the gutter.
    expect(lineText(1)).toBe('export const app: number = 1')
    expect(lineText(2)).toBe('console.log(app)')
  })

  it('shows an unknown extension as plain text, with no highlighter and no note', async () => {
    render(<FileViewer preview={textFile('notes.weird', ['one thing'])} currentLine={undefined} />)
    // A turn of the event loop: a grammar must not be asked for at all, so nothing highlighted appears.
    await act(async () => undefined)

    expect(document.querySelector('[data-highlighted]')).toBeNull()
    expect(lineText(1)).toBe('one thing')
    expect(screen.queryByText(/Too large to highlight/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Source' })).toBeNull()
  })

  it('renders a Markdown file as a preview and toggles to its source', async () => {
    render(<FileViewer preview={textFile('README.md', ['# Cake', '', 'An agent harness.'])} currentLine={undefined} />)

    expect(await screen.findByRole('heading', { name: 'Cake' }, { timeout: 5000 })).toBeInTheDocument()
    expect(screen.getByText('An agent harness.')).toBeInTheDocument()
    expect(screen.queryByText('# Cake')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Source' }))

    expect(screen.queryByRole('heading', { name: 'Cake' })).toBeNull()
    expect(lineText(1)).toBe('# Cake')
    expect(screen.getByRole('button', { name: 'Source' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Preview' })).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(screen.getByRole('button', { name: 'Preview' }))

    expect(await screen.findByRole('heading', { name: 'Cake' }, { timeout: 5000 })).toBeInTheDocument()
  })

  it('opens a Markdown file on its source when a link named a line', () => {
    render(<FileViewer preview={textFile('doc.md', ['# Cake', '', 'text'])} currentLine={2} />)

    expect(screen.getByRole('button', { name: 'Source' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByRole('heading', { name: 'Cake' })).toBeNull()
    expect(document.querySelector('[data-line="2"]')).toHaveAttribute('aria-current', 'true')
  })

  it('falls back to plain text with a note when a file is too big to highlight', async () => {
    render(
      <FileViewer
        preview={textFile('big.ts', ['export const big = 1'], { size: 900 * 1024, totalLines: 40_000 })}
        currentLine={undefined}
      />,
    )
    await act(async () => undefined)

    expect(screen.getByText(/Too large to highlight/)).toHaveTextContent('900 KB')
    expect(document.querySelector('[data-highlighted]')).toBeNull()
    expect(lineText(1)).toBe('export const big = 1')
    // The range still says how long the file is, even though only the first lines are carried.
    expect(screen.getByText('40000 lines')).toBeInTheDocument()
  })

  it('numbers the lines from the first line the preview carries', () => {
    render(
      <FileViewer
        preview={textFile('a.ts', ['const late = 1'], { firstLine: 42, totalLines: 100, truncated: true })}
        currentLine={undefined}
      />,
    )

    expect(document.querySelector('[data-line="42"]')).toBeInTheDocument()
    expect(screen.getByText('lines 42–42 of 100')).toBeInTheDocument()
  })
})
