/**
 * What a project may reach: the owner's shared catalog minus what this project excluded, plus what it owns.
 *
 * There is no adoption table on purpose (K-design §1.3). A global agent, skill or MCP server is available in every
 * project unless somebody excluded it, and a project only ever takes things away — it never narrows what an agent was
 * granted, because the grant belongs to the agent and the exclusion belongs to the place it runs in.
 */

/** The part of a catalog row that says who owns it: a project id, or `null` for the owner-wide row. */
export interface ProjectScoped {
  readonly id: string
  readonly projectId: string | null
}

/** The three catalogs a project can exclude from. */
export const EXCLUSION_KINDS = ['agents', 'skills', 'mcp'] as const

export type ExclusionKind = (typeof EXCLUSION_KINDS)[number]

export interface ProjectExclusions {
  readonly agents: ReadonlySet<string>
  readonly skills: ReadonlySet<string>
  readonly mcp: ReadonlySet<string>
}

export const NO_EXCLUSIONS: ProjectExclusions = { agents: new Set(), skills: new Set(), mcp: new Set() }

/** Whether a row was created for one project rather than for the owner. */
export const isProjectOwned = (item: ProjectScoped): boolean => item.projectId !== null

/**
 * Whether a row is in reach of one project. `projectId === null` is a thread filed under no project: it sees the
 * owner-wide catalog and nothing a project owns, since there is no project to own it.
 */
export const availableInProject = (
  item: ProjectScoped,
  projectId: string | null,
  excluded: ReadonlySet<string>,
): boolean => {
  if (item.projectId !== null) return item.projectId === projectId

  return projectId === null || !excluded.has(item.id)
}

/** The same question for a list, which is how every list of catalog rows is filtered before it is sent or run. */
export const visibleInProject = <T extends ProjectScoped>(
  items: readonly T[],
  projectId: string | null,
  excluded: ReadonlySet<string>,
): T[] => items.filter((item) => availableInProject(item, projectId, excluded))
