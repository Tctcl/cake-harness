/**
 * The links a reply may carry that mean something inside Cake.
 *
 * A workspace file is linked by its relative path — `[src/app.ts](src/app.ts#L10)` — because that is ordinary Markdown:
 * it survives a copy into an issue, a terminal or another editor, where a `cake://` URL would be a dead link. The
 * `cake://` scheme is tolerated for the targets that have no readable name (a todo item, a tool call) and for a file, so
 * an agent that invents it is not punished for it.
 *
 * A parser that answers `null` is the contract for "not ours": the renderer leaves that anchor exactly as Markdown
 * wrote it, so external links keep their own behaviour and their own safety modal.
 */

export type AppLinkTarget =
  | {
    readonly kind: 'file'
    /** Workspace-relative, without a leading slash or `./`. */
    readonly path: string
    readonly line: number | undefined
    readonly endLine: number | undefined
  }
  | { readonly kind: 'todo'; readonly id: string }
  | { readonly kind: 'tool'; readonly id: string }

const APP_SCHEME = 'cake://'
/** `#L10` and `#L10-L20`; a plain `#section` is a heading anchor and is not a line. */
const LINE_FRAGMENT = /^L(\d+)(?:-L?(\d+))?$/i
/** Anything with a scheme: `https:`, `mailto:`, `data:`, or a `cake:` we did not write. */
const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/

const decoded = (text: string): string => {
  try {
    return decodeURIComponent(text)
  } catch {
    // A path with a stray `%` is a path, not a malformed URL: show what was written.
    return text
  }
}

const lineOf = (fragment: string): { line: number; endLine: number | undefined } | null => {
  const match = LINE_FRAGMENT.exec(fragment)
  const line = match?.[1] === undefined ? Number.NaN : Number(match[1])
  if (!Number.isInteger(line) || line < 1) return null
  const end = match?.[2] === undefined ? undefined : Number(match[2])

  return { line, endLine: end === undefined || !Number.isInteger(end) || end < line ? undefined : end }
}

const fileTarget = (raw: string): AppLinkTarget | null => {
  const hash = raw.indexOf('#')
  const path = decoded((hash === -1 ? raw : raw.slice(0, hash)).replace(/^\/+/, '').replace(/^(\.\/)+/, ''))
  if (path === '') return null
  // `..` is refused here as well as in the backend: a link is resolved by the browser first, and a path that climbs is
  // never a file the agent could have seen.
  if (path.split('/').includes('..')) return null

  const found = hash === -1 ? null : lineOf(raw.slice(hash + 1))

  return { kind: 'file', path, line: found?.line, endLine: found?.endLine }
}

/** The target an `href` names, or `null` when it is an ordinary URL the browser should handle itself. */
export const parseAppLink = (href: string): AppLinkTarget | null => {
  const trimmed = href.trim()
  if (trimmed === '') return null
  // `//example.com/x` and `#heading` are not paths; `?x` is not either.
  if (trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('?')) return null

  if (trimmed.startsWith(APP_SCHEME)) {
    const rest = trimmed.slice(APP_SCHEME.length)
    const slash = rest.indexOf('/')
    const host = slash === -1 ? rest : rest.slice(0, slash)
    const value = slash === -1 ? '' : rest.slice(slash + 1)
    if (value === '') return null

    if (host === 'file') return fileTarget(value)
    if (host === 'todo') return value.includes('/') ? null : { kind: 'todo', id: value }
    if (host === 'tool') return value.includes('/') ? null : { kind: 'tool', id: value }

    return null
  }

  // Any other scheme belongs to the network or the platform, not to the workspace.
  if (SCHEME.test(trimmed)) return null

  return fileTarget(trimmed)
}

/**
 * What to put on the clipboard for a file, so the path pastes into a terminal as well as into a chat: absolute inside
 * the container, since that is the only form a shell command needs.
 */
export const WORKSPACE_ROOT = '/home/dev/workspace'

/**
 * A path in the tree, made absolute under the root the panel is browsing: the environment's own folder, which is
 * `WORKSPACE_ROOT` by default. A file's path is relative to that root, and `.` is the root itself.
 */
export const absoluteWorkspacePath = (path: string, root: string = WORKSPACE_ROOT): string => {
  const base = root.replace(/\/+$/, '') || '/'
  const relative = path.replace(/^\.\//, '')
  if (relative === '.' || relative === '') return base

  return base === '/' ? `/${relative}` : `${base}/${relative}`
}
