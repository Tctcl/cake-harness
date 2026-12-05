import { z } from 'zod'

import { AppError } from '../errors.js'
import { sha256OfText } from './files.js'
import type { ItemFiles } from './files.js'
import { itemManifestSchema } from './manifest.js'
import type { IndexFile, InstallableKind } from './manifest.js'
import type { SourceItem } from './install.js'

/**
 * The wire shape of the file: only the envelope is decided here. The manifest is validated as the item it claims to be
 * by `importableOf`, which is where the per-kind rules live.
 */
export const bundleSchema = z
  .object({
    spec: z.literal(1),
    manifest: z.record(z.string(), z.unknown()),
    files: z.record(z.string(), z.string()),
  })
  .strict()

/** A folder of an item as one file: the manifest as the folder carries it, plus every other file in the folder. */
export interface LibraryBundle {
  readonly spec: 1
  readonly manifest: unknown
  readonly files: Readonly<Record<string, string>>
}

/** What an export needs to read out of the Cake object: the fields the library owns and nothing else. */
export interface ExportSource {
  readonly kind: InstallableKind
  readonly name: string
  readonly description: string
  /** The item's text files, keyed by the path the manifest will name, plus the manifest body itself. */
  readonly version: string
  readonly manifest: unknown
  readonly files: Readonly<Record<string, string>>
}

export interface BundleImport {
  readonly source: SourceItem
  readonly files: ItemFiles
}

const badBundle = (message: string): AppError =>
  new AppError(`the bundle cannot be imported: ${message}`, { statusCode: 422, code: 'LIBRARY_BUNDLE_INVALID' })

/** The bundle of a folder: hashes are not needed here, because the bytes travel with the manifest. */
export const bundleOf = (source: ExportSource): LibraryBundle => ({
  spec: 1,
  manifest: source.manifest,
  files: { 'cake-item.json': `${JSON.stringify(source.manifest, null, 2)}\n`, ...source.files },
})

/** The files of a bundle, in the shape the installer reads: a text lookup plus the manifest's own hashes. */
export const filesOfBundle = (files: Readonly<Record<string, string>>): ItemFiles => {
  const texts = new Map(Object.entries(files))

  return {
    read: (path) => texts.get(path),
    paths: () => [...texts.keys()],
  }
}

export const hashesOfBundle = (files: Readonly<Record<string, string>>): IndexFile[] =>
  Object.entries(files).map(([path, text]) => ({ path, sha256: sha256OfText(text) }))

/**
 * Reads a bundle back into something installable. A file's trust is not in the bundle and cannot be: it is a claim the
 * pantry makes, and a file on disk makes none, so an import is always community and always asks for confirmation.
 */
export const importableOf = (bundle: LibraryBundle): BundleImport => {
  if (bundle.spec !== 1) throw badBundle(`the spec is ${String(bundle.spec)}, not 1`)
  const parsed = itemManifestSchema.safeParse(bundle.manifest)
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`).join('; ')
    throw badBundle(`its manifest does not match the format (${issues})`)
  }
  const manifest = parsed.data
  if (manifest.kind === 'recipe') {
    throw new AppError('a recipe cannot be installed yet, even from a bundle', {
      statusCode: 409,
      code: 'LIBRARY_RECIPE_NOT_INSTALLABLE',
    })
  }

  const required = manifestPaths(manifest)
  const missing = required.filter((path) => bundle.files[path] === undefined)
  if (missing.length > 0) throw badBundle(`it does not carry ${missing.join(', ')}`)

  // The manifest in `manifest` is the authoritative one, so the folder a bundle stands for carries it: an install
  // reads `cake-item.json` like it does from a pantry, and a hand-written bundle need not repeat the file.
  const files = { ...bundle.files, 'cake-item.json': `${JSON.stringify(manifest, null, 2)}
` }

  return {
    source: {
      kind: manifest.kind,
      name: manifest.name,
      description: manifest.description,
      trust: 'community',
      runsCode: manifest.runsCode,
      version: manifest.version,
      commit: '',
      source: 'file',
      sourceUrl: '',
      files: hashesOfBundle(files),
    },
    files: filesOfBundle(files),
  }
}

/** Every file the manifest names, which is what an import has to find in the bundle. */
export const manifestPaths = (manifest: ReturnType<typeof itemManifestSchema.parse>): string[] => {
  if (manifest.kind === 'agent' || manifest.kind === 'subagent') {
    return manifest[manifest.kind] === undefined ? [] : [manifest[manifest.kind]?.instructions ?? ''].filter((path) => path !== '')
  }
  if (manifest.kind === 'skill') {
    return manifest.skill === undefined ? [] : [manifest.skill.entry, ...manifest.skill.files]
  }

  return []
}
