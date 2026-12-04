/** The only agent shape this predicate needs, so a sub agent profile answers it as well as an agent's. */
export interface ScopedAgent {
  readonly workspaceId: string | null
}

/**
 * Whether a profile is a global definition rather than one workspace's own.
 *
 * `NULL` workspace is what says "global" today. It is named here, in one place, because moving the owner from a
 * workspace to a project (the step that deletes workspaces) has to change this question and nothing else: every boundary
 * check and list below asks it through this predicate instead of comparing columns itself.
 */
export const isGlobalAgent = (agent: ScopedAgent): boolean => agent.workspaceId === null

/**
 * Whether `workspaceId` may see, name or run `agent`: a workspace's own profiles plus every global one. A global agent
 * is in scope everywhere, which is the whole point of seeding Build, Plan and Explore once per owner.
 */
export const agentInScope = (agent: ScopedAgent, workspaceId: string): boolean =>
  isGlobalAgent(agent) || agent.workspaceId === workspaceId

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
): readonly T[] => (isGlobalAgent(agent) ? granted.filter((id) => linked.includes(id)) : granted)
