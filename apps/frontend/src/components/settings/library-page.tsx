import { useEffect, useState } from 'react'

import type {
  InstallableKind,
  InstalledItem,
  LibraryBrowse,
  LibraryCard,
  LibraryDetail,
  LibraryKind,
  LibrarySettings,
  LibraryTrust,
} from '../../lib/library-api.ts'
import {
  exportLibraryItem,
  importLibraryBundle,
  installLibraryItem,
  listInstalled,
  listLibrary,
  needsConfirmation,
  readLibraryItem,
  readLibrarySettings,
  saveLibrarySettings,
  trustLabel,
  updateLibraryItem,
} from '../../lib/library-api.ts'
import { Markdown } from '../chat/markdown.tsx'
import { Badge } from '../ui/badge.tsx'
import { Button } from '../ui/button.tsx'
import { Input } from '../ui/input.tsx'

type Tab = 'browse' | 'installed' | 'sources'

const KINDS: readonly { readonly id: LibraryKind | 'all'; readonly label: string }[] = [
  { id: 'all', label: 'Everything' },
  { id: 'agent', label: 'Agents' },
  { id: 'subagent', label: 'Sub agents' },
  { id: 'skill', label: 'Skills' },
  { id: 'mcp', label: 'MCP servers' },
  { id: 'recipe', label: 'Recipes' },
]

/** What an install is about to do, held while the person confirms it. */
interface Pending {
  readonly kind: InstallableKind
  readonly name: string
  readonly title: string
  readonly trust: LibraryTrust
  readonly runsCode: boolean
  /** Set when the bundle came from a file rather than the pantry. */
  readonly bundle?: unknown
}

const TRUST_VARIANT: Record<LibraryTrust, 'default' | 'secondary' | 'outline'> = {
  'first-party': 'default',
  verified: 'secondary',
  community: 'outline',
}

const errorText = (failure: unknown, fallback: string): string =>
  failure instanceof Error ? failure.message : fallback

/** What the item needs from the install, said in the words of its own manifest. */
function Requirements({ detail }: { detail: LibraryDetail }) {
  const manifest = detail.manifest as { mcp?: { auth?: readonly string[]; env?: readonly { name: string; description: string }[] } } | null
  const requirements = (detail.manifest as { skill?: { requires?: { bins?: readonly string[]; env?: readonly string[] } } } | null)
    ?.skill?.requires
  const bins = requirements?.bins ?? []
  const env = requirements?.env ?? []
  const auth = manifest?.mcp?.auth ?? []
  const variables = manifest?.mcp?.env ?? []

  if (bins.length === 0 && env.length === 0 && auth.length === 0 && variables.length === 0) return null

  return (
    <dl className="grid grid-cols-[8rem_1fr] gap-1 text-sm">
      {bins.length === 0 ? null : (
        <>
          <dt className="text-muted-foreground">Needs</dt>
          <dd>{bins.join(', ')}</dd>
        </>
      )}
      {env.length === 0 ? null : (
        <>
          <dt className="text-muted-foreground">Environment</dt>
          <dd>{env.join(', ')}</dd>
        </>
      )}
      {auth.length === 0 ? null : (
        <>
          <dt className="text-muted-foreground">Authentication</dt>
          <dd>{auth.join(' or ')}</dd>
        </>
      )}
      {variables.length === 0 ? null : (
        <>
          <dt className="text-muted-foreground">Variables</dt>
          <dd>{variables.map((variable) => variable.name).join(', ')}</dd>
        </>
      )}
    </dl>
  )
}

function Card({
  card,
  onOpen,
  onInstall,
}: {
  card: LibraryCard
  onOpen: () => void
  onInstall: () => void
}) {
  return (
    <li className="flex flex-col gap-2 rounded-md border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={onOpen} className="min-w-0 flex-1 text-left">
          <span className="block truncate font-medium">{card.title}</span>
          <span className="block truncate text-xs text-muted-foreground">{card.name}</span>
        </button>
        <Badge variant={TRUST_VARIANT[card.trust]}>{trustLabel(card.trust)}</Badge>
        <span className="text-xs text-muted-foreground">{card.latest}</span>
      </div>
      <p className="text-sm text-muted-foreground">{card.description}</p>
      {card.runsCode ? (
        <p className="text-xs font-medium text-destructive">Runs code in the environment it is used from.</p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" onClick={onOpen}>
          Details
        </Button>
        {card.kind === 'recipe' ? (
          <span className="text-xs text-muted-foreground">Recipes are coming soon.</span>
        ) : card.installedVersion === null ? (
          <Button size="sm" onClick={onInstall} aria-label={`Install ${card.title}`}>
            Install
          </Button>
        ) : (
          <span className="text-xs text-muted-foreground">Installed {card.installedVersion}</span>
        )}
      </div>
    </li>
  )
}

function Detail({
  detail,
  onClose,
  onInstall,
}: {
  detail: LibraryDetail
  onClose: () => void
  onInstall: () => void
}) {
  return (
    <section className="flex flex-col gap-3 rounded-md border p-4" aria-label={`${detail.title} details`}>
      <header className="flex flex-wrap items-center gap-2">
        <h2 className="min-w-0 flex-1 truncate text-base font-semibold">{detail.title}</h2>
        <Badge variant={TRUST_VARIANT[detail.trust]}>{trustLabel(detail.trust)}</Badge>
        <Button variant="ghost" size="sm" onClick={onClose}>
          Close
        </Button>
      </header>
      <p className="text-sm text-muted-foreground">{detail.description}</p>
      <dl className="grid grid-cols-[8rem_1fr] gap-1 text-sm">
        <dt className="text-muted-foreground">Author</dt>
        <dd>{detail.author.name}</dd>
        <dt className="text-muted-foreground">License</dt>
        <dd>{detail.license}</dd>
        <dt className="text-muted-foreground">Versions</dt>
        <dd>{detail.versions.map((version) => version.version).join(', ')}</dd>
        <dt className="text-muted-foreground">Source</dt>
        <dd>
          <a className="underline" href={detail.sourceUrl} target="_blank" rel="noreferrer">
            {detail.sourceUrl}
          </a>
        </dd>
      </dl>
      <Requirements detail={detail} />
      {detail.readme === null ? null : (
        <div className="prose prose-sm max-w-none text-sm">
          <Markdown text={detail.readme} />
        </div>
      )}
      {detail.kind === 'recipe' ? (
        <p className="text-sm text-muted-foreground">A recipe installs several items at once, and that is coming soon.</p>
      ) : (
        <div>
          <Button onClick={onInstall} aria-label={`Install ${detail.title}`}>
            {detail.installedVersion === null ? 'Install' : `Install ${detail.latest} (installed ${detail.installedVersion})`}
          </Button>
        </div>
      )}
    </section>
  )
}

function Confirm({ pending, onCancel, onConfirm }: { pending: Pending; onCancel: () => void; onConfirm: () => void }) {
  const why = [
    pending.runsCode ? 'it runs code in the environment it is used from' : '',
    pending.trust !== 'first-party' ? `its trust level is ${trustLabel(pending.trust).toLowerCase()}` : '',
  ]
    .filter((part) => part !== '')
    .join(' and ')

  return (
    <dialog
      open
      aria-label={`Install ${pending.title}?`}
      className="fixed inset-0 z-50 flex h-full w-full max-w-none items-center justify-center bg-black/40 p-4"
    >
      <div className="flex w-full max-w-md flex-col gap-3 rounded-md border bg-background p-4">
        <h2 className="text-base font-semibold">Install {pending.title}?</h2>
        <p className="text-sm text-muted-foreground">This item asks to be installed deliberately: {why}.</p>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button onClick={onConfirm} aria-label={`Confirm installing ${pending.title}`}>
            Install anyway
          </Button>
        </div>
      </div>
    </dialog>
  )
}

/**
 * Settings → Library: what the pantry publishes, what this install already took from it, and where the sources are
 * configured. Installing is the only thing here that writes a Cake object; everything else is a read.
 */
export function LibraryPage() {
  const [tab, setTab] = useState<Tab>('browse')
  const [kind, setKind] = useState<LibraryKind | 'all'>('all')
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [browse, setBrowse] = useState<LibraryBrowse | null>(null)
  const [installed, setInstalled] = useState<readonly InstalledItem[]>([])
  const [detail, setDetail] = useState<LibraryDetail | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [settings, setSettings] = useState<LibrarySettings | null>(null)
  const [draftSource, setDraftSource] = useState('')
  const [staying, setStaying] = useState<readonly string[]>([])

  /** Bumped by every write, so the reads below run again after something changed. */
  const [reloads, setReloads] = useState(0)
  const refresh = (): void => {
    setReloads((current) => current + 1)
  }

  useEffect(() => {
    let cancelled = false
    void Promise.all([
      listLibrary({ kind: kind === 'all' ? undefined : kind, q: query }),
      listInstalled(),
      readLibrarySettings(),
    ]).then(
      ([next, rows, currentSettings]) => {
        if (cancelled) return
        setBrowse(next)
        setInstalled(rows)
        setSettings(currentSettings)
        setError(null)
      },
      (failure: unknown) => {
        if (!cancelled) setError(errorText(failure, 'the library failed to load'))
      },
    )

    return () => {
      cancelled = true
    }
  }, [kind, query, reloads])

  const openDetail = (card: { kind: LibraryKind; name: string }): void => {
    setError(null)
    setNotice(null)
    void readLibraryItem(card.kind, card.name).then(setDetail, (failure: unknown) => {
      setError(errorText(failure, 'the item could not be read'))
    })
  }

  const runInstall = (target: Pending, confirm: boolean): void => {
    setBusy(true)
    setError(null)
    setPending(null)
    const done = (what: string) => (result: { readonly warnings: readonly string[] }) => {
      setBusy(false)
      setNotice([what, ...result.warnings].join(' '))
      setDetail(null)
      refresh()
    }
    const failed = (failure: unknown): void => {
      setBusy(false)
      setError(errorText(failure, 'the item could not be installed'))
    }

    if (target.bundle !== undefined) {
      void importLibraryBundle(target.bundle as Parameters<typeof importLibraryBundle>[0], confirm).then(
        done(`${target.title} was imported.`),
        failed,
      )

      return
    }
    void installLibraryItem({ kind: target.kind, name: target.name, confirm }).then(done(`${target.title} was installed.`), failed)
  }

  const startInstall = (target: Pending): void => {
    if (needsConfirmation(target.trust, target.runsCode)) setPending(target)
    else runInstall(target, false)
  }

  const startUpdate = (item: InstalledItem): void => {
    if (item.update === null) return
    setBusy(true)
    setError(null)
    void updateLibraryItem({ kind: item.install.kind, name: item.install.name, confirm: true }).then(
      (result) => {
        setBusy(false)
        setNotice(`${item.install.name} is now ${result.install.version}.`)
        refresh()
      },
      (failure: unknown) => {
        setBusy(false)
        setError(errorText(failure, 'the update could not be applied'))
      },
    )
  }

  const exportItem = (item: InstalledItem): void => {
    void exportLibraryItem(item.install.kind, item.install.localId).then(
      (bundle) => {
        const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' })
        const url = URL.createObjectURL(blob)
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = `${item.install.name}.cake.json`
        anchor.click()
        URL.revokeObjectURL(url)
        setNotice(`${item.install.name} was exported.`)
      },
      (failure: unknown) => {
        setError(errorText(failure, 'the item could not be exported'))
      },
    )
  }

  const importFile = (file: File): void => {
    setError(null)
    void file.text().then(
      (text) => {
        let parsed: unknown
        try {
          parsed = JSON.parse(text)
        } catch {
          setError('the file is not JSON')

          return
        }
        const manifest = (parsed as { manifest?: { kind?: string; name?: string; title?: string; runsCode?: boolean } }).manifest
        if (manifest === undefined || typeof manifest.kind !== 'string') {
          setError('the file is not a Cake item bundle')

          return
        }
        // A file makes no trust claim, so it is always community and always confirmed.
        setPending({
          kind: manifest.kind as InstallableKind,
          name: typeof manifest.name === 'string' ? manifest.name : 'item',
          title: typeof manifest.title === 'string' ? manifest.title : 'This item',
          trust: 'community',
          runsCode: manifest.runsCode === true,
          bundle: parsed,
        })
      },
      (failure: unknown) => {
        setError(errorText(failure, 'the file could not be read'))
      },
    )
  }

  const writeSettings = (patch: { sources?: readonly string[]; firstPartyOnly?: boolean }): void => {
    void saveLibrarySettings(patch).then(
      (next) => {
        setSettings(next)
        setNotice('The library settings were saved.')
        refresh()
      },
      (failure: unknown) => {
        setError(errorText(failure, 'the settings could not be saved'))
      },
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <div role="tablist" aria-label="Library tabs" className="flex flex-wrap gap-2">
        {(
          [
            ['browse', 'Browse'],
            ['installed', 'Installed'],
            ['sources', 'Sources'],
          ] as const
        ).map(([id, label]) => (
          <Button
            key={id}
            role="tab"
            aria-selected={tab === id}
            variant={tab === id ? 'default' : 'ghost'}
            size="sm"
            onClick={() => setTab(id)}
          >
            {label}
          </Button>
        ))}
      </div>

      {error === null ? null : (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {notice === null ? null : <p className="text-sm text-muted-foreground">{notice}</p>}

      {tab === 'browse' ? (
        <>
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              setQuery(search)
            }}
          >
            <label className="sr-only" htmlFor="library-search">
              Search the library
            </label>
            <Input
              id="library-search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search the library"
              className="max-w-xs"
            />
            <Button type="submit" variant="secondary" size="sm">
              Search
            </Button>
            <div className="flex flex-wrap gap-1">
              {KINDS.map((candidate) => (
                <Button
                  key={candidate.id}
                  type="button"
                  size="sm"
                  variant={kind === candidate.id ? 'default' : 'ghost'}
                  aria-pressed={kind === candidate.id}
                  onClick={() => setKind(candidate.id)}
                >
                  {candidate.label}
                </Button>
              ))}
            </div>
          </form>

          {detail === null ? null : (
            <Detail
              detail={detail}
              onClose={() => setDetail(null)}
              onInstall={() =>
                startInstall({
                  kind: detail.kind as InstallableKind,
                  name: detail.name,
                  title: detail.title,
                  trust: detail.trust,
                  runsCode: detail.runsCode,
                })
              }
            />
          )}

          <ul className="flex flex-col gap-2" aria-label="Library items">
            {(browse?.items ?? []).map((card) => (
              <Card
                key={`${card.kind}/${card.name}`}
                card={card}
                onOpen={() => openDetail(card)}
                onInstall={() =>
                  startInstall({
                    kind: card.kind as InstallableKind,
                    name: card.name,
                    title: card.title,
                    trust: card.trust,
                    runsCode: card.runsCode,
                  })
                }
              />
            ))}
          </ul>
          {(browse?.items ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing here matches. The pantry may not be reachable yet.</p>
          ) : null}
          {(browse?.sources ?? []).filter((source) => !source.ok).length === 0 ? null : (
            <ul className="flex flex-col gap-1 text-xs text-destructive" aria-label="Sources that could not be read">
              {(browse?.sources ?? [])
                .filter((source) => !source.ok)
                .map((source) => (
                  <li key={source.url}>
                    {source.url} could not be read: {source.error ?? 'unknown error'}
                  </li>
                ))}
            </ul>
          )}
          <div className="flex flex-wrap gap-2">
            <label className="flex items-center gap-2 text-sm">
              Import a bundle
              <input
                type="file"
                accept="application/json,.json"
                className="text-xs"
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  if (file !== undefined) importFile(file)
                }}
              />
            </label>
          </div>
        </>
      ) : null}

      {tab === 'installed' ? (
        installed.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing installed yet. Browse the pantry and take something.</p>
        ) : (
          <ul className="flex flex-col gap-2" aria-label="Installed items">
            {installed.map((item) => {
              const id = `${item.install.kind}/${item.install.name}`
              const update = item.update

              return (
                <li key={id} className="flex flex-col gap-2 rounded-md border p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 truncate font-medium">{item.install.name}</span>
                    <Badge variant={TRUST_VARIANT[item.install.trust]}>{trustLabel(item.install.trust)}</Badge>
                    <span className="text-xs text-muted-foreground">{item.install.version}</span>
                  </div>
                  {update === null || staying.includes(id) ? (
                    <p className="text-xs text-muted-foreground">
                      {staying.includes(id) ? `Staying on ${item.install.version}.` : 'Up to date.'}
                    </p>
                  ) : (
                    <div className="flex flex-col gap-2 rounded-md bg-muted/40 p-2">
                      <p className="text-sm">
                        Update available: {update.latestVersion} (installed {item.install.version}).
                      </p>
                      {update.changes.length === 0 ? null : (
                        <ul className="list-disc pl-5 text-xs text-muted-foreground">
                          {update.changes.map((change) => (
                            <li key={change}>{change}</li>
                          ))}
                        </ul>
                      )}
                      {update.changelog.map((entry) => (
                        <div key={entry.version} className="text-xs">
                          <Markdown text={entry.section} />
                        </div>
                      ))}
                      <div className="flex flex-wrap gap-2">
                        <Button size="sm" disabled={busy} onClick={() => startUpdate(item)}>
                          Update
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => setStaying((current) => [...current, id])}>
                          Stay on {item.install.version}
                        </Button>
                      </div>
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <Button variant="ghost" size="sm" onClick={() => exportItem(item)}>
                      Export
                    </Button>
                  </div>
                </li>
              )
            })}
          </ul>
        )
      ) : null}

      {tab === 'sources' && settings !== null ? (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground">
            The pantry index everything is read from: {settings.indexPath}
          </p>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={settings.firstPartyOnly}
              onChange={(event) => writeSettings({ firstPartyOnly: event.target.checked })}
            />
            Only show items the pantry itself publishes
          </label>
          <ul className="flex flex-col gap-1 text-sm" aria-label="Custom sources">
            {settings.sources.map((source) => (
              <li key={source} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-mono text-xs">{source}</span>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Remove ${source}`}
                  onClick={() => writeSettings({ sources: settings.sources.filter((entry) => entry !== source) })}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              if (draftSource.trim() === '') return
              writeSettings({ sources: [...settings.sources, draftSource.trim()] })
              setDraftSource('')
            }}
          >
            <label className="sr-only" htmlFor="library-source">
              Add an index URL
            </label>
            <Input
              id="library-source"
              value={draftSource}
              onChange={(event) => setDraftSource(event.target.value)}
              placeholder="https://example.com/index.json"
              className="max-w-sm"
            />
            <Button type="submit" variant="secondary" size="sm">
              Add source
            </Button>
          </form>
        </div>
      ) : null}

      {pending === null ? null : (
        <Confirm pending={pending} onCancel={() => setPending(null)} onConfirm={() => runInstall(pending, true)} />
      )}
    </div>
  )
}
