import { describe, expect, it } from 'vitest'

import { MAX_RESULT_BYTES, connectSession, renderCallResult } from './client.js'
import type { StdioChannel, StdioProcess } from './stdio-channel.js'
import { createStdioChannel } from './stdio-channel.js'

type Message = Record<string, unknown>

/** What every server has to answer before a tool is in play: the handshake, and one list. */
const TOOLS = [
  { name: 'search', description: 'Search the issue tracker.', inputSchema: { type: 'object', properties: {} } },
  { name: 'get_issue', description: 'Read one issue.' },
]

interface FakeServer {
  readonly channel: StdioChannel
  /** The lines the client wrote, parsed: the fake server asserts on what it received. */
  readonly received: Message[]
  /** Kill the program the way a crash would. */
  exit(code: number, stderr?: string): void
}

interface FakeServerOptions {
  /** Methods the server never answers, so a timeout is exercised. */
  readonly ignore?: readonly string[]
  /** Methods the server answers with a JSON-RPC error. */
  readonly refuse?: readonly string[]
  /** Answer a tools/call with this result instead of the default text. */
  readonly callResult?: unknown
  /** Write each answer in two chunks, splitting one JSON message across the boundary. */
  readonly chunked?: boolean
}

/**
 * A server speaking the protocol over a pipe, which is the whole of the stdio transport: newline-delimited JSON-RPC in
 * both directions, no framing header. It runs in this process so a test can assert on both sides of the pipe.
 */
const fakeServer = (options: FakeServerOptions = {}): FakeServer => {
  const received: Message[] = []
  const send = (message: unknown): void => {
    const line = `${JSON.stringify(message)}\n`
    const bytes = new TextEncoder()
    if (options.chunked !== true) {
      channel.receiveStdout(bytes.encode(line))

      return
    }
    const half = Math.floor(line.length / 2)
    channel.receiveStdout(bytes.encode(line.slice(0, half)))
    channel.receiveStdout(bytes.encode(line.slice(half)))
  }
  const respond = (message: Message): void => {
    const id = message['id']
    const method = String(message['method'])
    if (id === undefined) return
    if (options.ignore?.includes(method) === true) return
    if (options.refuse?.includes(method) === true) {
      send({ jsonrpc: '2.0', id, error: { code: -32601, message: `${method} is not supported here` } })

      return
    }
    if (method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id,
        result: { protocolVersion: '2025-06-18', serverInfo: { name: 'fake', version: '1.0.0' }, capabilities: {} },
      })

      return
    }
    if (method === 'tools/list') {
      send({ jsonrpc: '2.0', id, result: { tools: TOOLS } })

      return
    }
    if (method === 'tools/call') {
      const params = message['params'] as Message
      send({
        jsonrpc: '2.0',
        id,
        result: options.callResult ?? { content: [{ type: 'text', text: `called ${String(params['name'])}` }] },
      })

      return
    }
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `no method ${method}` } })
  }
  const process: StdioProcess = {
    write(data) {
      for (const line of String(data).split('\n')) {
        if (line.trim() === '') continue
        const message = JSON.parse(line) as Message
        received.push(message)
        respond(message)
      }
    },
    closeStdin() {},
    close() {},
  }
  const channel = createStdioChannel(process)

  return {
    channel,
    received,
    exit: (code, stderr) => {
      if (stderr !== undefined) channel.receiveStderr(new TextEncoder().encode(stderr))
      channel.receiveExit(code)
    },
  }
}

const connect = async (options: FakeServerOptions = {}) => {
  const server = fakeServer(options)
  const session = await connectSession(server.channel, { request: 200, call: 200 })

  return { server, session }
}

describe('the MCP client over a stdio process', () => {
  it('does the handshake, lists the tools and calls one', async () => {
    const { server, session } = await connect()
    const tools = await session.listTools()

    expect(tools.map((tool) => tool.name)).toEqual(['search', 'get_issue'])
    // A tool that advertises no schema is still callable: an empty object schema is the client's floor, not a failure.
    expect(tools[1]?.parameters).toEqual({ type: 'object' })

    const result = await session.callTool('search', { query: 'open bugs' })
    expect(result).toEqual({ text: 'called search', isError: false })
    expect(session.serverInfo['name']).toBe('fake')

    // The initialized notification closes the handshake, and every message is newline-delimited JSON-RPC.
    expect(server.received.map((message) => message['method'])).toEqual([
      'initialize',
      'notifications/initialized',
      'tools/list',
      'tools/call',
    ])
    expect(server.received[3]?.['params']).toEqual({ name: 'search', arguments: { query: 'open bugs' } })
    expect(server.received.every((message) => message['jsonrpc'] === '2.0')).toBe(true)
  })

  it('reads a message split across two writes', async () => {
    const { session } = await connect({ chunked: true })

    await expect(session.listTools()).resolves.toHaveLength(2)
    await expect(session.callTool('search', {})).resolves.toEqual({ text: 'called search', isError: false })
  })

  it('reports the tool result the server called an error, with its content', async () => {
    const { session } = await connect({
      callResult: {
        isError: true,
        content: [
          { type: 'text', text: 'no such issue' },
          { type: 'image', mimeType: 'image/png', data: 'AAAA' },
        ],
      },
    })
    const result = await session.callTool('get_issue', { id: 7 })

    expect(result.isError).toBe(true)
    expect(result.text).toBe('no such issue\n[image image/png 3 bytes omitted]')
  })

  it('refuses to wait forever, and retires the session after a timeout', async () => {
    const server = fakeServer({ ignore: ['tools/list'] })
    const session = await connectSession(server.channel, { request: 25, call: 25 })

    await expect(session.listTools()).rejects.toThrow('did not answer tools/list within 25ms')
    // A request that timed out may still be answered; the session is retired rather than left half-open.
    await expect(session.callTool('search', {})).rejects.toThrow('did not answer tools/list within 25ms')
  })

  it('repeats what the server said when it refuses a method', async () => {
    const server = fakeServer({ refuse: ['tools/call'] })
    const session = await connectSession(server.channel, { request: 200, call: 200 })

    await expect(session.callTool('search', {})).rejects.toThrow('the MCP server refused: tools/call is not supported here')
  })

  it('fails the handshake when the server refuses it, so nothing is left open', async () => {
    const server = fakeServer({ refuse: ['initialize'] })

    await expect(connectSession(server.channel, { request: 200, call: 200 })).rejects.toThrow('initialize is not supported')
  })

  it('says what happened when the program dies, with its last stderr lines', async () => {
    const { server, session } = await connect()
    server.exit(3, 'cannot find module\npanic: missing token')

    await expect(session.listTools()).rejects.toThrow('exited with code 3')
    await expect(session.listTools()).rejects.toThrow('panic: missing token')
  })
})

describe('renderCallResult', () => {
  it('reads text, resources and structured output', () => {
    expect(renderCallResult({ content: [{ type: 'text', text: 'hello' }] }))
      .toEqual({ text: 'hello', isError: false })
    expect(renderCallResult({ structuredContent: { ok: true } }))
      .toEqual({ text: '{"ok":true}', isError: false })
    expect(renderCallResult({ content: [{ type: 'resource', resource: { uri: 'file://a', text: 'body' } }] }).text)
      .toBe('body')
    expect(renderCallResult({ content: [{ type: 'resource', resource: { uri: 'file://a' } }] }).text)
      .toBe('[resource file://a (inline) omitted]')
  })

  it('bounds what a server can put in the model’s context', () => {
    const result = renderCallResult({ content: [{ type: 'text', text: 'x'.repeat(MAX_RESULT_BYTES + 10) }] })

    expect(result.text.length).toBeLessThan(MAX_RESULT_BYTES + 100)
    expect(result.text).toContain('characters elided')
  })

  it('answers with an error when there is no result at all', () => {
    expect(renderCallResult(undefined)).toEqual({ text: '(the MCP server returned no result)', isError: true })
  })
})
