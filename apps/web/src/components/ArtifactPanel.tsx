import { useEffect, useState } from 'react';
import type { ArtifactKind, ArtifactRecord } from '@cake/shared';
import { CloseIcon, ShareIcon } from './NavIcons.tsx';
import { SandboxedFrame } from './SandboxedFrame.tsx';

export interface ArtifactPanelProps {
  artifact: ArtifactRecord;
  onClose: () => void;
  onShare?: ((artifactId: string) => void) | undefined;
}

function extensionForKind(kind: ArtifactKind): string {
  switch (kind) {
    case 'svg':
      return 'svg';
    case 'markdown':
      return 'md';
    case 'mermaid':
      return 'mmd';
    case 'html':
    case 'mcp-app':
    default:
      return 'html';
  }
}

function slugifyFilename(title: string): string {
  const cleaned = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'artifact';
}

/**
 * 600px side panel on desktop (>= 1100px) and overlay drawer stopping above Running Strip on < 1100px.
 */
export function ArtifactPanel({ artifact, onClose, onShare }: ArtifactPanelProps) {
  const [selectedVersion, setSelectedVersion] = useState<number>(artifact.latestVersion);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [appStatus, setAppStatus] = useState<string | null>(null);

  useEffect(() => {
    setSelectedVersion(artifact.latestVersion);
    setCopyError(null);
    setAppStatus(null);
  }, [artifact.id, artifact.latestVersion]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const versions = [...artifact.versions].sort((a, b) => a.version - b.version);
  const activeVersion =
    versions.find((v) => v.version === selectedVersion) ?? versions[versions.length - 1];
  const content = activeVersion?.content ?? '';

  const handleCopy = async (): Promise<void> => {
    setCopyError(null);
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopyError('Clipboard unavailable in this context — use Download instead.');
    }
  };

  const handleDownload = (): void => {
    const mime = activeVersion?.mimeType || 'text/plain;charset=utf-8';
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${slugifyFilename(artifact.title)}-v${activeVersion?.version ?? artifact.latestVersion}.${extensionForKind(artifact.kind)}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="artifact-panel-wrap">
      <div className="artifact-panel-scrim" onClick={onClose} aria-hidden="true" />
      <aside className="artifact-panel" aria-label={artifact.title}>
        <div className="artifact-panel__header">
          <h2 className="artifact-panel__title">{artifact.title}</h2>

          {versions.length > 0 && (
            <div
              className="seg-control artifact-panel__versions"
              role="group"
              aria-label="Artifact versions"
            >
              {versions.map((ver) => {
                const isActive = ver.version === (activeVersion?.version ?? artifact.latestVersion);
                return (
                  <button
                    key={ver.version}
                    type="button"
                    aria-pressed={isActive}
                    className={
                      isActive
                        ? 'seg-control__btn seg-control__btn--active'
                        : 'seg-control__btn'
                    }
                    onClick={() => setSelectedVersion(ver.version)}
                  >
                    v{ver.version}
                  </button>
                );
              })}
            </div>
          )}

          <button
            type="button"
            className="cake-btn cake-btn--sm"
            onClick={() => {
              void handleCopy();
            }}
          >
            {copied ? 'Copied' : 'Copy'}
          </button>

          <button type="button" className="cake-btn cake-btn--sm" onClick={handleDownload}>
            Download
          </button>

          {onShare && (
            <button
              type="button"
              className="cake-btn cake-btn--sm"
              onClick={() => onShare(artifact.id)}
            >
              <ShareIcon size={15} />
              <span>Share</span>
            </button>
          )}

          <button
            type="button"
            className="cake-btn cake-btn--icon"
            aria-label="Close"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>

        <div className="artifact-panel__body">
          <SandboxedFrame
            title={artifact.title}
            kind={artifact.kind}
            content={content}
            mimeType={activeVersion?.mimeType}
            mcpAppUri={artifact.mcpAppUri}
            variant="panel"
            onStatusMessage={setAppStatus}
          />
        </div>

        <div className="artifact-panel__footer">
          {copyError && (
            <div className="auth-error" role="alert" style={{ marginBottom: '6px' }}>
              {copyError}
            </div>
          )}
          <p className="artifact-panel__note">
            Runs in a sealed frame. It can&apos;t reach your Cake account or files.
          </p>
          {appStatus && <p className="artifact-panel__status">App message: {appStatus}</p>}
        </div>
      </aside>
    </div>
  );
}
