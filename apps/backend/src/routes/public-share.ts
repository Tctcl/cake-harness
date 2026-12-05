import { Buffer } from 'node:buffer'

import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'

import type { Agent } from '../agent.js'
import { AppError } from '../errors.js'
import { SANDBOXED_FILE_CONTENT_SECURITY_POLICY, servedFileContentDisposition } from '../files/served-file.js'
import { previewOf, shareHead } from '../sharing/link-preview.js'
import { ShareRateLimit } from '../sharing/public-rate-limit.js'
import type { SendIndex } from '../static.js'

/**
 * What a share page may load. The page is one file, one script and its own images, so everything else is refused:
 * no third-party origin, no frame around it, no form and no inline script. `style-src` allows inline styles because the
 * app's styling is generated CSS injected by the bundle, and `img-src` allows `data:` for the same reason fonts and
 * icons do.
 *
 * The files a link carries get none of this: their bytes answer under `SANDBOXED_FILE_CONTENT_SECURITY_POLICY`, because a
 * script this page may load is a script a shared `.html` would run as this origin.
 */
export const SHARE_CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ')

/** One token per page, one page per token: a revoked or expired token answers exactly like one that never existed. */
const shareNotFound = (): AppError =>
  new AppError('this link does not exist or has been revoked', { statusCode: 404, code: 'SHARE_NOT_FOUND' })

// No pattern: a segment that could not be a token is the same 404 as a token that was revoked, so a scanner cannot tell
// the two apart. `ShareApi.resolve` checks the shape before it reads anything.
const tokenParams = {
  type: 'object',
  properties: { token: { type: 'string' } },
  required: ['token'],
  additionalProperties: false,
} as const

/**
 * The file a conversation share carries. No pattern either: the view the route reads first names the files the link holds,
 * so an id it did not list is the same 404 as a token that never existed.
 */
const artifactParams = {
  type: 'object',
  properties: { token: { type: 'string' }, artifactId: { type: 'string' } },
  required: ['token', 'artifactId'],
  additionalProperties: false,
} as const

const sharedMessageSchema = {
  type: 'object',
  properties: {
    id: { type: 'integer' },
    role: { type: 'string', enum: ['user', 'assistant'] },
    text: { type: 'string' },
  },
  required: ['id', 'role', 'text'],
  additionalProperties: false,
} as const

/** One tool call, drawn under the entry whose message made it. */
const sharedToolSchema = {
  type: 'object',
  properties: {
    entryId: { type: 'integer' },
    name: { type: 'string' },
    arguments: { type: ['string', 'null'] },
    result: { type: ['string', 'null'] },
    status: { type: 'string', enum: ['running', 'ok', 'error'] },
    truncated: { type: 'boolean' },
  },
  required: ['entryId', 'name', 'arguments', 'result', 'status', 'truncated'],
  additionalProperties: false,
} as const

/** One sub agent, with its own transcript reduced to its words. */
const sharedSubagentSchema = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    status: { type: 'string', enum: ['running', 'done', 'failed'] },
    messages: { type: 'array', items: sharedMessageSchema },
  },
  required: ['name', 'status', 'messages'],
  additionalProperties: false,
} as const

/** One file the link may serve: the id is the one its bytes are fetched by, and only these ids appear. */
const sharedArtifactSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    mimeType: { type: 'string' },
    size: { type: 'integer' },
    kind: { type: 'string', enum: ['image', 'pdf', 'markdown', 'text', 'other'] },
  },
  required: ['id', 'name', 'mimeType', 'size', 'kind'],
  additionalProperties: false,
} as const

const publicShareSchema = {
  oneOf: [
    {
      type: 'object',
      properties: {
        kind: { type: 'string', const: 'artifact' },
        name: { type: 'string' },
        mimeType: { type: 'string' },
        size: { type: 'integer' },
        createdAt: { type: 'string' },
      },
      required: ['kind', 'name', 'mimeType', 'size', 'createdAt'],
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: {
        kind: { type: 'string', const: 'conversation' },
        title: { type: ['string', 'null'] },
        messages: { type: 'array', items: sharedMessageSchema },
        // Present only when the link's scope includes them: an absent key is a part the link does not carry.
        tools: { type: 'array', items: sharedToolSchema },
        subagents: { type: 'array', items: sharedSubagentSchema },
        artifacts: { type: 'array', items: sharedArtifactSchema },
        truncated: { type: 'boolean' },
      },
      required: ['kind', 'title', 'messages', 'truncated'],
      additionalProperties: false,
    },
  ],
} as const

/** The headers every public answer carries: unindexable, unembeddable, and readable by this origin alone. */
const publicHeaders = (reply: FastifyReply, policy = SHARE_CONTENT_SECURITY_POLICY): FastifyReply =>
  reply
    .header('x-robots-tag', 'noindex, nofollow, noarchive')
    .header('content-security-policy', policy)
    .header('referrer-policy', 'no-referrer')
    .header('x-content-type-options', 'nosniff')
    .header('cross-origin-resource-policy', 'same-origin')

export interface PublicShareOptions {
  readonly agent: Agent
  /** The built SPA's `index.html`; absent in development, where Vite serves the page. */
  readonly sendIndex: SendIndex | undefined
  /** The absolute origin this install answers on, so a card's `og:url` points where the link does. */
  readonly publicUrl: string
  readonly rateLimit?: ShareRateLimit | undefined
}

/**
 * The signed-out surface: four routes and nothing else. `/s/:token` answers the SPA, which renders only the share page,
 * with that share's Open Graph tags in its head — a crawler never runs the bundle, so the card has to be in the HTML;
 * `/s/:token/data` answers the target as JSON; `/s/:token/content` answers an artifact share's bytes, and
 * `/s/:token/artifacts/:artifactId/content` the bytes of one file a conversation share carries. None of them reads a
 * session, and none of them says anything about the workspace, the agent or any other conversation — the view is built by
 * `ShareApi.resolve` from the link alone, and the file route serves only an id that view listed.
 *
 * The limit is per client address and counted before the token is looked at, so walking tokens is what it stops.
 */
export const publicShareRoutes: FastifyPluginAsync<PublicShareOptions> = async (server, options) => {
  const limit = options.rateLimit ?? new ShareRateLimit()

  const gate = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const waitMs = limit.take(request.ip)
    if (waitMs <= 0) return

    reply.header('retry-after', String(Math.ceil(waitMs / 1000)))
    throw new AppError('too many requests for share links; try again shortly', {
      statusCode: 429,
      code: 'SHARE_RATE_LIMITED',
    })
  }

  server.get<{ Params: { token: string } }>(
    '/s/:token',
    { schema: { params: tokenParams }, config: { public: true } },
    async (request, reply) => {
      await gate(request, reply)
      const share = await options.agent.shares.resolve(request.params.token)
      if (share === undefined) throw shareNotFound()
      if (options.sendIndex === undefined) {
        throw new AppError('this install serves no pages', { statusCode: 404, code: 'SHARE_PAGE_UNAVAILABLE' })
      }

      publicHeaders(reply)
      // The tags go into the page itself: a crawler in a chat client does not run the bundle.
      options.sendIndex(reply, shareHead(previewOf(share, options.publicUrl, request.params.token)))

      return reply
    },
  )

  server.get<{ Params: { token: string } }>(
    '/s/:token/data',
    { schema: { params: tokenParams, response: { 200: publicShareSchema } }, config: { public: true } },
    async (request, reply) => {
      await gate(request, reply)
      const share = await options.agent.shares.resolve(request.params.token)
      if (share === undefined) throw shareNotFound()

      publicHeaders(reply)

      return share
    },
  )

  server.get<{ Params: { token: string } }>(
    '/s/:token/content',
    { schema: { params: tokenParams }, config: { public: true } },
    async (request, reply) => {
      await gate(request, reply)
      const share = await options.agent.shares.resolve(request.params.token)
      if (share === undefined || share.kind !== 'artifact') throw shareNotFound()
      // The public view names no id: the token is the only thing this route may use to find the bytes.
      const content = await options.agent.shares.artifactContent(request.params.token)
      if (content === undefined) throw shareNotFound()

      // The bytes are not the page: they are sandboxed, so a file that is a document cannot act as this origin.
      publicHeaders(reply, SANDBOXED_FILE_CONTENT_SECURITY_POLICY)
      reply
        .header('content-type', share.mimeType)
        .header('content-disposition', servedFileContentDisposition(share.name, share.mimeType))
        // A share dies before its bytes do: no cache may keep answering after the link is revoked.
        .header('cache-control', 'no-store')

      return reply.send(Buffer.from(content))
    },
  )

  server.get<{ Params: { token: string; artifactId: string } }>(
    '/s/:token/artifacts/:artifactId/content',
    { schema: { params: artifactParams }, config: { public: true } },
    async (request, reply) => {
      await gate(request, reply)
      const share = await options.agent.shares.resolve(request.params.token)
      // The view names the files the link carries, so this route reads it first: an id the link did not list is not a URL
      // of this share at all, whichever conversation the file belongs to.
      if (share === undefined || share.kind !== 'conversation') throw shareNotFound()
      const artifact = share.artifacts?.find((candidate) => candidate.id === request.params.artifactId)
      if (artifact === undefined) throw shareNotFound()
      const content = await options.agent.shares.artifactContent(request.params.token, artifact.id)
      if (content === undefined) throw shareNotFound()

      publicHeaders(reply, SANDBOXED_FILE_CONTENT_SECURITY_POLICY)
      reply
        .header('content-type', artifact.mimeType)
        .header('content-disposition', servedFileContentDisposition(artifact.name, artifact.mimeType))
        .header('cache-control', 'no-store')

      return reply.send(Buffer.from(content))
    },
  )
}
