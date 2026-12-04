import type { AccountBilling, CachedModel, ModelCost, ProviderAccount } from './accounts.js'

/** One account's claim on a model: which account serves it, and what it charges for it. */
export interface ModelOffering {
  readonly accountId: string
  readonly label: string
  readonly provider: string
  readonly billing: AccountBilling
  /** The account's own price block: prices are never merged, because the call is priced by whoever serves it. */
  readonly cost: ModelCost
  /** The id this account's provider knows the model by, which is what its calls are made with. */
  readonly modelId: string
  readonly createdAt: string
}

/**
 * A model of the one install-wide list. `key` is `vendor:slug` and is what an agent, a route and the ledger name; the same
 * model offered by several accounts is one row here, with one offering per account.
 */
export interface GlobalModel {
  readonly key: string
  readonly name: string
  readonly vendor: string
  readonly contextWindow: number | null
  readonly maxOutput: number | null
  /** A deactivated model is still resolvable for a conversation that already names it; it cannot be picked afresh. */
  readonly active: boolean
  readonly offerings: readonly ModelOffering[]
}

/** The accounts and their cached catalogs: everything the merged list is built from. */
export type AccountCatalog = Pick<ProviderAccount, 'id' | 'label' | 'provider' | 'billing' | 'status' | 'createdAt'> & {
  readonly models: readonly CachedModel[]
}

/** A model row's vendor: the id's own leading segment (an aggregator's `anthropic/...`), else inferred from its prefix. */
const VENDOR_PREFIXES: Readonly<Record<string, string>> = {
  claude: 'anthropic',
  gpt: 'openai',
  o: 'openai',
  o1: 'openai',
  o3: 'openai',
  o4: 'openai',
  chatgpt: 'openai',
  gemini: 'google',
  gemma: 'google',
  deepseek: 'deepseek',
  glm: 'zhipu',
  qwen: 'alibaba',
  kimi: 'moonshot',
  minimax: 'minimax',
  grok: 'xai',
  llama: 'meta',
  mistral: 'mistral',
  codestral: 'mistral',
  command: 'cohere',
  sonar: 'perplexity',
  mistralai: 'mistral',
}

/** Punctuation-insensitive: copilot's `claude-fable-5.1` and anthropic's `claude-fable-5-1` are one model. */
const canonical = (value: string): string => value.toLowerCase().replaceAll(/[-._]/g, '')

/** The two halves of a provider model id: an explicit vendor segment (`anthropic/claude-...`) and the slug after it. */
export const splitOffered = (modelId: string): { readonly vendor: string | null; readonly slug: string } => {
  const at = modelId.indexOf('/')
  if (at <= 0 || at === modelId.length - 1) return { vendor: null, slug: modelId }

  return { vendor: modelId.slice(0, at), slug: modelId.slice(at + 1) }
}

/** The word before the first separator, which is where a family prefix lives: `claude-fable-5` → `claude`. */
const firstWord = (slug: string): string => {
  const at = slug.search(/[^a-z0-9]/i)

  return (at === -1 ? slug : slug.slice(0, at)).toLowerCase()
}

/** Longest first, so `o1`/`o3` win over `o` and `mistralai` over `mistral`. */
const PREFIXES_BY_LENGTH = Object.entries(VENDOR_PREFIXES).sort(([left], [right]) => right.length - left.length)

/**
 * The vendor a slug belongs to when its id carried no segment: the first word of it, when that names somebody, else
 * `other`. A version digit is not part of the name, so `qwen3` is still Qwen and `o3` is still OpenAI.
 */
export const inferVendor = (slug: string): string => {
  const word = firstWord(slug)
  for (const [prefix, vendor] of PREFIXES_BY_LENGTH) {
    if (word === prefix) return vendor
    if (word.startsWith(prefix) && /^\d+$/.test(word.slice(prefix.length))) return vendor
  }

  return 'other'
}

/** The row key of a model: `vendor:slug`, slug being the id without its leading vendor segment. */
export const modelKeyOf = (modelId: string): string => {
  const { vendor, slug } = splitOffered(modelId)

  return `${vendor ?? inferVendor(slug)}:${slug}`
}

interface Builder {
  key: string
  vendor: string
  slug: string
  canonical: string
  explicit: boolean
  name: string
  contextWindow: number | null
  maxOutput: number | null
  offerings: ModelOffering[]
}

const wider = (left: number | null, right: number | null): number | null => {
  if (left === null) return right
  if (right === null) return left

  return Math.max(left, right)
}

/**
 * The one place model identity is decided, so the list, the router and the cost report cannot disagree.
 *
 * Three passes, in order: an explicit vendor segment with the same slug joins (`openrouter`'s `anthropic/...` joins
 * anthropic's own row), a punctuation-insensitive slug joins whatever is already there, and an id without a segment joins
 * a row of the same slug. Two vendors that both claim a slug explicitly stay apart, and a row never merges two different
 * slugs: the worst failure is a duplicate the user can deactivate.
 */
export const mergeModels = (
  accounts: readonly AccountCatalog[],
  active: ReadonlyMap<string, boolean>,
): readonly GlobalModel[] => {
  const rows: Builder[] = []
  // Every row by canonical slug, in the order the rows were created: the first claim wins an id without a segment.
  const bySlug = new Map<string, Builder[]>()

  const claim = (builder: Builder): void => {
    const list = bySlug.get(builder.canonical) ?? []
    list.push(builder)
    bySlug.set(builder.canonical, list)
    rows.push(builder)
  }

  const find = (canonicalSlug: string, vendor: string | null): Builder | undefined => {
    const candidates = bySlug.get(canonicalSlug) ?? []
    if (vendor === null) return candidates[0]

    return candidates.find((candidate) => candidate.vendor === vendor) ?? undefined
  }

  // Oldest account first, so the default routing order and the row a vendor-less id joins are both stable across restarts.
  const ordered = [...accounts].sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))

  for (const account of ordered) {
    if (account.status === 'needs-reauth') continue

    for (const model of [...account.models].sort((left, right) => left.id.localeCompare(right.id))) {
      const { vendor, slug } = splitOffered(model.id)
      const canonicalSlug = canonical(slug)
      let row = find(canonicalSlug, vendor)
      // An id that named a vendor upgrades a row inferred from a prefix: the declared segment is the better answer.
      if (row !== undefined && vendor !== null && !row.explicit) {
        row.explicit = true
        row.vendor = vendor
        row.key = `${vendor}:${row.slug}`
      }

      if (row === undefined) {
        row = {
          key: '',
          vendor: vendor ?? inferVendor(slug),
          slug,
          canonical: canonicalSlug,
          explicit: vendor !== null,
          name: model.name,
          contextWindow: model.contextWindow,
          maxOutput: model.maxOutput,
          offerings: [],
        }
        row.key = `${row.vendor}:${row.slug}`
        claim(row)
      }

      if (row.offerings.some((offering) => offering.accountId === account.id)) continue

      row.name = row.name.length >= model.name.length ? row.name : model.name
      row.contextWindow = wider(row.contextWindow, model.contextWindow)
      row.maxOutput = wider(row.maxOutput, model.maxOutput)
      row.offerings.push({
        accountId: account.id,
        label: account.label,
        provider: account.provider,
        billing: account.billing,
        cost: model.cost,
        modelId: model.id,
        createdAt: account.createdAt,
      })
    }
  }

  const collator = new Intl.Collator('en', { sensitivity: 'base' })

  return rows
    .map(
      (row): GlobalModel => ({
        key: row.key,
        name: row.name,
        vendor: row.vendor,
        contextWindow: row.contextWindow,
        maxOutput: row.maxOutput,
        active: active.get(row.key) ?? true,
        offerings: row.offerings,
      }),
    )
    .sort((left, right) => collator.compare(left.name, right.name) || left.key.localeCompare(right.key))
}

/** The list a lookup is answered from: a key is known when some account offers it, active or not. */
export const modelIndexOf = (models: readonly GlobalModel[]): ReadonlyMap<string, GlobalModel> =>
  new Map(models.map((model) => [model.key, model]))

/**
 * What one account charges for one model it offers, or `undefined` when it does not offer it. The router prices nothing
 * itself: a call is priced from the offering that served it, which is the account's own block.
 */
export const offeringOf = (model: GlobalModel, accountId: string): ModelOffering | undefined =>
  model.offerings.find((offering) => offering.accountId === accountId)
