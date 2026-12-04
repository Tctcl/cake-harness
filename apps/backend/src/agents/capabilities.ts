import type { AgentGrants, WorkspaceGrants } from '../capabilities/capability-links.js'
import { AppError } from '../errors.js'

/** What a workspace permits, plus the flag that lets it permit everything without naming it. */
export type CapabilityCeiling = WorkspaceGrants & {
  readonly allowAll: boolean
}

const notAllowed = (requested: readonly string[], allowed: readonly string[]): readonly string[] =>
  requested.filter((id) => !allowed.includes(id))

/**
 * Skills retain the workspace ceiling; tool grants belong to the agent alone. Both sides are catalog ids rather than
 * names, so a grant that survived this check is also a row the database still has. MCP grants have their own ceiling —
 * the workspace's enable list — and are checked where they are written, in `mcp/catalog.ts`.
 *
 * `allowAll` on the workspace skips the check entirely — that is the general workspace, which exists so a capability
 * added tomorrow needs no edit here.
 */
export const assertWithinCeiling = (ceiling: CapabilityCeiling, requested: AgentGrants): void => {
  if (ceiling.allowAll) return

  const denied = notAllowed(requested.skills, ceiling.skills)
  const unique = [...new Set(denied)]
  if (unique.length === 0) return

  throw new AppError(`the workspace does not allow: ${unique.join(', ')}`, {
    statusCode: 400,
    code: 'CAPABILITY_NOT_ALLOWED',
  })
}
