import type { Extension } from '@earendil-works/pi-durable'

import type { ReminderTool } from './turn-reminder.js'
import type { ToolSelection } from './tool-selection.js'
import { MCP_TOOL_PREFIX } from '../mcp/names.js'

/**
 * The tools a reminder names. An MCP server's tools are left out: each one is already in the request as a schema, and a
 * server with thirty tools would cost thirty lines of the reminder to say what the schemas already say.
 */
export const reminderTools = (tools: readonly ReminderTool[]): readonly ReminderTool[] =>
  tools.filter((tool) => !tool.name.startsWith(MCP_TOOL_PREFIX))

/**
 * Add the extensions a turn's grants bring with them — the agent's skills, the tools of each MCP server it was granted —
 * to the selection the registry produced. They are appended rather than installed in the registry beforehand because
 * they are chosen per turn from live rows, and the tool list is what the reminder names.
 */
export const withCapabilityExtensions = (
  selection: ToolSelection,
  extensions: readonly (Extension | undefined)[],
): ToolSelection => {
  const added = extensions.filter((extension): extension is Extension => extension !== undefined)
  if (added.length === 0) return selection

  return {
    extensions: [...selection.extensions, ...added],
    tools: [...selection.tools, ...added.flatMap((extension) => extension.tools ?? [])],
  }
}
