import type { ComponentProps } from 'react'
import { Streamdown, defaultComponents } from 'streamdown'

import { languageOfClassName } from '../../lib/highlight.ts'
import { AppLink } from '../layout/app-link.tsx'
import { CodeBlock } from '../ui/code-block.tsx'
import { HighlightedCode } from '../ui/highlighted-code.tsx'

/**
 * A fenced block is painted by the same highlighter the files tab uses, so a `ts` snippet in a reply and the same file
 * in the Files tab are the same colours.
 *
 * Everything else is Streamdown's own renderer, untouched: an inline `code` span keeps its pill, and so does a fence
 * with no language, which is how a reply's blocks have always looked.
 */
const code = (props: ComponentProps<'code'> & { node?: unknown }) => {
  const language = languageOfClassName(props.className)
  const Plain = defaultComponents.code
  // `node` is the hast element Streamdown adds for react-markdown shaped components; this override does not read it.
  const { node: _node, ...rest } = props

  if (language === null || typeof rest.children !== 'string' || Plain === undefined) return <Plain {...rest} />

  return (
    <code className={rest.className} data-streamdown="code-block">
      <HighlightedCode code={rest.children} language={language} />
    </code>
  )
}

/**
 * Streamdown parses and highlights a reply as it streams; the code fences are wrapped in the Code Block surface so a
 * reply's chrome matches the rest of the app without a second markdown pipeline.
 *
 * Links go through `AppLink`, which only changes what it recognises: a workspace path opens the file browser at that
 * line, while every other URL keeps the browser's behaviour.
 */
const components = {
  pre: ({ node: _node, children, ...props }: ComponentProps<'pre'> & { node?: unknown }) => (
    <CodeBlock>
      {/* A long line scrolls inside the block instead of running under the panel's edge. */}
      <pre {...props} className="overflow-x-auto">
        {children}
      </pre>
    </CodeBlock>
  ),
  code,
  a: ({ node, ...props }: ComponentProps<'a'> & { node?: unknown }) => <AppLink node={node} {...props} />,
}

export function Markdown({ text }: { text: string }) {
  return <Streamdown components={components}>{text}</Streamdown>
}
