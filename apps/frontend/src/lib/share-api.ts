import type { ArtifactKind } from './artifact-api.ts'
import { request } from './http.ts'

/** What a token opens. */
export type ShareKind = 'artifact' | 'conversation'

/**
 * What a link may show. A conversation link always carries the conversation's words; everything else here is a choice
 * made when it was created, and the backend — not the page — is what enforces it.
 */
export interface ShareScope {
  readonly toolCalls: boolean
  readonly subagents: boolean
  readonly artifacts: boolean
  /** The files this link leaves out of the ones the conversation sent. */
  readonly excludedArtifactIds: readonly string[]
}

/** A scope before it is stored: every field is a choice, and an absent one takes the default. */
export interface ShareScopeInput {
  readonly toolCalls?: boolean
  readonly subagents?: boolean
  readonly artifacts?: boolean
  readonly excludedArtifactIds?: readonly string[]
}

/** The narrowest link there is: the words, and nothing else. */
export const DEFAULT_SHARE_SCOPE: ShareScope = {
  toolCalls: false,
  subagents: false,
  artifacts: false,
  excludedArtifactIds: [],
}

/** A link as the app and the Settings list see it: the token to copy, and what it opens. */
export interface ShareLink {
  readonly id: string
  readonly token: string
  readonly kind: ShareKind
  readonly targetId: string
  /** The artifact's name or the conversation's title; `null` when the target was deleted. */
  readonly targetName: string | null
  readonly scope: ShareScope
  readonly createdAt: string
  readonly expiresAt: string | null
  readonly revokedAt: string | null
}

export interface CreateShareInput {
  readonly kind: ShareKind
  readonly targetId: string
  readonly scope?: ShareScopeInput
  /** Hours until the link stops working; `null` keeps it until it is revoked. */
  readonly expiresInHours?: number | null
}

export interface EditShareInput {
  /** Absent leaves the scope as it is. */
  readonly scope?: ShareScopeInput
  /** Absent leaves the expiry as it is; `null` clears it. */
  readonly expiresInHours?: number | null
}

/** The expiry a dialog offers, and the value it sends: `null` is a link that lasts until it is revoked. */
export const SHARE_EXPIRIES: readonly { readonly label: string; readonly hours: number | null }[] = [
  { label: '1 hour', hours: 1 },
  { label: '1 day', hours: 24 },
  { label: '7 days', hours: 24 * 7 },
  { label: '30 days', hours: 24 * 30 },
  { label: 'No expiry', hours: null },
]

export const createShare = async (input: CreateShareInput): Promise<ShareLink> =>
  await request<ShareLink>('/shares', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  })

export const listShares = async (): Promise<ShareLink[]> =>
  (await request<{ links: ShareLink[] }>('/shares')).links

/** Changes what a live link shows and when it dies; the token it already has does not change. */
export const editShare = async (id: string, input: EditShareInput): Promise<ShareLink> =>
  await request<ShareLink>(`/shares/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  })

export const revokeShare = async (id: string): Promise<void> => {
  await request<undefined>(`/shares/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

/** The link a person pastes into a message: the page, not the JSON behind it. */
export const shareUrl = (token: string): string => `${globalThis.location.origin}/s/${token}`

/** One line of a shared conversation: the words, and whose they were. */
export interface SharedMessage {
  readonly id: number
  readonly role: 'user' | 'assistant'
  readonly text: string
}

/** One tool call a shared conversation may carry, placed under the line whose message made it. */
export interface SharedToolCall {
  readonly entryId: number
  readonly name: string
  readonly arguments: string | null
  readonly result: string | null
  readonly status: 'running' | 'ok' | 'error'
  readonly truncated: boolean
}

/** One sub agent the link carries, with the words of its own transcript. */
export interface SharedSubagent {
  readonly name: string
  readonly status: 'running' | 'done' | 'failed'
  readonly messages: readonly SharedMessage[]
}

/** One file the link carries: its bytes are fetched under the share token, and only these ids appear. */
export interface SharedArtifact {
  readonly id: string
  readonly name: string
  readonly mimeType: string
  readonly size: number
  readonly kind: ArtifactKind
}

/** What a signed-out visitor may see. Nothing about the workspace, the agent, or any other conversation. */
export type PublicShare =
  | {
      readonly kind: 'artifact'
      readonly name: string
      readonly mimeType: string
      readonly size: number
      readonly createdAt: string
    }
  | {
      readonly kind: 'conversation'
      readonly title: string | null
      readonly messages: readonly SharedMessage[]
      /** Present only when the link's scope includes tool calls. */
      readonly tools?: readonly SharedToolCall[]
      /** Present only when the link's scope includes sub agents. */
      readonly subagents?: readonly SharedSubagent[]
      /** Present only when the link's scope includes files, and never holding one the link left out. */
      readonly artifacts?: readonly SharedArtifact[]
      readonly truncated: boolean
    }

/**
 * The public read. It answers 404 for unknown, revoked and expired tokens alike, so the page has one message for all
 * three rather than a hint about which links ever existed.
 */
export const readPublicShare = async (token: string): Promise<PublicShare> =>
  await request<PublicShare>(`/s/${encodeURIComponent(token)}/data`)

/** An artifact share's bytes under its token: the only URL that page downloads from. */
export const publicArtifactPath = (token: string): string => `/s/${encodeURIComponent(token)}/content`

/** One file of a conversation share: a URL only while the link's scope includes that file. */
export const conversationArtifactPath = (token: string, artifactId: string): string =>
  `/s/${encodeURIComponent(token)}/artifacts/${encodeURIComponent(artifactId)}/content`

/** The token in a share URL, or `null` when this is not a share page. */
export const tokenFromPath = (pathname: string): string | null => {
  const match = /^\/s\/([^/]+)\/?$/.exec(pathname)

  return match?.[1] === undefined ? null : decodeURIComponent(match[1])
}
