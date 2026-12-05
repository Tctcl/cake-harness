/** The only agent shape these predicates need, so a sub agent profile answers them as well as an agent's. */
export interface ScopedAgent {
  readonly projectId: string | null
}

/** Where a thread runs, which is the one column every boundary check below is answered against. */
export interface AgentScope {
  /** The thread's project; `undefined` for a thread filed under none, which sees the owner-wide profiles only. */
  readonly projectId?: string | undefined
}

/**
 * Whether a profile is a global definition rather than one project's own.
 *
 * `NULL project` is the whole question: `owner_id` already carries that a global row belongs to the owner, so a profile
 * that names no project is the owner's own. It is named here, in one place, because every boundary check and list below
 * asks it through this predicate instead of comparing columns itself.
 */
export const isGlobalAgent = (agent: ScopedAgent): boolean => agent.projectId === null

/**
 * Whether a thread in `scope` may see, name or run `agent`: the owner's global profiles and the profiles of the project
 * the thread is filed under.
 */
export const agentInScope = (agent: ScopedAgent, scope: AgentScope): boolean =>
  isGlobalAgent(agent) || agent.projectId === scope.projectId

/**
 * What a profile's grant actually reaches in one project: `grant ∩ what that project links`.
 *
 * A project-owned profile was already checked against its project when the grant was written, so its grant is the
 * answer. A global profile has no such project, and different projects link different things, so it is intersected here —
 * at run time, in the project the conversation is in. Nothing is fetched for a dropped id.
 */
export const effectiveGrants = <T>(
  agent: ScopedAgent,
  granted: readonly T[],
  linked: readonly T[],
): readonly T[] => (isGlobalAgent(agent) ? granted.filter((id) => linked.indexOf(id) !== -1) : granted)
