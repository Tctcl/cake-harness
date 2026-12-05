import { CheckIcon, CopyIcon } from 'lucide-react'
import { useEffect, useState } from 'react'

import type { Artifact } from '../../lib/artifact-api.ts'
import { listThreadArtifacts } from '../../lib/artifact-api.ts'
import type { ShareLink } from '../../lib/share-api.ts'
import { editShare, listShares, revokeShare, shareUrl } from '../../lib/share-api.ts'
import { OverlayWindow } from '../layout/overlay-window.tsx'
import { Button } from '../ui/button.tsx'
import type { ScopeChoice } from '../../lib/share-scope.ts'
import { choiceOf, describeScope } from '../../lib/share-scope.ts'
import { ShareScopeFields } from './share-scope-fields.tsx'

const createdLine = (link: ShareLink): string => {
  const created = `Created ${new Date(link.createdAt).toLocaleString()}`

  return link.expiresAt === null
    ? `${created} · no expiry`
    : `${created} · expires ${new Date(link.expiresAt).toLocaleString()}`
}

/**
 * **Manage sharing…** on a conversation: the live links it already has.
 *
 * The list is the owner's own links, narrowed to this conversation, and each one can be copied, re-scoped or revoked.
 * Revoking is immediate — the next request for that page is a 404 — so the row leaves the list rather than lingering as a
 * dead one. Nothing here is stored on the client: a reload reads the list again.
 */
export function ManageSharingDialog({
  threadId,
  title,
  onClose,
}: {
  threadId: string
  /** The conversation's name, for the dialog's own header. */
  title: string | null
  onClose: () => void
}) {
  const [links, setLinks] = useState<readonly ShareLink[]>([])
  const [artifacts, setArtifacts] = useState<readonly Artifact[]>([])
  const [editing, setEditing] = useState<{ readonly id: string; readonly choice: ScopeChoice } | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void Promise.all([listShares(), listThreadArtifacts(threadId)]).then(
      ([all, files]) => {
        if (cancelled) return
        // A link is this conversation's when it names this conversation: another conversation's links are not ours to show.
        setLinks(all.filter((link) => link.kind === 'conversation' && link.targetId === threadId))
        setArtifacts(files)
      },
      (failure: unknown) => {
        if (!cancelled) setError(failure instanceof Error ? failure.message : 'the links failed to load')
      },
    )

    return () => {
      cancelled = true
    }
  }, [threadId])

  const copy = (link: ShareLink): void => {
    void navigator.clipboard?.writeText(shareUrl(link.token)).then(
      () => setCopied(link.id),
      () => setCopied(null),
    )
  }

  const saveScope = (link: ShareLink): void => {
    if (editing === null) return
    setBusy(link.id)
    setError(null)
    void editShare(link.id, { scope: editing.choice }).then(
      (updated) => {
        setBusy(null)
        setEditing(null)
        setLinks((current) => current.map((candidate) => (candidate.id === updated.id ? updated : candidate)))
      },
      (failure: unknown) => {
        setBusy(null)
        setError(failure instanceof Error ? failure.message : 'the scope could not be saved')
      },
    )
  }

  const revoke = (link: ShareLink): void => {
    setBusy(link.id)
    setError(null)
    void revokeShare(link.id).then(
      () => {
        setBusy(null)
        setLinks((current) => current.filter((candidate) => candidate.id !== link.id))
      },
      (failure: unknown) => {
        setBusy(null)
        setError(failure instanceof Error ? failure.message : 'the link could not be revoked')
      },
    )
  }

  return (
    <OverlayWindow title="Manage sharing" label="Manage sharing" onClose={onClose}>
      <div className="flex flex-col gap-4 p-4 text-sm">
        <p className="text-muted-foreground">
          The live links to {title ?? 'this conversation'}. A link keeps the URL it was given; changing its scope changes
          what the next visitor reads.
        </p>

        {error === null ? null : (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}

        {links.length === 0 ? (
          <p className="text-muted-foreground">No links yet. Choose Share… from the conversation's menu to make one.</p>
        ) : (
          <ul className="flex flex-col divide-y rounded-md border">
            {links.map((link) => (
              <li key={link.id} className="flex flex-col gap-2 p-3">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate font-medium">{describeScope(link.scope, artifacts.length)}</span>
                    <span className="text-xs text-muted-foreground">{createdLine(link)}</span>
                    <span className="truncate font-mono text-xs text-muted-foreground">{shareUrl(link.token)}</span>
                  </div>
                  <Button variant="secondary" size="sm" onClick={() => copy(link)} aria-label={`Copy the link to ${link.targetName ?? 'this conversation'}`}>
                    {copied === link.id ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
                    {copied === link.id ? 'Copied' : 'Copy'}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setEditing({ id: link.id, choice: choiceOf(link.scope) })}
                  >
                    Edit scope
                  </Button>
                  <Button
                    variant="destructive"
                    size="sm"
                    disabled={busy === link.id}
                    aria-label={`Revoke the link to ${link.targetName ?? 'this conversation'}`}
                    onClick={() => revoke(link)}
                  >
                    Revoke
                  </Button>
                </div>

                {editing?.id === link.id ? (
                  <form
                    className="flex flex-col gap-3 rounded-md border p-3"
                    onSubmit={(event) => {
                      event.preventDefault()
                      saveScope(link)
                    }}
                  >
                    <ShareScopeFields
                      choice={editing.choice}
                      onChange={(choice) => setEditing({ id: link.id, choice })}
                      artifacts={artifacts}
                      prefix={`edit-${link.id}`}
                    />
                    <div className="flex items-center gap-2">
                      <Button type="submit" size="sm" disabled={busy === link.id}>
                        Save scope
                      </Button>
                      <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(null)}>
                        Cancel
                      </Button>
                    </div>
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </OverlayWindow>
  )
}
