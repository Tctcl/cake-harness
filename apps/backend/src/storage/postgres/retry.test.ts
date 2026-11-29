import { describe, expect, it } from 'vitest'

import { isConnectFailure, isTransient, withRetryUntil } from './retry.js'

const withCode = (code: string): Error => Object.assign(new Error(code), { code })

const alwaysFail = (error: Error) => {
  let calls = 0

  return {
    calls: () => calls,
    run: async (): Promise<never> => {
      calls += 1
      throw error
    },
  }
}

describe('failure classification', () => {
  it('treats a refused connection as safe to replay even for a write', () => {
    expect(isConnectFailure(withCode('ECONNREFUSED'))).toBe(true)
    expect(isTransient(withCode('ECONNREFUSED'))).toBe(true)
    expect(isConnectFailure(withCode('57P03'))).toBe(true)
    expect(isConnectFailure(withCode('53300'))).toBe(true)
  })

  it('treats a lost connection as retryable only for a read', () => {
    expect(isConnectFailure(withCode('ECONNRESET'))).toBe(false)
    expect(isTransient(withCode('ECONNRESET'))).toBe(true)
    expect(isConnectFailure(withCode('57P01'))).toBe(false)
    expect(isTransient(withCode('08006'))).toBe(true)
  })

  it('does not replay a write after a timeout, which may hit an open connection mid-statement', () => {
    expect(isConnectFailure(withCode('ETIMEDOUT'))).toBe(false)
    expect(isTransient(withCode('ETIMEDOUT'))).toBe(true)
  })

  it('ignores errors that carry no code', () => {
    expect(isConnectFailure(new Error('boom'))).toBe(false)
    expect(isTransient(new Error('boom'))).toBe(false)
    expect(isTransient('ECONNRESET')).toBe(false)
    expect(isTransient(undefined)).toBe(false)
    expect(isTransient({ code: 42 })).toBe(false)
  })
})

describe('withRetryUntil', () => {
  it('gives up when the deadline passes', async () => {
    const failure = alwaysFail(withCode('ECONNREFUSED'))
    const started = Date.now()

    await expect(
      withRetryUntil(20, { baseDelayMs: 1, maxDelayMs: 5 }, isConnectFailure, failure.run),
    ).rejects.toThrow('ECONNREFUSED')

    expect(Date.now() - started).toBeGreaterThanOrEqual(20)
    expect(failure.calls()).toBeGreaterThan(1)
  })

  it('returns as soon as the operation succeeds', async () => {
    let calls = 0

    await expect(
      withRetryUntil(
        1_000,
        { baseDelayMs: 1, maxDelayMs: 2 },
        isConnectFailure,
        async () => {
          calls += 1
          if (calls < 3) throw withCode('ECONNREFUSED')

          return calls
        },
      ),
    ).resolves.toBe(3)
  })
})
