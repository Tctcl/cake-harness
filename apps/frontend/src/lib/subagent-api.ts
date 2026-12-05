import type { ThinkingLevel } from './chat-api.ts'
import { request } from './http.ts'

/** A profile a parent agent can delegate to, including the models a delegation may choose. */
export interface ChatSubagent {
  readonly id: string
  /** `null` is a global sub agent: callable from every project that can see it. */
  readonly projectId: string | null
  readonly name: string
  readonly description: string
  readonly allowAll: boolean
  /** Callable from every project that can see it, without a caller row per parent. */
  readonly callableByAll: boolean
  readonly systemPromptAppend: string
  readonly instructions: string
  readonly credentialId: string | null
  /** The model used when the parent does not deliberately choose another allowed one. */
  readonly modelId: string
  readonly thinkingLevel: ThinkingLevel
  readonly allowedModels: readonly string[]
  readonly callableBy: readonly string[]
  readonly archivedAt: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

export interface SubagentDraft {
  readonly name: string
  readonly description: string
  readonly allowAll: boolean
  readonly callableByAll: boolean
  readonly systemPromptAppend: string
  readonly instructions: string
  readonly credentialId: string | null
  readonly modelId: string
  readonly thinkingLevel: ThinkingLevel
  readonly allowedModels: readonly string[]
  readonly callableBy: readonly string[]
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

/** Every sub agent is the owner's and edited from Settings: every project sees them and may delegate to them. */
const GLOBAL = '/agents/subagents'

export const listSubagents = async (archived = false): Promise<ChatSubagent[]> =>
  (await request<{ subagents: ChatSubagent[] }>(`${GLOBAL}${archived ? '?archived=true' : ''}`)).subagents

export const createSubagent = async (draft: SubagentDraft): Promise<ChatSubagent> =>
  await request<ChatSubagent>(GLOBAL, json('POST', draft))

export const updateSubagent = async (id: string, draft: Partial<SubagentDraft>): Promise<ChatSubagent> =>
  await request<ChatSubagent>(`${GLOBAL}/${id}`, json('PATCH', draft))

export const setSubagentArchived = async (id: string, archived: boolean): Promise<ChatSubagent> =>
  await request<ChatSubagent>(`${GLOBAL}/${id}/${archived ? 'archive' : 'restore'}`, { method: 'POST' })

export const deleteSubagent = async (id: string): Promise<void> => {
  await request<void>(`${GLOBAL}/${id}`, { method: 'DELETE' })
}
