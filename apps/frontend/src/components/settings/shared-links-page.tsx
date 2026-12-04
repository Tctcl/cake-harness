import { useEffect, useState } from 'react'

import type { ShareLink } from '../../lib/share-api.ts'
import { listShares, revokeShare, shareUrl } from '../../lib/share-api.ts'
import { Button } from '../ui/button.tsx'

const describeTarget = (link: ShareLink): string => {
  const name = link.targetName ?? 'a deleted target'
  if (link.kind === 'artifact') return `Artifact · ${name}`

  return link.entryIds === null
    ? `Conversation · ${name}`
    : `Conversation · ${name} · ${String(link.entryIds.length)} messages`
}

const describeExpiry = (link: ShareLink): string =>
  link.expiresAt === null ? 'No expiry' : `Expires ${new Date(link.expiresAt).toLocaleString()}`

/**
 * The links this person handed out, and the way to take one back. A revoked link is gone from here: the list is live
 * links only, because a list of dead links is a list nobody reads.
 */
export function SharedLinksPage() {
  const [links, setLinks] = useState<readonly ShareLink[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void listShares().then(
      (loaded) => {
        if (!cancelled) setLinks(loaded)
      },
      (failure: unknown) => {
        if (!cancelled) setError(failure instanceof Error ? failure.message : 'the links failed to load')
      },
    )

    return () => {
      cancelled = true
    }
  }, [])

  const revoke = (id: string): void => {
    setBusy(id)
    setError(null)
    void revokeShare(id).then(
      () => {
        setBusy(null)
        setLinks((current) => current.filter((link) => link.id !== id))
      },
      (failure: unknown) => {
        setBusy(null)
        setError(failure instanceof Error ? failure.message : 'the link could not be revoked')
      },
    )
  }

  if (error !== null && links.length === 0) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {error}
      </p>
    )
  }

  if (links.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No links yet. Share an artifact from its card, or a conversation from the bar above the composer.
      </p>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      {error === null ? null : (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <ul className="flex flex-col divide-y rounded-md border">
        {links.map((link) => (
          <li key={link.id} className="flex flex-wrap items-center gap-2 p-3 text-sm">
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="truncate font-medium">{describeTarget(link)}</span>
              <span className="text-xs text-muted-foreground">
                {describeExpiry(link)} · created {new Date(link.createdAt).toLocaleDateString()}
              </span>
              <span className="truncate font-mono text-xs text-muted-foreground">{shareUrl(link.token)}</span>
            </div>
            <Button
              variant="destructive"
              size="sm"
              disabled={busy === link.id}
              aria-label={`Revoke the link to ${link.targetName ?? 'the deleted target'}`}
              onClick={() => revoke(link.id)}
            >
              Revoke
            </Button>
          </li>
        ))}
      </ul>
    </div>
  )
}
