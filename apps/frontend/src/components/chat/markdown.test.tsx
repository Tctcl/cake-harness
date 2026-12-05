import { render, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { Markdown } from './markdown.tsx'

/** The `<code>` of a fenced block: the element Streamdown paints and the highlighter splits into tokens. */
const fence = (): HTMLElement | null => document.querySelector('pre code')

describe('Markdown', () => {
  it('highlights a fenced code block with the same highlighter the files tab uses', async () => {
    render(<Markdown text={'```ts\nexport const answer: number = 42\n```'} />)

    // The fence's own text, trailing newline included: highlighting adds colour and nothing else.
    expect(fence()?.textContent).toBe('export const answer: number = 42\n')

    // The grammar is a lazy download: the block is readable before it arrives and split into coloured runs after.
    // A real grammar download under a full suite is slower than the default second a `waitFor` gives it.
    await waitFor(() => {
      expect(fence()?.querySelectorAll('span').length ?? 0).toBeGreaterThan(1)
    }, { timeout: 5000 })
    const keyword = Array.from(fence()?.querySelectorAll('span') ?? []).find(
      (node) => node.textContent === 'const',
    )
    expect(keyword?.getAttribute('style')).toContain('color')
    // Colour is presentation only: the code still reads, and copies, as the text that was written.
    expect(fence()?.textContent).toBe('export const answer: number = 42\n')
  })

  it('leaves inline code as Streamdown paints it', async () => {
    render(<Markdown text={'run `pnpm test` first'} />)

    const inline = await waitFor(() => {
      const node = document.querySelector('code[data-streamdown="inline-code"]')
      if (node === null) throw new Error('no inline code yet')

      return node
    })
    expect(inline).toHaveClass('bg-muted')
    expect(inline).toHaveTextContent('pnpm test')
  })

  it('leaves a fence with no language as plain text', async () => {
    render(<Markdown text={'```\njust words\n```'} />)
    await waitFor(() => {
      expect(fence()?.textContent).toBe('just words\n')
    })
    expect(fence()?.querySelectorAll('span').length ?? 0).toBe(0)
  })
})
