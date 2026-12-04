import { request } from './http.ts'
import type { ThinkingLevel } from './chat-api.ts'

export interface BackgroundModelEntry {
  readonly credentialId: string
  readonly modelId: string
  readonly thinkingLevel: ThinkingLevel
}

/** Which backend `web_search` spends; `none` withholds the tool from every agent. */
export type WebSearchBackend = 'none' | 'brave' | 'searxng'

export interface ApplicationSettings {
  readonly requireTwoFactor: boolean
  readonly systemPrompt: string
  readonly defaultSystemPrompt: string
  readonly subagentSystemPrompt: string
  readonly defaultSubagentSystemPrompt: string
  readonly backgroundModel: readonly BackgroundModelEntry[]
  readonly addCoAuthor: boolean
  readonly coAuthorName: string
  readonly coAuthorEmail: string
  readonly webSearchBackend: WebSearchBackend
  /** The self-hosted SearXNG instance's base URL, kept while another backend is selected. */
  readonly webSearchUrl: string
}

export type SettingsPatch = Partial<
  Pick<
    ApplicationSettings,
    | 'systemPrompt'
    | 'subagentSystemPrompt'
    | 'backgroundModel'
    | 'addCoAuthor'
    | 'coAuthorName'
    | 'coAuthorEmail'
    | 'webSearchBackend'
    | 'webSearchUrl'
  >
>

/** The install-wide half of SSH: the host a person puts in `~/.ssh/config`, and the ports containers are given. */
export interface SshSettings {
  readonly host: string
  readonly portRange: { readonly first: number; readonly last: number }
}

export const readSshSettings = async (): Promise<SshSettings> => await request<SshSettings>('/settings/ssh')

export const readSettings = async (): Promise<ApplicationSettings> =>
  await request<ApplicationSettings>('/settings')

export const updateSettings = async (patch: SettingsPatch): Promise<ApplicationSettings> =>
  await request<ApplicationSettings>('/settings', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  })
