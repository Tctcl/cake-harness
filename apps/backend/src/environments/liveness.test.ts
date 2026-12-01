import { afterEach, describe, expect, it, vi } from 'vitest'

import { watchLiveness } from './liveness.js'

afterEach(() => {
  vi.useRealTimers()
})

/** A probe that never answers, like a daemon whose process is gone while its pipe is still open. */
const silent = () => new Promise<never>(() => undefined)

describe('watchLiveness', () => {
  it('calls onDead once, after the probes it is allowed to miss', async () => {
    vi.useFakeTimers()
    const onDead = vi.fn()
    const probe = vi.fn(silent)
    const liveness = watchLiveness(probe, onDead, { intervalMs: 1000, timeoutMs: 500, failures: 3 })

    // Interval, then the probe's own deadline, three times: the last of them is the one that declares the daemon dead.
    await vi.advanceTimersByTimeAsync(4400)
    expect(onDead).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(200)
    expect(onDead).toHaveBeenCalledOnce()
    expect(probe).toHaveBeenCalledTimes(3)

    await vi.advanceTimersByTimeAsync(10_000)
    expect(onDead).toHaveBeenCalledOnce()

    liveness.stop()
  })

  it('keeps watching a daemon that answers slowly but answers', async () => {
    vi.useFakeTimers()
    const onDead = vi.fn()
    const probe = vi.fn(() => new Promise((resolve) => setTimeout(() => resolve({}), 400)))
    const liveness = watchLiveness(probe, onDead, { intervalMs: 1000, timeoutMs: 500, failures: 3 })

    await vi.advanceTimersByTimeAsync(20_000)

    expect(probe.mock.calls.length).toBeGreaterThan(3)
    expect(onDead).not.toHaveBeenCalled()

    liveness.stop()
  })

  it('stops probing when it is stopped', async () => {
    vi.useFakeTimers()
    const probe = vi.fn(silent)
    const liveness = watchLiveness(probe, vi.fn(), { intervalMs: 1000, timeoutMs: 500, failures: 3 })

    liveness.stop()
    await vi.advanceTimersByTimeAsync(10_000)

    expect(probe).not.toHaveBeenCalled()
  })
})
