import { describe, expect, it } from 'vitest'

import type { Agent } from '../agent.js'
import type { Actor } from '../auth/actor.js'
import type { Settings } from '../auth/settings-repository.js'
import { DEFAULT_SETTINGS } from '../auth/settings-repository.js'
import { loadConfig } from '../config.js'
import { buildServer } from '../server.js'

// The server is built from a validated Config, so the URL only has to parse; nothing here opens a connection.
const DATABASE_URL = 'postgres://test:test@localhost:5432/cake_test'

const OWNER: Actor = {
  id: '00000000-0000-4000-8000-000000000001',
  displayName: 'Owner',
  username: 'owner',
  permissions: new Set(['settings.manage']),
  pending: null,
  sessionId: null,
  singleUser: true,
}

const MEMBER: Actor = { ...OWNER, displayName: 'Member', permissions: new Set() }

/**
 * The settings routes over a stub of the one service they read and write: the co-author pair is validated here, so what
 * it stores is all this suite needs to see. The real repository and its cache are covered against Postgres.
 */
const serverOf = (actor: Actor, initial: Partial<Settings> = {}) => {
  let stored: Settings = { ...DEFAULT_SETTINGS, ...initial }

  const agent = {
    auth: {
      resolve: async () => actor,
      currentSettings: async () => stored,
      updateSettings: async (_actor: Actor, patch: Partial<Settings>) => {
        stored = { ...stored, ...patch }

        return stored
      },
    },
    providers: { logins: async () => [], models: async () => [] },
    // The catalog routes read their two text catalogs while registering; nothing here reaches them.
    capabilities: { skills: {} },
  } as unknown as Agent

  const server = buildServer(loadConfig({ NODE_ENV: 'test', DATABASE_URL, SECRET_KEY: 'a-test-secret-key' }), { agent })

  return { server, settings: () => stored }
}

const put = async (
  server: ReturnType<typeof serverOf>['server'],
  payload: Record<string, unknown>,
) => await server.inject({ method: 'PUT', url: '/settings', payload })

describe('the co-author settings', () => {
  it('start off, with no custom pair, so no commit carries a trailer until an admin asks for one', async () => {
    const { server } = serverOf(OWNER)
    try {
      const loaded = await server.inject({ method: 'GET', url: '/settings' })

      expect(loaded.statusCode).toBe(200)
      expect(loaded.json()).toMatchObject({ addCoAuthor: false, coAuthorName: '', coAuthorEmail: '' })
    } finally {
      await server.close()
    }
  })

  it('turn on and off without the switch clearing the pair an admin already gave', async () => {
    const { server } = serverOf(OWNER)
    try {
      const saved = await put(server, {
        addCoAuthor: true,
        coAuthorName: 'Acme Bot',
        coAuthorEmail: 'bot@acme.dev',
      })
      expect(saved.statusCode).toBe(200)
      expect(saved.json()).toMatchObject({ addCoAuthor: true, coAuthorName: 'Acme Bot', coAuthorEmail: 'bot@acme.dev' })

      const off = await put(server, { addCoAuthor: false })
      expect(off.statusCode).toBe(200)
      expect(off.json()).toMatchObject({ addCoAuthor: false, coAuthorName: 'Acme Bot', coAuthorEmail: 'bot@acme.dev' })
    } finally {
      await server.close()
    }
  })

  it('store a trimmed pair, so what the trailer interpolates is what was meant', async () => {
    const { server, settings } = serverOf(OWNER)
    try {
      const saved = await put(server, {
        addCoAuthor: true,
        coAuthorName: '  Acme Bot  ',
        coAuthorEmail: '  bot@acme.dev ',
      })

      expect(saved.statusCode).toBe(200)
      expect(settings()).toMatchObject({ coAuthorName: 'Acme Bot', coAuthorEmail: 'bot@acme.dev' })
    } finally {
      await server.close()
    }
  })

  it('clear the pair when both fields are emptied, falling back to the built-in address', async () => {
    const { server, settings } = serverOf(OWNER, { addCoAuthor: true, coAuthorName: 'Acme Bot', coAuthorEmail: 'bot@acme.dev' })
    try {
      const cleared = await put(server, { addCoAuthor: true, coAuthorName: '', coAuthorEmail: '' })

      expect(cleared.statusCode).toBe(200)
      expect(settings()).toMatchObject({ addCoAuthor: true, coAuthorName: '', coAuthorEmail: '' })
    } finally {
      await server.close()
    }
  })

  it('refuse a name that would break the trailer apart, and store nothing', async () => {
    const { server, settings } = serverOf(OWNER, { addCoAuthor: true })
    try {
      for (const name of ['Cake <other>', 'Cake\nCo-Authored-By: Other <o@example.dev>']) {
        const refused = await put(server, { coAuthorName: name, coAuthorEmail: 'bot@acme.dev' })

        expect(refused.statusCode).toBe(400)
        expect(refused.json()).toMatchObject({ error: { code: 'settings.invalid_co_author' } })
      }
      expect(settings()).toMatchObject({ coAuthorName: '', coAuthorEmail: '' })
    } finally {
      await server.close()
    }
  })

  it('refuse an address that is not one', async () => {
    const { server } = serverOf(OWNER)
    try {
      const refused = await put(server, { coAuthorName: 'Acme Bot', coAuthorEmail: 'not-an-address' })

      expect(refused.statusCode).toBe(400)
      expect(refused.json()).toMatchObject({
        error: { code: 'settings.invalid_co_author', message: 'Enter a valid email address for the custom co-author.' },
      })
    } finally {
      await server.close()
    }
  })

  it('refuse half a pair, because neither half alone is a co-author', async () => {
    const { server } = serverOf(OWNER)
    try {
      const nameOnly = await put(server, { coAuthorName: 'Acme Bot' })
      expect(nameOnly.statusCode).toBe(400)
      expect(nameOnly.json()).toMatchObject({ error: { code: 'settings.invalid_co_author' } })

      const emailOnly = await put(server, { coAuthorEmail: 'bot@acme.dev' })
      expect(emailOnly.statusCode).toBe(400)
      expect(emailOnly.json()).toMatchObject({ error: { code: 'settings.invalid_co_author' } })
    } finally {
      await server.close()
    }
  })

  it('are closed to anyone without settings.manage', async () => {
    const { server } = serverOf(MEMBER)
    try {
      expect((await server.inject({ method: 'GET', url: '/settings' })).statusCode).toBe(403)
      expect((await put(server, { addCoAuthor: true })).statusCode).toBe(403)
    } finally {
      await server.close()
    }
  })
})

describe('the web-search settings', () => {
  it('start with no backend, so web_search is not offered until an admin chooses one', async () => {
    const { server } = serverOf(OWNER)
    try {
      const loaded = await server.inject({ method: 'GET', url: '/settings' })

      expect(loaded.json()).toMatchObject({ webSearchBackend: 'none', webSearchUrl: '' })
    } finally {
      await server.close()
    }
  })

  it('store the chosen backend and the SearXNG base URL', async () => {
    const { server, settings } = serverOf(OWNER)
    try {
      const saved = await put(server, { webSearchBackend: 'searxng', webSearchUrl: 'https://search.example.com' })

      expect(saved.statusCode).toBe(200)
      expect(saved.json()).toMatchObject({ webSearchBackend: 'searxng', webSearchUrl: 'https://search.example.com' })
      expect(settings()).toMatchObject({ webSearchBackend: 'searxng' })

      const brave = await put(server, { webSearchBackend: 'brave' })
      expect(brave.statusCode).toBe(200)
      // The URL survives switching away: switching back must not mean typing it again.
      expect(settings()).toMatchObject({ webSearchBackend: 'brave', webSearchUrl: 'https://search.example.com' })
    } finally {
      await server.close()
    }
  })

  it('refuse a SearXNG URL the tool could not call, and store nothing', async () => {
    const { server, settings } = serverOf(OWNER)
    try {
      for (const webSearchUrl of ['', 'search.example.com', 'ftp://search.example.com']) {
        const refused = await put(server, { webSearchBackend: 'searxng', webSearchUrl })

        expect(refused.statusCode).toBe(400)
        expect(refused.json()).toMatchObject({ error: { code: 'WEB_SEARCH_URL_INVALID' } })
      }
      expect(settings()).toMatchObject({ webSearchBackend: 'none', webSearchUrl: '' })
    } finally {
      await server.close()
    }
  })

  it('refuses a backend it does not know', async () => {
    const { server } = serverOf(OWNER)
    try {
      expect((await put(server, { webSearchBackend: 'bing' })).statusCode).toBe(400)
    } finally {
      await server.close()
    }
  })
})
