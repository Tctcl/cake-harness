/**
 * A JSON-RPC 2.0 client for MCP, because the protocol's surface Cake needs is four methods and a dependency is a
 * maintenance contract (AGENTS.md rule 4). A transport delivers messages; this module owns the request table, the
 * timeouts, and the one interpretation of `tools/list` and `tools/call` the rest of the backend reads.
 */

/** The protocol revision this client speaks: the one every current server release answers. */
export const MCP_PROTOCOL_VERSION = '2025-06-18'

/** How long a fresh connection may take to say hello, and how long a listing may take. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 10_000

/** A call runs real work — a search, a query — so it gets more room than a handshake. */
export const DEFAULT_CALL_TIMEOUT_MS = 60_000

/**
 * What a tool result may become: the model's context, not a file transfer. `result-limits` elides what is still long;
 * this stops a server from making the backend hold a megabyte it will throw away.
 */
export const MAX_RESULT_BYTES = 128 * 1024

/** One message out and every message in, however the bytes travel. */
export interface McpChannel {
  /** Write one complete JSON-RPC message. Failures are reported through `onFailure`, not thrown at the caller. */
  send(message: Record<string, unknown>): void
  /** Called for every message the server sends, parsed. */
  onMessage(handler: (message: unknown) => void): void
  /** Called once when nothing more will arrive, with the reason. */
  onFailure(handler: (error: Error) => void): void
  /** Stop the transport; safe to call more than once. */
  close(): void
}

/** One tool a server advertises, reduced to what the harness needs to offer it. */
export interface McpToolInfo {
  readonly name: string
  readonly description: string
  /** The server's own input schema; the harness validates call arguments against it before `execute()`. */
  readonly parameters: object
}

export interface McpCallResult {
  readonly text: string
  readonly isError: boolean
}

interface Pending {
  readonly resolve: (result: unknown) => void
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const errorMessage = (error: unknown): string => {
  if (isRecord(error) && typeof error['message'] === 'string') return error['message']

  return JSON.stringify(error)
}

/**
 * The text a `tools/call` result becomes. Content blocks other than text are named rather than decoded: an image is
 * not something this backend can show the model, and a resource blob is not something it should pay for silently.
 */
export const renderCallResult = (result: unknown): McpCallResult => {
  if (!isRecord(result)) return { text: '(the MCP server returned no result)', isError: true }

  const content = Array.isArray(result['content']) ? result['content'] : []
  const parts: string[] = []
  for (const block of content) {
    if (!isRecord(block)) continue
    const type = block['type']
    if (type === 'text' && typeof block['text'] === 'string') {
      parts.push(block['text'])
      continue
    }
    if (type === 'resource' && isRecord(block['resource'])) {
      const resource = block['resource']
      if (typeof resource['text'] === 'string') parts.push(resource['text'])
      else parts.push(`[resource ${String(resource['uri'])} (${String(resource['mimeType'] ?? 'inline')}) omitted]`)
      continue
    }
    if ((type === 'image' || type === 'audio') && typeof block['data'] === 'string') {
      const bytes = Math.floor((block['data'].length * 3) / 4)
      parts.push(`[${type} ${String(block['mimeType'] ?? 'unknown')} ${String(bytes)} bytes omitted]`)
      continue
    }
    parts.push(`[${String(type)} content omitted]`)
  }

  // A server with structured output and no content blocks still answered; the JSON is what it said.
  if (parts.length === 0 && result['structuredContent'] !== undefined) {
    parts.push(JSON.stringify(result['structuredContent']))
  }
  if (parts.length === 0) parts.push('(the MCP tool returned no content)')
  const text = parts.join('\n')

  return {
    text: text.length > MAX_RESULT_BYTES
      ? `${text.slice(0, MAX_RESULT_BYTES)}\n[... ${String(text.length - MAX_RESULT_BYTES)} characters elided ...]`
      : text,
    isError: result['isError'] === true,
  }
}

const toolsOf = (result: unknown): McpToolInfo[] => {
  if (!isRecord(result) || !Array.isArray(result['tools'])) return []
  const tools: McpToolInfo[] = []
  for (const entry of result['tools']) {
    if (!isRecord(entry) || typeof entry['name'] !== 'string' || entry['name'] === '') continue
    const schema = isRecord(entry['inputSchema']) ? entry['inputSchema'] : { type: 'object' }
    tools.push({
      name: entry['name'],
      description: typeof entry['description'] === 'string' ? entry['description'] : '',
      parameters: schema,
    })
  }

  return tools
}

/**
 * One server, one channel, one request in flight per method: a session is not a bus. A failure is terminal — a
 * half-closed stream leaves request ids answering nobody — so the channel is closed and every later call rejects with
 * the same reason until the owner opens a new session.
 */
export class McpSession {
  readonly #channel: McpChannel
  readonly #timeouts: { readonly request: number; readonly call: number }
  readonly #pending = new Map<number, Pending>()
  #nextId = 1
  #failure: Error | undefined
  #closed = false
  /** What the server said it was, for a log line; empty until `initialize()` succeeded. */
  #serverInfo: Record<string, unknown> = {}

  constructor(channel: McpChannel, timeouts: { readonly request: number; readonly call: number }) {
    this.#channel = channel
    this.#timeouts = timeouts
    channel.onMessage((message) => {
      this.#receive(message)
    })
    channel.onFailure((error) => {
      this.#fail(error)
    })
  }

  get serverInfo(): Record<string, unknown> {
    return this.#serverInfo
  }

  /** The handshake: version, capabilities, client identity, then the notification that closes it. */
  async initialize(): Promise<void> {
    const result = await this.#request('initialize', {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'cake', version: '1' },
    }, this.#timeouts.request)
    if (isRecord(result) && isRecord(result['serverInfo'])) this.#serverInfo = result['serverInfo']
    this.#channel.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
  }

  async listTools(): Promise<McpToolInfo[]> {
    return toolsOf(await this.#request('tools/list', {}, this.#timeouts.request))
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<McpCallResult> {
    return renderCallResult(await this.#request('tools/call', { name, arguments: args }, this.#timeouts.call))
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    this.#fail(new Error('the MCP session was closed'))
    this.#channel.close()
  }

  #request(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    const failure = this.#failure
    if (failure !== undefined) return Promise.reject(failure)

    const id = this.#nextId++
    this.#nextId = this.#nextId > 1_000_000 ? 1 : this.#nextId

    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        const error = new Error(`the MCP server did not answer ${method} within ${String(timeoutMs)}ms`)
        // A request that timed out may still be answered later; keeping the session would let that answer land on a
        // request nobody awaits, so the whole session is retired instead.
        this.#fail(error)
        reject(error)
      }, timeoutMs)
      timer.unref?.()
      this.#pending.set(id, { resolve, reject, timer })
      try {
        this.#channel.send({ jsonrpc: '2.0', id, method, params })
      } catch (error) {
        // A transport that is already gone rejects at the write: the promise the caller awaits must not be left pending.
        this.#pending.delete(id)
        clearTimeout(timer)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  #receive(message: unknown): void {
    if (!isRecord(message)) return
    const id = message['id']
    if (typeof id === 'number' && !('method' in message)) {
      const pending = this.#pending.get(id)
      if (pending === undefined) return
      this.#pending.delete(id)
      clearTimeout(pending.timer)
      if (message['error'] !== undefined) pending.reject(new Error(`the MCP server refused: ${errorMessage(message['error'])}`))
      else pending.resolve(message['result'])

      return
    }

    // A server may ask the client something. `ping` is answered; everything else is refused, because Cake offers no
    // roots, sampling or elicitation, and a server waiting for one of those must not wait forever.
    if (typeof message['method'] === 'string' && id !== undefined) {
      this.#channel.send(
        message['method'] === 'ping'
          ? { jsonrpc: '2.0', id, result: {} }
          : { jsonrpc: '2.0', id, error: { code: -32601, message: 'this client offers no such capability' } },
      )
    }
  }

  #fail(error: Error): void {
    if (this.#failure === undefined) this.#failure = error
    const pending = [...this.#pending.values()]
    this.#pending.clear()
    for (const entry of pending) {
      clearTimeout(entry.timer)
      entry.reject(error)
    }
  }
}

/** A session on a channel that is already open: the call does the handshake, so a caller cannot forget it. */
export const connectSession = async (
  channel: McpChannel,
  timeouts: { readonly request: number; readonly call: number } = {
    request: DEFAULT_REQUEST_TIMEOUT_MS,
    call: DEFAULT_CALL_TIMEOUT_MS,
  },
): Promise<McpSession> => {
  const session = new McpSession(channel, timeouts)
  try {
    await session.initialize()
  } catch (error) {
    session.close()
    throw error
  }

  return session
}
