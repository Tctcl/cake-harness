import { Buffer } from 'node:buffer'

import type { FastifyPluginAsync } from 'fastify'

import type { Agent } from '../agent.js'
import { artifactContentOrThrow } from '../artifacts/api.js'
import { AppError } from '../errors.js'
import { SANDBOXED_FILE_CONTENT_SECURITY_POLICY, servedFileContentDisposition } from '../files/served-file.js'

const uuid = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'

const threadIdParams = {
  type: 'object',
  properties: { threadId: { type: 'string', pattern: uuid } },
  required: ['threadId'],
  additionalProperties: false,
} as const

const artifactIdParams = {
  type: 'object',
  properties: { artifactId: { type: 'string', pattern: uuid } },
  required: ['artifactId'],
  additionalProperties: false,
} as const

const artifactSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    mimeType: { type: 'string' },
    kind: { type: 'string', enum: ['image', 'pdf', 'markdown', 'text', 'other'] },
    size: { type: 'integer' },
    callId: { type: ['string', 'null'] },
    createdBy: { type: 'string', enum: ['agent', 'user'] },
    createdAt: { type: 'string' },
  },
  required: ['id', 'name', 'mimeType', 'kind', 'size', 'callId', 'createdBy', 'createdAt'],
  additionalProperties: false,
} as const

const artifactListSchema = {
  type: 'object',
  properties: { artifacts: { type: 'array', items: artifactSchema } },
  required: ['artifacts'],
  additionalProperties: false,
} as const

const notFound = (): AppError =>
  new AppError('the artifact does not exist', { statusCode: 404, code: 'ARTIFACT_NOT_FOUND' })

/**
 * The app's side of artifacts: the list the Info tab and the transcript read, the metadata of one, and its bytes.
 *
 * Every route scopes through the owner-bound api, so an id belonging to another person is a 404 rather than a 403 that
 * confirms it exists.
 */
export const artifactRoutes: FastifyPluginAsync<{ agent: Agent }> = async (server, options) => {
  server.get<{ Params: { threadId: string } }>(
    '/threads/:threadId/artifacts',
    { schema: { params: threadIdParams, response: { 200: artifactListSchema } } },
    async (request) => ({ artifacts: await options.agent.artifacts.list(request.params.threadId) }),
  )

  server.get<{ Params: { artifactId: string } }>(
    '/artifacts/:artifactId',
    { schema: { params: artifactIdParams, response: { 200: artifactSchema } } },
    async (request) => {
      const artifact = await options.agent.artifacts.find(request.params.artifactId)
      if (artifact === undefined) throw notFound()

      return artifact
    },
  )

  // No JSON schema: the answer is the file. `content-type` comes from the row, and a browser that ignores the inline
  // disposition still saves the bytes under the name the card showed. The policy is the sandboxed one: this route serves
  // an agent's own file from the app's origin, so a `.html` artifact must not run as Cake.
  server.get<{ Params: { artifactId: string } }>(
    '/artifacts/:artifactId/content',
    { schema: { params: artifactIdParams } },
    async (request, reply) => {
      const artifact = await options.agent.artifacts.find(request.params.artifactId)
      if (artifact === undefined) throw notFound()
      const content = await artifactContentOrThrow(options.agent.artifacts, artifact.id)

      reply
        .header('content-type', artifact.mimeType)
        .header('content-disposition', servedFileContentDisposition(artifact.name, artifact.mimeType))
        .header('content-security-policy', SANDBOXED_FILE_CONTENT_SECURITY_POLICY)
        .header('x-content-type-options', 'nosniff')
        // The bytes never change under an id, so a cached copy stays right; the card asks for the same URL every time.
        .header('cache-control', 'private, max-age=3600')

      return reply.send(Buffer.from(content))
    },
  )
}
