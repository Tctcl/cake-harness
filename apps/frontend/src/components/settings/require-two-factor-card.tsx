import { useEffect, useState } from 'react'

import { readSettings, updateSettings } from '../../lib/settings-api.ts'
import { Spinner } from '../ui/spinner.tsx'

const messageOf = (failure: unknown, fallback: string): string =>
  failure instanceof Error ? failure.message : fallback

/**
 * Whether every sign-in on this install has to present a second factor, which is a setting rather than a property of one
 * account: the install has exactly one account, and the flag decides what a session may do before an authenticator is
 * enrolled. Turning it on does not lock anyone out — a session that still owes enrolment is taken to that step first.
 */
export function RequireTwoFactorCard() {
  const [required, setRequired] = useState<boolean | null | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    let cancelled = false
    void readSettings().then(
      (loaded) => {
        if (!cancelled) setRequired(loaded.requireTwoFactor)
      },
      (failure: unknown) => {
        if (cancelled) return
        setError(messageOf(failure, 'the security setting failed to load'))
        setRequired(null)
      },
    )

    return () => {
      cancelled = true
    }
  }, [])

  const toggle = (): void => {
    if (required === undefined || required === null) return
    const next = !required
    setBusy(true)
    setError(null)
    setSaved(false)
    void updateSettings({ requireTwoFactor: next }).then(
      (updated) => {
        setRequired(updated.requireTwoFactor)
        setBusy(false)
        setSaved(true)
      },
      (failure: unknown) => {
        setBusy(false)
        setError(messageOf(failure, 'the setting could not be saved'))
      },
    )
  }

  if (required === undefined) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner /> Loading the security setting…
      </p>
    )
  }

  if (required === null) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {error}
      </p>
    )
  }

  return (
    <section className="flex flex-col gap-3 rounded-md border p-4" aria-label="Sign-in security">
      <h2 className="font-medium">Require two-factor sign-in</h2>
      <div className="flex items-center gap-3">
        <button
          type="button"
          role="switch"
          aria-checked={required}
          aria-label="Require a second factor at sign-in"
          disabled={busy}
          onClick={toggle}
          className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${
            required ? 'bg-foreground' : 'bg-muted-foreground/40'
          } disabled:opacity-50`}
        >
          <span
            className={`absolute top-0.5 size-4 rounded-full bg-background transition-all ${
              required ? 'left-4.5' : 'left-0.5'
            }`}
          />
        </button>
        <span className="text-sm">{required ? 'On' : 'Off'}</span>
      </div>
      <p className="text-muted-foreground">
        {required
          ? 'The next sign-in requires a second factor. An account with no authenticator yet is taken to enrol one before it can do anything else.'
          : 'With this on, the next sign-in requires a second factor from an authenticator app.'}
      </p>
      {error === null ? null : (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {saved && !busy ? <p className="text-muted-foreground">Saved.</p> : null}
    </section>
  )
}
