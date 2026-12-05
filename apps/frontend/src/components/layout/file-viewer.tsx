/**
 * The files tab's preview of one text file: a Markdown file renders and can be switched to its source, a code file
 * is highlighted by its name with line numbers beside it, and anything else — or a file too big to be worth
 * colouring — is plain text.
 *
 * The pane never widens: a long line scrolls horizontally inside it, and a deep link's line is scrolled to once, when
 * the file it names arrives.
 */
import { useRef, useState } from 'react'

import type { FilePreview } from '../../lib/files-api.ts'
import { formatSize } from '../../lib/files-api.ts'
import { isMarkdownPath, languageOfPath } from '../../lib/highlight.ts'
import { Markdown } from '../chat/markdown.tsx'
import { Button } from '../ui/button.tsx'
import { LineTokens, useHighlightedLines } from '../ui/highlighted-code.tsx'

/**
 * Past these, the file is shown as plain text: colouring a 20,000-line file costs more than the colours are worth and
 * would make the pane feel as if it hung. The backend stops a preview at 2000 lines anyway, so this guards against the
 * file, not against what is on screen.
 */
const HIGHLIGHT_MAX_BYTES = 500 * 1024
const HIGHLIGHT_MAX_LINES = 10_000

type TextPreview = Extract<FilePreview, { readonly kind: 'text' }>

type ViewMode = 'preview' | 'source'

/**
 * Where a file opens: a Markdown file shows what it says, unless a link named a line, in which case it opens on the
 * source the line is in.
 */
const openingMode = (path: string, line: number | undefined): ViewMode =>
  isMarkdownPath(path) && line === undefined ? 'preview' : 'source'

export function FileViewer({ preview, currentLine }: { preview: TextPreview; currentLine: number | undefined }) {
  // The chosen mode belongs to one read of one file: a new preview (a second click on the same link included) falls
  // back to that file's opening mode instead of keeping a choice made about a file that is no longer on screen.
  const [chosen, setChosen] = useState<{ readonly preview: TextPreview; readonly mode: ViewMode } | null>(null)
  const mode = chosen !== null && chosen.preview === preview ? chosen.mode : openingMode(preview.path, currentLine)
  const text = preview.lines.join('\n')
  const language = languageOfPath(preview.path)
  const oversized = preview.size > HIGHLIGHT_MAX_BYTES || preview.totalLines > HIGHLIGHT_MAX_LINES
  // Empty on purpose when the file is too big: the hook must not start a grammar download it will never use.
  const tokens = useHighlightedLines(oversized ? '' : text, oversized ? null : language)
  // One scroll per reveal: a ref, not state, because the row's own callback is what reads it. It remembers which read
  // it scrolled, so a fresh preview of the same file scrolls again and a redraw of the same one does not.
  const scrolledTo = useRef<{ readonly preview: TextPreview; readonly key: string } | null>(null)

  const anchor = (number: number) => (node: HTMLDivElement | null) => {
    if (node === null || currentLine !== number) return
    const key = `${preview.path}:${String(number)}`
    if (scrolledTo.current?.preview === preview && scrolledTo.current.key === key) return
    scrolledTo.current = { preview, key }
    // jsdom has no layout, so the call is optional: a test asserts the row, not the scroll.
    node.scrollIntoView?.({ block: 'center' })
  }

  const first = preview.firstLine
  const last = first + preview.lines.length - 1
  const range = preview.truncated
    ? `lines ${String(first)}–${String(last)} of ${String(preview.totalLines)}`
    : `${String(preview.totalLines)} ${preview.totalLines === 1 ? 'line' : 'lines'}`

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 pb-1">
        <p className="min-w-0 flex-1 text-xs text-muted-foreground">{range}</p>
        {isMarkdownPath(preview.path) ? (
          <fieldset className="m-0 flex items-center gap-1 border-0 p-0">
            <legend className="sr-only">Markdown view</legend>
            {(['preview', 'source'] as const).map((option) => (
              <Button
                key={option}
                type="button"
                size="xs"
                variant={mode === option ? 'secondary' : 'ghost'}
                aria-pressed={mode === option}
                onClick={() => {
                  setChosen({ preview, mode: option })
                }}
              >
                {option === 'preview' ? 'Preview' : 'Source'}
              </Button>
            ))}
          </fieldset>
        ) : null}
      </div>
      {oversized && language !== null ? (
        <p className="pb-1 text-xs text-muted-foreground">
          Too large to highlight ({formatSize(preview.size)}) — shown as plain text.
        </p>
      ) : null}
      {isMarkdownPath(preview.path) && mode === 'preview' ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <Markdown text={text} />
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          <div
            className={tokens === null ? 'font-mono text-xs' : 'min-w-max font-mono text-xs'}
            {...(tokens === null || language === null ? {} : { 'data-highlighted': language })}
          >
            {preview.lines.map((line, index) => {
              const number = first + index
              const current = currentLine === number

              return (
                <div
                  key={number}
                  data-line={number}
                  aria-current={current ? 'true' : undefined}
                  ref={current ? anchor(number) : undefined}
                  className={[
                    'flex gap-2 px-2',
                    // Coloured code keeps its own line ends and scrolls sideways; plain text wraps, because a log line
                    // has no gutter to keep straight.
                    tokens === null ? 'whitespace-pre-wrap break-words' : 'whitespace-pre',
                    current ? 'bg-accent text-accent-foreground' : '',
                  ].join(' ')}
                >
                  <span
                    className="shrink-0 select-none text-end text-muted-foreground"
                    style={{ width: `${String(last).length}ch` }}
                  >
                    {number}
                  </span>
                  <span data-line-text="" className="min-w-0 flex-1">
                    {line === '' ? '\u00A0' : tokens === null ? line : <LineTokens line={tokens[index] ?? []} />}
                  </span>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
