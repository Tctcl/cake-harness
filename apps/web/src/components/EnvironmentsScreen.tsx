import { Fragment, useEffect, useRef, useState } from 'react';
import type {
  AcpAgentId,
  DetectedAcpAgent,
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
  deleteDockerEnv,
  getHubDockerStatus,
  getWorkerPairing,
  installWorkerAcp,
  loginWorkerAcp,
  renameWorker,
  revokeWorker,
  setWorkerAcpProfile,
  startDockerEnv,
  stopDockerEnv,
  updateWorkerPermissions,
  type AcpLoginChallengeResult,
} from '../api/client.ts';
import { formatClockTimeSeconds, formatRelativeDate } from '../lib/format.ts';
import type { DesktopStatus, DesktopUpdateInfo } from '../types/desktop.d.ts';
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

const CLOUD_ENV_ACP_OPTIONS: { id: AcpAgentId; label: string }[] = [
  { id: 'opencode', label: 'OpenCode' },
  { id: 'claude', label: 'Claude Code (ACP)' },
  { id: 'gemini', label: 'Gemini CLI' },
];

function getAcpBadgeMeta(agent: DetectedAcpAgent): { label: string; className: string } {
  if (!agent.available) {
    return { label: 'Not installed', className: 'env-acp-badge env-acp-badge--missing' };
  }
  if (agent.authStatus === 'unauthenticated') {
    return { label: 'Sign in needed', className: 'env-acp-badge env-acp-badge--warn' };
  }
  return { label: 'Ready', className: 'env-acp-badge env-acp-badge--ready' };
}

function formatDockerStateLabel(state: WorkerRecord['dockerContainerState']): string {
  switch (state) {
    case 'running':
      return 'Running';
    case 'stopped':
      return 'Stopped';
    case 'creating':
      return 'Creating';
    case 'error':
      return 'Error';
    default:
      return 'Container';
  }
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
  const [cloudEnvOpen, setCloudEnvOpen] = useState(false);
  const [cloudEnvName, setCloudEnvName] = useState('sandbox-1');
  const [cloudEnvAcp, setCloudEnvAcp] = useState<Record<AcpAgentId, boolean>>({
    opencode: false,
    claude: false,
    gemini: false,
    agy: false,
    codex: false,
    copilot: false,
    grok: false,
  });
  const [dockerActionId, setDockerActionId] = useState<string | null>(null);
  const [confirmDeleteDockerId, setConfirmDeleteDockerId] = useState<string | null>(null);
  const [deleteDockerVolume, setDeleteDockerVolume] = useState(false);

  const [renamingWorkerId, setRenamingWorkerId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [savingRenameId, setSavingRenameId] = useState<string | null>(null);

  const [openAcpWorkers, setOpenAcpWorkers] = useState<Record<string, boolean>>({});
  const [installingAcpKey, setInstallingAcpKey] = useState<string | null>(null);
  const [loggingInAcpKey, setLoggingInAcpKey] = useState<string | null>(null);
  const [acpChallenges, setAcpChallenges] = useState<Record<string, AcpLoginChallengeResult>>({});
  const [copiedDeviceCodeKey, setCopiedDeviceCodeKey] = useState<string | null>(null);
  const [switchingProfileKey, setSwitchingProfileKey] = useState<string | null>(null);
  const [addingProfileKey, setAddingProfileKey] = useState<string | null>(null);
  const [newProfileDraft, setNewProfileDraft] = useState('');

  const desktop = typeof window !== 'undefined' ? window.cakeDesktop : undefined;
  const [desktopStatus, setDesktopStatus] = useState<DesktopStatus | null>(null);
  const [desktopUpdate, setDesktopUpdate] = useState<DesktopUpdateInfo | null>(null);
  const [checkingDesktopUpdate, setCheckingDesktopUpdate] = useState(false);
  const [installingDesktopUpdate, setInstallingDesktopUpdate] = useState(false);
  const [installingCliWorker, setInstallingCliWorker] = useState(false);
  const [desktopNotice, setDesktopNotice] = useState<string | null>(null);
  const [selectedDesktopFolder, setSelectedDesktopFolder] = useState<string | null>(null);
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
    const trimmedName = cloudEnvName.trim() || 'sandbox-1';
    if (creatingDocker || !dockerStatus?.dockerAvailable) {
      return;
    }
    const preinstallAcp = CLOUD_ENV_ACP_OPTIONS.filter((opt) => cloudEnvAcp[opt.id]).map(
      (opt) => opt.id,
    );
    setCreatingDocker(true);
    setError(null);
    try {
      const result = await createHubDockerSandbox({
        name: trimmedName,
        ...(preinstallAcp.length > 0 ? { preinstallAcp } : {}),
      });
      if (result.worker) {
        const createdWorker = result.worker;
        onWorkersChange((prev) => [
          createdWorker,
          ...prev.filter((w) => w.id !== createdWorker.id),
        ]);
      }
      setCloudEnvOpen(false);
      setCloudEnvName('sandbox-1');
      await onRefreshWorkers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create cloud environment.');
    } finally {
      setCreatingDocker(false);
    }
  };

  const handleStartDockerEnv = async (workerId: string): Promise<void> => {
    if (dockerActionId) return;
    setDockerActionId(workerId);
    setError(null);
    try {
      const result = await startDockerEnv(workerId);
      if (result.worker) {
        const updated = result.worker;
        onWorkersChange((prev) => prev.map((w) => (w.id === updated.id ? updated : w)));
      } else if (result.state) {
        const nextState = result.state;
        onWorkersChange((prev) =>
          prev.map((w) => (w.id === workerId ? { ...w, dockerContainerState: nextState } : w)),
        );
      }
      await onRefreshWorkers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start cloud environment.');
    } finally {
      setDockerActionId(null);
    }
  };

  const handleStopDockerEnv = async (workerId: string): Promise<void> => {
    if (dockerActionId) return;
    setDockerActionId(workerId);
    setError(null);
    try {
      const result = await stopDockerEnv(workerId);
      if (result.worker) {
        const updated = result.worker;
        onWorkersChange((prev) => prev.map((w) => (w.id === updated.id ? updated : w)));
      } else if (result.state) {
        const nextState = result.state;
        onWorkersChange((prev) =>
          prev.map((w) => (w.id === workerId ? { ...w, dockerContainerState: nextState } : w)),
        );
      }
      await onRefreshWorkers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not stop cloud environment.');
    } finally {
      setDockerActionId(null);
    }
  };

  const handleDeleteDockerEnv = async (workerId: string): Promise<void> => {
    if (dockerActionId) return;
    setDockerActionId(workerId);
    setError(null);
    try {
      await deleteDockerEnv(workerId, deleteDockerVolume);
      setConfirmDeleteDockerId(null);
      setDeleteDockerVolume(false);
      onWorkersChange((prev) => prev.filter((w) => w.id !== workerId));
      await onRefreshWorkers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete cloud environment.');
    } finally {
      setDockerActionId(null);
    }
  };

  const handleSaveRename = async (workerId: string): Promise<void> => {
    const trimmed = renameDraft.trim();
    if (!trimmed || savingRenameId) {
      return;
    }
    setSavingRenameId(workerId);
    setError(null);
    try {
      const updated = await renameWorker(workerId, trimmed);
      onWorkersChange((prev) => prev.map((w) => (w.id === updated.id ? updated : w)));
      setRenamingWorkerId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not rename worker.');
    } finally {
      setSavingRenameId(null);
    }
  };

  const handleInstallAcp = async (workerId: string, agentId: AcpAgentId): Promise<void> => {
    const key = `${workerId}:${agentId}`;
    if (installingAcpKey) return;
    setInstallingAcpKey(key);
    setError(null);
    try {
      const result = await installWorkerAcp(workerId, agentId);
      if (!result.ok) {
        setError(result.error || `Could not install ${agentId}.`);
      } else {
        await onRefreshWorkers();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : `Could not install ${agentId}.`);
    } finally {
      setInstallingAcpKey(null);
    }
  };

  const handleLoginAcp = async (
    workerId: string,
    agentId: AcpAgentId,
    profile?: string,
  ): Promise<void> => {
    const key = `${workerId}:${agentId}`;
    if (loggingInAcpKey) return;
    setLoggingInAcpKey(key);
    setError(null);
    try {
      const challenge = await loginWorkerAcp(workerId, agentId, profile);
      setAcpChallenges((prev) => ({ ...prev, [key]: challenge }));
      if (!challenge.ok && challenge.error && !challenge.authUrl && !challenge.deviceCode) {
        setError(challenge.error);
      }
      if (challenge.status === 'authenticated') {
        await onRefreshWorkers();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : `Could not sign in to ${agentId}.`);
    } finally {
      setLoggingInAcpKey(null);
    }
  };

  const handleSelectAcpProfile = async (
    workerId: string,
    agentId: AcpAgentId,
    profile: string,
    create = false,
  ): Promise<void> => {
    const key = `${workerId}:${agentId}`;
    const trimmed = profile.trim();
    if (!trimmed || switchingProfileKey) return;
    setSwitchingProfileKey(key);
    setError(null);
    try {
      const res = await setWorkerAcpProfile(workerId, agentId, trimmed, create || undefined);
      if (res.worker) {
        const updated = res.worker;
        onWorkersChange((prev) => prev.map((w) => (w.id === updated.id ? updated : w)));
      } else if (res.acpAgents) {
        const nextAgents = res.acpAgents;
        onWorkersChange((prev) =>
          prev.map((w) => (w.id === workerId ? { ...w, acpAgents: nextAgents } : w)),
        );
      }
      setAddingProfileKey(null);
      setNewProfileDraft('');
      await onRefreshWorkers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update ACP profile.');
    } finally {
      setSwitchingProfileKey(null);
    }
  };

  const handleCopyDeviceCode = async (key: string, code: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedDeviceCodeKey(key);
      window.setTimeout(() => {
        setCopiedDeviceCodeKey((curr) => (curr === key ? null : curr));
      }, 2000);
    } catch {
      setError(`Copy device code: ${code}`);
    }
  };

  const handlePickDesktopFolder = async (): Promise<void> => {
    if (!desktop?.pickFolder) {
      return;
    }
    setError(null);
    try {
      const picked = await desktop.pickFolder();
      if (picked) {
        setSelectedDesktopFolder(picked);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open folder picker.');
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
          ...(selectedDesktopFolder ? { rootPath: selectedDesktopFolder } : {}),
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

  const renderDockerControls = (worker: WorkerRecord) => {
    if (worker.kind !== 'docker') {
      return null;
    }
    const isBusy = dockerActionId === worker.id;
    const isRunning =
      worker.dockerContainerState === 'running' ||
      (worker.dockerContainerState == null && worker.status === 'online');
    const isConfirmingDelete = confirmDeleteDockerId === worker.id;

    return (
      <div className="env-docker-controls">
        {worker.dockerContainerState && (
          <span
            className={
              isRunning
                ? 'env-docker-state env-docker-state--running'
                : 'env-docker-state'
            }
          >
            {formatDockerStateLabel(worker.dockerContainerState)}
          </span>
        )}
        {isRunning ? (
          <button
            type="button"
            className="cake-btn cake-btn--sm"
            disabled={isBusy}
            onClick={() => {
              void handleStopDockerEnv(worker.id);
            }}
          >
            {isBusy ? 'Stopping…' : 'Stop'}
          </button>
        ) : (
          <button
            type="button"
            className="cake-btn cake-btn--sm"
            disabled={isBusy}
            onClick={() => {
              void handleStartDockerEnv(worker.id);
            }}
          >
            {isBusy ? 'Starting…' : 'Start'}
          </button>
        )}
        {isConfirmingDelete ? (
          <div className="env-docker-delete-confirm">
            <label className="env-docker-volume-check">
              <input
                type="checkbox"
                checked={deleteDockerVolume}
                disabled={isBusy}
                onChange={(e) => setDeleteDockerVolume(e.target.checked)}
              />
              <span>Delete volume</span>
            </label>
            <button
              type="button"
              className="cake-btn cake-btn--sm cake-btn--danger"
              disabled={isBusy}
              onClick={() => {
                void handleDeleteDockerEnv(worker.id);
              }}
            >
              {isBusy ? 'Deleting…' : 'Confirm delete'}
            </button>
            <button
              type="button"
              className="cake-btn cake-btn--sm"
              disabled={isBusy}
              onClick={() => {
                setConfirmDeleteDockerId(null);
                setDeleteDockerVolume(false);
              }}
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="cake-btn cake-btn--sm cake-btn--danger"
            disabled={isBusy}
            onClick={() => {
              setConfirmDeleteDockerId(worker.id);
              setDeleteDockerVolume(false);
            }}
          >
            Delete
          </button>
        )}
      </div>
    );
  };

  const renderWorkerNameControl = (worker: WorkerRecord) => {
    if (renamingWorkerId === worker.id) {
      const isSaving = savingRenameId === worker.id;
      return (
        <div className="env-rename-form">
          <input
            type="text"
            className="cake-input env-rename-input"
            aria-label={`Rename ${worker.name}`}
            value={renameDraft}
            disabled={isSaving}
            autoFocus
            onChange={(e) => setRenameDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && renameDraft.trim()) {
                e.preventDefault();
                void handleSaveRename(worker.id);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setRenamingWorkerId(null);
              }
            }}
          />
          <button
            type="button"
            className="cake-btn cake-btn--primary cake-btn--sm"
            disabled={isSaving || !renameDraft.trim()}
            onClick={() => {
              void handleSaveRename(worker.id);
            }}
          >
            {isSaving ? 'Saving…' : 'Save'}
          </button>
          <button
            type="button"
            className="cake-btn cake-btn--sm"
            disabled={isSaving}
            onClick={() => setRenamingWorkerId(null)}
          >
            Cancel
          </button>
        </div>
      );
    }

    return (
      <div className="env-worker-name-row">
        <span className="env-worker-name">{worker.name}</span>
        <button
          type="button"
          className="env-inline-link-btn"
          onClick={() => {
            setRenamingWorkerId(worker.id);
            setRenameDraft(worker.name);
          }}
        >
          Rename
        </button>
      </div>
    );
  };

  const renderAcpDrawer = (worker: WorkerRecord) => {
    if (worker.status !== 'online') {
      return null;
    }
    return (
      <div className="env-acp-panel">
        <div className="env-acp-panel__header">
          <span className="env-acp-panel__title">ACP &amp; Subscriptions</span>
          <span className="env-acp-panel__hint">
            Install CLI agents, sign in directly with your provider, or rotate account profiles.
          </span>
        </div>

        {worker.acpAgents.length === 0 ? (
          <p className="settings-row__desc" style={{ margin: 0 }}>
            No ACP agents reported by this worker yet.
          </p>
        ) : (
          <div className="env-acp-list">
            {worker.acpAgents.map((agent) => {
              const key = `${worker.id}:${agent.id}`;
              const badge = getAcpBadgeMeta(agent);
              const isInstalling = installingAcpKey === key;
              const isLoggingIn = loggingInAcpKey === key;
              const isSwitchingProfile = switchingProfileKey === key;
              const isAddingProfile = addingProfileKey === key;
              const challenge = acpChallenges[key];
              const profileList = Array.from(
                new Set([
                  ...(agent.profiles ?? []),
                  agent.activeProfile ?? 'default',
                ].filter(Boolean)),
              );
              const currentProfile = agent.activeProfile ?? profileList[0] ?? 'default';

              return (
                <div key={agent.id} className="env-acp-row">
                  <div className="env-acp-row__main">
                    <div className="env-acp-row__identity">
                      <span className="env-acp-row__name">{agent.label}</span>
                      <span className={badge.className}>{badge.label}</span>
                      {agent.authHint && (
                        <span className="env-acp-row__note">{agent.authHint}</span>
                      )}
                    </div>

                    <div className="env-acp-row__controls">
                      {!agent.available && agent.installable && (
                        <button
                          type="button"
                          className="cake-btn cake-btn--primary cake-btn--sm"
                          disabled={isInstalling}
                          onClick={() => {
                            void handleInstallAcp(worker.id, agent.id);
                          }}
                        >
                          {isInstalling ? 'Installing…' : 'Install'}
                        </button>
                      )}

                      {agent.available && (
                        <>
                          <div className="env-acp-profile-group">
                            <select
                              aria-label={`${agent.label} profile`}
                              className="cake-select env-acp-profile-select"
                              value={currentProfile}
                              disabled={isSwitchingProfile}
                              onChange={(e) => {
                                void handleSelectAcpProfile(worker.id, agent.id, e.target.value);
                              }}
                            >
                              {profileList.map((profileName) => (
                                <option key={profileName} value={profileName}>
                                  {profileName}
                                </option>
                              ))}
                            </select>

                            {isAddingProfile ? (
                              <span className="env-acp-add-profile">
                                <input
                                  type="text"
                                  className="cake-input env-acp-profile-input"
                                  placeholder="work-2"
                                  aria-label="New profile name"
                                  value={newProfileDraft}
                                  disabled={isSwitchingProfile}
                                  autoFocus
                                  onChange={(e) => setNewProfileDraft(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' && newProfileDraft.trim()) {
                                      e.preventDefault();
                                      void handleSelectAcpProfile(
                                        worker.id,
                                        agent.id,
                                        newProfileDraft,
                                        true,
                                      );
                                    } else if (e.key === 'Escape') {
                                      e.preventDefault();
                                      setAddingProfileKey(null);
                                      setNewProfileDraft('');
                                    }
                                  }}
                                />
                                <button
                                  type="button"
                                  className="cake-btn cake-btn--primary cake-btn--sm"
                                  disabled={isSwitchingProfile || !newProfileDraft.trim()}
                                  onClick={() => {
                                    void handleSelectAcpProfile(
                                      worker.id,
                                      agent.id,
                                      newProfileDraft,
                                      true,
                                    );
                                  }}
                                >
                                  Add
                                </button>
                                <button
                                  type="button"
                                  className="cake-btn cake-btn--sm"
                                  disabled={isSwitchingProfile}
                                  onClick={() => {
                                    setAddingProfileKey(null);
                                    setNewProfileDraft('');
                                  }}
                                >
                                  Cancel
                                </button>
                              </span>
                            ) : (
                              <button
                                type="button"
                                className="cake-btn cake-btn--sm"
                                onClick={() => {
                                  setAddingProfileKey(key);
                                  setNewProfileDraft('');
                                }}
                              >
                                + Profile
                              </button>
                            )}
                          </div>

                          <button
                            type="button"
                            className="cake-btn cake-btn--sm"
                            disabled={isLoggingIn}
                            onClick={() => {
                              void handleLoginAcp(worker.id, agent.id, currentProfile);
                            }}
                          >
                            {isLoggingIn ? 'Starting…' : 'Sign in'}
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {challenge && (
                    <div className="env-acp-challenge">
                      {challenge.status === 'authenticated' && !challenge.authUrl && !challenge.deviceCode && (
                        <span className="env-acp-challenge__ok">
                          Signed in on profile <code className="cake-mono">{challenge.profile}</code>.
                        </span>
                      )}
                      {challenge.authUrl && (
                        <a
                          href={challenge.authUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="cake-btn cake-btn--primary cake-btn--sm"
                        >
                          Open sign-in page
                        </a>
                      )}
                      {challenge.deviceCode && (
                        <span className="env-acp-device-group">
                          <span className="env-acp-device-label">Code:</span>
                          <code className="cake-mono env-acp-device-code">
                            {challenge.deviceCode}
                          </code>
                          <button
                            type="button"
                            className="cake-btn cake-btn--sm"
                            onClick={() => {
                              void handleCopyDeviceCode(key, challenge.deviceCode!);
                            }}
                          >
                            {copiedDeviceCodeKey === key ? 'Copied' : 'Copy code'}
                          </button>
                        </span>
                      )}
                      {challenge.error && (
                        <span className="env-acp-challenge__err">{challenge.error}</span>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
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
          {dockerStatus && dockerStatus.canUseHubDocker && dockerStatus.enabled && (
            <button
              type="button"
              className="cake-btn"
              disabled={!dockerStatus.dockerAvailable || creatingDocker}
              title={
                dockerStatus.dockerAvailable
                  ? 'Create an isolated cloud sandbox container on the Hub'
                  : 'Docker daemon is not available on the Hub'
              }
              onClick={() => setCloudEnvOpen((prev) => !prev)}
            >
              <PlusIcon size={15} />
              <span>New cloud env</span>
            </button>
          )}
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

          {cloudEnvOpen && dockerStatus && dockerStatus.canUseHubDocker && dockerStatus.enabled && (
            <section className="env-cloud-form-card" aria-label="Create cloud environment">
              <div className="env-cloud-form-card__header">
                <h2 className="env-cloud-form-card__title">New cloud environment</h2>
                <span className="settings-row__desc">
                  Runs an isolated Docker workspace container directly on the Hub.
                </span>
              </div>

              <div className="env-cloud-form-grid">
                <div className="auth-field">
                  <label htmlFor="cloud-env-name-input" className="auth-field__label">
                    Name
                  </label>
                  <input
                    id="cloud-env-name-input"
                    type="text"
                    className="cake-input"
                    placeholder="sandbox-1"
                    value={cloudEnvName}
                    disabled={creatingDocker}
                    onChange={(e) => setCloudEnvName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && cloudEnvName.trim()) {
                        e.preventDefault();
                        void handleCreateDockerSandbox();
                      }
                    }}
                  />
                </div>

                <div className="auth-field">
                  <span className="auth-field__label">Pre-install ACP CLIs (optional)</span>
                  <div className="env-cloud-acp-checks">
                    {CLOUD_ENV_ACP_OPTIONS.map((opt) => (
                      <label key={opt.id} className="env-cloud-acp-check">
                        <input
                          type="checkbox"
                          checked={cloudEnvAcp[opt.id]}
                          disabled={creatingDocker}
                          onChange={(e) =>
                            setCloudEnvAcp((prev) => ({
                              ...prev,
                              [opt.id]: e.target.checked,
                            }))
                          }
                        />
                        <span>{opt.label}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>

              <div className="env-cloud-form-actions">
                <button
                  type="button"
                  className="cake-btn cake-btn--sm"
                  disabled={creatingDocker}
                  onClick={() => setCloudEnvOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="cake-btn cake-btn--primary cake-btn--sm"
                  disabled={creatingDocker || !dockerStatus.dockerAvailable || !cloudEnvName.trim()}
                  onClick={() => {
                    void handleCreateDockerSandbox();
                  }}
                >
                  {creatingDocker ? 'Creating…' : 'Create cloud env'}
                </button>
              </div>
            </section>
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
                    {selectedDesktopFolder && (
                      <span>
                        Folder: <code className="cake-mono">{selectedDesktopFolder}</code>
                      </span>
                    )}
                    {desktopNotice && <span>{desktopNotice}</span>}
                  </div>
                </div>
              </div>
              <div className="env-desktop-card__actions">
                {desktop.pickFolder && (
                  <button
                    type="button"
                    className="cake-btn cake-btn--sm"
                    disabled={pairingDesktop}
                    onClick={() => {
                      void handlePickDesktopFolder();
                    }}
                  >
                    Choose folder
                  </button>
                )}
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
                {desktop.installCliWorker && (
                  <button
                    type="button"
                    className="cake-btn cake-btn--sm"
                    disabled={installingCliWorker}
                    onClick={() => {
                      if (!desktop.installCliWorker || installingCliWorker) return;
                      setInstallingCliWorker(true);
                      setError(null);
                      setDesktopNotice(null);
                      void desktop
                        .installCliWorker()
                        .then((res) => {
                          if (res.ok) {
                            setDesktopNotice(
                              res.binDir
                                ? `CLI worker installed (${res.binDir})`
                                : 'CLI worker installed on PATH.',
                            );
                          } else {
                            setError(res.error ?? 'Could not install CLI worker.');
                          }
                        })
                        .catch((err: unknown) => {
                          setError(err instanceof Error ? err.message : 'Could not install CLI worker.');
                        })
                        .finally(() => setInstallingCliWorker(false));
                    }}
                  >
                    {installingCliWorker ? 'Installing CLI…' : 'Install CLI worker'}
                  </button>
                )}
                {desktop.checkForUpdates &&
                  (desktopUpdate?.updateAvailable && desktop.installUpdate ? (
                    <button
                      type="button"
                      className="cake-btn cake-btn--primary cake-btn--sm"
                      disabled={installingDesktopUpdate}
                      onClick={() => {
                        if (!desktop.installUpdate || installingDesktopUpdate) return;
                        setInstallingDesktopUpdate(true);
                        setError(null);
                        void desktop
                          .installUpdate()
                          .then((res) => {
                            if (res.ok) {
                              setDesktopNotice(`Launching installer for v${desktopUpdate.latestVersion}…`);
                            } else {
                              setError(res.error ?? 'Update failed.');
                            }
                          })
                          .catch((err: unknown) => {
                            setError(err instanceof Error ? err.message : 'Update failed.');
                          })
                          .finally(() => setInstallingDesktopUpdate(false));
                      }}
                    >
                      {installingDesktopUpdate
                        ? 'Updating…'
                        : `Install v${desktopUpdate.latestVersion}`}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="cake-btn cake-btn--sm"
                      disabled={checkingDesktopUpdate}
                      onClick={() => {
                        if (!desktop.checkForUpdates || checkingDesktopUpdate) return;
                        setCheckingDesktopUpdate(true);
                        setError(null);
                        setDesktopNotice(null);
                        void desktop
                          .checkForUpdates()
                          .then((info) => {
                            setDesktopUpdate(info);
                            if (!info.updateAvailable) {
                              setDesktopNotice(`Up to date (v${info.currentVersion})`);
                            }
                          })
                          .catch((err: unknown) => {
                            setError(err instanceof Error ? err.message : 'Update check failed.');
                          })
                          .finally(() => setCheckingDesktopUpdate(false));
                      }}
                    >
                      {checkingDesktopUpdate ? 'Checking…' : 'Check updates'}
                    </button>
                  ))}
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
                      const acpOpen = Boolean(openAcpWorkers[worker.id]);
                      return (
                        <Fragment key={worker.id}>
                          <tr>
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
                                  {renderWorkerNameControl(worker)}
                                  <div className="env-worker-sub">{formatWorkerSubtitle(worker)}</div>
                                  {bridged && <div className="env-badges">{bridged}</div>}
                                  <div className="env-worker-sub-actions">
                                    {worker.status === 'online' && (
                                      <button
                                        type="button"
                                        className="cake-btn cake-btn--sm"
                                        aria-expanded={acpOpen}
                                        onClick={() =>
                                          setOpenAcpWorkers((prev) => ({
                                            ...prev,
                                            [worker.id]: !prev[worker.id],
                                          }))
                                        }
                                      >
                                        <span>ACP &amp; Subscriptions</span>
                                        <span
                                          className={
                                            acpOpen
                                              ? 'env-card__chevron env-card__chevron--open'
                                              : 'env-card__chevron'
                                          }
                                        >
                                          <ChevronIcon size={14} />
                                        </span>
                                      </button>
                                    )}
                                    {renderDockerControls(worker)}
                                  </div>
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
                          {acpOpen && worker.status === 'online' && (
                            <tr className="env-acp-table-row">
                              <td colSpan={9}>{renderAcpDrawer(worker)}</td>
                            </tr>
                          )}
                        </Fragment>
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
                          <div className="env-card__row">
                            <span>Name</span>
                            {renderWorkerNameControl(worker)}
                          </div>
                          {worker.kind === 'docker' && (
                            <div className="env-card__row">
                              <span>Container</span>
                              {renderDockerControls(worker)}
                            </div>
                          )}
                          {CAPABILITIES.map((cap) => (
                            <div key={cap.key} className="env-card__row">
                              <span>{cap.label}</span>
                              {renderPermissionControl(worker, cap, true)}
                            </div>
                          ))}
                          {worker.status === 'online' && (
                            <div className="env-card__acp-wrap">{renderAcpDrawer(worker)}</div>
                          )}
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

          {dockerStatus && dockerStatus.canUseHubDocker && dockerStatus.enabled && !dockerStatus.dockerAvailable && (
            <section aria-label="Hub Docker" className="env-docker-section">
              <div className="settings-row">
                <div>
                  <div className="settings-row__label">Hub cloud environments</div>
                  <div className="settings-row__desc">
                    Enabled for your account, but Docker is not available on the Hub
                  </div>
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
