import { CheckIcon, CopyIcon } from 'lucide-react'
import { useEffect, useState } from 'react'

import type { Artifact } from '../../lib/artifact-api.ts'
import { listThreadArtifacts } from '../../lib/artifact-api.ts'
import type { ShareLink } from '../../lib/share-api.ts'
import { createShare, SHARE_EXPIRIES, shareUrl } from '../../lib/share-api.ts'
import { OverlayWindow } from '../layout/overlay-window.tsx'
import { Button } from '../ui/button.tsx'
import { Label } from '../ui/label.tsx'
import type { ScopeChoice } from '../../lib/share-scope.ts'
import { choiceOf } from '../../lib/share-scope.ts'
import { ShareScopeFields } from './share-scope-fields.tsx'

/**
 * **Share…** on a conversation: how long the link should live and what it may show.
 *
 * The messages are always part of it, so they are not a box to tick; the tool calls, the sub agents and the files each
 * are, and a file the person unticks is left out by id. The backend stores the scope and filters by it, so what this
 * dialog could not have chosen cannot appear on the page either.
 */
export function CreateShareDialog({
  threadId,
  title,
  onClose,
}: {
  threadId: string
  /** The conversation's name, for the dialog's own header. */
  title: string | null
  onClose: () => void
}) {
  const [hours, setHours] = useState<number | null>(SHARE_EXPIRIES[2]?.hours ?? 24 * 7)
  const [choice, setChoice] = useState<ScopeChoice>(choiceOf(undefined))
  const [artifacts, setArtifacts] = useState<readonly Artifact[]>([])
  const [link, setLink] = useState<ShareLink | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)

  // The files this conversation can offer are the ones it already sent; a failure leaves the list empty rather than
  // blocking a share of the words.
  useEffect(() => {
    let cancelled = false
    void listThreadArtifacts(threadId).then(
      (loaded) => {
        if (!cancelled) setArtifacts(loaded)
      },
      () => {
        if (!cancelled) setArtifacts([])
      },
    )

    return () => {
      cancelled = true
    }
  }, [threadId])

  const create = (): void => {
    setBusy(true)
    setError(null)
    void createShare({ kind: 'conversation', targetId: threadId, scope: choice, expiresInHours: hours }).then(
      (created) => {
        setBusy(false)
        setLink(created)
      },
      (failure: unknown) => {
        setBusy(false)
        setError(failure instanceof Error ? failure.message : 'the link could not be created')
      },
    )
  }

  const copy = (): void => {
    if (link === null) return
    void navigator.clipboard?.writeText(shareUrl(link.token)).then(
      () => setCopied(true),
      () => setCopied(false),
    )
  }

  const name = title ?? 'this conversation'

  return (
    <OverlayWindow title="Share this conversation" label="Share this conversation" onClose={onClose}>
      <div className="flex flex-col gap-4 p-4 text-sm">
        {link === null ? (
          <>
            <p className="text-muted-foreground">
              Anyone with the link can read {name}, signed in or not. It carries nothing else: no project, no agent, and
              no other conversation.
            </p>

            <ShareScopeFields choice={choice} onChange={setChoice} artifacts={artifacts} prefix="share" />

            <div className="flex flex-col gap-2">
              <Label htmlFor="share-expiry">Link expires</Label>
              <select
                id="share-expiry"
                className="h-8 w-fit rounded-md border border-input bg-background px-2 text-sm"
                value={hours === null ? 'never' : String(hours)}
                onChange={(event) => setHours(event.target.value === 'never' ? null : Number(event.target.value))}
              >
                {SHARE_EXPIRIES.map((option) => (
                  <option key={option.label} value={option.hours === null ? 'never' : String(option.hours)}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>

            {error === null ? null : (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}

            <div className="flex items-center gap-2">
              <Button disabled={busy} onClick={create}>
                Create link
              </Button>
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
            </div>
          </>
        ) : (
          <>
            <p>Your link is ready. Change or revoke it any time under Manage sharing.</p>
            <div className="flex items-center gap-2">
              {/* Read-only and selectable: the clipboard is a convenience, not the only way to get the URL. */}
              <input
                aria-label="Share link"
                readOnly
                value={shareUrl(link.token)}
                className="h-8 min-w-0 flex-1 rounded-md border border-input bg-muted px-2 font-mono text-xs"
                onFocus={(event) => event.target.select()}
              />
              <Button variant="secondary" onClick={copy}>
                {copied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
                {copied ? 'Copied' : 'Copy'}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {link.expiresAt === null
                ? 'This link works until you revoke it.'
                : `This link works until ${new Date(link.expiresAt).toLocaleString()}.`}
            </p>
            <div>
              <Button variant="ghost" onClick={onClose}>
                Done
              </Button>
            </div>
          </>
        )}
      </div>
    </OverlayWindow>
  )
}
