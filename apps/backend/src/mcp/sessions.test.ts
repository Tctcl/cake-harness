import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import type { Extension } from '@earendil-works/pi-durable'
import { afterEach, describe, expect, it } from 'vitest'

import type { AgentProfile } from '../agents/agent-repository.js'
import { NO_EXCLUSIONS } from '../projects/overrides.js'
import type { McpAuthLaunch } from './auth-resolution.js'
import type { McpServer } from './server-repository.js'
import { createMcpSessions } from './sessions.js'

const WORKSPACE = 'project-1'
const OWNER = 'owner-1'

const PROFILE = { id: 'agent-1', projectId: WORKSPACE, kind: 'agent' } as unknown as AgentProfile

type Message = Record<string, unknown>

interface FakeServer {
  readonly url: string
  readonly seen: { readonly method: string | undefined; readonly authorization: string | undefined }[]
  readonly close: () => Promise<void>
}

const readBody = async (request: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(Buffer.from(chunk as Uint8Array))

  return Buffer.concat(chunks).toString('utf8')
}

/**
 * The two calls a turn makes: the handshake, and the list whose tools become the extension. `accepts` refuses a
 * credential the way a server whose grant expired does.
 */
const startFakeServer = async (accepts: (authorization: string | undefined) => boolean = () => true): Promise<FakeServer> => {
  const seen: FakeServer['seen'] = []
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    void (async () => {
      const body = await readBody(request)
      const message = body === '' ? {} : (JSON.parse(body) as Message)
      seen.push({
        method: request.method,
        authorization: request.headers.authorization === undefined ? undefined : String(request.headers.authorization),
      })
      const id = message['id']
      if (id !== undefined && !accepts(request.headers.authorization === undefined ? undefined : String(request.headers.authorization))) {
        response.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"invalid_token"}')

        return
      }
      if (id === undefined) {
        response.writeHead(202).end()

        return
      }
      if (message['method'] === 'initialize') {
        response
          .writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'session-1' })
          .end(JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: '2025-06-18', capabilities: {} } }))

        return
      }
      if (message['method'] === 'tools/list') {
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
          jsonrpc: '2.0',
          id,
          result: {
            tools: [{ name: 'search_issues', description: 'Search issues.', inputSchema: { type: 'object' } }],
          },
        }))

        return
      }
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: 'found three issues' }] },
      }))
    })()
  })
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address() as AddressInfo

  return {
    url: `http://127.0.0.1:${String(port)}/mcp`,
    seen,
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

const serverRow = (overrides: Partial<McpServer> = {}): McpServer => ({
  id: 'server-1',
  projectId: null,
  name: 'github',
  description: '',
  icon: null,
  transport: 'http',
  command: null,
  args: [],
  cwd: null,
  url: 'http://127.0.0.1:1/mcp',
  env: {},
  archivedAt: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  ...overrides,
})

/** An OAuth grant the server will refuse, which is what has to be renewed mid-turn. */
const OAUTH: McpAuthLaunch = {
  id: 'auth-1',
  kind: 'oauth',
  headerName: null,
  envName: null,
  secret: null,
  accessToken: 'stale',
  expiresAt: null,
  status: 'ok',
}

/** The grant the turn reads, and the auth the catalog resolves for it: a bearer token, so the fake server sees one. */
const BEARER: McpAuthLaunch = {
  id: 'auth-1',
  kind: 'bearer',
  headerName: null,
  envName: null,
  secret: 's3cret',
  accessToken: null,
  expiresAt: null,
  status: 'ok',
}

interface World {
  readonly installed: Extension[]
  readonly warnings: { readonly fields: Record<string, unknown>; readonly message: string }[]
  readonly sessions: ReturnType<typeof createMcpSessions>
}

const world = (
  servers: readonly McpServer[],
  granted: readonly string[],
  grants: { readonly auth?: McpAuthLaunch; readonly renewed?: McpAuthLaunch | null } = {},
): World => {
  const installed: Extension[] = []
  const warnings: World['warnings'] = []
  // What the catalog hands out: the stale grant until a reauthorization replaces it, which is what the real one does.
  let current: McpAuthLaunch = grants.auth ?? BEARER
  const sessions = createMcpSessions({
    ownerId: OWNER,
    // No project's exclusions apply to this turn: the catalog as the owner wrote it is what reaches the extension.
    overrides: { exclusions: async () => NO_EXCLUSIONS, mcpAuths: async () => new Map() },
    catalog: {
      agentServers: async () => granted.map((serverId) => ({ agentId: 'agent-1', serverId, authId: null })),
      reauthorize: async () => {
        if (grants.renewed === undefined || grants.renewed === null) return null
        current = grants.renewed

        return current
      },
      resolve: async (serverId) => {
        const server = servers.find((entry) => entry.id === serverId)

        return server === undefined || server.archivedAt !== null
          ? undefined
          : { server, auth: server.transport === 'http' ? current : null }
      },
    },
    registry: {
      install: (extension) => {
        installed.push(extension)
      },
    },
    openConnection: async () => undefined,
    log: {
      warn: (fields, message) => {
        warnings.push({ fields, message })
      },
      error: () => undefined,
    },
    timeouts: { request: 2_000, call: 2_000 },
  })

  return { installed, warnings, sessions }
}

let running: FakeServer | undefined

afterEach(async () => {
  await running?.close()
  running = undefined
})

describe('the MCP servers behind one turn', () => {
  it('turns a granted server’s tools into a selectable extension, called from the backend', async () => {
    running = await startFakeServer()
    const server = serverRow({ url: running.url })
    const world1 = world([server], [server.id])

    const extensions = await world1.sessions.extensionsFor({ profile: PROFILE })
    expect(extensions).toHaveLength(1)
    expect(extensions[0]?.name).toBe('mcp:server-1')
    expect(extensions[0]?.tools?.map((tool) => tool.name)).toEqual(['mcp__github__search_issues'])
    // Installed in the registry as well: durable stores extension *names*, so an uninstalled one cannot be selected.
    expect(world1.installed.map((extension) => extension.name)).toEqual(['mcp:server-1'])

    const tool = extensions[0]?.tools?.[0]
    await expect(tool?.execute({}, {} as never, {} as never)).resolves.toEqual({
      output: [{ type: 'text', text: 'found three issues' }],
    })
    // The auth method is what the server sees, as a bearer token: nothing else on the server named a header.
    expect(running.seen.some((entry) => entry.authorization === 'Bearer s3cret')).toBe(true)
    await world1.sessions.close()
  })

  it('reads the tools once, so a second turn does not dial again', async () => {
    running = await startFakeServer()
    const server = serverRow({ url: running.url })
    const world1 = world([server], [server.id])

    await world1.sessions.extensionsFor({ profile: PROFILE })
    const listed = running.seen.length
    await world1.sessions.extensionsFor({ profile: PROFILE })

    expect(running.seen.length).toBe(listed)
    await world1.sessions.close()
  })

  it('leaves out a server the agent was not granted, and an archived one', async () => {
    running = await startFakeServer()
    const archived = serverRow({ id: 'server-2', name: 'old', url: running.url, archivedAt: new Date(0) })
    const granted = serverRow({ id: 'server-3', name: 'other', url: running.url })
    const world1 = world([archived, granted], [archived.id])

    await expect(world1.sessions.extensionsFor({ profile: PROFILE })).resolves.toEqual([])
    expect(running.seen).toEqual([])
    await world1.sessions.close()
  })

  it('says a server is down, once, and does not retry it on the next turn', async () => {
    // Nothing listens on port 1: a connection refused is the cheapest way to be down.
    const server = serverRow({ url: 'http://127.0.0.1:1/mcp' })
    const world1 = world([server], [server.id])

    await expect(world1.sessions.extensionsFor({ profile: PROFILE })).resolves.toEqual([])
    expect(world1.warnings).toHaveLength(1)
    expect(world1.warnings[0]?.fields['server']).toBe('github')
    expect(world1.warnings[0]?.message).toBe('an MCP server could not be reached')

    await world1.sessions.extensionsFor({ profile: PROFILE })
    expect(world1.warnings).toHaveLength(1)
    await world1.sessions.close()
  })

  it('refuses a stdio server without a container to run it in', async () => {
    const server = serverRow({ transport: 'stdio', command: 'npx', args: ['-y', 'server'], url: null })
    const world1 = world([server], [server.id])

    // A thread that does not exist yet has no conversation, and so no container to ask for: the server is not dialled.
    await expect(world1.sessions.extensionsFor({ profile: PROFILE })).resolves.toEqual([])
    expect(world1.warnings[0]?.fields['reason']).toContain('needs a project container')
    // With a conversation, the environment provider is what answers — and here it has none to offer.
    const withConversation = world([server], [server.id])
    await expect(withConversation.sessions.extensionsFor({ profile: PROFILE, conversationId: 7 })).resolves.toEqual([])
    expect(withConversation.warnings[0]?.fields['reason']).toBe(
      'this project has no container to run it in; a stdio server needs one',
    )
    await withConversation.sessions.close()
    await world1.sessions.close()
  })

  it('renews a credential the server refused and retries with it, without ending the turn', async () => {
    running = await startFakeServer((authorization) => authorization !== 'Bearer stale')
    const server = serverRow({ url: running.url })
    const world1 = world([server], [server.id], {
      auth: OAUTH,
      renewed: { ...OAUTH, accessToken: 'fresh' },
    })

    const extensions = await world1.sessions.extensionsFor({ profile: PROFILE })

    expect(extensions).toHaveLength(1)
    // One refusal, then the same call again with the renewed grant: the stale credential is never asked twice.
    expect(running.seen.filter((entry) => entry.authorization === 'Bearer stale')).toHaveLength(1)
    expect(running.seen.filter((entry) => entry.authorization === 'Bearer fresh').length).toBeGreaterThan(1)
    expect(world1.warnings).toEqual([])
    await world1.sessions.close()
  })

  it('gives up on a server that keeps refusing the credential, rather than refreshing in a loop', async () => {
    running = await startFakeServer(() => false)
    const server = serverRow({ url: running.url })
    const world1 = world([server], [server.id], { auth: OAUTH, renewed: { ...OAUTH, accessToken: 'fresh' } })

    await expect(world1.sessions.extensionsFor({ profile: PROFILE })).resolves.toEqual([])
    expect(running.seen.length).toBeLessThanOrEqual(4)
    expect(world1.warnings).toHaveLength(1)
    await world1.sessions.close()
  })
})
