import type { AgentDraft } from './agent-api.ts'
import type { ChatAgent } from './chat-api.ts'
import { request } from './http.ts'

/**
 * What one project makes of the shared catalogue: which agents, skills and MCP servers it hides, which it owns, and which
 * auth of a shared server its runs use.
 *
 * The read is one call for the whole page. Every row carries an `excluded` flag rather than being left out, so a shared
 * row a project hid can still be shown with its toggle off and brought back in one click (#135).
 */

export const OVERRIDE_KINDS = ['agents', 'skills', 'mcp'] as const
/** The three catalogs a project can exclude from, named the way the API path names them. */
export type OverrideKind = (typeof OVERRIDE_KINDS)[number]

interface CapabilityRow {
  readonly id: string
  /** `null` for a shared row: one that belongs to the install and is offered to every project by default. */
  readonly projectId: string | null
  readonly name: string
  readonly description: string
  readonly archivedAt: string | null
  /** True when this project hid it. A hidden row is still listed, so the toggle can bring it back. */
  readonly excluded: boolean
  /** True when this project created it, which is what makes it deletable here and not from the shared catalogue. */
  readonly owned: boolean
}

export interface ProjectAgentRow extends CapabilityRow {
  /** `null` together with `projectId === null` reads as a global profile, which every workspace shares. */
  readonly workspaceId: string | null
  readonly allowAll: boolean
}

export interface ProjectSkillRow extends CapabilityRow {}

export interface ProjectMcpRow extends CapabilityRow {
  readonly icon: string | null
  readonly transport: 'stdio' | 'http'
  /** The auth methods of the server itself, which is what the project's "Use auth" select offers. */
  readonly auths: readonly { readonly id: string; readonly label: string }[]
  /** The auth this project's runs use, or `null` to leave the workspace's default to answer. */
  readonly authId: string | null
}

export interface ProjectCapabilities {
  readonly agents: readonly ProjectAgentRow[]
  readonly skills: readonly ProjectSkillRow[]
  readonly mcp: readonly ProjectMcpRow[]
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

export const readProjectCapabilities = async (projectId: string): Promise<ProjectCapabilities> =>
  await request<ProjectCapabilities>(`/projects/${projectId}/capabilities`)

export const setProjectExclusion = async (
  projectId: string,
  kind: OverrideKind,
  itemId: string,
  excluded: boolean,
): Promise<void> => {
  await request<unknown>(`/projects/${projectId}/exclusions/${kind}/${itemId}`, json('PUT', { excluded }))
}

export const setProjectMcpAuth = async (projectId: string, serverId: string, authId: string | null): Promise<void> => {
  await request<unknown>(`/projects/${projectId}/mcp/${serverId}/auth`, json('PUT', { authId }))
}

export const createProjectAgent = async (projectId: string, input: AgentDraft): Promise<ChatAgent> =>
  await request<ChatAgent>(`/projects/${projectId}/agents`, json('POST', input))

export const readProjectAgent = async (projectId: string, agentId: string): Promise<ChatAgent> =>
  await request<ChatAgent>(`/projects/${projectId}/agents/${agentId}`)

export const updateProjectAgent = async (
  projectId: string,
  agentId: string,
  input: AgentDraft,
): Promise<ChatAgent> => await request<ChatAgent>(`/projects/${projectId}/agents/${agentId}`, json('PATCH', input))

/** Only a project's own profile is archived from here: a shared one is the owner's, and is hidden by an exclusion. */
export const setProjectAgentArchived = async (
  projectId: string,
  agentId: string,
  archived: boolean,
): Promise<ChatAgent> =>
  await request<ChatAgent>(`/projects/${projectId}/agents/${agentId}/${archived ? 'archive' : 'restore'}`, {
    method: 'POST',
  })

export const createProjectSkill = async (
  projectId: string,
  input: { readonly name: string; readonly description?: string; readonly body?: string },
): Promise<ProjectSkillRow> => await request<ProjectSkillRow>(`/projects/${projectId}/skills`, json('POST', input))

export const createProjectServer = async (
  projectId: string,
  input: {
    readonly name: string
    readonly transport: 'stdio' | 'http'
    readonly url?: string | null
    readonly command?: string | null
    readonly args?: readonly string[]
  },
): Promise<ProjectMcpRow> => await request<ProjectMcpRow>(`/projects/${projectId}/mcp`, json('POST', input))
