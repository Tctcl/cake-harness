/**
 * The one place code becomes coloured spans, shared by a reply's code fences and the files tab, so both are painted by
 * the same highlighter and the same theme.
 *
 * Highlighting is asynchronous and lazy: until the grammar arrives — and for ever, if it never does — the caller's
 * plain text is what is shown. Nothing here blocks a render on a download.
 */
import { Fragment, useEffect, useState, useSyncExternalStore } from 'react'
import type { CSSProperties } from 'react'

import { highlightCode } from '../../lib/highlight.ts'
import type { CodeLine, CodeToken, LanguageId } from '../../lib/highlight.ts'
import { subscribeToTheme } from '../../lib/theme.ts'

/**
 * Light or dark, read off the class `lib/theme.ts` puts on `html`: that class is the only theme state the app has, so a
 * `system` preference resolves to whatever the system said at the time it was applied.
 */
const isDark = (): boolean => document.documentElement.classList.contains('dark')

export const useIsDark = (): boolean => useSyncExternalStore(subscribeToTheme, isDark)

interface Highlighted {
  readonly code: string
  readonly language: LanguageId
  readonly dark: boolean
  readonly lines: readonly CodeLine[]
}

/**
 * A piece of code as coloured tokens, or `null` while there is nothing to paint: no language, not highlighted yet, or a
 * grammar that failed to load. The caller shows plain text in every `null` case.
 */
export const useHighlightedLines = (code: string, language: LanguageId | null): readonly CodeLine[] | null => {
  const dark = useIsDark()
  const [state, setState] = useState<Highlighted | null>(null)

  useEffect(() => {
    if (language === null || code === '') return
    let cancelled = false

    void highlightCode(code, language, dark ? 'dark' : 'light').then((lines) => {
      if (!cancelled && lines !== null) setState({ code, language, dark, lines })
    })

    return () => {
      cancelled = true
    }
  }, [code, language, dark])

  // Compared by value, so a line that is re-rendered with an equal string keeps its tokens instead of flashing plain.
  return state !== null && state.code === code && state.language === language && state.dark === dark
    ? state.lines
    : null
}

const styleOf = (token: CodeToken): CSSProperties => ({
  ...(token.color === undefined ? {} : { color: token.color }),
  ...(token.fontStyle & 1 ? { fontStyle: 'italic' } : {}),
  ...(token.fontStyle & 2 ? { fontWeight: 600 } : {}),
  ...(token.fontStyle & 4 ? { textDecoration: 'underline' } : {}),
})

/** One token's text, coloured. Exported for the viewer, which lays its own rows out around it. */
export function LineTokens({ line }: { line: CodeLine }) {
  return line.map((token, index) => (
    // Tokens are positional: two adjacent runs with the same colour are still two, so the index is the identity.
    <span key={index} style={styleOf(token)}>
      {token.content}
    </span>
  ))
}

/**
 * A whole block of code for a `<pre>` that already wraps it: the lines are joined with newlines, so the text, the
 * selection and the copy behave exactly as they did before there was any colour on it.
 */
export function HighlightedCode({ code, language }: { code: string; language: LanguageId }) {
  const lines = useHighlightedLines(code, language)

  if (lines === null) return <>{code}</>

  return lines.map((line, index) => (
    <Fragment key={index}>
      {index === 0 ? null : '\n'}
      <LineTokens line={line} />
    </Fragment>
  ))
}
