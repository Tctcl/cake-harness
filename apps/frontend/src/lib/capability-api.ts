/** The capability catalogs the backend keeps: what a project and an agent can be granted. */

import { request } from './http.ts'

/** Columns every catalog row carries; timestamps arrive as ISO strings because they crossed JSON. */
interface Stamped {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly archivedAt: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

/** A skill: text an agent is given. */
export interface CatalogEntry extends Stamped {
  readonly body: string
}

/** A tool the registry offers. The row points at code, so it is synced from the registry rather than authored here. */
export interface CatalogTool extends Stamped {
  readonly source: string
  readonly inputSchema: unknown
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

// `archived` is a query parameter, not a filter the client applies: the lists are already small, but the backend
// decides what counts as archived and the two must not drift.
const listQuery = (archived: boolean): string => (archived ? '?archived=true' : '')

export const listTools = async (): Promise<CatalogTool[]> =>
  (await request<{ tools: CatalogTool[] }>('/tools')).tools

const catalogRoutes = (path: 'skills') => ({
  list: async (archived: boolean): Promise<CatalogEntry[]> =>
    (await request<{ entries: CatalogEntry[] }>(`/${path}${listQuery(archived)}`)).entries,
  create: async (input: { name: string; description: string; body: string }): Promise<CatalogEntry> =>
    await request<CatalogEntry>(`/${path}`, json('POST', input)),
  update: async (id: string, patch: { name?: string; description?: string; body?: string }): Promise<CatalogEntry> =>
    await request<CatalogEntry>(`/${path}/${id}`, json('PATCH', patch)),
  setArchived: async (id: string, archived: boolean): Promise<CatalogEntry> =>
    await request<CatalogEntry>(`/${path}/${id}/${archived ? 'archive' : 'restore'}`, { method: 'POST' }),
  remove: async (id: string): Promise<void> => await request<void>(`/${path}/${id}`, { method: 'DELETE' }),
})

export const skillApi = catalogRoutes('skills')

/** What an agent was granted. Ids, not rows: the catalogs hold the names. */
export interface ChatAgentGrants {
  readonly tools: readonly string[]
  readonly skills: readonly string[]
}

export const getAgentGrants = async (agentId: string): Promise<ChatAgentGrants> =>
  await request<ChatAgentGrants>(`/agents/${agentId}/grants`)

export const setAgentGrants = async (agentId: string, grants: ChatAgentGrants): Promise<ChatAgentGrants> =>
  await request<ChatAgentGrants>(`/agents/${agentId}/grants`, json('PUT', grants))

