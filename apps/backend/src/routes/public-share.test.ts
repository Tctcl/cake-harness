import { Buffer } from 'node:buffer'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import type { Agent } from '../agent.js'
import type { Actor } from '../auth/actor.js'
import type { AuthService } from '../auth/service.js'
import { loadConfig } from '../config.js'
import { SHARE_CONTENT_SECURITY_POLICY } from './public-share.js'
import { buildServer } from '../server.js'
import { ShareRateLimit } from '../sharing/public-rate-limit.js'
import type { PublicShare } from '../sharing/api.js'

// The server is built from a validated Config, so the URL only has to parse; nothing here opens a connection.
const DATABASE_URL = 'postgres://test:test@localhost:5432/cake_test'

/** A token of the shape minting produces: 43 base64url characters. */
const TOKEN = 'A'.repeat(43)
const OTHER_TOKEN = 'B'.repeat(43)

const OWNER: Actor = {
  id: '00000000-0000-4000-8000-000000000001',
  displayName: 'Owner',
  username: 'owner',
  permissions: new Set(),
  pending: null,
  sessionId: null,
  singleUser: false,
}

const conversationShare: PublicShare = {
  kind: 'conversation',
  title: 'Build the thing',
  messages: [
    { id: 1, role: 'user', text: 'Look at the build' },
    { id: 2, role: 'assistant', text: 'It failed.' },
  ],
  truncated: false,
}

/**
 * The static directory the page route serves: a throwaway `index.html`, because the point of the route is that it answers
 * the SPA rather than the API.
 */
const directory = mkdtempSync(join(tmpdir(), 'cake-share-'))
afterAll(() => {
  rmSync(directory, { recursive: true, force: true })
})
mkdirSync(directory, { recursive: true })
writeFileSync(join(directory, 'index.html'), '<!doctype html><title>Cake</title>')

const serverOf = (options: { readonly signedIn?: boolean; readonly rateLimit?: ShareRateLimit } = {}) => {
  const agent = {
    auth: {
      resolve: async () => (options.signedIn === false ? undefined : OWNER),
      currentSettings: async () => ({ singleUser: true, requireTwoFactor: false }),
    } as unknown as AuthService,
    capabilities: { skills: {} },
    providers: { logins: async () => [], models: async () => [] },
    shares: {
      resolve: async (token: string) => (token === TOKEN ? conversationShare : undefined),
      artifactContent: async (token: string) =>
        token === TOKEN ? Buffer.from('shared bytes') : undefined,
      list: async () => [],
      create: async () => {
        throw new Error('not used')
      },
      revoke: async () => false,
    },
    artifacts: { list: async () => [], find: async () => undefined, content: async () => undefined },
    watch: async () => {
      throw new Error('not used')
    },
  } as unknown as Agent

  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL,
    SECRET_KEY: 'a-test-secret-key',
    FRONTEND_DIR: directory,
  })

  return buildServer(config, { agent })
}

describe('the public share surface', () => {
  it('answers a live token with the shared conversation, and says it must not be indexed', async () => {
    const server = serverOf()
    try {
      const response = await server.inject({ method: 'GET', url: `/s/${TOKEN}/data` })

      expect(response.statusCode).toBe(200)
      expect(response.json()).toEqual(conversationShare)
      expect(response.headers['x-robots-tag']).toContain('noindex')
      expect(response.headers['content-security-policy']).toBe(SHARE_CONTENT_SECURITY_POLICY)
      expect(response.headers['referrer-policy']).toBe('no-referrer')
      expect(SHARE_CONTENT_SECURITY_POLICY).toContain("default-src 'none'")
      expect(SHARE_CONTENT_SECURITY_POLICY).toContain("frame-ancestors 'none'")
    } finally {
      await server.close()
    }
  })

  it('answers 404 for a token that was never minted, a revoked one and a malformed path segment', async () => {
    const server = serverOf()
    try {
      // The stub resolves one token only, which is exactly what a revoked or expired link looks like from here.
      for (const url of [`/s/${OTHER_TOKEN}/data`, '/s/short/data', '/s/nope/content']) {
        const response = await server.inject({ method: 'GET', url })

        expect(response.statusCode).toBe(404)
        expect(response.json()).toMatchObject({ error: { code: expect.any(String) } })
      }
    } finally {
      await server.close()
    }
  })

  it('serves the SPA for the page itself, with the same headers', async () => {
    const server = serverOf()
    try {
      const response = await server.inject({
        method: 'GET',
        url: `/s/${TOKEN}`,
        headers: { accept: 'text/html' },
      })

      expect(response.statusCode).toBe(200)
      expect(response.headers['content-type']).toContain('text/html')
      expect(response.headers['x-robots-tag']).toContain('noindex')
      expect(response.body).toContain('Cake')
    } finally {
      await server.close()
    }
  })

  it('needs no session for the public routes, and still refuses the app without one', async () => {
    const server = serverOf({ signedIn: false })
    try {
      const shared = await server.inject({ method: 'GET', url: `/s/${TOKEN}/data` })
      const threads = await server.inject({ method: 'GET', url: '/threads' })
      const shares = await server.inject({ method: 'GET', url: '/shares' })

      expect(shared.statusCode).toBe(200)
      expect(threads.statusCode).toBe(401)
      expect(shares.statusCode).toBe(401)
    } finally {
      await server.close()
    }
  })

  it('limits a client that walks tokens, and says when to come back', async () => {
    let clock = 0
    const server = serverOf({
      rateLimit: new ShareRateLimit(() => clock),
    })
    try {
      for (let index = 0; index < 60; index += 1) {
        const response = await server.inject({ method: 'GET', url: `/s/${OTHER_TOKEN}/data` })
        expect(response.statusCode).toBe(404)
      }
      clock = 1000
      const limited = await server.inject({ method: 'GET', url: `/s/${TOKEN}/data` })

      expect(limited.statusCode).toBe(429)
      expect(limited.headers['retry-after']).toBe(String(60))
      expect(limited.json()).toMatchObject({ error: { code: 'SHARE_RATE_LIMITED' } })
    } finally {
      await server.close()
    }
  })
})
