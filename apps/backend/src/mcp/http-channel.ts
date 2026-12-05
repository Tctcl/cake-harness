import type { McpChannel } from './client.js'

/**
 * The streamable HTTP transport: one POST per message, with the answer either a JSON body or an SSE stream carrying it.
 * Every request is independent — there is no long-lived socket — so the session id the server hands out at initialize is
 * what ties the conversation together, and it travels on every later request header.
 */

export interface HttpChannelOptions {
  readonly url: string
  /** Headers every request carries: credentials, and anything the server asked for beyond the session id. */
  readonly headers?: Readonly<Record<string, string>> | undefined
  /**
   * Called once when the server answers 401: the credential is spent and the caller may replace it. Answering headers
   * retries the request once with them; answering `null` lets the 401 through as a failure.
   */
  readonly reauthorize?: (() => Promise<Record<string, string> | null>) | undefined
  /** Ceiling for one POST, however slowly its stream runs. */
  readonly timeoutMs: number
  readonly fetch?: typeof fetch | undefined
}

const SESSION_HEADER = 'mcp-session-id'

/** The JSON-RPC messages one SSE event carries: an event's `data:` lines, joined with newlines. */
export const sseEvents = (buffer: string): { readonly messages: string[]; readonly rest: string } => {
  const messages: string[] = []
  const normalized = buffer.replace(/\r\n/g, '\n')
  let rest = normalized
  for (;;) {
    const end = rest.indexOf('\n\n')
    if (end === -1) break
    const event = rest.slice(0, end)
    rest = rest.slice(end + 2)
    const data = event
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice('data:'.length).trimStart())
      .join('\n')
    if (data !== '') messages.push(data)
  }

  return { messages, rest }
}

export const createHttpChannel = (options: HttpChannelOptions): McpChannel => {
  const request = options.fetch ?? fetch
  const controllers = new Set<AbortController>()
  let sessionId: string | undefined
  let credentials: Record<string, string> = { ...options.headers }
  let failure: Error | undefined
  let messageHandler: ((message: unknown) => void) | undefined
  let failureHandler: ((error: Error) => void) | undefined

  const fail = (error: Error): void => {
    if (failure !== undefined) return
    failure = error
    failureHandler?.(error)
  }

  const headersFor = (): Record<string, string> => ({
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    ...credentials,
    ...(sessionId === undefined ? {} : { [SESSION_HEADER]: sessionId }),
  })

  const deliver = (text: string): void => {
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      fail(new Error('the MCP server sent a body that is not JSON'))

      return
    }
    messageHandler?.(parsed)
  }

  const readStream = async (response: Response, controller: AbortController): Promise<void> => {
    if (response.body === null) return
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const { messages, rest } = sseEvents(buffer)
        buffer = rest
        for (const message of messages) {
          deliver(message)
          // The answer to a request ends the exchange; a server that keeps the stream open for notifications would
          // otherwise hold this request until its timeout, once per tool call.
          if (isResponsePayload(message)) {
            controller.abort()

            return
          }
        }
      }
    } finally {
      reader.releaseLock()
    }
  }

  const post = async (message: Record<string, unknown>): Promise<void> => {
    const controller = new AbortController()
    controllers.add(controller)
    const timer = setTimeout(() => {
      controller.abort()
    }, options.timeoutMs)
    timer.unref?.()
    try {
      const exchange = async (): Promise<Response> =>
        await request(options.url, {
          method: 'POST',
          headers: headersFor(),
          body: JSON.stringify(message),
          signal: controller.signal,
        })
      let response = await exchange()
      if (response.status === 401 && options.reauthorize !== undefined) {
        // One retry, and only after a new credential actually arrived: a server that keeps refusing must not become a
        // loop, and a refresh that failed has already marked the auth as unusable.
        await response.body?.cancel()
        const renewed = await options.reauthorize()
        if (renewed !== null) {
          credentials = renewed
          response = await exchange()
        }
      }
      const assigned = response.headers.get(SESSION_HEADER)
      if (assigned !== null && assigned !== '') sessionId = assigned
      if (response.status === 202 || response.status === 204) {
        await response.body?.cancel()

        return
      }
      if (!response.ok) {
        await response.body?.cancel()
        throw new Error(`the MCP server answered ${String(response.status)}`)
      }
      const type = response.headers.get('content-type') ?? ''
      if (type.includes('text/event-stream')) {
        await readStream(response, controller)

        return
      }
      deliver(await response.text())
    } catch (error) {
      if (controller.signal.aborted && failure === undefined) {
        fail(new Error(`the MCP server did not answer within ${String(options.timeoutMs)}ms`))
      } else {
        fail(error instanceof Error ? error : new Error(String(error)))
      }
    } finally {
      clearTimeout(timer)
      controllers.delete(controller)
    }
  }

  return {
    send(message) {
      if (failure !== undefined) throw failure
      // Not awaited: the reply arrives through `onMessage` like a stdio server's does, so a caller has one shape to read.
      void post(message)
    },
    onMessage(handler) {
      messageHandler = handler
    },
    onFailure(handler) {
      failureHandler = handler
      if (failure !== undefined) handler(failure)
    },
    close() {
      failure = failure ?? new Error('the MCP session was closed')
      for (const controller of controllers) controller.abort()
      controllers.clear()
      // The endpoint forgets the session when asked to; a server that does not implement DELETE simply keeps nothing.
      if (sessionId !== undefined) {
        void request(options.url, {
          method: 'DELETE',
          headers: headersFor(),
          signal: AbortSignal.timeout(options.timeoutMs),
        }).catch(() => undefined)
        sessionId = undefined
      }
    },
  }
}

/** Whether this payload is a response (an id and no method) — the point at which the exchange is over. */
const isResponsePayload = (text: string): boolean => {
  try {
    const parsed: unknown = JSON.parse(text)

    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      && 'id' in parsed && !('method' in parsed)
  } catch {
    return false
  }
}
