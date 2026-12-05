/**
 * Whether a server an agent was granted will reach a run, and why not when it will not.
 *
 * A grant is never pruned: a project hides a shared server, or the owner archives it, and the agent keeps the row. The
 * run then gets nothing from it, which the editor has to say out loud (#151). The answers here are the same ones
 * `apps/backend/src/mcp/catalog.ts` gives a run: archived first, then the project's exclusion.
 */

/** Why a granted server will not reach a run. */
export type McpGrantProblem = 'archived' | 'excluded'

/** The little a decision needs: the row's id, and whether the owner archived it. */
export interface GrantTarget {
  readonly id: string
  readonly archivedAt: string | null
}

/** What an agent filed under no project reads: no project, so no project's exclusions. */
export const NO_EXCLUDED_SERVERS: ReadonlySet<string> = new Set()

export const mcpGrantProblem = (
  target: GrantTarget,
  excludedServerIds: ReadonlySet<string>,
): McpGrantProblem | null => {
  if (target.archivedAt !== null) return 'archived'

  return excludedServerIds.has(target.id) ? 'excluded' : null
}

/** The badge's tooltip: one sentence per cause, each naming the single place that brings the server back. */
export const MCP_GRANT_PROBLEM_TEXT: Readonly<Record<McpGrantProblem, string>> = {
  archived:
    'Archived in Settings → MCP, so a run does not get it. Restoring the server there brings this grant back.',
  excluded:
    'Hidden in this project, so a run here does not get it. Offering it again on the project’s MCP tab brings this grant back.',
}
