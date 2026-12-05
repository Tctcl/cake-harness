import { AppError } from '../errors.js'
import { fetchItemFiles } from './files.js'
import type { FileFetcherOptions, ItemFiles } from './files.js'
import type { LibraryInstall, LibraryInstallsRepository } from './installs-repository.js'
import type { IndexClient } from './index-client.js'
import { indexEnvelopeSchema, itemManifestSchema, trustOfVersion, versionOf } from './manifest.js'
import type { IndexFile, IndexItem, InstallableKind, ItemManifest, LibraryTrust } from './manifest.js'
import type { LibrarySettings } from './settings-repository.js'
import type { AgentTarget, CreatedObject, LibraryTargets, McpTarget, SkillTarget } from './targets.js'

/** One item about to become a Cake object, however its files arrived: from a repository, or from a bundle. */
export interface SourceItem {
  readonly kind: InstallableKind
  readonly name: string
  readonly description: string
  readonly trust: LibraryTrust
  readonly runsCode: boolean
  readonly version: string
  readonly commit: string
  readonly source: string
  /** Where the folder is, for the link the item page shows. */
  readonly sourceUrl: string
  readonly files: readonly IndexFile[]
}

export interface InstallRequest {
  readonly kind: InstallableKind
  readonly name: string
  readonly version?: string | undefined
  /** One index to read instead of the install's own list: an update reads the source the item came from. */
  readonly source?: string | undefined
  /** Required when the item runs code or is not first-party: the person has seen what that means. */
  readonly confirm?: boolean | undefined
}

export interface InstallResult {
  readonly install: LibraryInstall
  readonly created: CreatedObject
  readonly trust: LibraryTrust
  readonly warnings: readonly string[]
}

export interface InstallContext {
  readonly ownerId: string
  readonly settings: LibrarySettings
  readonly index: IndexClient
  readonly installs: LibraryInstallsRepository
  readonly targets: LibraryTargets
  readonly files: FileFetcherOptions
  readonly log: (message: string) => void
  /** The primary index and the repository behind it, for a row that records where to read the item again. */
  readonly indexPath: string
  readonly repositoryUrl: string
}

const refused = (message: string, code: string): AppError => new AppError(message, { statusCode: 409, code })

const notFound = (kind: InstallableKind, name: string, url: string): AppError =>
  new AppError(`the library index at ${url} lists no ${kind} named ${name}`, {
    statusCode: 404,
    code: 'LIBRARY_ITEM_NOT_FOUND',
  })

const recipe = (): AppError =>
  new AppError('a recipe cannot be installed yet: it is listed so it can be read', {
    statusCode: 409,
    code: 'LIBRARY_RECIPE_NOT_INSTALLABLE',
  })

/**
 * Whether installing this needs a second look. Code on the machine and a package nobody here reviewed are both things a
 * person should say yes to explicitly, and the flag is the only thing that says it.
 */
export const requiresConfirmation = (item: Pick<SourceItem, 'runsCode' | 'trust'>): boolean =>
  item.runsCode || item.trust !== 'first-party'

export const assertInstallable = (item: SourceItem, settings: LibrarySettings, confirm: boolean): void => {
  if (settings.firstPartyOnly && item.trust !== 'first-party') {
    throw refused(`this install only takes first-party items; ${item.name} is ${item.trust}`, 'LIBRARY_NOT_FIRST_PARTY')
  }
  if (requiresConfirmation(item) && !confirm) {
    const why = [item.runsCode ? 'it runs code' : '', item.trust !== 'first-party' ? `it is ${item.trust}` : '']
      .filter((part) => part !== '')
      .join(' and ')
    throw new AppError(`installing ${item.name} needs confirmation: ${why}`, {
      statusCode: 409,
      code: 'LIBRARY_CONFIRM_REQUIRED',
    })
  }
}

/** The manifest an item folder carries, validated against the kind and version the index said to install. */
const manifestOf = (source: SourceItem, files: ItemFiles) => {
  const text = files.read('cake-item.json')
  if (text === undefined) throw refused(`the ${source.kind} ${source.name} ships no cake-item.json`, 'LIBRARY_MANIFEST_MISSING')
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw refused(`the ${source.kind} ${source.name} has an unreadable cake-item.json`, 'LIBRARY_MANIFEST_INVALID')
  }
  const manifest = itemManifestSchema.safeParse(parsed)
  if (!manifest.success) {
    const issues = manifest.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`).join('; ')
    throw refused(`the ${source.kind} ${source.name} has an invalid cake-item.json: ${issues}`, 'LIBRARY_MANIFEST_INVALID')
  }
  const value = manifest.data
  if (value.kind !== source.kind || value.name !== source.name) {
    throw refused(
      `the ${source.kind} ${source.name} carries a manifest for ${value.kind} ${value.name}`,
      'LIBRARY_MANIFEST_MISMATCH',
    )
  }
  if (value.version !== source.version) {
    throw refused(`the manifest says ${value.version}, the index lists ${source.version}`, 'LIBRARY_MANIFEST_MISMATCH')
  }

  return value
}

const readFile = (source: SourceItem, files: ItemFiles, path: string): string => {
  const text = files.read(path)
  if (text === undefined) throw refused(`the ${source.kind} ${source.name} is missing ${path}`, 'LIBRARY_FILE_MISSING')

  return text
}

/** What a skill's body holds: its entry file, then every other shipped file under its own heading. */
const skillBodyOf = (files: { readonly resources: readonly string[] }, entry: string, all: ItemFiles): string => {
  const sections = [all.read(entry) ?? '']
  for (const path of files.resources) {
    sections.push(`## ${path}\n\n\`\`\`\n${all.read(path) ?? ''}\n\`\`\``)
  }

  return sections.join('\n\n')
}

/** The Cake object's fields, read out of a manifest's kind block and the files it names. */
export type BuiltTarget =
  | { readonly kind: 'agent' | 'subagent'; readonly agent: AgentTarget }
  | { readonly kind: 'skill'; readonly skill: SkillTarget }
  | { readonly kind: 'mcp'; readonly mcp: McpTarget }

const targetOf = (
  source: SourceItem,
  manifest: ItemManifest,
  files: ItemFiles,
): { readonly target: BuiltTarget; readonly warnings: readonly string[] } => {
  if (manifest.kind === 'agent' || manifest.kind === 'subagent') {
    const block = manifest[manifest.kind]
    if (block === undefined) {
      throw refused(`the ${manifest.kind} ${manifest.name} ships no ${manifest.kind} block`, 'LIBRARY_MANIFEST_INVALID')
    }

    return {
      target: {
        kind: manifest.kind,
        agent: {
          name: manifest.name,
          description: block.description,
          instructions: readFile(source, files, block.instructions),
          tools: block.tools,
          skills: block.skills,
          mcp: block.mcp,
          ...(block.modelHint === undefined ? {} : { modelHint: block.modelHint }),
          ...(block.thinkingHint === undefined ? {} : { thinkingHint: block.thinkingHint }),
        },
      },
      warnings: [],
    }
  }

  if (manifest.kind === 'skill') {
    const block = manifest.skill
    if (block === undefined) throw refused(`the skill ${manifest.name} ships no skill block`, 'LIBRARY_MANIFEST_INVALID')

    return {
      target: {
        kind: 'skill',
        skill: {
          name: manifest.name,
          description: manifest.description,
          body: skillBodyOf({ resources: block.files }, block.entry, files),
        },
      },
      warnings:
        block.requires.bins.length === 0 ? [] : [`needs ${block.requires.bins.join(', ')} in the environment it runs in`],
    }
  }

  const block = manifest.mcp
  if (block === undefined) throw refused(`the MCP server ${manifest.name} ships no mcp block`, 'LIBRARY_MANIFEST_INVALID')

  return {
    target: {
      kind: 'mcp',
      mcp: {
        name: manifest.name,
        description: manifest.description,
        transport: block.transport,
        args: block.args,
        env: block.env,
        auth: block.auth,
        ...(block.url === undefined ? {} : { url: block.url }),
        ...(block.command === undefined ? {} : { command: block.command }),
      },
    },
    warnings: ['the server is not connected yet: open Settings → MCP to supply its credentials'],
  }
}

/** Creates the Cake object the manifest describes and records the install in one step. */
export const materialise = async (context: InstallContext, source: SourceItem, files: ItemFiles): Promise<InstallResult> => {
  const manifest = manifestOf(source, files)
  if (manifest.kind === 'recipe') throw recipe()
  const { target, warnings: announced } = targetOf(source, manifest, files)
  const warnings = [...announced]
  let created: CreatedObject
  if (target.kind === 'skill') {
    created = await context.targets.createSkill(target.skill)
  } else if (target.kind === 'mcp') {
    const result = await context.targets.createMcp(target.mcp)
    created = result.created
    warnings.push(...result.report.unresolved)
  } else {
    const result = await context.targets.createAgent(target.kind, target.agent)
    created = result.created
    warnings.push(...result.report.unresolved.map((entry) => `not granted, it is not installed here: ${entry}`))
  }

  const install = await context.installs.record({
    kind: created.kind,
    localId: created.id,
    name: source.name,
    source: source.source,
    sourceUrl: source.sourceUrl,
    version: source.version,
    commit: source.commit,
    trust: source.trust,
    snapshot: { manifest, files: source.files },
  })
  context.index.forget()

  return { install, created, trust: source.trust, warnings }
}

/**
 * Takes a newer version of an item already installed. Only what the library wrote is replaced: a credential the owner
 * supplied, the project a profile is filed in and every other local edit stay as they are.
 */
export const updateInstalled = async (
  context: InstallContext,
  install: LibraryInstall,
  source: SourceItem,
  files: ItemFiles,
): Promise<InstallResult> => {
  const manifest = manifestOf(source, files)
  if (manifest.kind === 'recipe') throw recipe()
  const { target, warnings: announced } = targetOf(source, manifest, files)
  const warnings = [...announced]
  if (target.kind === 'skill') {
    await context.targets.updateSkill(install.localId, target.skill)
  } else if (target.kind === 'mcp') {
    const report = await context.targets.updateMcp(install.localId, target.mcp)
    warnings.push(...report.unresolved)
  } else {
    const report = await context.targets.updateAgent(target.kind, install.localId, target.agent)
    warnings.push(...report.unresolved.map((entry) => `not granted, it is not installed here: ${entry}`))
  }

  const updated = await context.installs.record({
    kind: install.kind,
    localId: install.localId,
    name: source.name,
    source: source.source,
    sourceUrl: source.sourceUrl,
    version: source.version,
    commit: source.commit,
    trust: source.trust,
    snapshot: { manifest, files: source.files },
  })
  context.index.forget()

  return { install: updated, created: { kind: install.kind, id: install.localId }, trust: source.trust, warnings }
}

/** The item a browse turns into an install: the version asked for, or the newest the index lists. */
export const sourceOfIndexItem = (
  item: IndexItem,
  where: { readonly indexUrl: string; readonly repositoryUrl: string },
  version?: string,
): SourceItem => {
  if (item.kind === 'recipe') throw recipe()
  const chosen = versionOf(item, version)
  if (chosen === undefined) {
    throw new AppError(`the library lists no version ${version ?? item.latest} of ${item.kind} ${item.name}`, {
      statusCode: 404,
      code: 'LIBRARY_VERSION_NOT_FOUND',
    })
  }

  return {
    kind: item.kind,
    name: item.name,
    description: item.description,
    trust: trustOfVersion(item, chosen),
    runsCode: item.runsCode,
    version: chosen.version,
    commit: chosen.commit,
    source: where.indexUrl,
    sourceUrl: `${where.repositoryUrl}/tree/main/${chosen.path}`,
    files: chosen.files,
  }
}

/** Finds one item in the indexes the install reads, primary first, and refuses a recipe before anything is fetched. */
export const findItem = async (
  context: InstallContext,
  request: InstallRequest,
): Promise<{ readonly item: IndexItem; readonly indexUrl: string }> => {
  const urls = request.source === undefined ? [context.settings.indexPath, ...context.settings.sources] : [request.source]
  for (const url of urls) {
    const index = await context.index.read(url)
    const item = index.items.find((candidate) => candidate.kind === request.kind && candidate.name === request.name)
    if (item !== undefined) return { item, indexUrl: url }
  }

  throw notFound(request.kind, request.name, urls.join(', '))
}

/** Read an item's files at the commit its version pins, verify each one, then install it. */
export const installFromIndex = async (context: InstallContext, request: InstallRequest): Promise<InstallResult> => {
  const { item, indexUrl } = await findItem(context, request)
  const source = sourceOfIndexItem(item, { indexUrl, repositoryUrl: context.repositoryUrl }, request.version)
  assertInstallable(source, context.settings, request.confirm === true)
  // The row records the item's own folder inside the repository, which is what the item page links to.
  const version = versionOf(item, source.version)
  if (version === undefined) throw notFound(request.kind, request.name, indexUrl)
  const files = await fetchItemFiles(context.files, { commit: version.commit, path: version.path, files: version.files })

  return await materialise(context, source, files)
}

/** The same install from files that are already in hand: what importing a bundle needs. */
export const installFromFiles = async (
  context: InstallContext,
  source: SourceItem,
  files: ItemFiles,
  confirm: boolean,
): Promise<InstallResult> => {
  assertInstallable(source, context.settings, confirm)

  return await materialise(context, source, files)
}

/** Whether a fetched body is a spec 1 index at all, for the bundle path that reads one out of a file. */
export const isIndex = (value: unknown): boolean => indexEnvelopeSchema.safeParse(value).success
