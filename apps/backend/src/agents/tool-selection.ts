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
 * The extension holding the per-turn workspace snapshot: its tool, its task and the `afterRun` hook. It is selected with
 * the prompt section rather than with a grant, because every turn in a container is snapshotted — the grant only decides
 * whether the agent may look at the store and restore from it.
 */
export const SNAPSHOTS_EXTENSION = 'snapshots'

export interface ToolSelectionInput {
  readonly workspace: { readonly isDefault: boolean }
  readonly agent: {
    readonly allowAll: boolean
    readonly toolGrants: readonly string[]
  }
  /** A workspace with an environment gets one even while its container is stopped. */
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
 * Resolve durable's object-valued AgentChange from the registry and the agent's grants. The workspace no longer limits
 * tools; it only determines whether environment-backed extensions can run. Environment-free extensions remain
 * available in General and when an environment is absent.
 */
export const selectTools = (input: ToolSelectionInput): ToolSelection => {
  const cakeName = input.subagent === true ? SUBAGENT_CAKE_EXTENSION : CAKE_EXTENSION
  const cake = input.registry.extension(cakeName)
  if (cake === undefined) throw new Error(`the ${cakeName} system prompt extension is not installed`)

  // General's container runs skills and MCP servers, never the agent's own shell or file tools.
  const hasEnvironment = !input.workspace.isDefault && input.hasEnvironment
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

    return granted === undefined || granted.has(tool.name)
  })
  // The result hooks and the per-turn snapshot ride along with the prompt section, not with a grant: every conversation
  // has results, and every turn that runs in a container is snapshotted. General gets neither: there is no workspace
  // tree there, so its `afterRun` hook would only ask for work that does nothing.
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
