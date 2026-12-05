import { request } from './http.ts'

/** What the Library can show. A recipe is listed and read; installing one is not possible yet. */
export type LibraryKind = 'agent' | 'subagent' | 'skill' | 'mcp' | 'recipe'

/** The kinds one can install today: everything the Library lists except a recipe. */
export type InstallableKind = Exclude<LibraryKind, 'recipe'>

export type LibraryTrust = 'first-party' | 'verified' | 'community'

/** One card in the browse list. */
export interface LibraryCard {
  readonly kind: LibraryKind
  readonly name: string
  readonly title: string
  readonly description: string
  readonly tags: readonly string[]
  readonly author: { readonly name: string; readonly url?: string | undefined }
  readonly license: string
  readonly runsCode: boolean
  readonly trust: LibraryTrust
  readonly latest: string
  readonly versions: readonly { readonly version: string; readonly verified: boolean }[]
  readonly source: string
  /** The item's folder, for the link back to where it is published. */
  readonly sourceUrl: string
  readonly installedVersion: string | null
}

export interface LibrarySource {
  readonly url: string
  readonly ok: boolean
  readonly items: number
  readonly error: string | null
}

export interface LibrarySettings {
  readonly indexPath: string
  readonly sources: readonly string[]
  readonly firstPartyOnly: boolean
}

export interface LibraryBrowse {
  readonly items: readonly LibraryCard[]
  readonly sources: readonly LibrarySource[]
  readonly settings: LibrarySettings
}

export interface LibraryDetail extends LibraryCard {
  readonly readme: string | null
  readonly manifest: unknown
  readonly files: readonly string[]
}

export interface LibraryInstall {
  readonly id: string
  readonly kind: InstallableKind
  readonly localId: string
  readonly name: string
  readonly source: string
  readonly sourceUrl: string
  readonly version: string
  readonly commit: string
  readonly trust: LibraryTrust
  readonly installedAt: string
}

export interface UpdateProposal {
  readonly install: LibraryInstall
  readonly latestVersion: string
  readonly trust: LibraryTrust
  readonly changelog: readonly { readonly version: string; readonly section: string }[]
  readonly changes: readonly string[]
}

export interface InstalledItem {
  readonly install: LibraryInstall
  readonly update: UpdateProposal | null
}

export interface InstallResult {
  readonly install: LibraryInstall
  readonly created: { readonly kind: InstallableKind; readonly id: string }
  readonly trust: LibraryTrust
  readonly warnings: readonly string[]
}

/** The bundle a file on disk holds: the manifest as JSON and every other file's text. */
export interface LibraryBundle {
  readonly spec: 1
  readonly manifest: unknown
  readonly files: Readonly<Record<string, string>>
}

export const listLibrary = async (query: { kind?: LibraryKind; q?: string } = {}): Promise<LibraryBrowse> => {
  const params = new URLSearchParams()
  if (query.kind !== undefined) params.set('kind', query.kind)
  if (query.q !== undefined && query.q !== '') params.set('q', query.q)
  const suffix = params.size === 0 ? '' : `?${params.toString()}`

  return await request<LibraryBrowse>(`/library${suffix}`)
}

export const readLibraryItem = async (kind: LibraryKind, name: string): Promise<LibraryDetail> =>
  await request<LibraryDetail>(`/library/items/${kind}/${encodeURIComponent(name)}`)

export const installLibraryItem = async (input: {
  kind: InstallableKind
  name: string
  version?: string
  confirm?: boolean
}): Promise<InstallResult> =>
  await request<InstallResult>('/library/installs', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  })

export const listInstalled = async (): Promise<readonly InstalledItem[]> =>
  (await request<{ items: InstalledItem[] }>('/library/installed')).items

export const updateLibraryItem = async (input: {
  kind: InstallableKind
  name: string
  confirm?: boolean
}): Promise<InstallResult> =>
  await request<InstallResult>('/library/updates', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  })

export const readLibrarySettings = async (): Promise<LibrarySettings> => await request<LibrarySettings>('/library/settings')

export const saveLibrarySettings = async (input: {
  indexPath?: string
  sources?: readonly string[]
  firstPartyOnly?: boolean
}): Promise<LibrarySettings> =>
  await request<LibrarySettings>('/library/settings', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  })

export const exportLibraryItem = async (kind: InstallableKind, id: string): Promise<LibraryBundle> =>
  await request<LibraryBundle>(`/library/export/${kind}/${encodeURIComponent(id)}`)

export const importLibraryBundle = async (bundle: LibraryBundle, confirm: boolean): Promise<InstallResult> =>
  await request<InstallResult>('/library/import', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ body: bundle, confirm }),
  })

/** The badge word a trust level stands for, which is the same word wherever it is shown. */
export const trustLabel = (trust: LibraryTrust): string =>
  trust === 'first-party' ? 'First-party' : trust === 'verified' ? 'Verified' : 'Community'

/** An install asks first when the item runs code or does not come from the pantry itself. */
export const needsConfirmation = (trust: LibraryTrust, runsCode: boolean): boolean => trust !== 'first-party' || runsCode
