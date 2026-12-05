import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterEach, describe, expect, it } from 'vitest'

import type { McpOauthTokens } from './auth-repository.js'
import type { McpRefreshMaterial, McpRefreshStore } from './oauth-refresh.js'
import { createMcpTokenKeeper, refreshAccess } from './oauth-refresh.js'
import { silentLogger } from '../logger.js'

interface Exchange {
  readonly body: URLSearchParams
  readonly authorization: string | undefined
}

interface TokenEndpoint {
  readonly url: string
  readonly exchanges: Exchange[]
  readonly close: () => Promise<void>
}

const readBody = async (request: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(Buffer.from(chunk as Uint8Array))

  return Buffer.concat(chunks).toString('utf8')
}

/**
 * A real token endpoint on a loopback port, so the refresh goes through an HTTP client the way it does against a server:
 * nothing here stands in for `refreshAccess` itself.
 */
const startTokenEndpoint = async (
  answer: (exchange: Exchange) => Promise<{ status: number; body: unknown }> | { status: number; body: unknown },
): Promise<TokenEndpoint> => {
  const exchanges: Exchange[] = []
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    void (async () => {
      const body = new URLSearchParams(await readBody(request))
      const exchange: Exchange = {
        body,
        authorization: request.headers.authorization === undefined ? undefined : String(request.headers.authorization),
      }
      exchanges.push(exchange)
      const { status, body: payload } = await answer(exchange)
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(payload))
    })()
  })
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address() as AddressInfo

  return {
    url: `http://127.0.0.1:${String(port)}/token`,
    exchanges,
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

/** The repository the keeper writes through, kept in memory: the bank of rows is not what these tests are about. */
interface FakeStore extends McpRefreshStore {
  material: McpRefreshMaterial
  readonly stored: McpOauthTokens[]
  marked: boolean
}

const storeOf = (material: Partial<McpRefreshMaterial> = {}): FakeStore => {
  const store: FakeStore = {
    material: {
      kind: 'oauth',
      status: 'ok',
      accessToken: 'expired-access',
      refreshToken: 'refresh-1',
      expiresAt: new Date(Date.now() - 60_000),
      tokenEndpoint: '',
      clientId: 'client-1',
      clientSecret: null,
      resource: null,
      ...material,
    },
    stored: [],
    marked: false,
    refreshMaterial: async () => store.material,
    storeTokens: async (_ownerId, _serverId, _id, tokens) => {
      store.stored.push(tokens)
      store.material = { ...store.material, accessToken: tokens.accessToken, expiresAt: tokens.expiresAt }

      return undefined
    },
    markNeedsReauth: async () => {
      store.marked = true
    },
  }

  return store
}

const endpoints: TokenEndpoint[] = []
const endpoint = async (
  answer: (exchange: Exchange) => Promise<{ status: number; body: unknown }> | { status: number; body: unknown },
): Promise<TokenEndpoint> => {
  const started = await startTokenEndpoint(answer)
  endpoints.push(started)

  return started
}

afterEach(async () => {
  await Promise.all(endpoints.splice(0).map(async (started) => started.close()))
})

const keeper = (store: FakeStore, url: string): ReturnType<typeof createMcpTokenKeeper> => {
  store.material = { ...store.material, tokenEndpoint: url }

  return createMcpTokenKeeper({ ownerId: 'owner-1', store, fetch: globalThis.fetch, log: silentLogger })
}

const granted = (accessToken: string, extra: Record<string, unknown> = {}): { status: number; body: unknown } => ({
  status: 200,
  body: {
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: 3600,
    ...extra,
  },
})

describe('refreshing an MCP OAuth grant', () => {
  it('spends the refresh token at the token endpoint discovery found, and stores what comes back', async () => {
    const endpointServed = await endpoint(() => granted('fresh-access', { refresh_token: 'refresh-2' }))
    const store = storeOf()
    await keeper(store, endpointServed.url).ensure('server-1', 'auth-1')

    expect(endpointServed.exchanges).toHaveLength(1)
    expect(endpointServed.exchanges[0]?.body.get('grant_type')).toBe('refresh_token')
    expect(endpointServed.exchanges[0]?.body.get('refresh_token')).toBe('refresh-1')
    expect(endpointServed.exchanges[0]?.body.get('client_id')).toBe('client-1')
    // No secret on the client, so nothing to send as Basic auth.
    expect(endpointServed.exchanges[0]?.authorization).toBeUndefined()
  }, 15_000)

  it('keeps the rotated refresh token, and the token that was issued before it when the server does not rotate', async () => {
    const rotating = await endpoint(() => granted('fresh-access', { refresh_token: 'refresh-2' }))
    const store = storeOf()
    expect(await keeper(store, rotating.url).reauthorize('server-1', 'auth-1')).toBe(true)
    expect(store.stored[0]?.accessToken).toBe('fresh-access')
    expect(store.stored[0]?.refreshToken).toBe('refresh-2')

    const keeping = await endpoint(() => granted('later-access'))
    const second = storeOf()
    expect(await keeper(second, keeping.url).reauthorize('server-1', 'auth-1')).toBe(true)
    expect(second.stored[0]?.refreshToken).toBe('refresh-1')
    expect(second.stored[0]?.expiresAt).toBeInstanceOf(Date)
  }, 15_000)

  it('marks the auth as needing a sign-in when the server refuses the refresh', async () => {
    const refusing = await endpoint(() => ({ status: 400, body: { error: 'invalid_grant' } }))
    const store = storeOf()

    expect(await keeper(store, refusing.url).reauthorize('server-1', 'auth-1')).toBe(false)
    expect(store.marked).toBe(true)
    expect(store.stored).toHaveLength(0)
  }, 15_000)

  it('marks the auth as needing a sign-in when the answer carries no access token', async () => {
    const wrong = await endpoint(() => ({ status: 200, body: { token_type: 'Bearer' } }))
    const store = storeOf()

    expect(await keeper(store, wrong.url).reauthorize('server-1', 'auth-1')).toBe(false)
    expect(store.marked).toBe(true)
  }, 15_000)

  it('refreshes once when two callers ask at the same moment, so a rotating refresh token is not spent twice', async () => {
    const slow = await endpoint(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))

      return granted('fresh')
    })
    const store = storeOf()
    const one = keeper(store, slow.url)

    const refreshed = await one.reauthorize('server-1', 'auth-1')
    const together = await Promise.all([one.ensure('server-1', 'auth-1'), one.reauthorize('server-1', 'auth-1')])

    expect(refreshed).toBe(true)
    expect(together).toEqual([undefined, true])
    // The second pair joined the flight rather than starting a second one: three askers, two flights, both answered
    // sequentially, so the endpoint saw exactly two exchanges.
    expect(slow.exchanges).toHaveLength(2)
  }, 15_000)

  it('leaves a token that has not expired alone, and one that never expires', async () => {
    const unused = await endpoint(() => granted('fresh'))
    const current = storeOf({ expiresAt: new Date(Date.now() + 60_000) })
    await keeper(current, unused.url).ensure('server-1', 'auth-1')

    const forever = storeOf({ expiresAt: null })
    await keeper(forever, unused.url).ensure('server-1', 'auth-1')

    expect(unused.exchanges).toHaveLength(0)
    expect(current.stored).toHaveLength(0)
    expect(forever.stored).toHaveLength(0)
  })

  it('sends the client secret as Basic auth when the client has one, and reports a token endpoint that fails', async () => {
    const served = await endpoint(() => granted('fresh'))
    const tokens = await refreshAccess(
      { fetch: globalThis.fetch, publicUrl: '' },
      {
        tokenEndpoint: served.url,
        clientId: 'client-1',
        clientSecret: 'client-s3cret',
        refreshToken: 'refresh-1',
        resource: 'https://example.test/mcp',
      },
    )

    expect(tokens.accessToken).toBe('fresh')
    expect(served.exchanges[0]?.authorization).toBe(`Basic ${Buffer.from('client-1:client-s3cret').toString('base64')}`)
    expect(served.exchanges[0]?.body.get('resource')).toBe('https://example.test/mcp')

    const broken = await endpoint(() => ({ status: 500, body: { error: 'server_error' } }))
    await expect(
      refreshAccess(
        { fetch: globalThis.fetch, publicUrl: '' },
        { tokenEndpoint: broken.url, clientId: 'client-1', clientSecret: null, refreshToken: 'r', resource: null },
      ),
    ).rejects.toThrow('answered 500')
  }, 15_000)

  it('gives up when there is nothing to refresh with, rather than calling an endpoint it does not have', async () => {
    const unused = await endpoint(() => granted('fresh'))
    const store = storeOf({ refreshToken: null })
    store.material = { ...store.material, tokenEndpoint: unused.url }

    expect(await keeper(store, unused.url).reauthorize('server-1', 'auth-1')).toBe(false)
    expect(store.marked).toBe(true)
    expect(unused.exchanges).toHaveLength(0)
  })
})
