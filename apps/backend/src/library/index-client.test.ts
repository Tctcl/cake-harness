import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'

import { createIndexClient } from './index-client.js'
import { AppError } from '../errors.js'

/** A static file server, because the index client talks to one and nothing else stands in for its behaviour. */
interface Served {
  readonly url: string
  readonly requests: () => number
  readonly publish: (body: unknown, status?: number) => void
  readonly close: () => Promise<void>
}

const serveIndex = async (): Promise<Served> => {
  let body: unknown = { spec: 1, generatedAt: new Date().toISOString(), commit: 'a'.repeat(40), items: [] }
  let status = 200
  let requests = 0
  const server: Server = createServer((_request: IncomingMessage, response: ServerResponse) => {
    requests += 1
    response.writeHead(status, { 'content-type': 'application/json' })
    response.end(JSON.stringify(body))
  })
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('the fixture did not bind a port')

  return {
    url: `http://127.0.0.1:${String(address.port)}/index.json`,
    requests: () => requests,
    publish: (next, nextStatus = 200) => {
      body = next
      status = nextStatus
    },
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error)
          else resolve()
        })
      })
    },
  }
}

const served: Served[] = []
const fixture = async (): Promise<Served> => {
  const created = await serveIndex()
  served.push(created)

  return created
}

afterEach(async () => {
  await Promise.all(served.splice(0).map(async (entry) => await entry.close()))
})

const item = (name: string, overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  kind: 'agent',
  name,
  title: name,
  description: `${name} does a thing`,
  tags: [],
  author: { name: 'Cake' },
  license: 'MIT',
  runsCode: false,
  trust: 'first-party',
  latest: '1.0.0',
  versions: [
    {
      version: '1.0.0',
      commit: 'b'.repeat(40),
      path: `agents/${name}`,
      files: [{ path: 'cake-item.json', sha256: '0'.repeat(64) }],
      verified: false,
    },
  ],
  ...overrides,
})

const envelope = (items: readonly unknown[]): Record<string, unknown> => ({
  spec: 1,
  generatedAt: new Date().toISOString(),
  commit: 'c'.repeat(40),
  items,
})

describe('the library index client', () => {
  it('reads an index and names the items it lists', async () => {
    const site = await fixture()
    site.publish(envelope([item('build')]))
    const read = await createIndexClient({ fetch: globalThis.fetch }).read(site.url)

    expect(read.items.map((entry) => entry.name)).toEqual(['build'])
    expect(read.commit).toBe('c'.repeat(40))
  })

  it('drops an item that fails the schema, says so, and keeps the rest', async () => {
    const site = await fixture()
    site.publish(envelope([item('build'), { kind: 'agent', name: 'broken' }, item('plan')]))
    const logged: string[] = []
    const log = (message: string): void => {
      logged.push(message)
    }
    const read = await createIndexClient({ fetch: globalThis.fetch, log }).read(site.url)

    expect(read.items.map((entry) => entry.name)).toEqual(['build', 'plan'])
    expect(logged.join('\n')).toContain('dropped item broken')
  })

  it('answers from memory within its ttl and fetches again after it', async () => {
    const site = await fixture()
    site.publish(envelope([item('build')]))
    let clock = 1_000
    const client = createIndexClient({ fetch: globalThis.fetch, ttlMs: 5_000, now: () => clock })
    await client.read(site.url)
    await client.read(site.url)
    expect(site.requests()).toBe(1)

    clock += 5_001
    await client.read(site.url)
    expect(site.requests()).toBe(2)

    // A settings change forgets what was read, because the next read must see the new source.
    client.forget()
    await client.read(site.url)
    expect(site.requests()).toBe(3)
  })

  it('retries once, so a dropped first connection is not a failed browse', async () => {
    const site = await fixture()
    site.publish(envelope([item('build')]))
    let failures = 1
    const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      if (failures > 0) {
        failures -= 1
        throw new TypeError('fetch failed')
      }

      return await globalThis.fetch(input, init)
    }
    const read = await createIndexClient({ fetch }).read(site.url)

    expect(read.items).toHaveLength(1)
    expect(site.requests()).toBe(1)
  })

  it('gives up after the retry and reports the index as unavailable', async () => {
    const site = await fixture()
    site.publish({ error: 'not here' }, 500)
    const client = createIndexClient({ fetch: globalThis.fetch })
    await expect(client.read(site.url)).rejects.toMatchObject({
      code: 'LIBRARY_INDEX_UNAVAILABLE',
      statusCode: 502,
    })
    expect(site.requests()).toBe(2)
  })

  it('refuses a body that is not a spec 1 index without retrying it', async () => {
    const site = await fixture()
    site.publish({ spec: 2, items: [] })
    const client = createIndexClient({ fetch: globalThis.fetch })

    await expect(client.read(site.url)).rejects.toBeInstanceOf(AppError)
    expect(site.requests()).toBe(1)
  })
})
