/**
 * The items each surface offers, as data.
 *
 * A menu is a list, so it is written as a list: `fileMenu(actions, entry)` answers an array that a test can assert
 * without a DOM, and `ContextArea` is the single place that turns any of those arrays into a Radix menu. Which surface
 * exists is a component's decision; what it offers is this file's.
 */

export type MenuEntry =
  | { readonly separator: true }
  | {
    readonly label: string
    /** A lucide icon component, rendered before the label. */
    readonly icon?: unknown
    readonly shortcut?: string
    readonly disabled?: boolean
    /** Destructive items are red and never the first target of a click. */
    readonly danger?: boolean
    readonly onSelect: () => void
  }

export const separator: MenuEntry = { separator: true }

export interface FileMenuActions {
  /** Expand a directory, or preview a file. */
  readonly open: () => void
  readonly download: () => void
  readonly copyPath: () => void
  readonly copyRelativePath: () => void
  readonly copyLink: () => void
}

/** The row menu: the same items a right-click on the row shows, whether on the row itself or through its ⋮ button. */
export const fileMenu = (
  actions: FileMenuActions,
  entry: { readonly kind: 'file' | 'directory' | 'symlink'; readonly path: string },
): readonly MenuEntry[] => [
  { label: entry.kind === 'directory' ? 'Open folder' : 'Open', onSelect: actions.open },
  { label: 'Download', disabled: entry.kind === 'directory', onSelect: actions.download },
  separator,
  { label: 'Copy path', onSelect: actions.copyPath },
  { label: 'Copy relative path', onSelect: actions.copyRelativePath },
  { label: 'Copy link', onSelect: actions.copyLink },
]

export interface MessageMenuActions {
  /** The text as it was written, markdown source and all. */
  readonly copy: () => void
  /** The same text quoted, ready to paste into a reply. */
  readonly copyQuote: () => void
}

export const messageMenu = (actions: MessageMenuActions, message: { readonly text: string }): readonly MenuEntry[] => [
  { label: 'Copy', disabled: message.text === '', onSelect: actions.copy },
  { label: 'Copy as quote', disabled: message.text === '', onSelect: actions.copyQuote },
]

/** What a quote is: every line prefixed, including the empty ones, so the block does not reflow when it is pasted. */
export const quoted = (text: string): string =>
  text.split('\n').map((line) => (line === '' ? '>' : `> ${line}`)).join('\n')

export interface ToolCallMenuActions {
  readonly copyArguments: () => void
  readonly copyResult: () => void
}

/**
 * A tool call's row is already a button that expands to the whole call, so the menu adds the two things a row cannot do
 * with a click: take the arguments, or take the result. There is no third item to duplicate the expansion.
 */
export const toolCallMenu = (
  actions: ToolCallMenuActions,
  call: { readonly arguments: string | null; readonly result: string | null },
): readonly MenuEntry[] => [
  { label: 'Copy arguments', disabled: call.arguments === null, onSelect: actions.copyArguments },
  { label: 'Copy result', disabled: call.result === null, onSelect: actions.copyResult },
]
