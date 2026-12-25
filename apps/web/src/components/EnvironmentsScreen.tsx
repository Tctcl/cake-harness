import { useEffect, useRef, useState } from 'react';
import type {
  HubDockerStatus,
  WorkerActivityEntry,
  WorkerCapabilityKey,
  WorkerPairingSession,
  WorkerPermissionSetting,
  WorkerRecord,
} from '@cake/shared';
import {
  confirmWorkerPairing,
  createHubDockerSandbox,
  createWorkerPairing,
  getHubDockerStatus,
  getWorkerPairing,
  revokeWorker,
  updateWorkerPermissions,
} from '../api/client.ts';
import { formatClockTimeSeconds, formatRelativeDate } from '../lib/format.ts';
import type { DesktopStatus } from '../types/desktop.d.ts';
import { ChevronIcon, LockIcon, PlusIcon } from './NavIcons.tsx';
import { PairWorkerModal } from './PairWorkerModal.tsx';

export interface EnvironmentsScreenProps {
  workers: WorkerRecord[];
  activity: WorkerActivityEntry[];
  pairingUpdate?: WorkerPairingSession | null | undefined;
  onWorkersChange: (updater: (prev: WorkerRecord[]) => WorkerRecord[]) => void;
  onRefreshWorkers: () => Promise<void>;
}

const CAPABILITIES: { key: WorkerCapabilityKey; label: string }[] = [
  { key: 'read', label: 'Read' },
  { key: 'write', label: 'Write' },
  { key: 'shell', label: 'Shell' },
  { key: 'browser', label: 'Browser' },
  { key: 'desktop', label: 'Desktop' },
  { key: 'network', label: 'Network' },
  { key: 'mcp', label: 'MCP' },
];

function isLocallyAllowed(worker: WorkerRecord, cap: WorkerCapabilityKey): boolean {
  switch (cap) {
    case 'read':
      return worker.localPolicy.allowRead;
    case 'write':
      return worker.localPolicy.allowWrite;
    case 'shell':
      return worker.localPolicy.allowShell;
    case 'browser':
      return worker.localPolicy.allowBrowser;
    case 'desktop':
      return worker.localPolicy.allowDesktop;
    case 'network':
      return worker.localPolicy.allowNetwork;
    case 'mcp':
      return worker.localPolicy.allowLocalMcpBridge;
  }
}

function nextSetting(current: WorkerPermissionSetting): WorkerPermissionSetting {
  switch (current) {
    case 'allow':
      return 'ask';
    case 'ask':
      return 'off';
    case 'off':
      return 'allow';
  }
}

function formatSettingLabel(setting: WorkerPermissionSetting): string {
  switch (setting) {
    case 'allow':
      return 'Allowed';
    case 'ask':
      return 'Asks';
    case 'off':
      return 'Off';
  }
}

function formatWorkerSubtitle(worker: WorkerRecord): string {
  if (worker.status === 'online') {
    const latency = worker.latencyMs !== null ? `${worker.latencyMs} ms, ` : '';
    return `Online, ${latency}${worker.rootPath}`;
  }
  if (worker.lastSeenAt) {
    const rel = formatRelativeDate(worker.lastSeenAt);
    return `Offline (${rel}), ${worker.rootPath}`;
  }
  return `Offline, ${worker.rootPath}`;
}

function formatBridgedSummary(worker: WorkerRecord): string | null {
  const parts: string[] = [];
  const availableAcp = worker.acpAgents.filter((a) => a.available).map((a) => a.label);
  if (availableAcp.length > 0) {
    parts.push(availableAcp.join(', '));
  }
  if (worker.mcpServers.length > 0) {
    parts.push(`${worker.mcpServers.length} MCP`);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

function formatActivityKind(kind: WorkerActivityEntry['kind']): string {
  switch (kind) {
    case 'read':
      return 'Read';
    case 'write':
      return 'Write';
    case 'search':
      return 'Search';
    case 'shell':
      return 'Shell';
    case 'browser':
      return 'Browser';
    case 'desktop':
      return 'Desktop';
    case 'acp':
      return 'ACP';
    case 'mcp':
      return 'MCP';
    case 'policy':
      return 'Policy';
  }
}

export function EnvironmentsScreen({
  workers,
  activity,
  pairingUpdate,
  onWorkersChange,
  onRefreshWorkers,
}: EnvironmentsScreenProps) {
  const [pairOpen, setPairOpen] = useState(false);
  const [pendingCell, setPendingCell] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [expandedPhoneWorkerId, setExpandedPhoneWorkerId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dockerStatus, setDockerStatus] = useState<HubDockerStatus | null>(null);
  const [creatingDocker, setCreatingDocker] = useState(false);

  const desktop = typeof window !== 'undefined' ? window.cakeDesktop : undefined;
  const [desktopStatus, setDesktopStatus] = useState<DesktopStatus | null>(null);
  const [pairingDesktop, setPairingDesktop] = useState(false);
  const [pausingDesktop, setPausingDesktop] = useState(false);

  const pairTriggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    let active = true;
    void getHubDockerStatus()
      .then((status) => {
        if (active) setDockerStatus(status);
      })
      .catch(() => {
        if (active) setDockerStatus(null);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!desktop) {
      return;
    }
    let active = true;
    void desktop
      .getDesktopStatus()
      .then((status) => {
        if (active) setDesktopStatus(status);
      })
      .catch(() => {
        if (active) setDesktopStatus(null);
      });
    return () => {
      active = false;
    };
  }, [desktop, workers]);

  const visibleWorkers = workers.filter((w) => w.status !== 'revoked');
  const onlineCount = visibleWorkers.filter((w) => w.status === 'online').length;
  const summaryText =
    visibleWorkers.length === 0
      ? 'No machines paired yet'
      : `${onlineCount} of ${visibleWorkers.length} online`;

  const lockedExampleWorker =
    visibleWorkers.find((w) => CAPABILITIES.some((c) => !isLocallyAllowed(w, c.key))) ??
    visibleWorkers[0];

  const NONE_EXPANDED = '__none__';
  const activePhoneExpandedId =
    expandedPhoneWorkerId === NONE_EXPANDED
      ? null
      : expandedPhoneWorkerId && visibleWorkers.some((w) => w.id === expandedPhoneWorkerId)
        ? expandedPhoneWorkerId
        : (visibleWorkers[0]?.id ?? null);

  const handleCyclePermission = async (
    worker: WorkerRecord,
    cap: WorkerCapabilityKey,
  ): Promise<void> => {
    if (!isLocallyAllowed(worker, cap)) {
      return;
    }
    const cellKey = `${worker.id}:${cap}`;
    if (pendingCell === cellKey) {
      return;
    }
    const previous = worker.permissions[cap];
    const next = nextSetting(previous);

    setError(null);
    setPendingCell(cellKey);
    onWorkersChange((prev) =>
      prev.map((w) =>
        w.id === worker.id
          ? { ...w, permissions: { ...w.permissions, [cap]: next } }
          : w,
      ),
    );

    try {
      const updated = await updateWorkerPermissions(worker.id, { [cap]: next });
      onWorkersChange((prev) => prev.map((w) => (w.id === updated.id ? updated : w)));
    } catch (err) {
      onWorkersChange((prev) =>
        prev.map((w) =>
          w.id === worker.id
            ? { ...w, permissions: { ...w.permissions, [cap]: previous } }
            : w,
        ),
      );
      setError(err instanceof Error ? err.message : 'Could not update permission.');
    } finally {
      setPendingCell((curr) => (curr === cellKey ? null : curr));
    }
  };

  const handleRevoke = async (workerId: string): Promise<void> => {
    if (revokingId) {
      return;
    }
    setError(null);
    setRevokingId(workerId);
    try {
      const updated = await revokeWorker(workerId);
      onWorkersChange((prev) => prev.map((w) => (w.id === updated.id ? updated : w)));
      setConfirmRevokeId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not revoke worker.');
    } finally {
      setRevokingId(null);
    }
  };

  const handleCreateDockerSandbox = async (): Promise<void> => {
    if (creatingDocker || !dockerStatus?.dockerAvailable) {
      return;
    }
    setCreatingDocker(true);
    setError(null);
    try {
      const worker = await createHubDockerSandbox();
      onWorkersChange((prev) => [worker, ...prev.filter((w) => w.id !== worker.id)]);
      await onRefreshWorkers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create Hub Docker sandbox.');
    } finally {
      setCreatingDocker(false);
    }
  };

  const handlePairThisPc = async (): Promise<void> => {
    if (!desktop || pairingDesktop) {
      return;
    }
    setPairingDesktop(true);
    setError(null);
    try {
      const pairing = await createWorkerPairing();
      let localPairError: Error | null = null;
      const localPairPromise = desktop
        .pairLocalWorker({
          code: pairing.code,
          hubUrl: window.location.origin,
        })
        .catch((err: unknown) => {
          localPairError = err instanceof Error ? err : new Error(String(err));
          throw localPairError;
        });

      let confirmed = false;
      for (let attempt = 0; attempt < 50; attempt += 1) {
        if (localPairError) {
          throw localPairError;
        }
        const fresh = await getWorkerPairing(pairing.id);
        if (fresh.status === 'awaiting_confirm') {
          if (
            fresh.pendingWorker &&
            desktopStatus?.workerFingerprint &&
            fresh.pendingWorker.fingerprint !== desktopStatus.workerFingerprint
          ) {
            await confirmWorkerPairing(pairing.id, false);
            throw new Error('Local worker Ed25519 fingerprint mismatch during pairing.');
          }
          const result = await confirmWorkerPairing(pairing.id, true);
          if (result.worker) {
            const added = result.worker;
            onWorkersChange((prev) => [added, ...prev.filter((w) => w.id !== added.id)]);
          }
          confirmed = true;
          break;
        }
        if (fresh.status === 'rejected' || fresh.status === 'expired') {
          throw new Error(`Pairing ${fresh.status} before confirmation.`);
        }
        await new Promise((resolve) => window.setTimeout(resolve, 200));
      }

      if (!confirmed) {
        throw new Error('Timed out waiting for local desktop worker to connect.');
      }

      await localPairPromise;
      await onRefreshWorkers();
      const refreshed = await desktop.getDesktopStatus();
      setDesktopStatus(refreshed);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not pair this PC.');
    } finally {
      setPairingDesktop(false);
    }
  };

  const handleToggleDesktopPauseAll = async (): Promise<void> => {
    if (!desktop || !desktopStatus || pausingDesktop) {
      return;
    }
    setPausingDesktop(true);
    setError(null);
    try {
      await desktop.pauseAll(!desktopStatus.pausedAll);
      const refreshed = await desktop.getDesktopStatus();
      setDesktopStatus(refreshed);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not toggle local & Hub pause.');
    } finally {
      setPausingDesktop(false);
    }
  };

  const renderPermissionControl = (
    worker: WorkerRecord,
    cap: { key: WorkerCapabilityKey; label: string },
    phone: boolean,
  ) => {
    const allowedByPolicy = isLocallyAllowed(worker, cap.key);
    const value = worker.permissions[cap.key];
    const cellKey = `${worker.id}:${cap.key}`;

    if (!allowedByPolicy) {
      return (
        <span
          className={phone ? 'env-locked-cell env-locked-cell--phone' : 'env-locked-cell'}
          title="Locked in the machine's own policy file"
        >
          <LockIcon size={15} />
          <span>Off</span>
        </span>
      );
    }

    return (
      <button
        type="button"
        aria-label={`${cap.label}, ${formatSettingLabel(value)}, change`}
        disabled={pendingCell === cellKey}
        className={
          value === 'off'
            ? phone
              ? 'env-perm-btn env-perm-btn--off env-perm-btn--phone'
              : 'env-perm-btn env-perm-btn--off'
            : phone
              ? 'env-perm-btn env-perm-btn--phone'
              : 'env-perm-btn'
        }
        onClick={() => {
          void handleCyclePermission(worker, cap.key);
        }}
      >
        <span>{formatSettingLabel(value)}</span>
      </button>
    );
  };

  const renderRevokeControl = (worker: WorkerRecord) => {
    if (confirmRevokeId === worker.id) {
      return (
        <div className="env-revoke-confirm">
          <button
            type="button"
            className="cake-btn cake-btn--sm cake-btn--danger"
            disabled={revokingId === worker.id}
            onClick={() => {
              void handleRevoke(worker.id);
            }}
          >
            {revokingId === worker.id ? 'Revoking…' : 'Confirm revoke'}
          </button>
          <button
            type="button"
            className="cake-btn cake-btn--sm"
            disabled={revokingId === worker.id}
            onClick={() => setConfirmRevokeId(null)}
          >
            Cancel
          </button>
        </div>
      );
    }

    return (
      <button
        type="button"
        className="cake-btn cake-btn--sm"
        onClick={() => setConfirmRevokeId(worker.id)}
      >
        Revoke
      </button>
    );
  };

  return (
    <>
      <header className="screen-header">
        <div className="env-header-text">
          <h1 className="screen-header__title">Environments</h1>
          <span className="screen-header__subtitle">{summaryText}</span>
        </div>
        <div className="screen-header__actions">
          <button
            ref={pairTriggerRef}
            type="button"
            className="cake-btn cake-btn--primary"
            onClick={() => setPairOpen(true)}
          >
            <PlusIcon size={15} />
            <span>Pair a worker</span>
          </button>
        </div>
      </header>

      <div className="screen-scroll">
        <div className="env-page">
          {error && (
            <div className="auth-error" role="alert">
              {error}
            </div>
          )}

          {desktop && desktopStatus && (
            <section className="env-desktop-card" aria-label="This PC (Cake Desktop)">
              <div className="env-desktop-card__info">
                <span
                  aria-hidden="true"
                  className={
                    desktopStatus.connected
                      ? 'env-status-dot env-status-dot--online'
                      : 'env-status-dot env-status-dot--offline'
                  }
                  style={{ marginTop: 6 }}
                />
                <div className="env-desktop-card__meta">
                  <div className="env-desktop-card__title-row">
                    <span className="env-desktop-card__title">This PC (Cake Desktop)</span>
                    <span
                      className={
                        desktopStatus.connected
                          ? 'env-desktop-card__badge env-desktop-card__badge--connected'
                          : 'env-desktop-card__badge'
                      }
                    >
                      {!desktopStatus.paired
                        ? 'Unpaired'
                        : desktopStatus.connected
                          ? 'Connected'
                          : 'Reconnecting'}
                    </span>
                  </div>
                  <div className="env-desktop-card__details">
                    <span>
                      Key:{' '}
                      <code className="cake-mono">{desktopStatus.workerFingerprint}</code>
                    </span>
                    <span>
                      Hub: <code className="cake-mono">{desktopStatus.hubUrl}</code>
                    </span>
                  </div>
                </div>
              </div>
              <div className="env-desktop-card__actions">
                {!desktopStatus.paired && (
                  <button
                    type="button"
                    className="cake-btn cake-btn--primary cake-btn--sm"
                    disabled={pairingDesktop}
                    onClick={() => {
                      void handlePairThisPc();
                    }}
                  >
                    {pairingDesktop ? 'Pairing…' : 'Pair this PC'}
                  </button>
                )}
                <button
                  type="button"
                  className="cake-btn cake-btn--sm"
                  disabled={pausingDesktop}
                  onClick={() => {
                    void handleToggleDesktopPauseAll();
                  }}
                >
                  {pausingDesktop
                    ? 'Updating…'
                    : desktopStatus.pausedAll
                      ? 'Resume local & Hub'
                      : 'Pause local & Hub'}
                </button>
              </div>
            </section>
          )}

          {visibleWorkers.length === 0 ? (
            <section className="empty-state" style={{ margin: '20px 0' }}>
              <h2 className="empty-state__title">No workers paired yet</h2>
              <p className="empty-state__body">
                Chats without an environment run directly on the Hub. Pair your PC, a remote VPS, or
                another machine over outbound WSS with zero open ports.
              </p>
            </section>
          ) : (
            <>
              <section className="desktop-only" aria-label="Worker permissions">
                <table className="cake-table env-table">
                  <thead>
                    <tr>
                      <th scope="col" style={{ width: '25%' }}>
                        Where agents can work
                      </th>
                      {CAPABILITIES.map((cap) => (
                        <th key={cap.key} scope="col" style={{ width: '9%' }}>
                          {cap.label}
                        </th>
                      ))}
                      <th scope="col" style={{ width: '12%' }}>
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleWorkers.map((worker) => {
                      const bridged = formatBridgedSummary(worker);
                      return (
                        <tr key={worker.id}>
                          <th scope="row">
                            <div className="env-worker-cell">
                              <span
                                aria-hidden="true"
                                className={
                                  worker.status === 'online'
                                    ? 'env-status-dot env-status-dot--online'
                                    : 'env-status-dot env-status-dot--offline'
                                }
                              />
                              <div className="env-worker-meta">
                                <div className="env-worker-name">{worker.name}</div>
                                <div className="env-worker-sub">{formatWorkerSubtitle(worker)}</div>
                                {bridged && <div className="env-badges">{bridged}</div>}
                              </div>
                            </div>
                          </th>
                          {CAPABILITIES.map((cap) => (
                            <td key={cap.key}>
                              {renderPermissionControl(worker, cap, false)}
                            </td>
                          ))}
                          <td>
                            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                              {renderRevokeControl(worker)}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>

                <p className="env-policy-note">
                  <LockIcon size={15} />
                  <span>
                    Locked in {lockedExampleWorker ? `${lockedExampleWorker.name}'s` : "the machine's"}{' '}
                    own policy file. Cake can&apos;t change it from here. Browser and Desktop stay
                    off until you turn them on.
                  </span>
                </p>
              </section>

              <section className="phone-only env-cards" aria-label="Worker permissions">
                {visibleWorkers.map((worker) => {
                  const isExpanded = activePhoneExpandedId === worker.id;
                  const bridged = formatBridgedSummary(worker);
                  return (
                    <div key={worker.id} className="env-card">
                      <div className="env-card__header">
                        <button
                          type="button"
                          className="env-card__toggle"
                          aria-expanded={isExpanded}
                          onClick={() =>
                            setExpandedPhoneWorkerId(isExpanded ? NONE_EXPANDED : worker.id)
                          }
                        >
                          <span
                            aria-hidden="true"
                            className={
                              worker.status === 'online'
                                ? 'env-status-dot env-status-dot--online'
                                : 'env-status-dot env-status-dot--offline'
                            }
                          />
                          <span className="env-worker-meta">
                            <span className="env-worker-name">{worker.name}</span>
                            <span className="env-worker-sub">{formatWorkerSubtitle(worker)}</span>
                            {bridged && <span className="env-badges">{bridged}</span>}
                          </span>
                          <span
                            className={
                              isExpanded
                                ? 'env-card__chevron env-card__chevron--open'
                                : 'env-card__chevron'
                            }
                          >
                            <ChevronIcon size={18} />
                          </span>
                        </button>
                        {isExpanded && (
                          <div className="env-card__revoke">{renderRevokeControl(worker)}</div>
                        )}
                      </div>

                      {isExpanded && (
                        <div className="env-card__rows">
                          {CAPABILITIES.map((cap) => (
                            <div key={cap.key} className="env-card__row">
                              <span>{cap.label}</span>
                              {renderPermissionControl(worker, cap, true)}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}

                <p className="env-policy-note">
                  <LockIcon size={15} />
                  <span>
                    Locked in the machine&apos;s own policy file. Cake can&apos;t change it from
                    here. Browser and Desktop stay off until you turn them on.
                  </span>
                </p>
              </section>
            </>
          )}

          {dockerStatus && dockerStatus.canUseHubDocker && dockerStatus.enabled && (
            <section aria-label="Hub Docker" className="env-docker-section">
              <div className="settings-row">
                <div>
                  <div className="settings-row__label">Hub Docker</div>
                  <div className="settings-row__desc">
                    {dockerStatus.dockerAvailable
                      ? 'Optional isolated sandbox container running on the Hub'
                      : 'Enabled for your account, but Docker is not available on the Hub'}
                  </div>
                </div>
                <div className="settings-row__right">
                  <button
                    type="button"
                    className="cake-btn cake-btn--sm"
                    disabled={!dockerStatus.dockerAvailable || creatingDocker}
                    onClick={() => {
                      void handleCreateDockerSandbox();
                    }}
                  >
                    {creatingDocker ? 'Creating…' : 'New Docker sandbox'}
                  </button>
                </div>
              </div>
            </section>
          )}

          <section aria-label="Activity" className="env-activity-section">
            <h2 className="env-section-title">Activity</h2>
            {activity.length === 0 ? (
              <p className="settings-row__desc" style={{ margin: 0 }}>
                No worker activity recorded yet. File reads, shell runs, browser/desktop actions,
                and policy checks appear here live.
              </p>
            ) : (
              <>
                <div className="desktop-only env-activity-wrap">
                  <table className="cake-table env-activity-table">
                    <thead>
                      <tr>
                        <th scope="col" style={{ width: '10%' }}>
                          Time
                        </th>
                        <th scope="col" style={{ width: '13%' }}>
                          Where
                        </th>
                        <th scope="col" style={{ width: '15%' }}>
                          Agent
                        </th>
                        <th scope="col" style={{ width: '10%' }}>
                          What
                        </th>
                        <th scope="col" style={{ width: '34%' }}>
                          Details
                        </th>
                        <th scope="col" style={{ width: '18%' }}>
                          Result
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {activity.map((entry) => {
                        const isBlocked = !entry.allowed || entry.kind === 'policy';
                        return (
                          <tr key={entry.id}>
                            <th scope="row">
                              <span className="cake-tabular" style={{ color: 'var(--cake-ink-muted)' }}>
                                {formatClockTimeSeconds(entry.timestamp)}
                              </span>
                            </th>
                            <td>{entry.workerName}</td>
                            <td>{entry.agent}</td>
                            <td>{formatActivityKind(entry.kind)}</td>
                            <td>
                              <code className="cake-mono env-activity-code">{entry.details}</code>
                            </td>
                            <td>
                              <span className={isBlocked ? 'env-activity-denied' : undefined}>
                                {entry.result}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="phone-only env-activity-phone-list">
                  {activity.map((entry) => {
                    const isBlocked = !entry.allowed || entry.kind === 'policy';
                    return (
                      <div key={entry.id} className="env-activity-phone-row">
                        <div className="env-activity-phone-top">
                          <span>
                            {entry.workerName} · {entry.agent} · {formatActivityKind(entry.kind)}
                          </span>
                          <span className="cake-tabular" style={{ color: 'var(--cake-ink-muted)' }}>
                            {formatClockTimeSeconds(entry.timestamp)}
                          </span>
                        </div>
                        <code className="cake-mono env-activity-code">{entry.details}</code>
                        <div
                          className={
                            isBlocked ? 'env-activity-denied' : 'env-activity-phone-result'
                          }
                        >
                          {entry.result}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </section>
        </div>
      </div>

      <PairWorkerModal
        open={pairOpen}
        onClose={() => setPairOpen(false)}
        returnFocusRef={pairTriggerRef}
        pairingUpdate={pairingUpdate}
        onWorkerConfirmed={(worker) => {
          onWorkersChange((prev) => [worker, ...prev.filter((w) => w.id !== worker.id)]);
          void onRefreshWorkers();
        }}
      />
    </>
  );
}
