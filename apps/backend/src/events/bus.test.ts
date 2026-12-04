import { describe, expect, it, vi } from 'vitest'

import { EventBus } from './bus.js'
import type { CakeEvent } from './bus.js'

const types = (events: readonly CakeEvent[]): string[] => events.map((event) => event.type)

describe('EventBus', () => {
  it('gives every subscriber the event it publishes', () => {
    const bus = new EventBus()
    const first: CakeEvent[] = []
    const second: CakeEvent[] = []
    bus.subscribe((event) => first.push(event))
    bus.subscribe((event) => second.push(event))

    bus.publish({ type: 'threads' })
    bus.publish({ type: 'workspaces' })

    expect(types(first)).toEqual(['threads', 'workspaces'])
    expect(types(second)).toEqual(['threads', 'workspaces'])
  })

  it('stops delivering to a subscriber that unsubscribed, and leaves the others alone', () => {
    const bus = new EventBus()
    const kept = vi.fn()
    const dropped = vi.fn()
    const unsubscribe = bus.subscribe(dropped)
    bus.subscribe(kept)

    unsubscribe()
    bus.publish({ type: 'threads' })

    expect(dropped).not.toHaveBeenCalled()
    expect(kept).toHaveBeenCalledExactlyOnceWith({ type: 'threads' })
    expect(bus.size).toBe(1)
  })

  it('does not mind being unsubscribed twice', () => {
    const bus = new EventBus()
    const listener = vi.fn()
    const unsubscribe = bus.subscribe(listener)

    unsubscribe()
    unsubscribe()
    bus.publish({ type: 'workspaces' })

    expect(listener).not.toHaveBeenCalled()
    expect(bus.size).toBe(0)
  })

  it('lets a listener leave during a dispatch without skipping the ones behind it', () => {
    const bus = new EventBus()
    const after = vi.fn()
    const unsubscribe = bus.subscribe(() => unsubscribe())
    bus.subscribe(after)

    bus.publish({ type: 'threads' })

    expect(after).toHaveBeenCalledExactlyOnceWith({ type: 'threads' })
    expect(bus.size).toBe(1)
  })

  it('publishes to nobody without complaint', () => {
    const bus = new EventBus()

    expect(() => bus.publish({ type: 'threads' })).not.toThrow()
  })
})
