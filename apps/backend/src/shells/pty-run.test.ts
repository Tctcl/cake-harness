import { BACKGROUND_CONTEXT, withAbortSignal } from '@earendil-works/chord/context'
import type { RemoteExecutionEnv, RemoteTerminal } from '@earendil-works/pi-env'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { PtyStartError, runInPty } from './pty-run.js'

const CONTEXT = BACKGROUND_CONTEXT

/** What the test's `openTerminal` is told, and the terminal it hands back. */
interface OpenCall {
  readonly options: {
    readonly argv?: readonly string[]
    readonly cwd: string
    readonly cols: number
    readonly rows: number
    readonly env?: Record<string, string>
    readonly onData: (bytes: Uint8Array) => void
  }
  readonly terminal: FakeTerminal
}

class FakeTerminal {
  readonly written: string[] = []
  readonly exited: Promise<number>
  closed = false
  resized: { cols: number; rows: number } | undefined
  #resolve: (code: number) => void = () => {}
  #reject: (error: Error) => void = () => {}

  constructor(readonly onData: (bytes: Uint8Array) => void) {
    this.exited = new Promise<number>((resolve, reject) => {
      this.#resolve = resolve
      this.#reject = reject
    })
  }

  write(data: string | Uint8Array): void {
    this.written.push(typeof data === 'string' ? data : new TextDecoder().decode(data))
  }

  resize(cols: number, rows: number): void {
    this.resized = { cols, rows }
  }

  /** `close()` aborts the daemon request, which is how the real terminal reports a killed program. */
  close(): void {
    this.closed = true
    this.#reject(new Error('aborted'))
  }

  async foreground(): Promise<undefined> {
    return undefined
  }

  exit(code: number): void {
    this.#resolve(code)
  }

  emit(text: string): void {
    this.onData(new TextEncoder().encode(text))
  }
}

const calls: OpenCall[] = []
let openFails = false

vi.mock('@earendil-works/pi-env', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@earendil-works/pi-env')>()),
  openTerminal: async (_connection: unknown, options: OpenCall['options']) => {
    if (openFails) throw new Error('unknown op: pty')
    const terminal = new FakeTerminal(options.onData)
    calls.push({ options, terminal })

    return terminal as unknown as RemoteTerminal
  },
}))

const env = { connection: {}, cwd: '/workspace' } as unknown as RemoteExecutionEnv

beforeEach(() => {
  calls.length = 0
  seen.length = 0
  openFails = false
})

const seen: string[] = []

const run = (
  options: { readonly timeout?: number; readonly signal?: AbortSignal; readonly coAuthor?: string } = {},
) => {
  const context = options.signal === undefined ? CONTEXT : withAbortSignal(options.signal, CONTEXT)

  return runInPty({
    env,
    context,
    command: 'make build',
    timeout: options.timeout,
    coAuthor: options.coAuthor,
    onData: (bytes) => {
      seen.push(new TextDecoder().decode(bytes))
    },
  })
}

describe('a command in a pty', () => {
  it('runs the command in the environment’s directory, at the fixed 120×32 the tab draws', async () => {
    const pending = run()
    calls[0]?.terminal.exit(0)
    await pending

    expect(calls[0]?.options).toMatchObject({
      cwd: '/workspace',
      argv: ['/bin/sh', '-c', 'make build'],
      cols: 120,
      rows: 32,
    })
  })

  it('hands every byte the program wrote to the caller, undecoded', async () => {
    const pending = run()
    calls[0]?.terminal.emit('\x1b[32mok\x1b[0m\r\n')
    calls[0]?.terminal.exit(0)
    await pending

    expect(seen.join('')).toBe('\x1b[32mok\x1b[0m\r\n')
  })

  it('answers the command’s own exit code', async () => {
    const pending = run()
    calls[0]?.terminal.exit(7)

    expect(await pending).toEqual({ type: 'exited', exitCode: 7 })
  })

  it('gives the command the co-author variables beside the pair a terminal sets, so an agent’s commit carries one', async () => {
    const pending = run({ coAuthor: 'Cake <cake@example.com>' })
    calls[0]?.terminal.exit(0)
    await pending

    // `openTerminal` adds this to the daemon's environment, so PATH and the rest of the container's survive.
    expect(calls[0]?.options.env).toEqual({
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      CAKE_CO_AUTHOR: 'Cake <cake@example.com>',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'core.hooksPath',
      GIT_CONFIG_VALUE_0: '/usr/local/share/cake/git-hooks',
    })
  })

  it('adds no co-author variables when the install adds none, leaving the commit a person’s own', async () => {
    const pending = run()
    calls[0]?.terminal.exit(0)
    await pending

    expect(calls[0]?.options.env).toEqual({ TERM: 'xterm-256color', COLORTERM: 'truecolor' })
  })

  it('writes one EOT so stdin is at EOF, as a pipe would have left it', async () => {
    const pending = run()
    calls[0]?.terminal.exit(0)
    await pending

    expect(calls[0]?.terminal.written).toEqual(['\x04'])
  })

  it('closes the terminal on the timeout and says so', async () => {
    const outcome = await run({ timeout: 0.02 })

    expect(outcome).toEqual({ type: 'timeout' })
    expect(calls[0]?.terminal.closed).toBe(true)
  })

  it('closes the terminal when the context is cancelled', async () => {
    const controller = new AbortController()
    const pending = run({ signal: controller.signal })
    controller.abort()

    expect(await pending).toEqual({ type: 'aborted' })
    expect(calls[0]?.terminal.closed).toBe(true)
  })

  it('reports a terminal that never started as a start failure, so the caller can fall back to a pipe', async () => {
    openFails = true

    await expect(run()).rejects.toBeInstanceOf(PtyStartError)
  })
})
