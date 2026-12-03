import type { ComponentProps } from 'react'

import { parseAppLink } from '../../lib/app-links.ts'
import { usePanelIntent } from './panel-intent.tsx'

/** Where a `cake://tool/<id>` link lands, if the call it names is on screen at all. */
const revealById = (id: string): void => {
  const node = document.querySelector(`[data-call-id="${CSS.escape(id)}"]`)
    ?? document.querySelector(`[data-entry-id="${CSS.escape(id)}"]`)
  node?.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
}

type AppLinkProps = ComponentProps<'a'> & { node?: unknown }

/**
 * A link in a reply. An ordinary URL is left alone — the browser opens it, and Streamdown's own link safety modal has
 * already told the reader where it goes. A workspace path or a `cake://` target is intercepted instead: the `href` stays
 * exactly as the agent wrote it, so copying the link or hovering it does not lie, and only the click differs.
 *
 * With no panel intent above it (a test, a standalone render) the link falls back to plain HTML rather than doing
 * nothing when clicked.
 */
export function AppLink({ href, children, node: _node, ...props }: AppLinkProps) {
  const intent = usePanelIntent()
  const target = href === undefined ? null : parseAppLink(href)

  if (target === null || intent === null) {
    return (
      <a
        href={href}
        {...(href === undefined ? {} : { target: '_blank', rel: 'noreferrer noopener' })}
        {...props}
      >
        {children}
      </a>
    )
  }

  return (
    <a
      href={href}
      data-app-link={target.kind}
      {...(target.kind === 'file' ? { title: `Open ${target.path} in the file browser` } : {})}
      {...props}
      onClick={(event) => {
        // The href is a workspace path, not a route: a navigation would leave the app for the SPA fallback.
        event.preventDefault()
        if (target.kind === 'file') intent.openFile({ path: target.path, line: target.line })
        else if (target.kind === 'todo') intent.openPanel('todos')
        else revealById(target.id)
      }}
    >
      {children}
    </a>
  )
}
