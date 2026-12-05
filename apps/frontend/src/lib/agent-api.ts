import type { ApprovalPolicyLayer } from './approval-policy.ts'
import type { ChatAgent, ThinkingLevel } from './chat-api.ts'
import { request } from './http.ts'

/** What the agent form edits. `null` for the key or the model hands it back to the owner's default. */
export interface AgentDraft {
  readonly name: string
  readonly description: string
  readonly allowAll: boolean
  readonly systemPromptAppend: string
  readonly instructions: string
  readonly credentialId: string | null
  readonly modelId: string | null
  readonly thinkingLevel: ThinkingLevel
  /** What this agent's tool calls may do once their grants allowed them; an empty layer leaves the defaults alone. */
  readonly approvalPolicy: ApprovalPolicyLayer
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

/** The owner's global agents: no project owns them, so they are edited from Settings rather than a project tab. */
const GLOBAL = '/agents'

export const listGlobalAgents = async (archived = false): Promise<ChatAgent[]> =>
  (await request<{ agents: ChatAgent[] }>(`${GLOBAL}${archived ? '?archived=true' : ''}`)).agents

export const createGlobalAgent = async (draft: AgentDraft): Promise<ChatAgent> =>
  await request<ChatAgent>(GLOBAL, json('POST', draft))

export const updateGlobalAgent = async (id: string, draft: Partial<AgentDraft>): Promise<ChatAgent> =>
  await request<ChatAgent>(`${GLOBAL}/${id}`, json('PATCH', draft))

export const setGlobalAgentArchived = async (id: string, archived: boolean): Promise<ChatAgent> =>
  await request<ChatAgent>(`${GLOBAL}/${id}/${archived ? 'archive' : 'restore'}`, { method: 'POST' })

export const deleteGlobalAgent = async (id: string): Promise<void> => {
  await request<void>(`${GLOBAL}/${id}`, { method: 'DELETE' })
}
