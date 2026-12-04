import { createContext, useContext } from 'react'

import type { PanelKind } from '../../lib/panel-layout.ts'

/**
 * What a panel can be asked to do from anywhere under it.
 *
 * A link inside a streamed reply is many components deep, and threading a callback from the shell through every message
 * component is the shape that grows a prop per feature. The two verbs here are the whole vocabulary: open a kind of
 * panel, and reveal a file at a line. `App` provides them because it owns the layout and the open conversation; a screen
 * with no provider (a test, a standalone panel) falls back to behaving like plain HTML.
 */
export interface PanelIntent {
  /** Open the panel, or bring the one that is already open forward. */
  openPanel(kind: PanelKind): void
  /** Open the files tab at a path; `line` scrolls to it, which is what `#L42` in a link means. */
  openFile(input: { readonly path: string; readonly line?: number | undefined }): void
}

export const PanelIntentContext = createContext<PanelIntent | null>(null)

export const usePanelIntent = (): PanelIntent | null => useContext(PanelIntentContext)
