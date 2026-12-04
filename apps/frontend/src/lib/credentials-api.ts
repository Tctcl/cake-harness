/**
 * The keys the user owns. A credential is written once and listed without its secret: the page shows what a key is for,
 * never what it contains.
 */

import { request } from './http.ts'

/**
 * What a credential is for. A Brave Search key configures the search backend, a GitHub token is delivered to containers, an
 * MCP key answers for one server. A model provider is not one of these: it is an account under Settings → Providers.
 */
export type CredentialKind = 'mcp' | 'github-token' | 'brave-search'

export interface Credential {
  readonly id: string
  readonly kind: CredentialKind
  readonly name: string
  /** ISO 8601, or `null` for a key that does not expire. */
  readonly expiresAt: string | null
  /** Free text about an `mcp` key, such as where it came from. */
  readonly note: string | null
  /** The MCP server an `mcp` key answers for: what the MCP editor filters the dropdown by. */
  readonly mcpId: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

export interface CredentialInput {
  readonly kind: CredentialKind
  readonly name: string
  readonly value: string
  readonly expiresAt?: string | null
  readonly note?: string | null
  readonly mcpId?: string | null
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

export const listCredentials = async (): Promise<Credential[]> =>
  (await request<{ credentials: Credential[] }>('/credentials')).credentials

export const createCredential = async (input: CredentialInput): Promise<Credential> =>
  await request<Credential>('/credentials', json('POST', input))

export const deleteCredential = async (id: string): Promise<void> =>
  await request<void>(`/credentials/${id}`, { method: 'DELETE' })
