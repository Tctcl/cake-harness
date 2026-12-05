import { Buffer } from 'node:buffer'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import type { Agent } from '../agent.js'
import type { Actor } from '../auth/actor.js'
import type { AuthService } from '../auth/service.js'
import { loadConfig } from '../config.js'
import { SANDBOXED_FILE_CONTENT_SECURITY_POLICY } from '../files/served-file.js'
import { SHARE_CONTENT_SECURITY_POLICY } from './public-share.js'
import { buildServer } from '../server.js'
import { ShareRateLimit } from '../sharing/public-rate-limit.js'
import type { PublicShare } from '../sharing/api.js'

// The server is built from a validated Config, so the URL only has to parse; nothing here opens a connection.
const DATABASE_URL = 'postgres://test:test@localhost:5432/cake_test'

/** A token of the shape minting produces: 43 base64url characters. */
const TOKEN = 'A'.repeat(43)
const ARTIFACT_TOKEN = 'C'.repeat(43)
const OTHER_TOKEN = 'B'.repeat(43)
const HTML_ID = '5d4e3f60-7b8c-4d1e-9f2a-3b4c5d6e7f80'
const IMAGE_ID = '6e5f4a71-8c9d-4e2f-a03b-4c5d6e7f8091'
const PDF_ID = '7f605b82-9d0e-4f30-b14c-5d6e7f809102'

const OWNER: Actor = {
  id: '00000000-0000-4000-8000-000000000001',
  displayName: 'Owner',
  username: 'owner',
  pending: null,
  sessionId: 'session-1',
}

const conversationShare: PublicShare = {
  kind: 'conversation',
  title: 'Build the thing',
  messages: [
    { id: 1, role: 'user', text: 'Look at the build' },
    { id: 2, role: 'assistant', text: 'It failed.' },
  ],
  truncated: false,
  // Two of the types a link can carry: the one that would run as the app if it were served as a page, and one a browser
  // draws.
  artifacts: [
    { id: HTML_ID, name: 'report.html', mimeType: 'text/html', size: 24, kind: 'text' },
    { id: IMAGE_ID, name: 'build.png', mimeType: 'image/png', size: 4, kind: 'image' },
    { id: PDF_ID, name: 'datasheet.pdf', mimeType: 'application/pdf', size: 9, kind: 'pdf' },
  ],
}

/** An artifact share whose file is a document: the same sandbox answer has to hold on the other public route too. */
const artifactShare: PublicShare = {
  kind: 'artifact',
  name: 'report.html',
  mimeType: 'text/html',
  size: 24,
  createdAt: '2026-01-01T00:00:00.000Z',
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
      currentSettings: async () => ({ requireTwoFactor: false }),
    } as unknown as AuthService,
    capabilities: { skills: {} },
    providers: { logins: async () => [], models: async () => [] },
    shares: {
      resolve: async (token: string) => {
        if (token === TOKEN) return conversationShare
        if (token === ARTIFACT_TOKEN) return artifactShare

        return undefined
      },
      artifactContent: async (token: string) =>
        token === TOKEN || token === ARTIFACT_TOKEN ? Buffer.from('shared bytes') : undefined,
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

  it('serves every shared file sandboxed, never under the policy the page itself carries', async () => {
    const server = serverOf()
    try {
      for (const url of [
        `/s/${TOKEN}/artifacts/${HTML_ID}/content`,
        `/s/${TOKEN}/artifacts/${IMAGE_ID}/content`,
        `/s/${ARTIFACT_TOKEN}/content`,
      ]) {
        const response = await server.inject({ method: 'GET', url })
        const policy = String(response.headers['content-security-policy'])

        expect(response.statusCode).toBe(200)
        expect(policy).toBe(SANDBOXED_FILE_CONTENT_SECURITY_POLICY)
        expect(policy).toContain('sandbox')
        // The one directive that would let a shared page run as this origin, whichever way it arrived.
        expect(policy).not.toContain('script-src')
        expect(policy).toContain("default-src 'none'")
        // Everything else the public answer promises still holds for the bytes.
        expect(response.headers['x-content-type-options']).toBe('nosniff')
        expect(response.headers['cache-control']).toBe('no-store')
        expect(response.headers['x-robots-tag']).toContain('noindex')
        expect(response.headers['referrer-policy']).toBe('no-referrer')
      }
    } finally {
      await server.close()
    }
  })

  it('keeps the file its own type: a shared HTML file is HTML, and a shared image is an image', async () => {
    const server = serverOf()
    try {
      const html = await server.inject({ method: 'GET', url: `/s/${TOKEN}/artifacts/${HTML_ID}/content` })
      expect(html.headers['content-type']).toBe('text/html')
      expect(html.headers['content-disposition']).toBe(
        `inline; filename="report.html"; filename*=UTF-8''report.html`,
      )

      const image = await server.inject({ method: 'GET', url: `/s/${TOKEN}/artifacts/${IMAGE_ID}/content` })
      expect(image.headers['content-type']).toBe('image/png')

      // A PDF cannot be drawn under the sandbox in every browser, so it arrives as a file instead of a blank tab.
      const pdf = await server.inject({ method: 'GET', url: `/s/${TOKEN}/artifacts/${PDF_ID}/content` })
      expect(pdf.headers['content-type']).toBe('application/pdf')
      expect(pdf.headers['content-disposition']).toBe(
        `attachment; filename="datasheet.pdf"; filename*=UTF-8''datasheet.pdf`,
      )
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
