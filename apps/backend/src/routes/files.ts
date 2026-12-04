import { Readable } from 'node:stream'

import { BACKGROUND_CONTEXT, withAbortSignal, withCancel } from '@earendil-works/chord/context'
import type { Context } from '@earendil-works/chord/context'
import type { FastifyPluginAsync } from 'fastify'

import type { Agent } from '../agent.js'
import { listDirectory, openDownload, previewFile } from '../files/browse.js'
import type { FileEnvironment } from '../files/browse.js'
import { gitStatusOf } from '../files/git-status.js'
import { fileChunks } from '../files/stream.js'
import { AppError } from '../errors.js'

const uuid = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'

/** A path in a workspace, never a host path: absolute paths are handed to the containment check, not joined onto a root. */
const pathProperty = { type: 'string', maxLength: 4096 } as const

const workspaceIdParams = {
  type: 'object',
  properties: { workspaceId: { type: 'string', pattern: uuid } },
  required: ['workspaceId'],
  additionalProperties: false,
} as const

const listQuery = {
  type: 'object',
  properties: { path: pathProperty, hidden: { type: 'string', enum: ['true', 'false'] } },
  additionalProperties: false,
} as const

const contentQuery = {
  type: 'object',
  properties: {
    path: pathProperty,
    startLine: { type: 'integer', minimum: 1 },
    maxLines: { type: 'integer', minimum: 1 },
  },
  required: ['path'],
  additionalProperties: false,
} as const

const rawQuery = {
  type: 'object',
  properties: {
    path: pathProperty,
    download: { type: 'string', enum: ['true', 'false'] },
    /** The client's explicit "yes, stream this large file": without it a file over the cap is refused, not truncated. */
    large: { type: 'string', enum: ['true', 'false'] },
  },
  required: ['path'],
  additionalProperties: false,
} as const

const entrySchema = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    path: { type: 'string' },
    kind: { type: 'string', enum: ['file', 'directory', 'symlink'] },
    size: { type: 'integer' },
    mtimeMs: { type: 'number' },
  },
  required: ['name', 'path', 'kind', 'size', 'mtimeMs'],
} as const

const directorySchema = {
  type: 'object',
  properties: {
    path: { type: 'string' },
    entries: { type: 'array', items: entrySchema },
    done: { type: 'boolean' },
  },
  required: ['path', 'entries', 'done'],
} as const

const gitStatusSchema = {
  type: 'object',
  properties: { statuses: { type: 'object', additionalProperties: true } },
  required: ['statuses'],
} as const

interface WorkspaceParams {
  workspaceId: string
}

interface ListQuery {
  path?: string
  hidden?: 'true' | 'false'
}

interface ContentQuery {
  path: string
  startLine?: number
  maxLines?: number
}

interface RawQuery {
  path: string
  download?: 'true' | 'false'
  large?: 'true' | 'false'
}

/** Every request gets its own deadline: a container that stopped answering must not hold a route open for a minute. */
const REQUEST_TIMEOUT_MS = 30_000

/** What the file browser needs from the agent, and nothing else: this is what a route test has to provide. */
export interface FileRoutesAgent {
  readonly workspaces: Agent['workspaces']
  readonly openWorkspaceEnv: (workspaceId: string, context: Context) => Promise<FileEnvironment | undefined>
}

export interface FileRoutesOptions {
  readonly agent: FileRoutesAgent
}

/** How a name is quoted in `Content-Disposition`: RFC 5987, so a space, an emoji or a comma survives the header. */
export const contentDisposition = (name: string, inline: boolean): string => {
  const base = inline ? 'inline' : 'attachment'
  const safe = name.replaceAll(/["\\\r\n]/g, '_')
  const encoded = encodeURIComponent(name).replaceAll("'", '%27')

  return `${base}; filename="${safe}"; filename*=UTF-8''${encoded}`
}

const timedContext = (): Context => withAbortSignal(AbortSignal.timeout(REQUEST_TIMEOUT_MS), BACKGROUND_CONTEXT)

/**
 * A workspace's files, read-only.
 *
 * A signed-in user who can see a workspace can read its files: that is what owning the workspace already means, and it
 * is the same rule its terminal follows. Containment is never decided here — every path goes through
 * `resolveFile`/`resolveWorkspacePath`, which compares canonical paths rather than joined strings.
 *
 * Workspaces come from the agent rather than a repository, so the routes hold no storage and answer for the same
 * owner-scoped list the workspace manager shows. General has no container to read (`409 FILE_NO_ENVIRONMENT`).
 */
export const fileRoutes: FastifyPluginAsync<FileRoutesOptions> = async (server, options) => {
  const { agent } = options

  /** The workspace the id names, or a 404: an id the owner cannot see is indistinguishable from one that does not exist. */
  const requireWorkspace = async (workspaceId: string) => {
    const workspace = (await agent.workspaces()).find((candidate) => candidate.id === workspaceId)
    if (workspace === undefined) {
      throw new AppError('the workspace does not exist', { statusCode: 404, code: 'WORKSPACE_NOT_FOUND' })
    }

    return workspace
  }

  /** The container to read, opened per request: a workspace without one is a conflict, not a missing file. */
  const requireEnvironment = async (workspaceId: string, context: Context) => {
    const workspace = await requireWorkspace(workspaceId)
    const env = await agent.openWorkspaceEnv(workspace.id, context)
    if (env === undefined) {
      throw new AppError('this workspace has no container to browse', {
        statusCode: 409,
        code: 'FILE_NO_ENVIRONMENT',
      })
    }

    return env
  }

  server.get<{ Params: WorkspaceParams; Querystring: ListQuery }>(
    '/workspaces/:workspaceId/files',
    { schema: { params: workspaceIdParams, querystring: listQuery, response: { 200: directorySchema } } },
    async (request) => {
      const context = timedContext()
      const env = await requireEnvironment(request.params.workspaceId, context)

      return listDirectory(env, request.query.path ?? '.', { hidden: request.query.hidden === 'true' }, context)
    },
  )

  // No response schema on purpose: the payload is a union discriminated on `kind`, and a serializer that knows only one
  // branch would drop the fields of the others. The TypeScript union is the contract; the frontend narrows on `kind`.
  server.get<{ Params: WorkspaceParams; Querystring: ContentQuery }>(
    '/workspaces/:workspaceId/files/content',
    { schema: { params: workspaceIdParams, querystring: contentQuery } },
    async (request) => {
      const context = timedContext()
      const env = await requireEnvironment(request.params.workspaceId, context)

      return previewFile(
        env,
        request.query.path,
        {
          startLine: request.query.startLine,
          maxLines: request.query.maxLines,
        },
        context,
      )
    },
  )

  server.get<{ Params: WorkspaceParams; Querystring: RawQuery }>(
    '/workspaces/:workspaceId/files/raw',
    { schema: { params: workspaceIdParams, querystring: rawQuery } },
    async (request, reply) => {
      // The stream outlives the handler, so its cancellation is its own: a client that disconnects mid-file stops the
      // reads (the generator checks the signal) and the `finally` below closes the reader.
      const { context, cancel } = withCancel(BACKGROUND_CONTEXT)
      const env = await requireEnvironment(request.params.workspaceId, context)
      const download = await openDownload(env, request.query.path, { large: request.query.large === 'true' }, context)
      const name = download.path.split('/').at(-1) ?? download.path
      const inline = download.inline && request.query.download !== 'true'

      reply
        .code(200)
        .header('content-type', download.mediaType)
        .header('content-length', String(download.size))
        .header('content-disposition', contentDisposition(name, inline))
        .header('cache-control', 'private, no-store')
        // The browser must not second-guess the type we sniffed; without this a text file named `.html` is a script.
        .header('x-content-type-options', 'nosniff')

      request.raw.once('close', cancel)

      const chunks = fileChunks(download.reader, download.size, context)
      return reply.send(Readable.from((async function * () {
        try {
          yield * chunks
        } catch (error) {
          // Headers are already out, so a read failure can only end the stream; the panel shows the size mismatch.
          request.log.warn({ err: error }, 'file download failed mid-stream')
        } finally {
          await chunks.return(undefined)
          await download.reader.close(BACKGROUND_CONTEXT)
        }
      })()))
    },
  )

  server.get<{ Params: WorkspaceParams }>(
    '/workspaces/:workspaceId/files/git-status',
    { schema: { params: workspaceIdParams, response: { 200: gitStatusSchema } } },
    async (request) => {
      const context = timedContext()
      const env = await requireEnvironment(request.params.workspaceId, context)

      return { statuses: await gitStatusOf(env, context) }
    },
  )
}
