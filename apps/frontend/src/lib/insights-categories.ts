import type { InsightsSegmentCategory } from './insights-api.ts'

/**
 * What each kind of work looks like, in a lane, a legend and the time-by-tool list: a colour from the theme's `--chart-*`
 * tokens and the name a reader sees. The hues are the same in either theme, so a screenshot of the tab reads the same way
 * twice.
 */
export const SEGMENT_CLASS: Readonly<Record<InsightsSegmentCategory, string>> = {
  model: 'bg-chart-1',
  shell: 'bg-chart-2',
  edit: 'bg-chart-3',
  read: 'bg-chart-4',
  web: 'bg-chart-5',
  mcp: 'bg-chart-6',
  other: 'bg-muted-foreground',
}

export const SEGMENT_LABEL: Readonly<Record<InsightsSegmentCategory, string>> = {
  model: 'Generation',
  shell: 'Shell',
  edit: 'Edit',
  read: 'Read',
  web: 'Web',
  mcp: 'MCP',
  other: 'Other',
}
