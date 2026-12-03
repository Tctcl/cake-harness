import type { ComponentProps } from 'react'
import { Streamdown } from 'streamdown'

import { AppLink } from '../layout/app-link.tsx'
import { CodeBlock } from '../ui/code-block.tsx'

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
      <pre {...props}>{children}</pre>
    </CodeBlock>
  ),
  a: ({ node, ...props }: ComponentProps<'a'> & { node?: unknown }) => <AppLink node={node} {...props} />,
}

export function Markdown({ text }: { text: string }) {
  return <Streamdown components={components}>{text}</Streamdown>
}
