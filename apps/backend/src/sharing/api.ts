import type { ArtifactApi } from '../artifacts/api.js'
import { AppError } from '../errors.js'
import type { ConversationShareSource } from './conversation-share.js'
import type { ShareScope, ShareScopeInput } from './scope.js'
import { checkedScope, ShareScopeError } from './scope.js'
import type {
  ShareKind,
  ShareLink,
  ShareLinkPatch,
  ShareLinkRepository,
  ShareLinkView,
} from './share-link-repository.js'
import { isShareToken } from './share-token.js'
import type { SharedMessage } from './shared-message.js'
import type { SharedArtifact, SharedSubagent, SharedToolCall } from './shared-transcript.js'

/** The longest a link may live, and the shortest: a minute is enough to test one, a year is enough to forget one. */
export const SHARE_EXPIRY_MAX_HOURS = 24 * 365
export const SHARE_EXPIRY_MIN_HOURS = 1 / 60

/** A link as the app shows it: the token to copy, and what it opens. */
export interface ShareLinkViewResponse {
  readonly id: string
  readonly token: string
  readonly kind: ShareKind
  readonly targetId: string
  readonly targetName: string | null
  readonly scope: ShareScope
  readonly createdAt: string
  readonly expiresAt: string | null
  readonly revokedAt: string | null
}

/** What a signed-out visitor may see at `/s/:token`. Nothing about the workspace, the agent, or any other conversation. */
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
      readonly tools?: readonly SharedToolCall[] | undefined
      /** Present only when the link's scope includes sub agents. */
      readonly subagents?: readonly SharedSubagent[] | undefined
      /**
       * Present only when the link's scope includes files, and never holding one the link excluded. Each carries the id the
       * content route needs, which is the one id a conversation share may name: a file whose bytes this very link serves.
       */
      readonly artifacts?: readonly SharedArtifact[] | undefined
      /** True when the conversation outgrew the page ceiling and its oldest lines were not read. */
      readonly truncated: boolean
    }

export interface CreateShareInput {
  readonly kind: ShareKind
  readonly targetId: string
  /** What the link may show besides the conversation's words; absent means words only. */
  readonly scope?: unknown
  /** Hours until the link stops working; `null` keeps it until it is revoked. */
  readonly expiresInHours?: number | null
}

export interface EditShareInput {
  /** The new scope, or absent to leave it as it is. */
  readonly scope?: unknown
  /** The new expiry in hours, `null` for none, or absent to leave it as it is. */
  readonly expiresInHours?: number | null
}

export interface ShareApi {
  create(input: CreateShareInput): Promise<ShareLinkViewResponse>
  list(): Promise<ShareLinkViewResponse[]>
  /** Answers `undefined` when the link is unknown, another owner's, or already revoked. */
  edit(id: string, input: EditShareInput): Promise<ShareLinkViewResponse | undefined>
  /** Answers `false` when the link is unknown, another owner's, or already revoked. */
  revoke(id: string): Promise<boolean>
  /** The public view a token opens, or `undefined` for unknown, revoked and expired tokens alike. */
  resolve(token: string): Promise<PublicShare | undefined>
  /**
   * The bytes an artifact token opens, or — under a conversation token — the bytes of one artifact that token's scope
   * includes. Separate from `resolve`, which never names an id of an artifact share: the content route has only the token.
   */
  artifactContent(token: string, artifactId?: string): Promise<Uint8Array | undefined>
}

export interface ShareApiOptions {
  readonly ownerId: string
  readonly links: Pick<ShareLinkRepository, 'create' | 'list' | 'update' | 'revoke' | 'findByToken'>
  readonly artifacts: Pick<ArtifactApi, 'find' | 'findInThread' | 'list' | 'content'>
  /** The owner of a thread, so somebody else's conversation cannot be shared; `undefined` when the thread is gone. */
  readonly threadOwner: (threadId: string) => Promise<string | undefined>
  readonly threadTitle: (threadId: string) => Promise<string | null | undefined>
  /** One conversation reduced to everything a link could show; the scope decides what of it leaves. */
  readonly conversation: (threadId: string) => Promise<ConversationShareSource>
  readonly now?: (() => number) | undefined
}

const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

const targetNotFound = (): AppError =>
  new AppError('the thing to share does not exist', { statusCode: 404, code: 'SHARE_TARGET_NOT_FOUND' })

const invalidSelection = (message: string): AppError =>
  new AppError(message, { statusCode: 400, code: 'SHARE_SELECTION_INVALID' })

/** The scope as the request asked for it, with the shape nonsense turned into the refusal that names it. */
const checkedScopeOf = (input: unknown): ShareScope => {
  try {
    return checkedScope(input as ShareScopeInput | undefined)
  } catch (error) {
    if (error instanceof ShareScopeError) throw invalidSelection(error.message)
    throw error
  }
}

const checkedExpiry = (hours: number | null | undefined, now: number): Date | null => {
  if (hours === undefined || hours === null) return null
  if (!Number.isFinite(hours) || hours < SHARE_EXPIRY_MIN_HOURS || hours > SHARE_EXPIRY_MAX_HOURS) {
    throw invalidSelection(
      `an expiry must be between a minute and ${String(SHARE_EXPIRY_MAX_HOURS / 24)} days, or absent for never`,
    )
  }

  return new Date(now + hours * 60 * 60 * 1000)
}

const toResponse = (link: ShareLink, targetName: string | null): ShareLinkViewResponse => ({
  id: link.id,
  token: link.token,
  kind: link.kind,
  targetId: link.targetId,
  targetName,
  scope: link.scope,
  createdAt: link.createdAt.toISOString(),
  expiresAt: link.expiresAt === null ? null : link.expiresAt.toISOString(),
  revokedAt: link.revokedAt === null ? null : link.revokedAt.toISOString(),
})

const toViewResponse = (view: ShareLinkView): ShareLinkViewResponse => toResponse(view, view.targetName)

/** A dead link and a link that never existed answer the same: one code, so a probe learns nothing from a 404. */
const isLive = (link: ShareLink, now: number): boolean =>
  link.revokedAt === null && (link.expiresAt === null || link.expiresAt.getTime() > now)

const publicArtifact = (artifact: {
  readonly name: string
  readonly mimeType: string
  readonly size: number
  readonly createdAt: string
}): PublicShare => ({
  kind: 'artifact',
  name: artifact.name,
  mimeType: artifact.mimeType,
  size: artifact.size,
  createdAt: artifact.createdAt,
})

/** The conversation, filtered by what the link was allowed to show. Absent flags are absent keys, never empty arrays. */
const publicConversation = (
  title: string | null,
  source: ConversationShareSource,
  scope: ShareScope,
): PublicShare => {
  const excluded = new Set(scope.excludedArtifactIds)

  return {
    kind: 'conversation',
    title,
    messages: source.messages,
    ...(scope.toolCalls ? { tools: source.tools } : {}),
    ...(scope.subagents ? { subagents: source.subagents } : {}),
    ...(scope.artifacts
      ? { artifacts: source.artifacts.filter((artifact) => !excluded.has(artifact.id.toLowerCase())) }
      : {}),
    truncated: source.truncated,
  }
}

/**
 * Share links, and what one opens.
 *
 * Creating a link validates the target's ownership first: an artifact is looked up through the owner-scoped repository, so
 * another person's file is "not found" rather than "not yours", and a conversation is checked against its thread's owner.
 * Resolving a token is the only read that does not name an owner — that is the point of the link — so it returns the
 * smallest view that still answers the question: an artifact's metadata, or a conversation's title, its words and exactly
 * the parts of it the link's scope allows.
 */
export const createShareApi = (options: ShareApiOptions): ShareApi => {
  const now = options.now ?? Date.now

  /** The link a token names, if it is one and still live: the one lookup both public reads share. */
  const liveLink = async (token: string): Promise<ShareLink | undefined> => {
    if (!isShareToken(token)) return undefined
    const link = await options.links.findByToken(token)

    return link === undefined || !isLive(link, now()) ? undefined : link
  }

  return {
    async create(input) {
      const at = now()
      const expiresAt = checkedExpiry(input.expiresInHours, at)
      const scope = checkedScopeOf(input.scope)

      if (input.kind === 'artifact') {
        if (!UUID.test(input.targetId)) throw targetNotFound()
        const artifact = await options.artifacts.find(input.targetId)
        if (artifact === undefined) throw targetNotFound()
        const link = await options.links.create(options.ownerId, {
          kind: 'artifact',
          targetId: artifact.id,
          expiresAt,
        })

        return toResponse(link, artifact.name)
      }

      if (!UUID.test(input.targetId)) throw targetNotFound()
      const owner = await options.threadOwner(input.targetId)
      if (owner === undefined) throw targetNotFound()
      if (owner !== options.ownerId) {
        throw new AppError('the conversation belongs to somebody else', {
          statusCode: 403,
          code: 'SHARE_TARGET_FORBIDDEN',
        })
      }
      const link = await options.links.create(options.ownerId, {
        kind: 'conversation',
        targetId: input.targetId,
        scope,
        expiresAt,
      })

      return toResponse(link, await options.threadTitle(input.targetId) ?? null)
    },

    async list() {
      return (await options.links.list(options.ownerId)).map(toViewResponse)
    },

    async edit(id, input) {
      if (!UUID.test(id)) return undefined
      const patch: ShareLinkPatch = {
        ...(input.scope === undefined ? {} : { scope: checkedScopeOf(input.scope) }),
        ...(input.expiresInHours === undefined
          ? {}
          : { expiresAt: checkedExpiry(input.expiresInHours, now()) }),
      }
      const updated = await options.links.update(options.ownerId, id, patch)
      if (updated === undefined) return undefined

      return toResponse(updated, await options.threadTitle(updated.targetId) ?? null)
    },

    async revoke(id) {
      if (!UUID.test(id)) return false

      return await options.links.revoke(options.ownerId, id)
    },

    async resolve(token) {
      const link = await liveLink(token)
      if (link === undefined) return undefined

      if (link.kind === 'artifact') {
        const artifact = await options.artifacts.find(link.targetId)

        return artifact === undefined ? undefined : publicArtifact(artifact)
      }

      const title = await options.threadTitle(link.targetId)
      if (title === undefined) return undefined
      const source = await options.conversation(link.targetId)

      return publicConversation(title, source, link.scope)
    },

    async artifactContent(token, artifactId) {
      const link = await liveLink(token)
      if (link === undefined) return undefined

      if (link.kind === 'artifact') {
        // An artifact link opens one file: a second id in the path is not one of its URLs.
        if (artifactId !== undefined) return undefined

        return await options.artifacts.content(link.targetId)
      }
      if (artifactId === undefined || !link.scope.artifacts) return undefined
      if (link.scope.excludedArtifactIds.includes(artifactId.toLowerCase())) return undefined
      // The conversation is the authority on what its ids are: a file of another conversation is not found here.
      const artifact = await options.artifacts.findInThread(link.targetId, artifactId)
      if (artifact === undefined) return undefined

      return await options.artifacts.content(artifact.id)
    },
  }
}
