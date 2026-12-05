import { DownloadIcon, FileIcon, ImageIcon, Share2Icon } from 'lucide-react'
import { useEffect, useState } from 'react'

import type { Artifact } from '../../lib/artifact-api.ts'
import { artifactPath, formatArtifactSize } from '../../lib/artifact-api.ts'
import { Button } from '../ui/button.tsx'
import { Markdown } from './markdown.tsx'
import { ShareLinkDialog } from './share-link-dialog.tsx'

/** How much of a text preview is worth loading: a card is a glance, and the download carries the rest. */
const PREVIEW_CHARS = 2000

/** The text of a text or markdown artifact, fetched once per card and capped for display. */
function TextPreview({ artifact }: { artifact: Artifact }) {
  const [text, setText] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false

    void fetch(artifactPath(artifact.id))
      .then(async (response) => (response.ok ? await response.text() : ''))
      .then(
        (body) => {
          if (cancelled) return
          setText(
            body.length > PREVIEW_CHARS
              ? `${body.slice(0, PREVIEW_CHARS)}\n\n…the download has the whole file`
              : body,
          )
        },
        () => {
          if (!cancelled) setText('')
        },
      )

    return () => {
      cancelled = true
    }
  }, [artifact.id])

  if (text === null) return <p className="text-xs text-muted-foreground">Loading preview…</p>
  if (text === '') return null

  return artifact.kind === 'markdown' ? (
    <div className="max-h-64 overflow-hidden text-sm">
      <Markdown text={text} />
    </div>
  ) : (
    <pre className="max-h-64 overflow-auto rounded-sm bg-muted p-2 font-mono text-xs whitespace-pre-wrap break-words">
      {text}
    </pre>
  )
}

/**
 * One artifact the agent sent: what it is called, how big it is, a preview where the type allows a cheap one, and the
 * two things a person does with it — download it, or share it with a link that needs no account.
 *
 * The preview and the download are the same URL. A PDF is the one type without a preview: it arrives as an attachment
 * under a sandbox policy, so the card offers the download rather than a link that would open a blank tab.
 */
export function ArtifactCard({ artifact }: { artifact: Artifact }) {
  const [sharing, setSharing] = useState(false)
  const source = artifactPath(artifact.id)
  const Icon = artifact.kind === 'image' ? ImageIcon : FileIcon

  return (
    <figure
      aria-label={`Artifact ${artifact.name}`}
      className="flex flex-col gap-2 rounded-md border border-border/60 p-3 text-sm"
    >
      <figcaption className="flex items-center gap-2">
        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 truncate font-medium">{artifact.name}</span>
        <span className="shrink-0 text-xs text-muted-foreground">{formatArtifactSize(artifact.size)}</span>
        <span className="ml-auto flex shrink-0 items-center gap-1">
          <Button variant="ghost" size="xs" asChild>
            <a href={source} download={artifact.name}>
              <DownloadIcon aria-hidden />
              Download
            </a>
          </Button>
          <Button variant="ghost" size="icon-xs" aria-label={`Share ${artifact.name}`} onClick={() => setSharing(true)}>
            <Share2Icon aria-hidden />
          </Button>
        </span>
      </figcaption>

      {artifact.kind === 'image' ? (
        <img
          src={source}
          alt={artifact.name}
          loading="lazy"
          className="max-h-64 w-fit max-w-full rounded-sm border border-border/60 object-contain"
        />
      ) : null}
      {artifact.kind === 'text' || artifact.kind === 'markdown' ? <TextPreview artifact={artifact} /> : null}
      {artifact.kind === 'pdf' ? (
        <a href={source} download={artifact.name} className="w-fit text-xs underline">
          Download the PDF
        </a>
      ) : null}

      {sharing ? (
        <ShareLinkDialog
          title={`Share ${artifact.name}`}
          input={{ kind: 'artifact', targetId: artifact.id }}
          onClose={() => setSharing(false)}
        />
      ) : null}
    </figure>
  )
}
