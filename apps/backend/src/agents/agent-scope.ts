/** The only agent shape these predicates need, so a sub agent profile answers them as well as an agent's. */
export interface ScopedAgent {
  readonly workspaceId: string | null
  readonly projectId: string | null
}

/** Where a thread runs, which is the pair every boundary check below is answered against. */
export interface AgentScope {
  readonly workspaceId: string
  /** The thread's project; `undefined` for a thread filed under none, which sees the owner-wide profiles only. */
  readonly projectId?: string | undefined
}

/**
 * Whether a profile is a global definition rather than one workspace's or one project's own.
 *
 * `NULL` workspace *and* `NULL` project is what says "global": `owner_id` already carries that a global row belongs to the
 * owner, while a project-owned row keeps the workspace that files it until workspaces go away. It is named here, in one
 * place, because deleting workspaces has to change this question and nothing else — every boundary check and list below
 * asks it through this predicate instead of comparing columns itself.
 */
export const isGlobalAgent = (agent: ScopedAgent): boolean =>
  agent.workspaceId === null && agent.projectId === null

/**
 * Whether a thread in `scope` may see, name or run `agent`: the owner's global profiles, the workspace's own
 * workspace-wide ones, and the profiles of the project the thread is filed under.
 */
export const agentInScope = (agent: ScopedAgent, scope: AgentScope): boolean => {
  if (isGlobalAgent(agent)) return true
  if (agent.workspaceId !== scope.workspaceId) return false

  return agent.projectId === null || agent.projectId === scope.projectId
}

/**
 * What a profile's grant actually reaches in one workspace: `grant ∩ what that workspace links`.
 *
 * A workspace-owned profile was already checked against its workspace when the grant was written, so its grant is the
 * answer. A global profile has no such workspace, and different workspaces link different things, so it is intersected
 * here — at run time, in the workspace the conversation is in. Nothing is fetched for a dropped id.
 */
export const effectiveGrants = <T>(
  agent: ScopedAgent,
  granted: readonly T[],
  linked: readonly T[],
): readonly T[] => (isGlobalAgent(agent) ? granted.filter((id) => linked.indexOf(id) !== -1) : granted)
