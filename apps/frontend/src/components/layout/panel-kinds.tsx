import {
  BotIcon,
  ChartColumnIcon,
  ChartLineIcon,
  FolderTreeIcon,
  ListChecksIcon,
  ListIcon,
  SquareTerminalIcon,
  TerminalIcon,
  ZapIcon,
} from 'lucide-react'
import type { ComponentType } from 'react'

import type { PanelKind } from '../../lib/panel-layout.ts'

/** The mark each kind wears in a tab, a launcher and the menu that opens one. */
export const PANEL_KIND_ICON: Readonly<Record<PanelKind, ComponentType<{ className?: string }>>> = {
  'agent-shell': SquareTerminalIcon,
  files: FolderTreeIcon,
  info: ListIcon,
  insights: ChartLineIcon,
  subagents: BotIcon,
  todos: ListChecksIcon,
  terminal: TerminalIcon,
  triggers: ZapIcon,
  usage: ChartColumnIcon,
}
