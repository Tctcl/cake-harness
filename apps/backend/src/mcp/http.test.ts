import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { connectSession } from './client.js'
import { createHttpChannel } from './http-channel.js'

type Message = Record<string, unknown>

interface Recorded {
  readonly method: string | undefined
  readonly session: string | undefined
  readonly body: Message
}

interface FakeHttpServer {
  readonly url: string
  readonly requests: Recorded[]
  readonly close: () => Promise<void>
}

interface FakeHttpServerOptions {
  /** `sse` keeps the stream open after the answer, which is what a streamable server is allowed to do. */
  readonly answer?: 'json' | 'sse'
  /** Answer every request with this status instead of talking the protocol. */
  readonly status?: number
  /** Never answer a `tools/call`, so the client's ceiling is what ends it. */
  readonly ignore?: readonly string[]
}

const readBody = async (request: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(Buffer.from(chunk as Uint8Array))

  return Buffer.concat(chunks).toString('utf8')
}

/** The protocol every MCP server has to speak, over the transport the test is exercising. */
const respondTo = (message: Message): unknown => {
  const method = String(message['method'])
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id: message['id'],
      result: {
        protocolVersion: '2025-06-18',
        serverInfo: { name: 'fake-http', version: '1.0.0' },
        capabilities: { tools: {} },
      },
    }
  }
  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id: message['id'],
      result: {
        tools: [{ name: 'echo', description: 'Echo one string.', inputSchema: { type: 'object', properties: {} } }],
      },
    }
  }
  if (method === 'tools/call') {
    const params = message['params'] as Message
    const args = params['arguments'] as Message | undefined

    return { jsonrpc: '2.0', id: message['id'], result: { content: [{ type: 'text', text: String(args?.['text'] ?? '') }] } }
  }

  return { jsonrpc: '2.0', id: message['id'], error: { code: -32601, message: `no method ${method}` } }
}

const startServer = async (options: FakeHttpServerOptions = {}): Promise<FakeHttpServer> => {
  const requests: Recorded[] = []
  const sessions = new Set<string>()
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    void (async () => {
      const body = await readBody(request)
      const message = body === '' ? {} : (JSON.parse(body) as Message)
      requests.push({
        method: request.method,
        session: request.headers['mcp-session-id'] === undefined
          ? undefined
          : String(request.headers['mcp-session-id']),
        body: message,
      })
      if (request.method === 'DELETE') {
        response.writeHead(200).end()

        return
      }
      if (options.status !== undefined) {
        response.writeHead(options.status, { 'content-type': 'application/json' }).end('{"error":"no"}')

        return
      }
      // A streamable server ties every later request to the session it handed out; a client that dropped the header is
      // refused rather than silently starting a second conversation.
      const session = request.headers['mcp-session-id']
      if (message['method'] !== 'initialize') {
        if (typeof session !== 'string' || !sessions.has(session)) {
          response.writeHead(400, { 'content-type': 'application/json' }).end('{"error":"no session"}')

          return
        }
      }
      const id = message['id']
      // A notification is accepted and answered with no body, which is what the protocol says.
      if (id === undefined) {
        response.writeHead(202).end()

        return
      }
      if (options.ignore?.includes(String(message['method'])) === true) {
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        // Headers only: the stream stays open and nothing is ever written to it.
        response.flushHeaders()

        return
      }
      const answer = JSON.stringify(respondTo(message))
      if (message['method'] === 'initialize') sessions.add('session-1')
      const headers: Record<string, string> =
        message['method'] === 'initialize' ? { 'mcp-session-id': 'session-1' } : {}
      if (options.answer === 'sse') {
        response.writeHead(200, { ...headers, 'content-type': 'text/event-stream' })
        response.write(`event: message\ndata: ${answer}\n\n`)
        // Left open on purpose: the client has what it asked for and must not wait for the server to hang up.
        return
      }
      response.writeHead(200, { ...headers, 'content-type': 'application/json' }).end(answer)
    })()
  })
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address() as AddressInfo

  return {
    url: `http://127.0.0.1:${String(port)}/mcp`,
    requests,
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

let running: FakeHttpServer | undefined

afterEach(async () => {
  await running?.close()
  running = undefined
})

describe('a streamable HTTP MCP server', () => {
  it('answers one POST per message and carries the session id afterwards', async () => {
    running = await startServer()
    const session = await connectSession(
      createHttpChannel({ url: running.url, timeoutMs: 2_000 }),
      { request: 2_000, call: 2_000 },
    )

    await expect(session.listTools()).resolves.toEqual([
      { name: 'echo', description: 'Echo one string.', parameters: { type: 'object', properties: {} } },
    ])
    await expect(session.callTool('echo', { text: 'hi' })).resolves.toEqual({ text: 'hi', isError: false })

    expect(running.requests.map((entry) => entry.body['method'])).toEqual([
      'initialize',
      'notifications/initialized',
      'tools/list',
      'tools/call',
    ])
    // The handshake's own request has no session yet; every one after it carries the id the server handed out.
    expect(running.requests[0]?.session).toBeUndefined()
    expect(running.requests.slice(1).every((entry) => entry.session === 'session-1')).toBe(true)
    session.close()
  })

  it('reads an answer that arrives as an event stream, without waiting for it to close', async () => {
    running = await startServer({ answer: 'sse' })
    const session = await connectSession(
      createHttpChannel({ url: running.url, timeoutMs: 2_000 }),
      { request: 2_000, call: 2_000 },
    )

    await expect(session.callTool('echo', { text: 'streamed' })).resolves.toEqual({ text: 'streamed', isError: false })
    session.close()
  })

  it('reports an endpoint that refuses the request', async () => {
    running = await startServer({ status: 401 })
    const connecting = connectSession(
      createHttpChannel({ url: running.url, timeoutMs: 2_000 }),
      { request: 2_000, call: 2_000 },
    )

    await expect(connecting).rejects.toThrow('the MCP server answered 401')
  })

  it('reports an endpoint that never answers', async () => {
    running = await startServer({ ignore: ['tools/list'] })
    const session = await connectSession(
      createHttpChannel({ url: running.url, timeoutMs: 40 }),
      { request: 2_000, call: 2_000 },
    )

    await expect(session.listTools()).rejects.toThrow('did not answer within 40ms')
    session.close()
  })

  it('tells the endpoint the session is over', async () => {
    running = await startServer()
    const channel = createHttpChannel({ url: running.url, timeoutMs: 2_000 })
    const session = await connectSession(channel, { request: 2_000, call: 2_000 })
    session.close()

    // The DELETE is best effort and the answer is not read; the request itself is what a server needs to forget a session.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(running.requests.some((entry) => entry.method === 'DELETE' && entry.session === 'session-1')).toBe(true)
  })
})
