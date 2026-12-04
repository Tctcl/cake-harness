import { useEffect, useState } from 'react'

import { readSettings } from '../../lib/settings-api.ts'
import type { ApplicationSettings } from '../../lib/settings-api.ts'
import { BackgroundModelSettings } from './background-model-settings.tsx'
import { WebSearchSettings } from './web-search-settings.tsx'

const errorMessage = (failure: unknown): string =>
  failure instanceof Error ? failure.message : 'The settings could not be read.'

/**
 * What the install spends on its own: the web search backend `web_search` calls, and the chain of models a background
 * task falls back to. Prompts and the commit trailer belong to Agents & prompts; the theme is per browser.
 */
export function ApplicationSection() {
  const [settings, setSettings] = useState<ApplicationSettings | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void readSettings().then(
      (loaded) => {
        if (!cancelled) setSettings(loaded)
      },
      (failure: unknown) => {
        if (!cancelled) setError(errorMessage(failure))
      },
    )

    return () => {
      cancelled = true
    }
  }, [])

  if (settings === null) {
    return (
      <p role={error === null ? undefined : 'alert'} className={error === null ? 'text-muted-foreground' : 'text-destructive'}>
        {error ?? 'Loading application settings…'}
      </p>
    )
  }

  return (
    <div className="flex max-w-prose flex-col gap-3 text-sm">
      <WebSearchSettings
        initial={{ webSearchBackend: settings.webSearchBackend, webSearchUrl: settings.webSearchUrl }}
        onSaved={setSettings}
      />
      <BackgroundModelSettings initialChain={settings.backgroundModel ?? []} />
    </div>
  )
}
