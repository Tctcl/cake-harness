import { CheckIcon, CopyIcon } from 'lucide-react'
import { useState } from 'react'

import type { CreateShareInput, ShareLink } from '../../lib/share-api.ts'
import { createShare, SHARE_EXPIRIES, shareUrl } from '../../lib/share-api.ts'
import { OverlayWindow } from '../layout/overlay-window.tsx'
import { Button } from '../ui/button.tsx'
import { Label } from '../ui/label.tsx'

/**
 * The one dialog behind both share buttons: an artifact's and a conversation's. It asks how long the link should last,
 * creates it, and then shows the URL — because a link that cannot be copied is not a share. The URL is built from the
 * token the backend answered rather than stored anywhere else.
 */
export function ShareLinkDialog({
  title,
  input,
  onClose,
}: {
  title: string
  /** What to share. The expiry is chosen in the dialog, so it is filled in when the link is created. */
  input: Omit<CreateShareInput, 'expiresInHours'>
  /** A dialog that offers a selection mode closes before creating the link of the whole conversation. */
  onClose: () => void
}) {
  const [hours, setHours] = useState<number | null>(SHARE_EXPIRIES[2]?.hours ?? 24 * 7)
  const [link, setLink] = useState<ShareLink | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)

  const create = (): void => {
    setBusy(true)
    setError(null)
    void createShare({ ...input, expiresInHours: hours }).then(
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

  return (
    <OverlayWindow title={title} label={title} onClose={onClose}>
      <div className="flex flex-col gap-4 p-4 text-sm">
        {link === null ? (
          <>
            <p className="text-muted-foreground">
              Anyone with the link can read this, signed in or not. It carries nothing else: no workspace, no agent, and
              no other conversation.
            </p>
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
            <p>Your link is ready. Revoke it under Settings → Shared links.</p>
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
