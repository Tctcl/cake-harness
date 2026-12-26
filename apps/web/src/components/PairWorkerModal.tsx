import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { WorkerPairingSession, WorkerRecord } from '@cake/shared';
import {
  confirmWorkerPairing,
  createWorkerPairing,
  getWorkerPairing,
} from '../api/client.ts';
import { formatCountdown } from '../lib/format.ts';
import { CloseIcon } from './NavIcons.tsx';

type PairingOsTab = 'windows' | 'unix' | 'manual';

export interface PairWorkerModalProps {
  open: boolean;
  onClose: () => void;
  returnFocusRef: RefObject<HTMLButtonElement | null>;
  pairingUpdate?: WorkerPairingSession | null | undefined;
  onWorkerConfirmed?: ((worker: WorkerRecord) => void) | undefined;
}

export function PairWorkerModal({
  open,
  onClose,
  returnFocusRef,
  pairingUpdate,
  onWorkerConfirmed,
}: PairWorkerModalProps) {
  const [pairing, setPairing] = useState<WorkerPairingSession | null>(null);
  const [confirmedWorker, setConfirmedWorker] = useState<WorkerRecord | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [osTab, setOsTab] = useState<PairingOsTab>(() =>
    typeof navigator !== 'undefined' &&
    /win/i.test(navigator.platform || navigator.userAgent || '')
      ? 'windows'
      : 'unix',
  );

  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const wasOpenRef = useRef(false);

  const startNewPairing = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    setConfirmedWorker(null);
    setCopied(false);
    try {
      const next = await createWorkerPairing();
      setPairing(next);
      setNowMs(Date.now());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start pairing.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      wasOpenRef.current = true;
      closeBtnRef.current?.focus();
      void startNewPairing();
    } else if (wasOpenRef.current) {
      wasOpenRef.current = false;
      setPairing(null);
      setConfirmedWorker(null);
      setError(null);
      returnFocusRef.current?.focus();
    }
  }, [open, returnFocusRef, startNewPairing]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !submitting) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, submitting, onClose]);

  useEffect(() => {
    if (!open || !pairingUpdate || !pairing) {
      return;
    }
    if (pairingUpdate.id === pairing.id) {
      setPairing(pairingUpdate);
    }
  }, [open, pairingUpdate, pairing]);

  useEffect(() => {
    if (!open || !pairing) {
      return;
    }
    if (pairing.status !== 'waiting' && pairing.status !== 'awaiting_confirm') {
      return;
    }
    const tickTimer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);

    const pollTimer = window.setInterval(() => {
      void getWorkerPairing(pairing.id)
        .then((fresh) => {
          setPairing((prev) => (prev && prev.id === fresh.id ? fresh : prev));
        })
        .catch(() => {
          // Ignore transient poll errors; SSE or next poll will recover.
        });
    }, 1500);

    return () => {
      window.clearInterval(tickTimer);
      window.clearInterval(pollTimer);
    };
  }, [open, pairing?.id, pairing?.status]);

  if (!open) {
    return null;
  }

  const countdown = pairing ? formatCountdown(pairing.expiresAt, nowMs) : null;
  const effectiveStatus =
    pairing?.status === 'waiting' && countdown?.expired ? 'expired' : pairing?.status;

  const isWindowsHost =
    typeof navigator !== 'undefined' &&
    /win/i.test(navigator.platform || navigator.userAgent || '');
  const folderPlaceholder = isWindowsHost ? 'C:\\Projects' : '~/Projects';
  const origin = window.location.origin;
  const commandText = pairing
    ? osTab === 'windows'
      ? `irm "${origin}/install-worker.ps1?code=${pairing.code}" | iex`
      : osTab === 'unix'
        ? `curl -fsSL "${origin}/install-worker.sh?code=${pairing.code}" | bash`
        : `cake-worker pair --hub ${origin} --code ${pairing.code} --root ${folderPlaceholder}`
    : '';

  const handleCopyCommand = async (): Promise<void> => {
    if (!commandText) {
      return;
    }
    try {
      await navigator.clipboard.writeText(commandText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError(`Copy this command: ${commandText}`);
    }
  };

  const handleConfirm = async (confirm: boolean): Promise<void> => {
    if (!pairing || submitting) {
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const result = await confirmWorkerPairing(pairing.id, confirm);
      setPairing(result.pairing);
      if (result.worker) {
        setConfirmedWorker(result.worker);
        onWorkerConfirmed?.(result.worker);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update pairing.');
    } finally {
      setSubmitting(false);
    }
  };

  const digits = (pairing?.code ?? '').padEnd(6, ' ').slice(0, 6).split('');
  const pending = pairing?.pendingWorker;
  const headerTitle =
    effectiveStatus === 'awaiting_confirm' ? 'Check the key' : 'Pair a worker';

  return (
    <div
      className="modal-backdrop"
      onClick={() => {
        if (!submitting) {
          onClose();
        }
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={headerTitle}
        className="modal-card modal-card--pair"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-card__header">
          <h2 className="modal-card__title">{headerTitle}</h2>
          <button
            ref={closeBtnRef}
            type="button"
            className="cake-btn cake-btn--icon"
            aria-label="Close"
            style={{ marginLeft: 'auto' }}
            disabled={submitting}
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>

        <div className="pair-body">
          {error && (
            <div className="auth-error" role="alert">
              {error}
            </div>
          )}

          {loading && !pairing && (
            <p className="pair-lead">Generating a one-time pairing code…</p>
          )}

          {!loading && !pairing && error && (
            <div className="pair-footer">
              <button type="button" className="cake-btn" onClick={onClose}>
                Cancel
              </button>
              <button
                type="button"
                className="cake-btn cake-btn--primary"
                onClick={() => {
                  void startNewPairing();
                }}
              >
                Try again
              </button>
            </div>
          )}

          {pairing && effectiveStatus === 'waiting' && (
            <>
              <p className="pair-lead">
                Run this on the machine you want to add. It connects out to Cake, so you don&apos;t
                have to open a port.
              </p>

              <div
                role="img"
                aria-label={`Pairing code ${pairing.code.slice(0, 3)} ${pairing.code.slice(3, 6)}`}
                className="pair-digits"
              >
                {digits.map((digit, idx) => (
                  <span
                    key={idx}
                    className={idx === 3 ? 'pair-digit pair-digit--gap' : 'pair-digit'}
                  >
                    {digit}
                  </span>
                ))}
              </div>

              <div className="pair-countdown cake-tabular">
                Works once, for another {countdown?.label ?? '0s'}
              </div>

              <div className="seg-control pair-os-tabs" role="tablist" aria-label="Installer platform">
                <button
                  type="button"
                  role="tab"
                  aria-selected={osTab === 'windows'}
                  className={
                    osTab === 'windows'
                      ? 'seg-control__btn seg-control__btn--active'
                      : 'seg-control__btn'
                  }
                  onClick={() => {
                    setOsTab('windows');
                    setCopied(false);
                  }}
                >
                  Windows (PowerShell)
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={osTab === 'unix'}
                  className={
                    osTab === 'unix'
                      ? 'seg-control__btn seg-control__btn--active'
                      : 'seg-control__btn'
                  }
                  onClick={() => {
                    setOsTab('unix');
                    setCopied(false);
                  }}
                >
                  macOS &amp; Linux
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={osTab === 'manual'}
                  className={
                    osTab === 'manual'
                      ? 'seg-control__btn seg-control__btn--active'
                      : 'seg-control__btn'
                  }
                  onClick={() => {
                    setOsTab('manual');
                    setCopied(false);
                  }}
                >
                  Manual CLI
                </button>
              </div>

              <div className="pair-cmd-box">
                <code className="pair-cmd-code">{commandText}</code>
                <button
                  type="button"
                  className="cake-btn"
                  onClick={() => {
                    void handleCopyCommand();
                  }}
                >
                  {copied ? 'Copied' : 'Copy command'}
                </button>
              </div>

              {osTab === 'manual' ? (
                <p className="pair-hint">
                  Agents only get the folder after <code className="cake-mono">--root</code> (for
                  example <code className="cake-mono">~/Projects</code> or{' '}
                  <code className="cake-mono">C:\Projects</code>). Adding this PC? The desktop app
                  can do it for you.
                </p>
              ) : (
                <p className="pair-hint">
                  The installer downloads a standalone worker, pairs automatically, and stays
                  connected.
                </p>
              )}

              <div className="pair-footer">
                <span className="pair-footer__status">Waiting for the machine</span>
                <button type="button" className="cake-btn" onClick={onClose}>
                  Cancel
                </button>
              </div>
            </>
          )}

          {pairing && effectiveStatus === 'awaiting_confirm' && pending && (
            <>
              <p className="pair-lead">
                Is this the key you see on the new machine? If not, cancel.
              </p>

              <div className="pair-key-box">
                <div className="pair-key-label">Machine Ed25519 key fingerprint</div>
                <code className="pair-key-value">{pending.fingerprint}</code>
                <div className="pair-key-hub">
                  Hub key: <code className="cake-mono">{pairing.hubFingerprint}</code>
                </div>
              </div>

              <div className="pair-meta-list">
                <div className="settings-row">
                  <div>
                    <div className="settings-row__label">Name</div>
                    <div className="settings-row__desc">You can change it later</div>
                  </div>
                  <span className="settings-row__right">{pending.name}</span>
                </div>
                <div className="settings-row">
                  <div>
                    <div className="settings-row__label">Platform</div>
                    <div className="settings-row__desc">Reported by worker</div>
                  </div>
                  <span className="settings-row__right">{pending.platform}</span>
                </div>
                <div className="settings-row">
                  <div>
                    <div className="settings-row__label">Folder</div>
                    <div className="settings-row__desc">Set on the machine</div>
                  </div>
                  <span className="settings-row__right">
                    <code className="cake-mono">{pending.rootPath}</code>
                  </span>
                </div>
                <div className="settings-row">
                  <div>
                    <div className="settings-row__label">Browser and Desktop</div>
                    <div className="settings-row__desc">Turn them on later if you want</div>
                  </div>
                  <span className="settings-row__right">Off</span>
                </div>
              </div>

              <div className="pair-footer">
                <button
                  type="button"
                  className="cake-btn"
                  disabled={submitting}
                  onClick={() => {
                    void handleConfirm(false);
                  }}
                >
                  Reject
                </button>
                <button
                  type="button"
                  className="cake-btn cake-btn--primary"
                  disabled={submitting}
                  onClick={() => {
                    void handleConfirm(true);
                  }}
                >
                  {submitting ? 'Adding…' : 'Confirm & add machine'}
                </button>
              </div>
            </>
          )}

          {pairing && effectiveStatus === 'confirmed' && (
            <>
              <p className="pair-lead">
                {confirmedWorker
                  ? `${confirmedWorker.name} (${confirmedWorker.platform}) is now paired and ready.`
                  : 'Machine confirmed and added to your Environments.'}
              </p>
              {confirmedWorker && (
                <div className="pair-meta-list">
                  <div className="settings-row">
                    <div>
                      <div className="settings-row__label">Root folder</div>
                      <div className="settings-row__desc">Local worker policy boundary</div>
                    </div>
                    <span className="settings-row__right">
                      <code className="cake-mono">{confirmedWorker.rootPath}</code>
                    </span>
                  </div>
                  <div className="settings-row">
                    <div>
                      <div className="settings-row__label">Key fingerprint</div>
                      <div className="settings-row__desc">Pinned Ed25519 identity</div>
                    </div>
                    <span className="settings-row__right">
                      <code className="cake-mono">{confirmedWorker.fingerprint}</code>
                    </span>
                  </div>
                </div>
              )}
              <div className="pair-footer">
                <button type="button" className="cake-btn cake-btn--primary" onClick={onClose}>
                  Done
                </button>
              </div>
            </>
          )}

          {pairing && (effectiveStatus === 'rejected' || effectiveStatus === 'expired') && (
            <>
              <p className="pair-lead">
                {effectiveStatus === 'rejected'
                  ? 'Pairing rejected. No machine was added.'
                  : 'This pairing code has expired. Generate a fresh code to try again.'}
              </p>
              <div className="pair-footer">
                <button type="button" className="cake-btn" onClick={onClose}>
                  Close
                </button>
                <button
                  type="button"
                  className="cake-btn cake-btn--primary"
                  onClick={() => {
                    void startNewPairing();
                  }}
                >
                  Try new code
                </button>
              </div>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
