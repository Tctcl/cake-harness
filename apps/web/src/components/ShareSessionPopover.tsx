import { useEffect, useRef, useState, type RefObject } from 'react';
import type { ShareLinkRecord, ShareMode, ShareScope } from '@cake/shared';
import { createThreadShare, revokeShareLink, updateShareLink } from '../api/client.ts';
import { CloseIcon } from './NavIcons.tsx';

export interface ShareSessionPopoverProps {
  open: boolean;
  threadId: string;
  share: ShareLinkRecord | null;
  artifactId?: string | null | undefined;
  onShareChange: (share: ShareLinkRecord | null) => void;
  onClose: () => void;
  returnFocusRef: RefObject<HTMLButtonElement | null>;
  ignoreRefs?: RefObject<HTMLElement | null>[] | undefined;
}

const SCOPE_ITEMS: { key: keyof ShareScope; label: string }[] = [
  { key: 'artifacts', label: 'Artifacts' },
  { key: 'toolCalls', label: 'Tool calls' },
  { key: 'subagents', label: 'Subagents' },
];

/**
 * 340px popover anchored to the Chat header Share button on desktop,
 * or a bottom sheet stopping above the Running Strip on phone.
 */
export function ShareSessionPopover({
  open,
  threadId,
  share,
  artifactId = null,
  onShareChange,
  onClose,
  returnFocusRef,
  ignoreRefs,
}: ShareSessionPopoverProps) {
  const [draftMode, setDraftMode] = useState<ShareMode>('collaborate');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open) {
      wasOpenRef.current = true;
      setError(null);
      setCopied(false);
    } else if (wasOpenRef.current) {
      wasOpenRef.current = false;
      const primary = returnFocusRef.current;
      if (primary && primary.offsetParent !== null) {
        primary.focus();
      } else {
        const visibleFallback = ignoreRefs?.find(
          (ref) => ref.current && ref.current.offsetParent !== null,
        );
        visibleFallback?.current?.focus();
      }
    }
  }, [open, returnFocusRef, ignoreRefs]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    const handlePointerDown = (event: MouseEvent): void => {
      const target = event.target as Node | null;
      if (!target) {
        return;
      }
      if (
        panelRef.current?.contains(target) ||
        returnFocusRef.current?.contains(target) ||
        ignoreRefs?.some((ref) => ref.current?.contains(target))
      ) {
        return;
      }
      onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [open, onClose, returnFocusRef, ignoreRefs]);

  if (!open) {
    return null;
  }

  const activeShare = share && !share.revokedAt ? share : null;
  const shareUrl = activeShare
    ? `${window.location.origin}/s/${encodeURIComponent(activeShare.token)}`
    : '';

  const handleCreate = async (): Promise<void> => {
    if (busy) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = await createThreadShare(threadId, {
        mode: draftMode,
        scope: { artifacts: true, toolCalls: false, subagents: false },
        ...(artifactId ? { artifactId } : {}),
      });
      onShareChange(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create share link.');
    } finally {
      setBusy(false);
    }
  };

  const handleCopy = async (): Promise<void> => {
    if (!shareUrl) {
      return;
    }
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError(`Copy this link: ${shareUrl}`);
    }
  };

  const handleModePatch = async (mode: ShareMode): Promise<void> => {
    if (!activeShare || busy || activeShare.mode === mode) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const updated = await updateShareLink(activeShare.token, { mode });
      onShareChange(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update share mode.');
    } finally {
      setBusy(false);
    }
  };

  const handleScopeToggle = async (key: keyof ShareScope): Promise<void> => {
    if (!activeShare || busy) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const updated = await updateShareLink(activeShare.token, {
        scope: { [key]: !activeShare.scope[key] },
      });
      onShareChange(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update share visibility.');
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = async (): Promise<void> => {
    if (!activeShare || busy) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await revokeShareLink(activeShare.token);
      onShareChange(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not revoke share link.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="share-popover-layer">
      <div className="share-popover-scrim" onClick={onClose} aria-hidden="true" />
      <section
        ref={panelRef}
        role="dialog"
        aria-label={activeShare ? 'Shared session' : 'Share session'}
        className="share-popover"
      >
        <div className="share-popover__header">
          <h2 className="share-popover__title">
            {activeShare ? 'Shared session' : 'Share session'}
          </h2>
          <button
            type="button"
            className="cake-btn cake-btn--icon share-popover__close"
            aria-label="Close"
            onClick={onClose}
          >
            <CloseIcon size={18} />
          </button>
        </div>

        {error && (
          <div className="auth-error" role="alert">
            {error}
          </div>
        )}

        {!activeShare ? (
          <>
            <div className="share-popover__mode-row">
              <span className="share-popover__sublabel">Guest access</span>
              <div className="seg-control" role="group" aria-label="Share mode">
                <button
                  type="button"
                  aria-pressed={draftMode === 'view'}
                  className={
                    draftMode === 'view'
                      ? 'seg-control__btn seg-control__btn--active'
                      : 'seg-control__btn'
                  }
                  onClick={() => setDraftMode('view')}
                >
                  View only
                </button>
                <button
                  type="button"
                  aria-pressed={draftMode === 'collaborate'}
                  className={
                    draftMode === 'collaborate'
                      ? 'seg-control__btn seg-control__btn--active'
                      : 'seg-control__btn'
                  }
                  onClick={() => setDraftMode('collaborate')}
                >
                  Collaborate
                </button>
              </div>
            </div>

            <p className="share-popover__note">
              {draftMode === 'collaborate'
                ? 'Guests with the link can read the thread and send messages live with a display name.'
                : 'Guests with the link can read this thread live without sending messages.'}
            </p>

            <p className="share-popover__note">
              Guests can never approve commands, change the mode or see your machines and other
              chats.
            </p>

            <button
              type="button"
              className="cake-btn cake-btn--primary"
              disabled={busy}
              onClick={() => {
                void handleCreate();
              }}
            >
              {busy ? 'Creating…' : 'Create share link'}
            </button>
          </>
        ) : (
          <>
            <div className="share-popover__link-row">
              <code className="share-popover__link-code" title={shareUrl}>
                {shareUrl}
              </code>
              <button
                type="button"
                className="cake-btn cake-btn--primary"
                onClick={() => {
                  void handleCopy();
                }}
              >
                {copied ? 'Copied' : 'Copy link'}
              </button>
            </div>

            <div className="share-popover__mode-row">
              <span className="share-popover__sublabel">Access</span>
              <div className="seg-control" role="group" aria-label="Share mode">
                <button
                  type="button"
                  aria-pressed={activeShare.mode === 'view'}
                  disabled={busy}
                  className={
                    activeShare.mode === 'view'
                      ? 'seg-control__btn seg-control__btn--active'
                      : 'seg-control__btn'
                  }
                  onClick={() => {
                    void handleModePatch('view');
                  }}
                >
                  View only
                </button>
                <button
                  type="button"
                  aria-pressed={activeShare.mode === 'collaborate'}
                  disabled={busy}
                  className={
                    activeShare.mode === 'collaborate'
                      ? 'seg-control__btn seg-control__btn--active'
                      : 'seg-control__btn'
                  }
                  onClick={() => {
                    void handleModePatch('collaborate');
                  }}
                >
                  Collaborate
                </button>
              </div>
            </div>

            <div className="share-popover__participants">
              <div className="share-popover__participant-row">
                <span>You</span>
                <span className="share-popover__muted">Owner</span>
              </div>
              {activeShare.participants.map((guest) => (
                <div key={guest.guestId} className="share-popover__participant-row">
                  <span>{guest.displayName}</span>
                  <span className="share-popover__muted">
                    {activeShare.mode === 'collaborate' ? 'Guest, can write' : 'Guest, viewing'}
                  </span>
                </div>
              ))}
            </div>

            <div className="share-popover__scope-box">
              <div className="share-popover__scope-heading">
                What guests see besides the messages
              </div>
              {SCOPE_ITEMS.map((item) => {
                const isOn = activeShare.scope[item.key];
                return (
                  <div key={item.key} className="share-popover__scope-row">
                    <span>{item.label}</span>
                    <button
                      type="button"
                      aria-pressed={isOn}
                      aria-label={`${item.label}: ${isOn ? 'on' : 'off'}`}
                      disabled={busy}
                      className={
                        isOn
                          ? 'share-popover__toggle share-popover__toggle--on'
                          : 'share-popover__toggle'
                      }
                      onClick={() => {
                        void handleScopeToggle(item.key);
                      }}
                    >
                      {isOn ? 'On' : 'Off'}
                    </button>
                  </div>
                );
              })}
            </div>

            <p className="share-popover__note">
              Guests can never approve commands, change the mode or see your machines and other
              chats.
            </p>

            <button
              type="button"
              className="cake-btn"
              disabled={busy}
              onClick={() => {
                void handleRevoke();
              }}
            >
              {busy ? 'Revoking…' : 'Revoke link'}
            </button>
          </>
        )}
      </section>
    </div>
  );
}
