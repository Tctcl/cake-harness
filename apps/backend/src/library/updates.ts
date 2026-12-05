import { fetchItemFiles } from './files.js'
import type { FileFetcherOptions } from './files.js'
import type { IndexClient } from './index-client.js'
import type { InstallSnapshot, LibraryInstall, LibraryInstallsRepository } from './installs-repository.js'
import { itemManifestSchema, trustOfVersion, versionOf } from './manifest.js'
import type { IndexFile } from './manifest.js'

/** One install the index lists a newer version of, with what taking it would change. */
export interface UpdateProposal {
  readonly install: LibraryInstall
  readonly latestVersion: string
  readonly trust: LibraryInstall['trust']
  readonly changelog: readonly { readonly version: string; readonly section: string }[]
  /** Plain sentences, one per thing that differs. Empty when only the files' bytes moved. */
  readonly changes: readonly string[]
}

export interface UpdateContext {
  readonly index: IndexClient
  readonly installs: LibraryInstallsRepository
  readonly files: FileFetcherOptions
  readonly settings: { readonly firstPartyOnly: boolean }
}

const list = (values: readonly string[]): string => values.join(', ')

const difference = (before: readonly string[], after: readonly string[]): { added: string[]; removed: string[] } => ({
  added: after.filter((value) => !before.includes(value)),
  removed: before.filter((value) => !after.includes(value)),
})

/** One line for "these were added, those were removed", or nothing when the set did not move. */
const setChange = (label: string, before: readonly string[], after: readonly string[]): string[] => {
  const { added, removed } = difference(before, after)
  if (added.length === 0 && removed.length === 0) return []
  const parts: string[] = []
  if (added.length > 0) parts.push(`added ${list(added)}`)
  if (removed.length > 0) parts.push(`removed ${list(removed)}`)

  return [`${label}: ${parts.join(', ')}`]
}

const fileChange = (before: readonly IndexFile[], after: readonly IndexFile[]): string[] => {
  const hashOf = (files: readonly IndexFile[]) => new Map(files.map((file) => [file.path, file.sha256]))
  const old = hashOf(before)
  const next = hashOf(after)
  const changed = [...next.keys()].filter((path) => old.has(path) && old.get(path) !== next.get(path))
  const added = [...next.keys()].filter((path) => !old.has(path))
  const removed = [...old.keys()].filter((path) => !next.has(path))
  const lines = [
    ...(changed.length === 0 ? [] : [`files changed: ${list(changed)}`]),
    ...(added.length === 0 ? [] : [`files added: ${list(added)}`]),
    ...(removed.length === 0 ? [] : [`files removed: ${list(removed)}`]),
  ]

  return lines
}

/**
 * What an update would change, said in the terms a person reading the card cares about: the prompt, the files it ships,
 * the tools it asks for, what it needs, and how it authenticates. Anything else is noise.
 */
export const changeSummary = (before: InstallSnapshot, after: InstallSnapshot): string[] => {
  const lines = fileChange(before.files, after.files)
  const old = before.manifest
  const next = after.manifest
  if (old.description !== next.description) lines.push('description changed')

  if (old.kind === 'agent' || old.kind === 'subagent') {
    const a = old[old.kind]
    const b = next.kind === old.kind ? next[next.kind] : undefined
    if (a !== undefined && b !== undefined) {
      if (a.instructions !== b.instructions) lines.push(`instructions file moved to ${b.instructions}`)
      if ((a.modelHint ?? '') !== (b.modelHint ?? '')) lines.push(`model hint changed to ${b.modelHint ?? 'none'}`)
      if ((a.thinkingHint ?? '') !== (b.thinkingHint ?? '')) lines.push(`thinking hint changed to ${b.thinkingHint ?? 'none'}`)
      lines.push(...setChange('tools', a.tools === 'all' ? ['all'] : a.tools, b.tools === 'all' ? ['all'] : b.tools))
      lines.push(...setChange('skills', a.skills, b.skills))
      lines.push(...setChange('MCP servers', a.mcp, b.mcp))
    }
  } else if (old.kind === 'skill' && next.kind === 'skill') {
    const a = old.skill
    const b = next.skill
    if (a !== undefined && b !== undefined) {
      if (a.entry !== b.entry) lines.push(`entry changed to ${b.entry}`)
      lines.push(...setChange('requirements', [...a.requires.bins, ...a.requires.env, ...a.requires.files], [...b.requires.bins, ...b.requires.env, ...b.requires.files]))
      lines.push(...setChange('env requirements', a.requires.env, b.requires.env))
    }
  } else if (old.kind === 'mcp' && next.kind === 'mcp') {
    const a = old.mcp
    const b = next.mcp
    if (a !== undefined && b !== undefined) {
      if (a.transport !== b.transport) lines.push(`transport changed to ${b.transport}`)
      if ((a.command ?? '') !== (b.command ?? '')) lines.push(`command changed to ${b.command ?? 'none'}`)
      if ((a.url ?? '') !== (b.url ?? '')) lines.push(`url changed to ${b.url ?? 'none'}`)
      lines.push(...setChange('args', a.args, b.args))
      lines.push(...setChange('env', Object.keys(a.env), Object.keys(b.env)))
      lines.push(...setChange('auth methods', a.auth, b.auth))
    }
  }

  return lines
}

/** The changelog entries between two versions, oldest first, as the item's folder declares them. */
export const changelogBetween = (
  entries: readonly { readonly version: string; readonly section: string }[],
  from: string,
  to: string,
): { version: string; section: string }[] => {
  const position = (version: string): number => entries.findIndex((entry) => entry.version === version)
  const start = position(from)
  const end = position(to)
  if (start === -1 || end === -1 || start === end) return []

  return entries.slice(Math.min(start, end), Math.max(start, end)).map((entry) => ({ version: entry.version, section: entry.section }))
}

/**
 * Reads every installed item's source and reports the ones the index has moved past. Nothing is written: an update is
 * something the owner asks for, and this is only the list of what could be asked.
 */
export const readUpdates = async (context: UpdateContext): Promise<UpdateProposal[]> => {
  const installed = await context.installs.list()
  const proposals: UpdateProposal[] = []

  for (const install of installed) {
    const index = await context.index.read(install.source)
    const item = index.items.find((candidate) => candidate.kind === install.kind && candidate.name === install.name)
    if (item === undefined || item.latest === install.version) continue
    const version = versionOf(item, item.latest)
    if (version === undefined) continue
    const trust = trustOfVersion(item, version)
    if (context.settings.firstPartyOnly && trust !== 'first-party') continue

    const files = await fetchItemFiles(context.files, { commit: version.commit, path: version.path, files: version.files })
    const manifestText = files.read('cake-item.json')
    if (manifestText === undefined) continue
    // Validated with the same schema an install uses, so the comparison sees the defaults a manifest may leave out and
    // never compares against a half-shaped object.
    let parsed: unknown
    try {
      parsed = JSON.parse(manifestText)
    } catch {
      continue
    }
    const manifest = itemManifestSchema.safeParse(parsed)
    if (!manifest.success) continue
    const snapshot: InstallSnapshot = { manifest: manifest.data, files: version.files }

    proposals.push({
      install,
      latestVersion: version.version,
      trust,
      changelog: changelogBetween(item.changelog, install.version, version.version),
      changes: changeSummary(install.snapshot, snapshot),
    })
  }

  return proposals
}
