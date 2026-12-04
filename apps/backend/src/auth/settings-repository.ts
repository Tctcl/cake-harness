import type { Pool } from 'pg'

import type { WebSearchBackendKind } from '../capabilities/web-search.js'
import { withClient } from '../storage/postgres/db.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'
import { DEFAULT_SUBAGENT_SYSTEM_PROMPT, DEFAULT_SYSTEM_PROMPT } from '../agents/base-prompt.js'
import { backgroundModelOr } from '../background/model-chain.js'
import type { BackgroundModelChain } from '../background/model-chain.js'

/**
 * The two switches that decide how the install treats people. Both live in the database rather than in the environment:
 * an admin changes them from the settings screen, and a restart must not be the way to turn single-user mode off.
 */
export interface Settings {
  /** No sign-in at all: every request is the owner, holding every permission. What this install was until now. */
  readonly singleUser: boolean
  /** A second factor is enrolled before a password is enough. Applying it to existing accounts forces enrolment. */
  readonly requireTwoFactor: boolean
  /** The app-wide system context; a missing or invalid row uses the built-in prompt. */
  readonly systemPrompt: string
  /** The separate app-wide context used only by throwaway sub agent conversations. */
  readonly subagentSystemPrompt: string
  /** Ordered models for titles and other background work. Ordinary agent runs never consult this list. */
  readonly backgroundModel: BackgroundModelChain
  /** Whether the commits an agent makes carry Cake as a co-author. Off by default: the commit is the agent's. */
  readonly addCoAuthor: boolean
  /** The custom co-author's name; empty means the built-in address answers for it. */
  readonly coAuthorName: string
  /** The custom co-author's email; empty means the built-in address answers for it. */
  readonly coAuthorEmail: string
  /** Which search backend `web_search` spends; `none` withholds the tool from every agent. */
  readonly webSearchBackend: WebSearchBackendKind
  /** The self-hosted SearXNG instance's base URL, kept while another backend is selected. */
  readonly webSearchUrl: string
}

export const DEFAULT_SETTINGS: Settings = {
  singleUser: true,
  requireTwoFactor: false,
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  subagentSystemPrompt: DEFAULT_SUBAGENT_SYSTEM_PROMPT,
  backgroundModel: [],
  addCoAuthor: false,
  coAuthorName: '',
  coAuthorEmail: '',
  webSearchBackend: 'none',
  webSearchUrl: '',
}

const SINGLE_USER = 'single_user'
const REQUIRE_TWO_FACTOR = 'require_two_factor'
const SYSTEM_PROMPT = 'system_prompt'
const SUBAGENT_SYSTEM_PROMPT = 'subagent_system_prompt'
const BACKGROUND_MODEL = 'background_model'
const ADD_CO_AUTHOR = 'add_co_author'
const CO_AUTHOR_NAME = 'co_author_name'
const CO_AUTHOR_EMAIL = 'co_author_email'
const WEB_SEARCH_BACKEND = 'web_search_backend'
const WEB_SEARCH_URL = 'web_search_url'

interface SettingRow {
  readonly key: string
  readonly value: unknown
}

export class SettingsRepository {
  readonly #pool: Pool
  readonly #select: string
  readonly #upsert: string

  constructor(pool: Pool, schema: PostgresSchema) {
    const { appSettings } = schema.tables
    this.#pool = pool
    this.#select = `SELECT key, value FROM ${appSettings}`
    this.#upsert = `INSERT INTO ${appSettings} (key, value, updated_at) VALUES ($1, $2::jsonb, now())
      ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()`
  }

  /** A row that is missing or of the wrong type falls back to the default, so a hand-edited table cannot crash a boot. */
  async read(): Promise<Settings> {
    const rows = await withClient(this.#pool, (client) => client.query<SettingRow>(this.#select))
    const values = new Map(rows.rows.map((row) => [row.key, row.value]))

    return {
      singleUser: booleanOr(values.get(SINGLE_USER), DEFAULT_SETTINGS.singleUser),
      requireTwoFactor: booleanOr(values.get(REQUIRE_TWO_FACTOR), DEFAULT_SETTINGS.requireTwoFactor),
      systemPrompt: stringOr(values.get(SYSTEM_PROMPT), DEFAULT_SETTINGS.systemPrompt),
      subagentSystemPrompt: stringOr(
        values.get(SUBAGENT_SYSTEM_PROMPT),
        DEFAULT_SETTINGS.subagentSystemPrompt,
      ),
      backgroundModel: backgroundModelOr(values.get(BACKGROUND_MODEL), DEFAULT_SETTINGS.backgroundModel),
      addCoAuthor: booleanOr(values.get(ADD_CO_AUTHOR), DEFAULT_SETTINGS.addCoAuthor),
      coAuthorName: stringOr(values.get(CO_AUTHOR_NAME), DEFAULT_SETTINGS.coAuthorName),
      coAuthorEmail: stringOr(values.get(CO_AUTHOR_EMAIL), DEFAULT_SETTINGS.coAuthorEmail),
      webSearchBackend: backendOr(values.get(WEB_SEARCH_BACKEND)),
      webSearchUrl: stringOr(values.get(WEB_SEARCH_URL), DEFAULT_SETTINGS.webSearchUrl),
    }
  }

  async write(patch: Partial<Settings>): Promise<Settings> {
    const entries: [string, boolean | string | BackgroundModelChain][] = []
    if (patch.singleUser !== undefined) entries.push([SINGLE_USER, patch.singleUser])
    if (patch.requireTwoFactor !== undefined) entries.push([REQUIRE_TWO_FACTOR, patch.requireTwoFactor])
    if (patch.systemPrompt !== undefined) entries.push([SYSTEM_PROMPT, patch.systemPrompt])
    if (patch.subagentSystemPrompt !== undefined) {
      entries.push([SUBAGENT_SYSTEM_PROMPT, patch.subagentSystemPrompt])
    }
    if (patch.backgroundModel !== undefined) entries.push([BACKGROUND_MODEL, patch.backgroundModel])
    if (patch.addCoAuthor !== undefined) entries.push([ADD_CO_AUTHOR, patch.addCoAuthor])
    if (patch.coAuthorName !== undefined) entries.push([CO_AUTHOR_NAME, patch.coAuthorName])
    if (patch.coAuthorEmail !== undefined) entries.push([CO_AUTHOR_EMAIL, patch.coAuthorEmail])
    if (patch.webSearchBackend !== undefined) entries.push([WEB_SEARCH_BACKEND, patch.webSearchBackend])
    if (patch.webSearchUrl !== undefined) entries.push([WEB_SEARCH_URL, patch.webSearchUrl])

    for (const [key, value] of entries) {
      await withClient(this.#pool, (client) => client.query(this.#upsert, [key, JSON.stringify(value)]))
    }

    return this.read()
  }
}

const booleanOr = (value: unknown, fallback: boolean): boolean => (typeof value === 'boolean' ? value : fallback)
const stringOr = (value: unknown, fallback: string): string => (typeof value === 'string' ? value : fallback)

/** A backend this build does not have is `none`: a row written by a newer version must not break this one. */
const backendOr = (value: unknown): WebSearchBackendKind => {
  if (value === 'brave' || value === 'searxng') return value

  return 'none'
}
