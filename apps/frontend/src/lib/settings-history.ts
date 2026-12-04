/**
 * Settings has real URLs, so a section can be linked to, reloaded and come back to the one it was on — and so an MCP
 * sign-in callback (which lands on `/settings/mcp?code=…`) has somewhere meaningful to land.
 *
 * The app keeps no router: the address bar is written when a window opens or a section changes, and read once at start
 * and on `popstate`. Everything below is pure so it can be tested without a DOM.
 */

import type { SectionId } from '../components/settings/sections.ts'
import { SECTIONS } from '../components/settings/sections.ts'

export const SETTINGS_PREFIX = '/settings'

const isSection = (value: string): value is SectionId => SECTIONS.some((section) => section.id === value)

/** The section a pathname names, or `null` when the path is not a settings page. */
export const sectionOfPath = (pathname: string): SectionId | null => {
  const [head, section] = pathname.split('/').filter((part) => part !== '')
  if (head !== 'settings') return null
  // `/settings` alone is the first section, which is where a plain "open settings" goes.
  if (section === undefined) return SECTIONS[0].id

  return isSection(section) ? section : null
}

/** The URL a section lives at. The first one also answers at `/settings`. */
export const pathOfSection = (section: SectionId): string =>
  section === SECTIONS[0].id ? SETTINGS_PREFIX : `${SETTINGS_PREFIX}/${section}`

/** The query string MCP's callback arrives with, if this load is one. */
export interface OauthCallback {
  readonly code: string
  readonly state: string | null
}

export const oauthCallbackOf = (search: string): OauthCallback | null => {
  const params = new URLSearchParams(search)
  const code = params.get('code')
  if (code === null || code === '') return null

  return { code, state: params.get('state') }
}
