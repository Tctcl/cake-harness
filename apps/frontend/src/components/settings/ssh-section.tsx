import { useEffect, useState } from 'react'

import type { SshSettings } from '../../lib/settings-api.ts'
import { readSshSettings } from '../../lib/settings-api.ts'
import { SshKeysPage } from './ssh-keys-page.tsx'

const messageOf = (failure: unknown, fallback: string): string => (failure instanceof Error ? failure.message : fallback)

/**
 * The install's SSH address, beside the keys that authorize it. The address is the backend's (`CAKE_SSH_HOST`, then the
 * install's domain, then the Docker host) because a host in `~/.ssh/config` has to be reachable from the person's
 * machine — the browser's own hostname says nothing about which port a container was given.
 */
function InstallSsh() {
  const [settings, setSettings] = useState<SshSettings | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void readSshSettings().then(
      (loaded) => {
        if (!cancelled) setSettings(loaded)
      },
      (failure: unknown) => {
        if (!cancelled) setError(messageOf(failure, 'the SSH address could not be read'))
      },
    )

    return () => {
      cancelled = true
    }
  }, [])

  return (
    <section aria-label="SSH address" className="flex max-w-2xl flex-col gap-2 rounded-md border p-4 text-sm">
      <div>
        <h2 className="font-medium">This install</h2>
        <p className="text-xs text-muted-foreground">
          Every workspace container is reachable here, one port each. A workspace&rsquo;s own Environment tab builds the
          block for it.
        </p>
      </div>
      {settings === null ? (
        <p role={error === null ? undefined : 'alert'} className={error === null ? 'text-muted-foreground' : 'text-destructive'}>
          {error ?? 'Loading…'}
        </p>
      ) : (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
          <dt className="text-muted-foreground">Host</dt>
          <dd className="font-mono">{settings.host}</dd>
          <dt className="text-muted-foreground">Ports</dt>
          <dd className="font-mono">
            {settings.portRange.first}–{settings.portRange.last}
          </dd>
        </dl>
      )}
    </section>
  )
}

/** Keys first, because a key is what opens the door; the address is the context it opens. */
export function SshSection() {
  return (
    <div className="flex flex-col gap-4 text-sm">
      <InstallSsh />
      <SshKeysPage />
    </div>
  )
}
