import {
  ChevronDownIcon,
  ChevronRightIcon,
  DownloadIcon,
  FileIcon,
  LinkIcon,
  MoreVerticalIcon,
  RefreshCwIcon,
} from 'lucide-react'
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import type { ComponentType, ReactNode } from 'react'

import type { GitMarker } from '../../lib/files-api.ts'
import {
  DOWNLOAD_LIMIT_BYTES,
  fileUrl,
  formatSize,
  gitStatus,
  listFiles,
  previewFile,
} from '../../lib/files-api.ts'
import type { DirectoryPage, FileEntry, FilePreview } from '../../lib/files-api.ts'
import type { MenuEntry } from '../../lib/context-menu.ts'
import { fileMenu } from '../../lib/context-menu.ts'
import { absoluteWorkspacePath, WORKSPACE_ROOT } from '../../lib/app-links.ts'
import { useEnvironmentFolder } from '../../lib/use-environment-folder.ts'
import { useNarrowScreen } from '../../lib/use-narrow-screen.ts'
import { Button } from '../ui/button.tsx'
import { ContextArea } from '../ui/context-area.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu.tsx'
import { ScrollArea } from '../ui/scroll-area.tsx'

/** A path a link asked for: `nonce` makes the same path asked for twice open twice. */
export interface FileTarget {
  readonly path: string
  readonly line?: number | undefined
  readonly nonce: number
}

const ROOT = '.'

/** One row of the flattened tree: the entry, and how deep it sits so the indent is the walk's, not a guess. */
interface Row {
  readonly entry: FileEntry
  readonly depth: number
}

/** A folder's listing, or why it could not be read. Values rather than throws: the panel decides how loudly to fail. */
type PageResult =
  | { readonly ok: true; readonly page: DirectoryPage }
  | { readonly ok: false; readonly message: string }

/** One folder's answer: its listing, or why it could not be read. */
interface Loaded {
  readonly path: string
  readonly result: PageResult
}

const parentsOf = (path: string): readonly string[] => {
  const parts = path.split('/')
  const ancestors: string[] = []

  for (let index = 1; index < parts.length; index += 1) ancestors.push(parts.slice(0, index).join('/'))

  return ancestors
}

const markerLabel: Readonly<Record<GitMarker, string>> = {
  M: 'changed',
  A: 'added',
  D: 'deleted',
  U: 'conflicted',
  '?': 'untracked',
}

/** What is next to a name, decided by what the entry can do rather than by what the panel happens to support. */
const iconOf = (entry: FileEntry, expanded: boolean): ComponentType<{ className?: string }> => {
  if (entry.kind === 'directory') return expanded ? ChevronDownIcon : ChevronRightIcon
  if (entry.kind === 'symlink') return LinkIcon

  return FileIcon
}

/**
 * The workspace's files, one tree and one preview.
 *
 * It reads the live work tree, never a snapshot: "show me that file" means the file as it is now, because the agent that
 * wrote it is a click away from changing it again. Nothing here writes, moves or deletes — the browser is a reader.
 *
 * On a narrow screen the tab is two screens, the tree and then the preview with a way back: side by side is a desktop
 * shape, and the whole point of the tab there is that it covers the chat.
 */
export function FilesPanel({ environmentId, target }: { environmentId: string; target?: FileTarget | null | undefined }) {
  // A copied path has to be absolute inside this environment's own folder, not inside the default one.
  const folder = useEnvironmentFolder(environmentId) ?? WORKSPACE_ROOT
  const narrow = useNarrowScreen()
  const [pages, setPages] = useState<Readonly<Record<string, readonly FileEntry[]>>>({})
  const [truncated, setTruncated] = useState<ReadonlySet<string>>(new Set())
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set([ROOT]))
  const [selected, setSelected] = useState<{ readonly path: string; readonly line: number | undefined } | null>(null)
  const [preview, setPreview] = useState<{
    readonly path: string
    readonly outcome: { readonly ok: true; readonly value: FilePreview } | { readonly ok: false; readonly message: string }
  } | null>(null)
  const [statuses, setStatuses] = useState<Readonly<Record<string, GitMarker>>>({})
  const [hidden, setHidden] = useState(false)
  const [filter, setFilter] = useState('')
  const [error, setError] = useState<string | null>(null)
  // A large download is confirmed once per file: the confirmation is the file's own, not a mode the panel stays in.
  const [confirmedFor, setConfirmedFor] = useState<string | null>(null)
  const deferredFilter = useDeferredValue(filter)
  const loaded = useRef(new Set<string>())
  // A `#L42` link scrolls once, not on every render: the ref callback runs again whenever the list redraws.
  const scrolledTo = useRef<string | null>(null)

  /**
   * One listing per folder, always with the dot files in it: hiding them is a filter the panel applies, so toggling it
   * does not re-read every folder that was already open. Failures come back as values, so the caller decides what to say.
   */
  const fetchPages = useCallback(
    async (paths: readonly string[]): Promise<readonly Loaded[]> =>
      Promise.all(paths.map(async (path): Promise<Loaded> => {
        // Recorded before the read so a folder that is opened twice in one tick is listed once.
        loaded.current.add(path)
        try {
          return { path, result: { ok: true, page: await listFiles(environmentId, path, { hidden: true }) } }
        } catch (failure) {
          loaded.current.delete(path)

          return {
            path,
            result: { ok: false, message: failure instanceof Error ? failure.message : 'the folder failed to load' },
          }
        }
      })),
    [environmentId],
  )

  /** Put a batch of listings into the tree. Only the newest answer for a folder is kept, and a failure stays visible. */
  const absorb = useCallback((results: readonly Loaded[]) => {
    const failures = results.filter(({ result }) => !result.ok)

    setPages((current) => {
      const next = { ...current }
      for (const { path, result } of results) if (result.ok) next[path] = result.page.entries

      return next
    })
    setTruncated((current) => {
      const next = new Set(current)
      for (const { path, result } of results) {
        if (!result.ok) continue
        if (result.page.done) next.delete(path)
        else next.add(path)
      }

      return next
    })
    setError(failures.length === 0
      ? null
      : failures.map(({ result }) => (result.ok ? '' : result.message)).join('; '))
  }, [])

  // The root, and the markers: the first listing of the tree, and the one git read it is drawn against.
  useEffect(() => {
    let cancelled = false
    void fetchPages([ROOT]).then((results) => {
      if (!cancelled) absorb(results)
    })
    void gitStatus(environmentId).then(
      (next) => {
        if (!cancelled) setStatuses(next)
      },
      () => {
        if (!cancelled) setStatuses({})
      },
    )

    return () => {
      cancelled = true
    }
  }, [fetchPages, absorb, environmentId])

  // Every folder that is open holds a page; one that is not loaded yet is asked for once it opens.
  useEffect(() => {
    const missing = [...expanded].filter((path) => !loaded.current.has(path))
    if (missing.length === 0) return
    let cancelled = false
    void fetchPages(missing).then((results) => {
      if (!cancelled) absorb(results)
    })

    return () => {
      cancelled = true
    }
  }, [expanded, fetchPages, absorb])

  useEffect(() => {
    if (selected === null) return
    let cancelled = false
    scrolledTo.current = null

    void previewFile(environmentId, selected.path, { line: selected.line }).then(
      (value) => {
        if (!cancelled) setPreview({ path: selected.path, outcome: { ok: true, value } })
      },
      (failure: unknown) => {
        if (cancelled) return
        setPreview({
          path: selected.path,
          outcome: { ok: false, message: failure instanceof Error ? failure.message : 'the file failed to load' },
        })
      },
    )

    return () => {
      cancelled = true
    }
  }, [environmentId, selected])

  /**
   * A link in a reply names a path and maybe a line. The folders on the way are listed first and opened after that, so
   * the reveal happens when the tree can actually show it; the nonce makes a second click reveal it again.
   */
  useEffect(() => {
    if (target === undefined || target === null) return
    let cancelled = false
    scrolledTo.current = null
    const ancestors = parentsOf(target.path)
    // A file in the root needs no folder listed first; anything deeper lists the folders on the way.
    const folders = ancestors.length === 0 ? [ROOT] : ancestors

    void fetchPages(folders).then((results) => {
      if (cancelled) return
      absorb(results)
      setExpanded((current) => new Set([...current, ROOT, ...ancestors]))
      setSelected({ path: target.path, line: target.line })
    })

    return () => {
      cancelled = true
    }
  }, [target, fetchPages, absorb])

  const rows = useMemo(() => {
    const filterText = deferredFilter.trim().toLowerCase()
    const collected: Row[] = []

    const walk = (directory: string, depth: number): void => {
      for (const entry of pages[directory] ?? []) {
        if (!hidden && entry.name.startsWith('.')) continue
        collected.push({ entry, depth })
        // A filter looks through everything that is loaded; without one, only open folders are walked.
        const descend = filterText !== '' || expanded.has(entry.path)
        if (entry.kind === 'directory' && descend) walk(entry.path, depth + 1)
      }
    }

    walk(ROOT, 0)
    if (filterText === '') return collected

    const matching = new Set<string>()
    for (const { entry } of collected) {
      if (!entry.name.toLowerCase().includes(filterText)) continue
      matching.add(entry.path)
      for (const parent of parentsOf(entry.path)) matching.add(parent)
    }

    return collected.filter(({ entry }) => matching.has(entry.path))
  }, [pages, expanded, deferredFilter, hidden])

  const toggle = (entry: FileEntry): void => {
    if (entry.kind === 'directory') {
      setExpanded((current) => {
        const next = new Set(current)
        if (!next.delete(entry.path)) next.add(entry.path)

        return next
      })

      return
    }

    setSelected({ path: entry.path, line: undefined })
  }

  const copy = (text: string): void => {
    void navigator.clipboard?.writeText(text).catch(() => {
      // A browser that refuses the clipboard (no permission, no secure context) shows nothing; the link still works.
    })
  }

  /** A download is a navigation to an attachment, so the page stays where it is and the browser saves the file. */
  const saveFile = (path: string, size: number): void => {
    const link = document.createElement('a')
    link.href = fileUrl(environmentId, path, { download: true, large: size > DOWNLOAD_LIMIT_BYTES })
    link.rel = 'noreferrer'
    link.click()
  }

  const menuFor = (entry: FileEntry): readonly MenuEntry[] =>
    fileMenu(
      {
        open: () => {
          toggle(entry)
        },
        download: () => {
          saveFile(entry.path, entry.size)
        },
        copyPath: () => {
          copy(absoluteWorkspacePath(entry.path, folder))
        },
        copyRelativePath: () => {
          copy(entry.path)
        },
        copyLink: () => {
          copy(`[${entry.name}](${entry.path})`)
        },
      },
      entry,
    )

  const tree = (
    <div className="flex min-h-0 flex-[3] flex-col">
      <div className="flex items-center gap-2 px-3 py-2">
        <input
          type="search"
          aria-label="Filter files"
          placeholder="Filter"
          value={filter}
          onChange={(event) => {
            setFilter(event.target.value)
          }}
          className="h-7 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        />
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Reload files"
          onClick={() => {
            loaded.current.delete(ROOT)
            void fetchPages([ROOT]).then(absorb)
            void gitStatus(environmentId).then(setStatuses, () => setStatuses({}))
          }}
        >
          <RefreshCwIcon />
        </Button>
      </div>
      <label className="flex items-center gap-2 px-3 pb-2 text-xs text-muted-foreground">
        <input
          type="checkbox"
          checked={hidden}
          onChange={(event) => {
            setHidden(event.target.checked)
          }}
        />
        Show hidden files
      </label>
      {error === null ? null : <p role="alert" className="px-3 pb-2 text-xs text-destructive">{error}</p>}
      <ScrollArea className="min-h-0 flex-1">
        <div role="tree" aria-label="Workspace files" className="flex flex-col pb-2">
          {rows.map(({ entry, depth }) => {
            const expandedHere = expanded.has(entry.path)
            const marker = statuses[entry.path]
            const isSelected = selected?.path === entry.path
            const Icon = iconOf(entry, expandedHere)

            return (
              <ContextArea key={entry.path} items={menuFor(entry)} label={`file ${entry.path}`}>
                <div
                  role="treeitem"
                  tabIndex={0}
                  aria-level={depth + 1}
                  aria-selected={isSelected}
                  {...(entry.kind === 'directory' ? { 'aria-expanded': expandedHere } : {})}
                  className={[
                    'group flex items-center gap-1.5 rounded-sm py-0.5 pe-1 text-xs',
                    isSelected ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60',
                  ].join(' ')}
                  style={{ paddingInlineStart: `${String(8 + depth * 14)}px` }}
                  onClick={() => {
                    toggle(entry)
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      toggle(entry)
                    }
                    if (event.key === 'ArrowRight' && entry.kind === 'directory') {
                      setExpanded((current) => new Set([...current, entry.path]))
                    }
                    if (event.key === 'ArrowLeft' && entry.kind === 'directory') {
                      setExpanded((current) => {
                        const next = new Set(current)
                        next.delete(entry.path)

                        return next
                      })
                    }
                  }}
                >
                  <Icon className="size-3 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                  {marker === undefined ? null : (
                    <span
                      className={marker === '?' ? 'text-muted-foreground' : 'text-amber-600 dark:text-amber-500'}
                      title={markerLabel[marker]}
                    >
                      {marker}
                    </span>
                  )}
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        aria-label={`Actions for ${entry.name}`}
                        className="rounded-sm p-0.5 text-muted-foreground opacity-0 hover:bg-accent group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
                        onClick={(event) => {
                          event.stopPropagation()
                        }}
                      >
                        <MoreVerticalIcon className="size-3" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-48">
                      {menuFor(entry).map((item) =>
                        'separator' in item ? (
                          <DropdownMenuSeparator key="separator" />
                        ) : (
                          <DropdownMenuItem
                            key={item.label}
                            disabled={item.disabled === true}
                            onSelect={item.onSelect}
                          >
                            {item.label}
                          </DropdownMenuItem>
                        ),
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </ContextArea>
            )
          })}
        </div>
      </ScrollArea>
      {truncated.has(ROOT) ? (
        <p className="px-3 pb-2 text-xs text-muted-foreground">showing the first 500 entries</p>
      ) : null}
    </div>
  )

  const outcome = preview !== null && selected?.path === preview.path ? preview.outcome : null
  const chosen = outcome?.ok === true ? outcome.value : null

  const previewBody = ((): ReactNode => {
    if (selected === null) return <p className="text-xs text-muted-foreground">Pick a file to look at it.</p>
    if (outcome?.ok === false) return <p role="alert" className="text-xs text-destructive">{outcome.message}</p>
    if (chosen === null) return <p className="text-xs text-muted-foreground">Loading…</p>

    if (chosen.kind === 'text') {
      const first = chosen.firstLine

      return (
        <div className="flex min-h-0 flex-col">
          <p className="pb-1 text-xs text-muted-foreground">
            {chosen.truncated
              ? `lines ${String(first)}–${String(first + chosen.lines.length - 1)} of ${String(chosen.totalLines)}`
              : `${String(chosen.totalLines)} ${chosen.totalLines === 1 ? 'line' : 'lines'}`}
          </p>
          <ScrollArea className="min-h-0 flex-1">
            <div className="font-mono text-xs">
              {chosen.lines.map((line, index) => {
                const number = first + index
                const current = selected.line === number

                return (
                  <div
                    key={number}
                    data-line={number}
                    aria-current={current ? 'true' : undefined}
                    ref={current ? (node) => {
                      const key = `${selected.path}:${String(number)}`
                      if (node === null || scrolledTo.current === key) return
                      scrolledTo.current = key
                      // jsdom has no layout, so the call is optional: a test asserts the row, not the scroll.
                      node.scrollIntoView?.({ block: 'center' })
                    } : undefined}
                    className={[
                      'flex gap-2 whitespace-pre-wrap break-words px-2',
                      current ? 'bg-accent text-accent-foreground' : '',
                    ].join(' ')}
                  >
                    <span className="w-8 shrink-0 select-none text-end text-muted-foreground">{number}</span>
                    <span className="min-w-0 flex-1">{line === '' ? '\u00A0' : line}</span>
                  </div>
                )
              })}
            </div>
          </ScrollArea>
        </div>
      )
    }

    if (chosen.kind === 'image') {
      return (
        <img
          src={fileUrl(environmentId, chosen.path)}
          alt={chosen.path}
          className="max-h-full max-w-full self-start object-contain"
        />
      )
    }

    if (chosen.kind === 'pdf') {
      return (
        <iframe title={chosen.path} src={fileUrl(environmentId, chosen.path)} className="min-h-0 w-full flex-1" />
      )
    }

    const note = chosen.kind === 'symlink'
      ? 'This is a symbolic link; the browser does not follow it. Download it to read what it points at.'
      : chosen.kind === 'too-large'
        ? `Too large to preview (${formatSize(chosen.size)}). Download it instead.`
        : `Not a text file (${formatSize(chosen.size)}). Download it instead.`

    return <p className="text-xs text-muted-foreground">{note}</p>
  })()

  const size = chosen !== null && 'size' in chosen ? chosen.size : null
  const large = size !== null && size > DOWNLOAD_LIMIT_BYTES
  const largeConfirmed = selected !== null && confirmedFor === selected.path
  const downloadBar = selected === null ? null : (
    <div className="flex flex-wrap items-center gap-2">
      {large && !largeConfirmed ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            setConfirmedFor(selected.path)
          }}
        >
          This file is {size === null ? '' : formatSize(size)} — download large file
        </Button>
      ) : (
        <a
          className="inline-flex items-center gap-1 text-xs underline"
          href={fileUrl(environmentId, selected.path, { download: true, large: largeConfirmed })}
        >
          <DownloadIcon className="size-3" />
          Download
        </a>
      )}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => {
          copy(absoluteWorkspacePath(selected.path, folder))
        }}
      >
        Copy path
      </Button>
    </div>
  )

  const previewPane = (
    <div className="flex min-h-0 flex-[2] flex-col gap-2 overflow-hidden border-t border-border/60 p-3">
      <div className="flex min-w-0 items-baseline gap-2">
        <p className="min-w-0 flex-1 truncate text-xs font-medium">{selected?.path ?? 'Preview'}</p>
        {narrow ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => {
            setSelected(null)
          }}>
            Back
          </Button>
        ) : null}
      </div>
      {downloadBar}
      {previewBody}
    </div>
  )

  // On a phone the tab is one screen at a time; side by side is what a wide panel is for.
  if (narrow) return selected !== null ? previewPane : tree

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {tree}
      {previewPane}
    </div>
  )
}
