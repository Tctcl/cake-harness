import type { Extension, RegistrySnapshot, ToolRegistration } from '@earendil-works/pi-durable'

import { MCP_EXTENSION_PREFIX } from '../mcp/names.js'

export const CODING_TOOLS_EXTENSION = 'coding-tools'
export const CAKE_EXTENSION = 'cake'
export const SUBAGENT_CAKE_EXTENSION = 'cake-subagent'
export const ENV_EXTENSIONS: ReadonlySet<string> = new Set([
  'artifacts',
  CODING_TOOLS_EXTENSION,
  'readonly-tools',
  'render',
  'snapshots',
])

/** The extension holding the tool-result hooks; named here so a conversation always selects it. */
export const RESULT_LIMITS_EXTENSION = 'result-limits'

/**
 * The extension holding the per-turn snapshot of the tree: its tool, its task and the `afterRun` hook. It is selected with
 * the prompt section rather than with a grant, because every turn in a container is snapshotted — the grant only decides
 * whether the agent may look at the store and restore from it.
 */
export const SNAPSHOTS_EXTENSION = 'snapshots'

export interface ToolSelectionInput {
  readonly agent: {
    readonly allowAll: boolean
    readonly toolGrants: readonly string[]
  }
  /** A conversation with an environment gets one even while its container is stopped. */
  readonly hasEnvironment: boolean
  /** Live tool catalog rows, keyed by the id stored in grant links. */
  readonly catalog: ReadonlyMap<string, string>
  readonly registry: RegistrySnapshot
  /** Sub agents use their own global prompt and can neither ask the user nor delegate recursively. */
  readonly subagent?: boolean
  /** Ordinary agents get delegate only when at least one live sub agent names them as a caller. */
  readonly canDelegate?: boolean
  /**
   * Whether a web-search backend is configured. `web_search` is installed always, so its catalog row and its grants
   * outlive a backend being switched off and on; it is offered only when a call could actually search.
   */
  readonly webSearch?: boolean
  /**
   * A conversation a trigger fired may use only the tools its trigger froze: the intersection of what the creating agent
   * was granted then and what the agent is granted now. Absent for everything a person started.
   */
  readonly allowlist?: readonly string[] | null | undefined
}

export interface ToolSelection {
  readonly extensions: readonly Extension[]
  readonly tools: readonly ToolRegistration[]
}

const grantedNames = (ids: readonly string[], catalog: ReadonlyMap<string, string>): Set<string> => {
  const names = new Set<string>()
  for (const id of ids) {
    const name = catalog.get(id)
    if (name !== undefined) names.add(name)
  }

  return names
}

/**
 * Resolve durable's object-valued AgentChange from the registry and the agent's grants. Neither an agent nor a
 * project limits tools; what decides is whether the conversation has a place to run (see `thread-environment.ts`).
 * Environment-free extensions remain available when it does not.
 */
export const selectTools = (input: ToolSelectionInput): ToolSelection => {
  const cakeName = input.subagent === true ? SUBAGENT_CAKE_EXTENSION : CAKE_EXTENSION
  const cake = input.registry.extension(cakeName)
  if (cake === undefined) throw new Error(`the ${cakeName} system prompt extension is not installed`)

  const hasEnvironment = input.hasEnvironment
  // A server's tools are selected by the grant of the server, never by a tool grant: the catalog is a startup snapshot of
  // the registry, so it must not grow a row per server, and an `allowAll` agent must not inherit another's servers.
  const available = input.registry.tools().filter(
    ({ extension }) =>
      !extension.name.startsWith(MCP_EXTENSION_PREFIX)
      && (hasEnvironment || !ENV_EXTENSIONS.has(extension.name)),
  )
  const granted = input.agent.allowAll
    ? undefined
    : grantedNames(input.agent.toolGrants, input.catalog)
  const selected = available.filter(({ tool }) => {
    if (tool.name === 'web_search' && input.webSearch !== true) return false
    if (tool.name === 'delegate' && (input.subagent === true || input.canDelegate !== true)) return false
    if (input.subagent === true && tool.name === 'ask_user') return false

    if (input.allowlist !== undefined && input.allowlist !== null && !input.allowlist.includes(tool.name)) return false

    return granted === undefined || granted.has(tool.name)
  })
  // The result hooks and the per-turn snapshot ride along with the prompt section, not with a grant: every conversation
  // has results, and every turn that runs in a container is snapshotted. A conversation with no project gets neither: there is
  // no tree there, so its `afterRun` hook would only ask for work that does nothing.
  const base: [string, Extension][] = [[cake.name, cake]]
  const always = [RESULT_LIMITS_EXTENSION, ...(hasEnvironment ? [SNAPSHOTS_EXTENSION] : [])]
  for (const name of always) {
    const extension = input.registry.extension(name)
    if (extension !== undefined) base.push([extension.name, extension])
  }
  const extensions = new Map<string, Extension>(base)
  for (const { extension } of selected) extensions.set(extension.name, extension)

  return { extensions: [...extensions.values()], tools: selected.map(({ tool }) => tool) }
}
