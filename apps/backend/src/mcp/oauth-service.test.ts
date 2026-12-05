import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import { describe, expect, it } from 'vitest'

import { createSecretBox } from '../auth/secret-box.js'
import type { AppError } from '../errors.js'
import { openCakeDatabase } from '../storage/postgres/index.js'
import { ensureLocalUser } from '../threads/local-user.js'
import { McpServerAuthRepository } from './auth-repository.js'
import { createMcpOauthService } from './oauth-service.js'
import { McpOauthFlowRepository } from './oauth-flow-repository.js'
import { McpServerRepository } from './server-repository.js'

/**
 * A sign-in against an authorization server that only exists in this process: discovery, the code exchange, and the
 * question that decides between them — whether the server registers clients itself.
 */
const url = process.env['DATABASE_URL']

interface FakeAuthorizationServer {
  readonly url: string
  readonly tokens: { readonly body: URLSearchParams; readonly authorization: string | undefined }[]
  readonly registrations: number
  readonly close: () => Promise<void>
}

const readBody = async (request: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(Buffer.from(chunk as Uint8Array))

  return Buffer.concat(chunks).toString('utf8')
}

const startAuthorizationServer = async (
  options: { readonly registersClients: boolean },
): Promise<FakeAuthorizationServer> => {
  const tokens: FakeAuthorizationServer['tokens'] = []
  let registrations = 0
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    void (async () => {
      const { port } = server.address() as AddressInfo
      const origin = `http://127.0.0.1:${String(port)}`
      const path = request.url ?? '/'

      if (path === '/register') {
        registrations += 1
        response.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify({ client_id: 'dynamic-client' }))

        return
      }
      if (path === '/token') {
        tokens.push({
          body: new URLSearchParams(await readBody(request)),
          authorization: request.headers.authorization === undefined ? undefined : String(request.headers.authorization),
        })
        response.writeHead(200, { 'content-type': 'application/json' }).end(
          JSON.stringify({ access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600 }),
        )

        return
      }
      if (path === '/.well-known/oauth-authorization-server') {
        response.writeHead(200, { 'content-type': 'application/json' }).end(
          JSON.stringify({
            authorization_endpoint: `${origin}/authorize`,
            token_endpoint: `${origin}/token`,
            ...(options.registersClients ? { registration_endpoint: `${origin}/register` } : {}),
            scopes_supported: ['mcp'],
          }),
        )

        return
      }
      // The probe and the protected-resource metadata both miss, so discovery falls back to this origin.
      response.writeHead(404).end()
    })()
  })
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address() as AddressInfo

  return {
    url: `http://127.0.0.1:${String(port)}/mcp`,
    tokens,
    get registrations() {
      return registrations
    },
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve()
        })
      })
    },
  }
}

if (url === undefined) {
  describe.skip('MCP sign-in (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  const run = Math.random().toString(36).slice(2, 8)
  let caseIndex = 0

  interface World {
    readonly servers: McpServerRepository
    readonly auths: McpServerAuthRepository
    readonly service: ReturnType<typeof createMcpOauthService>
    readonly ownerId: string
    readonly serverId: string
    readonly authId: string
  }

  /** One server row with one sign-in attached, and the service over the real repositories. */
  const withSignIn = async (
    fake: FakeAuthorizationServer,
    input: { readonly clientId?: string; readonly clientSecret?: string },
    use: (world: World) => Promise<void>,
  ): Promise<void> => {
    const prefix = `mo${run}_${caseIndex++}_`
    const database = await openCakeDatabase(url, { prefix })
    try {
      const schema = database.schema
      const ownerId = await ensureLocalUser(database.pool, schema)
      const secrets = createSecretBox('a-test-secret-key-for-the-mcp-sign-in')
      const servers = new McpServerRepository(database.pool, schema)
      const auths = new McpServerAuthRepository(database.pool, schema, secrets)
      const flows = new McpOauthFlowRepository(database.pool, schema, secrets)
      const server = await servers.create(ownerId, { name: 'internal', transport: 'http', url: fake.url })
      const auth = await auths.create(ownerId, server.id, {
        label: 'sso',
        kind: 'oauth',
        ...input,
      })
      const service = createMcpOauthService({
        ownerId,
        servers,
        auths,
        flows,
        publicUrl: 'https://cake.example.test',
        fetch: globalThis.fetch,
      })

      await use({ servers, auths, service, ownerId, serverId: server.id, authId: auth.id })
    } finally {
      await database.close()
    }
  }

  describe('an MCP sign-in against a server that does not register clients', () => {
    it('uses the client a person stored, in the URL and in the code exchange', async () => {
      const fake = await startAuthorizationServer({ registersClients: false })
      try {
        await withSignIn(fake, { clientId: 'cake-client', clientSecret: 'client_s3cret' }, async ({ service, auths, ownerId, serverId, authId }) => {
          const started = await service.start(serverId, authId)
          const authorization = new URL(started.authorizationUrl)

          expect(authorization.searchParams.get('client_id')).toBe('cake-client')
          expect(authorization.searchParams.get('scope')).toBe('mcp')
          // Nothing was registered: the person already did that with the server.
          expect(fake.registrations).toBe(0)

          await service.finish({ code: 'code-1', flowId: started.flowId, state: authorization.searchParams.get('state') ?? '' })

          expect(fake.tokens).toHaveLength(1)
          expect(fake.tokens[0]?.body.get('grant_type')).toBe('authorization_code')
          expect(fake.tokens[0]?.body.get('code')).toBe('code-1')
          expect(fake.tokens[0]?.body.get('client_id')).toBe('cake-client')
          expect(fake.tokens[0]?.authorization).toBe(
            `Basic ${Buffer.from('cake-client:client_s3cret').toString('base64')}`,
          )

          // The tokens are stored sealed and reachable only through the seam that opens them.
          const material = await auths.refreshMaterial(ownerId, serverId, authId)
          expect(material?.accessToken).toBe('access-1')
          expect(material?.refreshToken).toBe('refresh-1')
        })
      } finally {
        await fake.close()
      }
    })

    it('says the server needs a client of its own when neither one is stored nor registration offered', async () => {
      const fake = await startAuthorizationServer({ registersClients: false })
      try {
        await withSignIn(fake, {}, async ({ service, serverId, authId }) => {
          await expect(service.start(serverId, authId)).rejects.toMatchObject({
            code: 'MCP_OAUTH_NO_REGISTRATION',
          } satisfies Partial<AppError>)
          expect(fake.registrations).toBe(0)
        })
      } finally {
        await fake.close()
      }
    })

    it('registers itself when the server allows it, and needs nothing from the person', async () => {
      const fake = await startAuthorizationServer({ registersClients: true })
      try {
        await withSignIn(fake, {}, async ({ service, serverId, authId }) => {
          const started = await service.start(serverId, authId)

          expect(fake.registrations).toBe(1)
          expect(new URL(started.authorizationUrl).searchParams.get('client_id')).toBe('dynamic-client')
        })
      } finally {
        await fake.close()
      }
    })
  })
}
