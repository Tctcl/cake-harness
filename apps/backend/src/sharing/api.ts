import type { ArtifactApi, ArtifactSummary } from '../artifacts/api.js'
import { AppError } from '../errors.js'
import type {
  ShareKind,
  ShareLink,
  ShareLinkRepository,
  ShareLinkView,
} from './share-link-repository.js'
import { isShareToken } from './share-token.js'
import type { SharedMessage } from './shared-message.js'

/** The longest a link may live, and the shortest: a minute is enough to test one, a year is enough to forget one. */
export const SHARE_EXPIRY_MAX_HOURS = 24 * 365
export const SHARE_EXPIRY_MIN_HOURS = 1 / 60

/** How many lines one conversation share may name. Beyond that the whole conversation is the smaller answer. */
export const SHARE_ENTRY_LIMIT = 500

/** A link as the app shows it: the token to copy, and what it opens. */
export interface ShareLinkViewResponse {
  readonly id: string
  readonly token: string
  readonly kind: ShareKind
  readonly targetId: string
  readonly targetName: string | null
  readonly entryIds: readonly number[] | null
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
      /** True when the conversation outgrew the page ceiling and its oldest lines were not read. */
      readonly truncated: boolean
    }

export interface CreateShareInput {
  readonly kind: ShareKind
  readonly targetId: string
  /** For a conversation: the entries to share, or `null` for all of them. Ignored for an artifact. */
  readonly entryIds?: readonly number[] | null
  /** Hours until the link stops working; `null` keeps it until it is revoked. */
  readonly expiresInHours?: number | null
}

export interface ShareApi {
  create(input: CreateShareInput): Promise<ShareLinkViewResponse>
  list(): Promise<ShareLinkViewResponse[]>
  /** Answers `false` when the link is unknown, another owner's, or already revoked. */
  revoke(id: string): Promise<boolean>
  /** The public view a token opens, or `undefined` for unknown, revoked and expired tokens alike. */
  resolve(token: string): Promise<PublicShare | undefined>
  /**
   * The bytes an artifact token opens. Separate from `resolve`, which never names an id: the content route has only the
   * token, and the row it leads to is not something a page is told about.
   */
  artifactContent(token: string): Promise<Uint8Array | undefined>
}

export interface ShareApiOptions {
  readonly ownerId: string
  readonly links: Pick<ShareLinkRepository, 'create' | 'list' | 'revoke' | 'findByToken'>
  readonly artifacts: Pick<ArtifactApi, 'find' | 'content'>
  /** The owner of a thread, so somebody else's conversation cannot be shared; `undefined` when the thread is gone. */
  readonly threadOwner: (threadId: string) => Promise<string | undefined>
  readonly threadTitle: (threadId: string) => Promise<string | null | undefined>
  /**
   * The transcript of one conversation, reduced to what a share may carry. `entryIds` null reads all of it; an array reads
   * only those entries, and an id the conversation does not have simply does not appear.
   */
  readonly messages: (
    threadId: string,
    entryIds: readonly number[] | null,
  ) => Promise<{ readonly messages: readonly SharedMessage[]; readonly truncated: boolean }>
  readonly now?: (() => number) | undefined
}

const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

const targetNotFound = (): AppError =>
  new AppError('the thing to share does not exist', { statusCode: 404, code: 'SHARE_TARGET_NOT_FOUND' })

const invalidSelection = (message: string): AppError =>
  new AppError(message, { statusCode: 400, code: 'SHARE_SELECTION_INVALID' })

const checkedEntryIds = (entryIds: readonly number[] | null | undefined): readonly number[] | null => {
  if (entryIds === undefined || entryIds === null) return null
  if (entryIds.length === 0) throw invalidSelection('choose at least one message to share')
  if (entryIds.length > SHARE_ENTRY_LIMIT) {
    throw invalidSelection(`choose at most ${String(SHARE_ENTRY_LIMIT)} messages, or share the whole conversation`)
  }
  const unique = new Set<number>()
  for (const id of entryIds) {
    if (!Number.isSafeInteger(id) || id <= 0) throw invalidSelection('an entry id must be a positive integer')
    unique.add(id)
  }

  return [...unique].toSorted((left, right) => left - right)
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
  entryIds: link.entryIds,
  createdAt: link.createdAt.toISOString(),
  expiresAt: link.expiresAt === null ? null : link.expiresAt.toISOString(),
  revokedAt: link.revokedAt === null ? null : link.revokedAt.toISOString(),
})

const toViewResponse = (view: ShareLinkView): ShareLinkViewResponse => toResponse(view, view.targetName)

/** A dead link and a link that never existed answer the same: one code, so a probe learns nothing from a 404. */
const isLive = (link: ShareLink, now: number): boolean =>
  link.revokedAt === null && (link.expiresAt === null || link.expiresAt.getTime() > now)

const publicArtifact = (artifact: ArtifactSummary): PublicShare => ({
  kind: 'artifact',
  name: artifact.name,
  mimeType: artifact.mimeType,
  size: artifact.size,
  createdAt: artifact.createdAt,
})

/**
 * Share links, and what one opens.
 *
 * Creating a link validates the target's ownership first: an artifact is looked up through the owner-scoped repository, so
 * another person's file is "not found" rather than "not yours", and a conversation is checked against its thread's owner.
 * Resolving a token is the only read that does not name an owner — that is the point of the link — so it returns the
 * smallest view that still answers the question: an artifact's metadata, or a conversation's title and chosen lines.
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
      const entryIds = checkedEntryIds(input.entryIds)
      const link = await options.links.create(options.ownerId, {
        kind: 'conversation',
        targetId: input.targetId,
        entryIds,
        expiresAt,
      })

      return toResponse(link, await options.threadTitle(input.targetId) ?? null)
    },

    async list() {
      return (await options.links.list(options.ownerId)).map(toViewResponse)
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
      const shared = await options.messages(link.targetId, link.entryIds)

      return { kind: 'conversation', title, messages: shared.messages, truncated: shared.truncated }
    },

    async artifactContent(token) {
      const link = await liveLink(token)
      if (link === undefined || link.kind !== 'artifact') return undefined

      return await options.artifacts.content(link.targetId)
    },
  }
}
