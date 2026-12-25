import type { ArtifactRecord } from '@cake/shared';
import { OpenBesideIcon, ShareIcon } from './NavIcons.tsx';
import { SandboxedFrame } from './SandboxedFrame.tsx';

export interface ArtifactCardProps {
  artifact: ArtifactRecord;
  onOpen: (artifactId: string) => void;
  onShare?: ((artifactId: string) => void) | undefined;
}

/**
 * Unified inline timeline card for both Cake Artifacts and MCP Apps (SEP-1865).
 */
export function ArtifactCard({ artifact, onOpen, onShare }: ArtifactCardProps) {
  const latest =
    artifact.versions.find((v) => v.version === artifact.latestVersion) ??
    artifact.versions[artifact.versions.length - 1];

  const versionNum = latest?.version ?? artifact.latestVersion;
  const isMcpApp =
    artifact.kind === 'mcp-app' ||
    Boolean(artifact.mcpAppUri) ||
    Boolean(latest?.mimeType.includes('profile=mcp-app'));

  const subtitle = isMcpApp
    ? `App from ${artifact.sourceLabel || 'MCP'}`
    : `Artifact by ${artifact.sourceLabel || 'Cake'}, version ${versionNum}`;

  return (
    <section className="artifact-card" aria-label={artifact.title}>
      <div className="artifact-card__header">
        <div className="artifact-card__meta">
          <h2 className="artifact-card__title">{artifact.title}</h2>
          <div className="artifact-card__sub">{subtitle}</div>
        </div>
        <button
          type="button"
          className="cake-btn cake-btn--icon"
          aria-label="Open beside the chat"
          title="Open beside the chat"
          onClick={() => onOpen(artifact.id)}
        >
          <OpenBesideIcon size={17} />
        </button>
        {onShare && (
          <button
            type="button"
            className="cake-btn cake-btn--icon"
            aria-label="Share"
            title="Share"
            onClick={() => onShare(artifact.id)}
          >
            <ShareIcon size={17} />
          </button>
        )}
      </div>
      <div className="artifact-card__preview">
        <SandboxedFrame
          title={artifact.title}
          kind={artifact.kind}
          content={latest?.content ?? ''}
          mimeType={latest?.mimeType}
          mcpAppUri={artifact.mcpAppUri}
          variant="preview"
        />
      </div>
    </section>
  );
}
