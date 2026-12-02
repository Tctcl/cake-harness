import { BotIcon, ChartColumnIcon, ChartLineIcon, ListChecksIcon, ListIcon, TerminalIcon } from 'lucide-react'
import type { ComponentType } from 'react'

import type { PanelKind } from '../../lib/panel-layout.ts'

/** The mark each kind wears in a tab, a launcher and the menu that opens one. */
export const PANEL_KIND_ICON: Readonly<Record<PanelKind, ComponentType<{ className?: string }>>> = {
  info: ListIcon,
  insights: ChartLineIcon,
  subagents: BotIcon,
  todos: ListChecksIcon,
  terminal: TerminalIcon,
  usage: ChartColumnIcon,
}
