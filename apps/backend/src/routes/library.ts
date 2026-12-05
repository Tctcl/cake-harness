import type { FastifyPluginAsync } from 'fastify'

import type { Agent } from '../agent.js'
import { AppError } from '../errors.js'
import type { LibraryBundle } from '../library/bundle.js'
import { bundleSchema, importableOf } from '../library/bundle.js'
import type { InstallableKind, LibraryKind } from '../library/manifest.js'

const kinds = ['agent', 'subagent', 'skill', 'mcp'] as const
const listedKinds = [...kinds, 'recipe'] as const

const browseQuery = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: [...listedKinds] },
    q: { type: 'string', maxLength: 200 },
  },
  additionalProperties: false,
} as const

const exportParams = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: [...kinds] },
    id: { type: 'string', minLength: 1, maxLength: 120 },
  },
  required: ['kind', 'id'],
  additionalProperties: false,
} as const

const itemParams = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: [...listedKinds] },
    name: { type: 'string', minLength: 1, maxLength: 120 },
  },
  required: ['kind', 'name'],
  additionalProperties: false,
} as const

const installBody = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: [...kinds] },
    name: { type: 'string', minLength: 1, maxLength: 120 },
    version: { type: 'string', maxLength: 40 },
    // Only asked for when the item runs code or is not first-party; the card asks with the same answer.
    confirm: { type: 'boolean' },
  },
  required: ['kind', 'name'],
  additionalProperties: false,
} as const

const updateBody = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: [...kinds] },
    name: { type: 'string', minLength: 1, maxLength: 120 },
    confirm: { type: 'boolean' },
  },
  required: ['kind', 'name'],
  additionalProperties: false,
} as const

const settingsBody = {
  type: 'object',
  properties: {
    indexPath: { type: 'string', minLength: 1, maxLength: 500 },
    sources: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 500 }, maxItems: 20 },
    firstPartyOnly: { type: 'boolean' },
  },
  additionalProperties: false,
} as const

const importBody = {
  type: 'object',
  properties: { body: { type: 'object' }, confirm: { type: 'boolean' } },
  required: ['body'],
  additionalProperties: false,
} as const

/** The API speaks an installed kind; the browse list also knows recipes, which no endpoint installs. */
const installable = (kind: LibraryKind): InstallableKind => {
  if (kind === 'recipe') {
    throw new AppError('recipes cannot be installed yet: they are listed and coming soon', {
      statusCode: 400,
      code: 'LIBRARY_RECIPE_NOT_INSTALLABLE',
    })
  }

  return kind
}

export const libraryRoutes: FastifyPluginAsync<{ agent: Agent }> = async (server, options) => {
  const { library } = options.agent

  server.get<{ Querystring: { kind?: LibraryKind; q?: string } }>(
    '/library',
    { schema: { querystring: browseQuery } },
    async (request) => await library.browse({ kind: request.query.kind, q: request.query.q }),
  )

  server.get('/library/installed', async () => ({ items: await library.installed() }))

  server.get('/library/settings', async () => await library.settings())

  server.put<{ Body: { indexPath?: string; sources?: string[]; firstPartyOnly?: boolean } }>(
    '/library/settings',
    { schema: { body: settingsBody } },
    async (request) => await library.saveSettings(request.body),
  )

  server.get<{ Params: { kind: LibraryKind; name: string } }>(
    '/library/items/:kind/:name',
    { schema: { params: itemParams } },
    async (request) => await library.detail(request.params.kind, request.params.name),
  )

  server.post<{ Body: { kind: InstallableKind; name: string; version?: string; confirm?: boolean } }>(
    '/library/installs',
    { schema: { body: installBody } },
    async (request) => await library.install(request.body),
  )

  server.post<{ Body: { kind: InstallableKind; name: string; confirm?: boolean } }>(
    '/library/updates',
    { schema: { body: updateBody } },
    async (request) => await library.update(request.body.kind, request.body.name, request.body.confirm === true),
  )

  // The bundle is the response body itself, not a field of one: exporting writes it to a file as it is.
  server.get<{ Params: { kind: LibraryKind; id: string } }>(
    '/library/export/:kind/:id',
    { schema: { params: exportParams } },
    async (request) => await library.exportItem(installable(request.params.kind), request.params.id),
  )

  server.post<{ Body: { body: Record<string, unknown>; confirm?: boolean } }>(
    '/library/import',
    { schema: { body: importBody } },
    async (request) => {
      const parsed = bundleSchema.safeParse(request.body.body)
      if (!parsed.success) {
        throw new AppError(`the file is not a Cake item bundle: ${parsed.error.issues[0]?.message ?? 'invalid'}`, {
          statusCode: 400,
          code: 'LIBRARY_BUNDLE_INVALID',
        })
      }
      // Validated before it is materialised, so an invalid manifest never reaches a repository.
      importableOf(parsed.data as LibraryBundle)

      return await library.importBundle(parsed.data as LibraryBundle, request.body.confirm === true)
    },
  )
}
