import { AppError } from '../errors.js'
import type { Artifact, ArtifactRepository } from './artifact-repository.js'
import type { ArtifactKind } from './artifact-kind.js'
import { artifactMimeType, artifactName, checkArtifactSize } from './artifact-kind.js'

/** The thread an artifact is filed under: its project, when it has one, and the conversation the durable log knows it by. */
export interface ArtifactThread {
  readonly id: string
  readonly projectId: string | null
  readonly conversationId: number
}

/** What one conversation collected. */
export interface ArtifactSummary {
  readonly id: string
  readonly name: string
  readonly mimeType: string
  readonly kind: ArtifactKind
  readonly size: number
  readonly callId: string | null
  readonly createdBy: 'agent' | 'user'
  readonly createdAt: string
}

export interface SendArtifactInput {
  /** The conversation the tool ran in; a delegated child conversation resolves to the thread that started it. */
  readonly conversationId: number
  readonly callId: string
  readonly name: string
  readonly bytes: Uint8Array
}

export interface ArtifactApi {
  /** Everything this conversation collected, oldest first. */
  list(threadId: string): Promise<ArtifactSummary[]>
  find(id: string): Promise<ArtifactSummary | undefined>
  /**
   * One artifact, only if it is filed under this conversation: the check a share link's bytes need, because a token names a
   * conversation and an artifact together and neither half may stand in for the other. `undefined` for a thread that is
   * gone, another owner's file and a file of another conversation alike.
   */
  findInThread(threadId: string, id: string): Promise<ArtifactSummary | undefined>
  /** The bytes of one artifact, or `undefined` when it is not this owner's. */
  content(id: string): Promise<Uint8Array | undefined>
  /** Store one artifact a tool sent, and answer the card that describes it. */
  send(input: SendArtifactInput): Promise<ArtifactSummary>
}

export interface ArtifactApiOptions {
  readonly ownerId: string
  readonly artifacts: ArtifactRepository
  readonly thread: (threadId: string) => Promise<ArtifactThread | undefined>
  /** The thread a conversation belongs to, following a delegation to the conversation that started it. */
  readonly threadOfConversation: (conversationId: number) => Promise<ArtifactThread | undefined>
}

export const toArtifactSummary = (artifact: Artifact): ArtifactSummary => ({
  id: artifact.id,
  name: artifact.name,
  mimeType: artifact.mimeType,
  kind: artifact.kind,
  size: artifact.size,
  callId: artifact.callId,
  createdBy: artifact.createdBy,
  createdAt: artifact.createdAt.toISOString(),
})

const threadNotFound = (): AppError =>
  new AppError('the conversation does not exist', { statusCode: 404, code: 'THREAD_NOT_FOUND' })

const artifactNotFound = (): AppError =>
  new AppError('the artifact does not exist', { statusCode: 404, code: 'ARTIFACT_NOT_FOUND' })

/** The ids are opaque, so a bad one is a 404 rather than a database error. */
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

export const createArtifactApi = (options: ArtifactApiOptions): ArtifactApi => {
  const { ownerId, artifacts, thread, threadOfConversation } = options

  return {
    async list(threadId) {
      const target = await thread(threadId)
      if (target === undefined) throw threadNotFound()

      return (await artifacts.listForConversation(ownerId, target.conversationId)).map(toArtifactSummary)
    },

    async find(id) {
      if (!UUID.test(id)) return undefined
      const found = await artifacts.find(ownerId, id)

      return found === undefined ? undefined : toArtifactSummary(found)
    },

    async findInThread(threadId, id) {
      if (!UUID.test(id)) return undefined
      const target = await thread(threadId)
      if (target === undefined) return undefined
      const found = await artifacts.find(ownerId, id)

      return found === undefined || found.conversationId !== target.conversationId
        ? undefined
        : toArtifactSummary(found)
    },

    async content(id) {
      if (!UUID.test(id)) return undefined

      return await artifacts.content(ownerId, id)
    },

    async send(input) {
      const target = await threadOfConversation(input.conversationId)
      if (target === undefined) {
        throw new AppError('artifacts belong to a conversation, and this one is unknown', {
          statusCode: 400,
          code: 'ARTIFACT_NO_THREAD',
        })
      }
      checkArtifactSize(input.bytes.byteLength)
      const name = artifactName(input.name)
      const stored = await artifacts.create(ownerId, {
        projectId: target.projectId,
        conversationId: target.conversationId,
        callId: input.callId,
        createdBy: 'agent',
        name,
        mimeType: artifactMimeType(name, input.bytes),
        bytes: input.bytes,
      })

      return toArtifactSummary(stored)
    },
  }
}

/** The card's bytes for a reader: the same 404 whoever asks, so an id that is not theirs is indistinguishable from none. */
export const artifactContentOrThrow = async (
  artifacts: Pick<ArtifactApi, 'content'>,
  id: string,
): Promise<Uint8Array> => {
  const content = await artifacts.content(id)
  if (content === undefined) throw artifactNotFound()

  return content
}
