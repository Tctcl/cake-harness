import { useState } from 'react'

import { updateSettings } from '../../lib/settings-api.ts'
import type { ApplicationSettings, WebSearchBackend } from '../../lib/settings-api.ts'
import { Button } from '../ui/button.tsx'
import { Input } from '../ui/input.tsx'
import { Label } from '../ui/label.tsx'

/** The two fields of the setting, as the settings screen reads and writes them. */
export interface WebSearchValue {
  readonly webSearchBackend: WebSearchBackend
  readonly webSearchUrl: string
}

const BACKENDS: readonly { readonly id: WebSearchBackend; readonly label: string; readonly hint: string }[] = [
  { id: 'none', label: 'Off', hint: 'No agent is offered web_search.' },
  {
    id: 'brave',
    label: 'Brave Search API',
    hint: 'Needs a Brave Search key on the Credentials page. The key is checked against Brave before it is stored.',
  },
  {
    id: 'searxng',
    label: 'SearXNG',
    hint: 'The base URL of your own instance, with the JSON output format enabled in its settings.yml.',
  },
]

const backendOf = (value: string): WebSearchBackend =>
  BACKENDS.find((entry) => entry.id === value)?.id ?? 'none'

/**
 * The address before a request is made. The backend validates the same URL with the tool's own rule; this check is the
 * one that answers while the person is still typing, and it is deliberately the looser of the two.
 */
const problemOf = (backend: WebSearchBackend, url: string): string | null => {
  if (backend !== 'searxng') return null
  const trimmed = url.trim()
  if (trimmed === '') return 'Enter the base URL of your SearXNG instance.'
  if (!/^https?:\/\/[^\s/]+/i.test(trimmed)) return 'Enter an http:// or https:// URL.'

  return null
}

/**
 * Where `web_search` searches. The backend is an install setting rather than a workspace one: one key or one instance
 * serves every agent, and an agent that was granted the tool loses it when this is off — the tool is only offered while
 * a backend is configured.
 */
export function WebSearchSettings({
  initial,
  onSaved,
}: {
  readonly initial: WebSearchValue
  readonly onSaved: (settings: ApplicationSettings) => void
}) {
  const [backend, setBackend] = useState<WebSearchBackend>(initial.webSearchBackend)
  const [url, setUrl] = useState(initial.webSearchUrl)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  const save = async (): Promise<void> => {
    setSaved(false)
    const problem = problemOf(backend, url)
    if (problem !== null) {
      setError(problem)

      return
    }

    setBusy(true)
    setError(null)
    try {
      const updated = await updateSettings({ webSearchBackend: backend, webSearchUrl: url.trim() })
      setBackend(updated.webSearchBackend)
      setUrl(updated.webSearchUrl)
      setSaved(true)
      onSaved(updated)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The web search setting could not be saved.')
    } finally {
      setBusy(false)
    }
  }

  const hint = BACKENDS.find((entry) => entry.id === backend)?.hint ?? ''

  return (
    <section className="flex flex-col gap-3 rounded-md border p-4" aria-labelledby="web-search-heading">
      <div className="flex flex-col gap-1">
        <h2 id="web-search-heading" className="font-medium">Web search</h2>
        <p className="text-muted-foreground">
          The backend <code className="font-mono text-xs">web_search</code> uses. Until one is configured the tool is
          not offered to any agent, however its grants name it.
        </p>
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="web-search-backend">Backend</Label>
        <select
          id="web-search-backend"
          className="h-9 w-fit rounded-md border bg-transparent px-2 text-sm"
          value={backend}
          onChange={(event) => {
            setBackend(backendOf(event.target.value))
            setSaved(false)
            setError(null)
          }}
        >
          {BACKENDS.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.label}
            </option>
          ))}
        </select>
        <p className="text-muted-foreground">{hint}</p>
      </div>
      {backend !== 'searxng' ? null : (
        <div className="flex flex-col gap-2">
          <Label htmlFor="web-search-url">SearXNG base URL</Label>
          <Input
            id="web-search-url"
            inputMode="url"
            placeholder="https://search.example.com"
            value={url}
            onChange={(event) => {
              setUrl(event.target.value)
              setSaved(false)
            }}
          />
        </div>
      )}
      {error === null ? null : <p role="alert" className="text-destructive">{error}</p>}
      {saved ? <output className="text-muted-foreground">Saved. It applies to the next search, with no restart.</output> : null}
      <Button type="button" size="sm" className="w-fit" disabled={busy} onClick={() => void save()}>
        Save web search
      </Button>
    </section>
  )
}
