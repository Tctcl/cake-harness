import { request } from './http.ts'

/** What a token opens. */
export type ShareKind = 'artifact' | 'conversation'

/** A link as the app and the Settings list see it: the token to copy, and what it opens. */
export interface ShareLink {
  readonly id: string
  readonly token: string
  readonly kind: ShareKind
  readonly targetId: string
  /** The artifact's name or the conversation's title; `null` when the target was deleted. */
  readonly targetName: string | null
  readonly entryIds: readonly number[] | null
  readonly createdAt: string
  readonly expiresAt: string | null
  readonly revokedAt: string | null
}

export interface CreateShareInput {
  readonly kind: ShareKind
  readonly targetId: string
  /** For a conversation: the entries to share, or `null` for all of them. */
  readonly entryIds?: readonly number[] | null
  /** Hours until the link stops working; `null` keeps it until it is revoked. */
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
      readonly truncated: boolean
    }

/**
 * The public read. It answers 404 for unknown, revoked and expired tokens alike, so the page has one message for all
 * three rather than a hint about which links ever existed.
 */
export const readPublicShare = async (token: string): Promise<PublicShare> =>
  await request<PublicShare>(`/s/${encodeURIComponent(token)}/data`)

/** An artifact's bytes under its token: the only URL a share page downloads from. */
export const publicArtifactPath = (token: string): string => `/s/${encodeURIComponent(token)}/content`

/** The token in a share URL, or `null` when this is not a share page. */
export const tokenFromPath = (pathname: string): string | null => {
  const match = /^\/s\/([^/]+)\/?$/.exec(pathname)

  return match?.[1] === undefined ? null : decodeURIComponent(match[1])
}
