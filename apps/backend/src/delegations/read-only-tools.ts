import type { ToolSelection } from '../agents/tool-selection.js'
import { createSnapshotVerifyExtension } from '../capabilities/snapshots.js'

/**
 * The tools a verify delegation may keep: what can only look. An allowlist rather than a list of writes, because a tool
 * added upstream, to an extension, or to a sub agent's grants has to be judged read-only before a verify child gets it.
 * `state` is absent on purpose: it replaces the conversation's pinned block, so it is a write like any other. `web_search`
 * is here deliberately: it reads a search index, changes nothing, and a verification often has to look something up.
 */
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'read',
  'grep',
  'find',
  'ls',
  'git',
  'web_fetch',
  'web_search',
  // Reading the store is listing what changed, so a verification keeps it — through a wrapper that refuses `restore`.
  'snapshots',
])

/** The child's selection: the same extensions, with the store wrapped and every grant that is not read-only dropped. */
export const readOnlySelection = (selection: ToolSelection): ToolSelection => ({
  ...selection,
  extensions: [...selection.extensions, createSnapshotVerifyExtension()],
  tools: selection.tools.filter((tool) => READ_ONLY_TOOLS.has(tool.name)),
})
