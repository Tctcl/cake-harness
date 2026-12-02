import { afterEach, describe, expect, it, vi } from 'vitest'

import { createLogger, silentLogger } from './logger.js'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('createLogger', () => {
  it('writes one JSON line per event, in the shape the HTTP log uses', () => {
    const written: string[] = []
    vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
      written.push(String(line))
    })

    createLogger('info').warn({ threadId: 'thread-1', sessionFailed: true }, 'discarded the harness')

    expect(written).toHaveLength(1)
    expect(JSON.parse(written[0] ?? '{}')).toMatchObject({
      level: 'warn',
      msg: 'discarded the harness',
      threadId: 'thread-1',
      sessionFailed: true,
    })
  })

  it('drops what is below the configured level', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    createLogger('error').warn({}, 'below the level')
    createLogger('silent').error({}, 'silenced')
    silentLogger.warn({}, 'never written')
    createLogger('warn').error({}, 'written')

    expect(spy).toHaveBeenCalledOnce()
  })
})
