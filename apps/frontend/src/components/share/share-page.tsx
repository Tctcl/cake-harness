import { DownloadIcon } from 'lucide-react'
import { useEffect, useState } from 'react'

import { formatArtifactSize } from '../../lib/artifact-api.ts'
import type { PublicShare } from '../../lib/share-api.ts'
import { publicArtifactPath, readPublicShare } from '../../lib/share-api.ts'
import { Markdown } from '../chat/markdown.tsx'
import { Button } from '../ui/button.tsx'

/** Shown for a link that never existed, one that expired and one that was revoked: the three are the same answer. */
const GONE = 'This link does not work. It was revoked, it expired, or it never existed.'

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <main className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-10">{children}</main>
    </div>
  )
}

function ArtifactShare({ share, token }: { share: Extract<PublicShare, { kind: 'artifact' }>; token: string }) {
  const source = publicArtifactPath(token)

  return (
    <>
      <header className="flex flex-wrap items-center gap-2 border-b pb-3">
        <h1 className="min-w-0 flex-1 truncate text-lg font-semibold">{share.name}</h1>
        <span className="text-xs text-muted-foreground">{formatArtifactSize(share.size)}</span>
        <Button variant="secondary" size="sm" asChild>
          <a href={source} download={share.name}>
            <DownloadIcon aria-hidden />
            Download
          </a>
        </Button>
      </header>
      {share.mimeType.startsWith('image/') ? (
        <img src={source} alt={share.name} className="max-w-full rounded-md border object-contain" />
      ) : null}
      {share.mimeType === 'application/pdf' ? (
        <p className="text-sm text-muted-foreground">
          <a href={source} className="underline">
            Open the PDF
          </a>{' '}
          or download it above.
        </p>
      ) : null}
      {share.mimeType.startsWith('text/') || share.mimeType === 'application/json' ? (
        <TextBody source={source} markdown={share.mimeType === 'text/markdown'} />
      ) : null}
    </>
  )
}

/** The text of a shared text file, fetched once: it is the file's own content, capped by nothing but the cap on its size. */
function TextBody({ source, markdown }: { source: string; markdown: boolean }) {
  const [text, setText] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void fetch(source).then(
      async (response) => {
        const body = response.ok ? await response.text() : ''
        if (!cancelled) setText(body)
      },
      () => {
        if (!cancelled) setText('')
      },
    )

    return () => {
      cancelled = true
    }
  }, [source])

  if (text === null) return <p className="text-sm text-muted-foreground">Loading…</p>
  if (text === '') return null

  return markdown ? (
    <Markdown text={text} />
  ) : (
    <pre className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs whitespace-pre-wrap break-words">
      {text}
    </pre>
  )
}

function ConversationShare({ share }: { share: Extract<PublicShare, { kind: 'conversation' }> }) {
  return (
    <>
      <header className="border-b pb-3">
        <h1 className="text-lg font-semibold">{share.title ?? 'A shared conversation'}</h1>
        <p className="text-xs text-muted-foreground">
          Read-only. {share.messages.length} {share.messages.length === 1 ? 'message' : 'messages'}.
        </p>
      </header>
      <ol className="flex flex-col gap-4">
        {share.messages.map((message) => (
          <li
            key={message.id}
            className={
              message.role === 'user'
                ? 'rounded-md bg-muted/60 px-3 py-2 text-sm'
                : 'flex flex-col gap-1 text-sm'
            }
          >
            <span className="text-xs text-muted-foreground">
              {message.role === 'user' ? 'Person' : 'Assistant'}
            </span>
            {message.role === 'user' ? (
              <p className="whitespace-pre-wrap break-words">{message.text}</p>
            ) : (
              <Markdown text={message.text} />
            )}
          </li>
        ))}
      </ol>
      {share.truncated ? (
        <p className="text-xs text-muted-foreground">The oldest messages of this conversation are not part of the link.</p>
      ) : null}
    </>
  )
}

/**
 * What `/s/:token` renders: the shared target and nothing else.
 *
 * The page never mounts the app: it makes one request, draws what it was given, and offers a download. There is no
 * navigation into Cake, no workspace or agent name, and no way to reach another conversation from here — a share is a
 * document, not a signed-in session with parts hidden.
 */
export function SharePage({ token }: { token: string }) {
  const [share, setShare] = useState<PublicShare | null>(null)
  const [gone, setGone] = useState(false)

  useEffect(() => {
    let cancelled = false
    void readPublicShare(token).then(
      (loaded) => {
        if (!cancelled) setShare(loaded)
      },
      () => {
        if (!cancelled) setGone(true)
      },
    )

    return () => {
      cancelled = true
    }
  }, [token])

  if (gone) {
    return (
      <Shell>
        <h1 className="text-lg font-semibold">Nothing to show</h1>
        <p role="alert" className="text-sm text-muted-foreground">
          {GONE}
        </p>
      </Shell>
    )
  }

  if (share === null) {
    return (
      <Shell>
        <p className="text-sm text-muted-foreground">Loading…</p>
      </Shell>
    )
  }

  return (
    <Shell>
      {share.kind === 'artifact' ? <ArtifactShare share={share} token={token} /> : <ConversationShare share={share} />}
      <footer className="mt-6 border-t pt-3 text-xs text-muted-foreground">Shared with Cake.</footer>
    </Shell>
  )
}
