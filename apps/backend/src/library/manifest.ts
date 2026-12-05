import { z } from 'zod'

/** The item kinds the library knows. A recipe is listed and read; its install arrives later. */
export const LIBRARY_KINDS = ['agent', 'subagent', 'skill', 'mcp', 'recipe'] as const

export const libraryKindSchema = z.enum(LIBRARY_KINDS)

export type LibraryKind = (typeof LIBRARY_KINDS)[number]

export const INSTALLABLE_KINDS = ['agent', 'subagent', 'skill', 'mcp'] as const

export const installableKindSchema = z.enum(INSTALLABLE_KINDS)

export type InstallableKind = (typeof INSTALLABLE_KINDS)[number]

/** `first-party` is the pantry's own, `verified` a reviewed third party at a listed version, `community` the rest. */
export const LIBRARY_TRUSTS = ['first-party', 'verified', 'community'] as const

export const libraryTrustSchema = z.enum(LIBRARY_TRUSTS)

export type LibraryTrust = (typeof LIBRARY_TRUSTS)[number]

export const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/, 'must be a slug')

export const semver = z.string().regex(/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/, 'must be a semver version')

const commitSha = z.string().regex(/^[0-9a-f]{40}$/, 'must be a full git commit')

const sha256 = z.string().regex(/^[0-9a-f]{64}$/, 'must be a lowercase sha256 hex digest')

/** The folder of an item and the files of one version of it, as the index lists them. */
export const indexFileSchema = z.object({ path: z.string().min(1), sha256 }).strict()

export type IndexFile = z.infer<typeof indexFileSchema>

export const indexVersionSchema = z
  .object({
    version: semver,
    commit: commitSha,
    /** The item's folder in the repository, e.g. `agents/build`. */
    path: z.string().min(1),
    files: z.array(indexFileSchema).min(1),
    verified: z.boolean().default(false),
  })
  .strict()

export type IndexVersion = z.infer<typeof indexVersionSchema>

const personSchema = z.object({ name: z.string().min(1), url: z.url().optional() }).strict()

export const indexItemSchema = z
  .object({
    kind: libraryKindSchema,
    name: slug,
    title: z.string().min(1),
    description: z.string().min(1),
    tags: z.array(z.string().min(1)).default([]),
    author: personSchema,
    license: z.string().min(1),
    runsCode: z.boolean(),
    trust: libraryTrustSchema,
    latest: semver,
    versions: z.array(indexVersionSchema).min(1),
    /** Newest first, the section each release added; what the update card quotes. */
    changelog: z.array(z.object({ version: semver, section: z.string().min(1) }).strict()).default([]),
  })
  .strict()
  .refine((item) => item.versions.some((version) => version.version === item.latest), {
    message: 'the latest version must be one of the listed versions',
  })

export type IndexItem = z.infer<typeof indexItemSchema>

/** The body of an index, before its items are checked one by one: one bad item must not hide the rest. */
export const indexEnvelopeSchema = z
  .object({
    spec: z.literal(1),
    generatedAt: z.string().min(1),
    commit: commitSha,
    items: z.array(z.unknown()),
  })
  .strict()

export interface LibraryIndex {
  readonly spec: 1
  readonly generatedAt: string
  readonly commit: string
  /** Only the items that passed their own check. */
  readonly items: readonly IndexItem[]
}

/** What one item's `cake-item.json` says: the common fields plus the block named after its kind. */
const agentBlockSchema = z
  .object({
    instructions: z.string().min(1),
    description: z.string().min(1),
    modelHint: z.string().min(1).optional(),
    thinkingHint: z.enum(['off', 'low', 'medium', 'high']).optional(),
    tools: z.union([z.literal('all'), z.array(z.string().min(1))]),
    skills: z.array(slug).default([]),
    mcp: z.array(slug).default([]),
  })
  .strict()

const skillBlockSchema = z
  .object({
    entry: z.string().min(1),
    files: z.array(z.string().min(1)).default([]),
    requires: z
      .object({
        bins: z.array(z.string().min(1)).default([]),
        env: z.array(z.string().min(1)).default([]),
        files: z.array(z.string().min(1)).default([]),
      })
      .strict()
      .default({ bins: [], env: [], files: [] }),
  })
  .strict()

const mcpBlockSchema = z
  .object({
    transport: z.enum(['http', 'stdio']),
    url: z.string().min(1).optional(),
    command: z.string().min(1).optional(),
    args: z.array(z.string()).default([]),
    env: z.array(z.object({ name: z.string().min(1), description: z.string().min(1), secret: z.boolean() }).strict()).default([]),
    auth: z.array(z.enum(['none', 'bearer', 'oauth'])).min(1),
  })
  .strict()
  .refine((block) => (block.transport === 'http' ? block.url !== undefined : block.command !== undefined), {
    message: 'an http server names a url, a stdio server a command',
  })

const recipeBlockSchema = z
  .object({
    agents: z.array(slug).default([]),
    skills: z.array(slug).default([]),
    mcp: z.array(slug).default([]),
    checks: z.array(z.string()).default([]),
    setup: z.array(z.string()).default([]),
  })
  .strict()

export const itemManifestSchema = z
  .object({
    spec: z.literal(1),
    kind: libraryKindSchema,
    name: slug,
    title: z.string().min(1),
    version: semver,
    description: z.string().min(1),
    author: personSchema,
    license: z.string().min(1),
    tags: z.array(z.string().min(1)).default([]),
    runsCode: z.boolean(),
    agent: agentBlockSchema.optional(),
    subagent: agentBlockSchema.optional(),
    skill: skillBlockSchema.optional(),
    mcp: mcpBlockSchema.optional(),
    recipe: recipeBlockSchema.optional(),
  })
  .strict()
  .superRefine((manifest, ctx) => {
    // The trust level is the index's to state and never the manifest's, so `strict()` already refuses one; the block is
    // what this checks: exactly the kind's own block has to be there.
    if (manifest.kind === 'recipe') return
    if (manifest[manifest.kind] === undefined) {
      ctx.addIssue({ code: 'custom', path: [manifest.kind], message: `a ${manifest.kind} carries its ${manifest.kind} block` })
    }
  })

export type ItemManifest = z.infer<typeof itemManifestSchema>

/** The block of a manifest whose kind the caller already narrowed to. */
export const agentBlockOf = (manifest: ItemManifest): z.infer<typeof agentBlockSchema> | undefined =>
  manifest.kind === 'agent' ? manifest.agent : manifest.kind === 'subagent' ? manifest.subagent : undefined

/** The trust one version actually has: `verified` is per version, everything else is the item's level. */
export const trustOfVersion = (item: IndexItem, version: IndexVersion): LibraryTrust =>
  item.trust === 'verified' && !version.verified ? 'community' : item.trust

export const versionOf = (item: IndexItem, version?: string): IndexVersion | undefined =>
  version === undefined ? item.versions.find((candidate) => candidate.version === item.latest) : item.versions.find((candidate) => candidate.version === version)

/** Orders semver without a dependency: versions of one item are compared, never ranges. */
export const compareVersions = (left: string, right: string): number => {
  const parse = (value: string): [number, number, number, string] => {
    const [core = '0.0.0', prerelease = ''] = value.split('-', 2)
    const [major = '0', minor = '0', patch = '0'] = core.split('.')
    return [Number(major), Number(minor), Number(patch), prerelease]
  }
  const [lmajor, lminor, lpatch, lpre] = parse(left)
  const [rmajor, rminor, rpatch, rpre] = parse(right)
  if (lmajor !== rmajor) return lmajor - rmajor
  if (lminor !== rminor) return lminor - rminor
  if (lpatch !== rpatch) return lpatch - rpatch
  // A prerelease sorts before its release; two prereleases fall back to a plain string order.
  if (lpre === '') return rpre === '' ? 0 : 1
  if (rpre === '') return -1

  return lpre.localeCompare(rpre)
}
