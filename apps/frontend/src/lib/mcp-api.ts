/**
 * The MCP catalog: servers, the auth methods beside them, which workspace enables which server, and which auth an
 * agent's runs use. A server is owner-level — every container of an install runs the same image — so nothing here names
 * a workspace except the enable list.
 */

import { request } from './http.ts'

export type McpTransport = 'stdio' | 'http'

/** Every way of authenticating one server. `key` is a named header, `env` a variable handed to a stdio process. */
export type McpAuthKind = 'none' | 'key' | 'bearer' | 'oauth' | 'env'

export interface McpServer {
  readonly id: string
  readonly name: string
  readonly description: string
  /** An emoji or two, shown in the list. */
  readonly icon: string | null
  readonly transport: McpTransport
  /** stdio only: the executable. */
  readonly command: string | null
  readonly args: readonly string[]
  /** stdio only: the directory the process starts in, inside the workspace's container. */
  readonly cwd: string | null
  /** http only: the endpoint. */
  readonly url: string | null
  /** stdio only: literal, non-secret variables. */
  readonly env: Readonly<Record<string, string>>
  readonly archivedAt: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

export interface McpServerInput {
  readonly name: string
  readonly description?: string
  readonly icon?: string | null
  readonly transport: McpTransport
  readonly command?: string | null
  readonly args?: readonly string[]
  readonly cwd?: string | null
  readonly url?: string | null
  readonly env?: Readonly<Record<string, string>>
}

export interface McpServerAuth {
  readonly id: string
  readonly serverId: string
  readonly label: string
  readonly kind: McpAuthKind
  readonly headerName: string | null
  readonly envName: string | null
  /** Whether a secret is stored. The value itself never leaves the backend. */
  readonly hasSecret: boolean
  readonly oauth: {
    readonly authorizationEndpoint: string | null
    readonly tokenEndpoint: string | null
    readonly registrationEndpoint: string | null
    readonly clientId: string | null
    readonly resource: string | null
    readonly scopes: readonly string[]
    readonly expiresAt: string | null
  }
  readonly status: 'ok' | 'needs-reauth'
  readonly createdAt: string
  readonly updatedAt: string
}

export interface McpAuthInput {
  readonly label: string
  readonly kind: McpAuthKind
  readonly headerName?: string | null
  readonly envName?: string | null
  /** Write-only: leaving it out of a patch keeps the stored one. */
  readonly secret?: string | null
}

export interface McpServerUsage {
  readonly workspaces: readonly { readonly id: string; readonly name: string; readonly defaultAuthId: string | null }[]
  readonly agents: readonly {
    readonly id: string
    readonly name: string
    readonly workspaceId: string
    readonly authId: string | null
  }[]
}

/** One server a workspace enables, and the auth a run uses when the agent named none. */
export interface WorkspaceMcpLink {
  readonly serverId: string
  readonly defaultAuthId: string | null
}

/** One server an agent was granted, and the auth its runs use when it named one. */
export interface AgentMcpLink {
  readonly serverId: string
  readonly authId: string | null
}

export interface McpOauthStart {
  readonly flowId: string
  readonly authorizationUrl: string
  readonly redirectUri: string
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

const listQuery = (archived: boolean): string => (archived ? '?archived=true' : '')

/** The servers themselves: one owner-level catalog, archived rather than deleted while anything names one. */
export const mcpServerApi = {
  list: async (archived = false): Promise<McpServer[]> =>
    (await request<{ servers: McpServer[] }>(`/mcp/servers${listQuery(archived)}`)).servers,
  create: async (input: McpServerInput): Promise<McpServer> =>
    await request<McpServer>('/mcp/servers', json('POST', input)),
  update: async (id: string, patch: Partial<McpServerInput>): Promise<McpServer> =>
    await request<McpServer>(`/mcp/servers/${id}`, json('PATCH', patch)),
  setArchived: async (id: string, archived: boolean): Promise<McpServer> =>
    await request<McpServer>(`/mcp/servers/${id}/${archived ? 'archive' : 'restore'}`, { method: 'POST' }),
  remove: async (id: string): Promise<void> => await request<void>(`/mcp/servers/${id}`, { method: 'DELETE' }),
  usage: async (id: string): Promise<McpServerUsage> => await request<McpServerUsage>(`/mcp/servers/${id}/usage`),
}

/** One server's auth methods. The server id is part of every path, so an auth cannot be read through another server. */
export const mcpAuthApi = {
  list: async (serverId: string): Promise<McpServerAuth[]> =>
    (await request<{ auths: McpServerAuth[] }>(`/mcp/servers/${serverId}/auths`)).auths,
  create: async (serverId: string, input: McpAuthInput): Promise<McpServerAuth> =>
    await request<McpServerAuth>(`/mcp/servers/${serverId}/auths`, json('POST', input)),
  update: async (serverId: string, authId: string, patch: Partial<McpAuthInput>): Promise<McpServerAuth> =>
    await request<McpServerAuth>(`/mcp/servers/${serverId}/auths/${authId}`, json('PATCH', patch)),
  remove: async (serverId: string, authId: string): Promise<void> =>
    await request<void>(`/mcp/servers/${serverId}/auths/${authId}`, { method: 'DELETE' }),
  /** Discovery, registration and the URL to visit. The code comes back to the section, or is pasted into it. */
  startOauth: async (serverId: string, authId: string): Promise<McpOauthStart> =>
    await request<McpOauthStart>(`/mcp/servers/${serverId}/auths/${authId}/oauth/start`, { method: 'POST' }),
  finishOauth: async (input: { code: string; flowId?: string; state?: string }): Promise<{ serverId: string; authId: string }> =>
    await request<{ serverId: string; authId: string }>('/mcp/oauth/finish', json('POST', input)),
}

/** The enable list of one workspace. */
export const workspaceMcpApi = {
  list: async (workspaceId: string): Promise<WorkspaceMcpLink[]> =>
    (await request<{ servers: WorkspaceMcpLink[] }>(`/workspaces/${workspaceId}/mcp`)).servers,
  replace: async (workspaceId: string, servers: readonly WorkspaceMcpLink[]): Promise<WorkspaceMcpLink[]> =>
    (await request<{ servers: WorkspaceMcpLink[] }>(`/workspaces/${workspaceId}/mcp`, json('PUT', { servers })))
      .servers,
}

/** An agent's MCP grant: the server and, optionally, the auth its runs use. */
export const agentMcpApi = {
  list: async (agentId: string): Promise<AgentMcpLink[]> =>
    (await request<{ servers: AgentMcpLink[] }>(`/agents/${agentId}/mcp`)).servers,
  replace: async (agentId: string, servers: readonly AgentMcpLink[]): Promise<AgentMcpLink[]> =>
    (await request<{ servers: AgentMcpLink[] }>(`/agents/${agentId}/mcp`, json('PUT', { servers }))).servers,
}
