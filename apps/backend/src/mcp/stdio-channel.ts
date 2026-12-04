import type { McpChannel } from './client.js'

/** A program speaking MCP on its standard streams: pi-env's `RemoteProcess` in a container, a child process in a test. */
export interface StdioProcess {
  write(data: Uint8Array | string): void
  closeStdin(): void
  close(): void
}

/**
 * The stdio transport, which is one JSON-RPC message per line and nothing else — no framing header, no length. A chunk
 * of stdout may end mid-message and carry three of them, so the bytes are buffered until a newline arrives.
 */
export interface StdioChannel extends McpChannel {
  /** Bytes the program wrote to stdout, in order. */
  receiveStdout(bytes: Uint8Array): void
  /** Bytes the program wrote to stderr; kept only for the failure message. */
  receiveStderr(bytes: Uint8Array): void
  /** The program exited: nothing more will arrive. */
  receiveExit(code: number): void
}

const MAX_LINE_BYTES = 4 * 1024 * 1024

export const createStdioChannel = (process: StdioProcess): StdioChannel => {
  let buffer = ''
  let stderr = ''
  let failure: Error | undefined
  let messageHandler: ((message: unknown) => void) | undefined
  let failureHandler: ((error: Error) => void) | undefined

  const fail = (error: Error): void => {
    if (failure !== undefined) return
    failure = error
    failureHandler?.(error)
  }

  const line = (text: string): void => {
    const trimmed = text.trim()
    if (trimmed === '') return
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      // A stray log line on stdout is a server bug; saying so beats failing the whole session on it.
      stderr = `${stderr}\nunparsable output: ${trimmed.slice(0, 200)}`
      return
    }
    messageHandler?.(parsed)
  }

  return {
    send(message) {
      if (failure !== undefined) throw failure
      process.write(`${JSON.stringify(message)}\n`)
    },
    onMessage(handler) {
      messageHandler = handler
    },
    onFailure(handler) {
      failureHandler = handler
      if (failure !== undefined) handler(failure)
    },
    close() {
      if (failure !== undefined) return
      process.close()
      fail(new Error('the MCP process was closed'))
    },
    receiveStdout(bytes) {
      buffer += Buffer.from(bytes).toString('utf8')
      if (Buffer.byteLength(buffer) > MAX_LINE_BYTES) {
        buffer = ''
        fail(new Error('the MCP server wrote a line longer than 4MB'))

        return
      }
      for (;;) {
        const end = buffer.indexOf('\n')
        if (end === -1) return
        const text = buffer.slice(0, end)
        buffer = buffer.slice(end + 1)
        line(text)
      }
    },
    receiveStderr(bytes) {
      // Bounded: a server that fills a container's stderr must not fill the backend's heap to report the failure.
      stderr = `${stderr}${Buffer.from(bytes).toString('utf8')}`.slice(-4000)
    },
    receiveExit(code) {
      const detail = stderr.trim() === '' ? '' : `: ${stderr.trim().split('\n').slice(-3).join(' ')}`
      fail(new Error(`the MCP server exited with code ${String(code)}${detail}`))
    },
  }
}
