import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CheckRunResult,
  DiffFileSummary,
  DiffHunk,
  SecondOpinionReviewResult,
  ShadowSnapshotRecord,
  ThreadChangesResponse,
  ThreadRecord,
  WorkerRecord,
} from '@cake/shared';
import {
  commitThreadChanges,
  generateCommitMessage,
  getThreadChanges,
  requestSecondOpinionReview,
  restoreThreadSnapshot,
  revertChangedFile,
  revertChangedHunk,
  runThreadChecks,
  takeThreadSnapshot,
} from '../api/client.ts';
import { formatRelativeDate } from '../lib/format.ts';
import { ChevronIcon, CloseIcon, RevertIcon } from './NavIcons.tsx';

export interface ChangesScreenProps {
  activeThread: ThreadRecord | null;
  threads: ThreadRecord[];
  workers: WorkerRecord[];
  onSelectThread: (threadId: string) => void;
  onBackToChat?: (() => void) | undefined;
  onChecksCompleted?: (() => void) | undefined;
  onChangesUpdated?: ((threadId: string, changedFilesCount: number) => void) | undefined;
  onThreadRewound?: ((threadId: string, rewindToSeq: number) => void) | undefined;
  onReviewCreated?: ((result: SecondOpinionReviewResult) => void) | undefined;
  onVerifyApp?: ((thread: ThreadRecord) => Promise<void>) | undefined;
}

function getFileBasename(filePath: string): string {
  const parts = filePath.split(/[/\\]/);
  return parts[parts.length - 1] || filePath;
}

function getCheckCommandStorageKey(thread: ThreadRecord | null): string | null {
  if (!thread) return null;
  return thread.projectId
    ? `cake:check-cmd:project:${thread.projectId}`
    : `cake:check-cmd:thread:${thread.id}`;
}

function formatHunkRange(hunk: DiffHunk): string {
  const start = hunk.newLines > 0 ? hunk.newStart : hunk.oldStart;
  const count = hunk.newLines > 0 ? hunk.newLines : hunk.oldLines;
  if (count <= 1) {
    return `Line ${start}`;
  }
  return `Lines ${start} to ${start + count - 1}`;
}

function formatCheckSeconds(durationMs: number): string {
  const sec = Math.max(0.1, durationMs / 1000);
  return sec >= 10 ? `${Math.round(sec)}s` : `${sec.toFixed(1)}s`;
}

function formatFileCounts(added: number, removed: number) {
  return (
    <span className="changes-counts cake-mono">
      {(added > 0 || removed === 0) && (
        <span className="changes-counts__add">+{added}</span>
      )}
      {added > 0 && removed > 0 && ' '}
      {removed > 0 && <span className="changes-counts__del">-{removed}</span>}
    </span>
  );
}

interface CheckStatusLineProps {
  lastCheck: CheckRunResult | null;
  runningChecks: boolean;
  outputOpen: boolean;
  onToggleOutput: () => void;
}

function CheckStatusLine({
  lastCheck,
  runningChecks,
  outputOpen,
  onToggleOutput,
}: CheckStatusLineProps) {
  if (runningChecks) {
    return <span className="changes-check-status">Running checks…</span>;
  }
  if (!lastCheck) {
    return (
      <span className="changes-check-status">Checks not run since the last change</span>
    );
  }
  const hasOutput = lastCheck.output.trim().length > 0;
  return (
    <span className="changes-check-status">
      <span
        className={
          lastCheck.passed
            ? 'changes-check-status__pass'
            : 'changes-check-status__fail'
        }
      >
        {lastCheck.passed
          ? `Checks passed (${formatCheckSeconds(lastCheck.durationMs)})`
          : `Checks failed (exit ${lastCheck.exitCode})`}
      </span>
      {hasOutput && (
        <button
          type="button"
          className="changes-check-toggle"
          aria-expanded={outputOpen}
          onClick={onToggleOutput}
        >
          {outputOpen ? 'Hide output' : 'Show output'}
        </button>
      )}
    </span>
  );
}

interface ChangesRailProps {
  files: DiffFileSummary[];
  snapshots: ShadowSnapshotRecord[];
  selectedFilePath: string | null;
  previewSha: string | null;
  onSelectFile: (filePath: string, index: number) => void;
  onPreviewTurn: (snap: ShadowSnapshotRecord | null) => void;
  confirmRestoreSha: string | null;
  restoringSha: string | null;
  takingSnapshot: boolean;
  canMutate: boolean;
  onRequestRestore: (sha: string | null) => void;
  onConfirmRestore: (sha: string, rewindToSeq?: number) => void;
  onTakeSnapshot: () => void;
}

function ChangesRail({
  files,
  snapshots,
  selectedFilePath,
  previewSha,
  onSelectFile,
  onPreviewTurn,
  confirmRestoreSha,
  restoringSha,
  takingSnapshot,
  canMutate,
  onRequestRestore,
  onConfirmRestore,
  onTakeSnapshot,
}: ChangesRailProps) {
  const latestTurnNum = snapshots[0]?.turnNumber;
  const currentTurnTitle =
    latestTurnNum !== null && latestTurnNum !== undefined
      ? `Turn ${latestTurnNum + 1}`
      : 'Current state';

  return (
    <div className="changes-rail-inner">
      <div className="changes-rail-section">
        <h2 className="changes-rail-heading">Changed files</h2>
        {files.length === 0 ? (
          <div className="changes-rail-empty">No changed files</div>
        ) : (
          <div className="changes-file-list">
            {files.map((file, idx) => {
              const isSelected = selectedFilePath
                ? selectedFilePath === file.path
                : idx === 0;
              return (
                <button
                  key={file.path}
                  type="button"
                  title={file.path}
                  className={
                    isSelected
                      ? 'changes-file-item changes-file-item--active'
                      : 'changes-file-item'
                  }
                  onClick={() => onSelectFile(file.path, idx)}
                >
                  <span className="changes-file-item__status cake-mono">
                    {file.status}
                  </span>
                  <span className="changes-file-item__name">
                    {getFileBasename(file.path)}
                  </span>
                  {formatFileCounts(file.added, file.removed)}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="changes-rail-section">
        <div className="changes-rail-heading-row">
          <h2 className="changes-rail-heading">Turns</h2>
          <button
            type="button"
            className="cake-btn cake-btn--sm changes-snapshot-btn"
            disabled={!canMutate || takingSnapshot}
            onClick={onTakeSnapshot}
          >
            {takingSnapshot ? 'Saving…' : 'Save point'}
          </button>
        </div>

        <div className="changes-turn-list">
          <div
            className={
              previewSha === null
                ? 'changes-turn-row changes-turn-row--previewing'
                : 'changes-turn-row'
            }
          >
            <button
              type="button"
              className="changes-turn-preview-btn"
              onClick={() => onPreviewTurn(null)}
            >
              <span
                className="changes-turn-dot changes-turn-dot--current"
                aria-hidden="true"
              />
              <span className="changes-turn-meta">
                <span className="changes-turn-title">{currentTurnTitle}</span>
                <span className="changes-turn-sub">
                  Now, {files.length} {files.length === 1 ? 'file' : 'files'}
                </span>
              </span>
            </button>
          </div>

          {snapshots.map((snap) => {
            const title =
              snap.label ||
              (snap.turnNumber !== null
                ? `Turn ${snap.turnNumber}`
                : snap.sha.slice(0, 7));
            const isConfirming = confirmRestoreSha === snap.sha;
            const isRestoring = restoringSha === snap.sha;
            const isPreviewing = previewSha === snap.sha;
            const relDate = formatRelativeDate(snap.createdAt) || 'Earlier';
            const hasEventSeq = snap.eventSeq !== null && snap.eventSeq !== undefined;

            return (
              <div
                key={snap.sha}
                className={[
                  'changes-turn-row',
                  isConfirming ? 'changes-turn-row--confirming' : '',
                  isPreviewing ? 'changes-turn-row--previewing' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                <div className="changes-turn-row__top">
                  <button
                    type="button"
                    className="changes-turn-preview-btn"
                    title={
                      isPreviewing
                        ? 'Showing diff since this turn (click to return to latest)'
                        : `Preview diff since ${title}`
                    }
                    onClick={() => onPreviewTurn(isPreviewing ? null : snap)}
                  >
                    <span className="changes-turn-dot" aria-hidden="true" />
                    <span className="changes-turn-meta">
                      <span className="changes-turn-title">{title}</span>
                      <span className="changes-turn-sub">
                        {relDate}, {snap.changedFilesCount}{' '}
                        {snap.changedFilesCount === 1 ? 'file' : 'files'}
                      </span>
                    </span>
                  </button>
                  {!isConfirming && (
                    <button
                      type="button"
                      className="cake-btn cake-btn--sm changes-restore-btn"
                      disabled={!canMutate || restoringSha !== null}
                      onClick={() => onRequestRestore(snap.sha)}
                    >
                      {isRestoring ? 'Restoring…' : 'Restore'}
                    </button>
                  )}
                </div>

                {isConfirming && (
                  <div className="changes-turn-confirm-choices">
                    {hasEventSeq ? (
                      <>
                        <button
                          type="button"
                          className="cake-btn cake-btn--sm"
                          disabled={!canMutate || isRestoring}
                          onClick={() => onConfirmRestore(snap.sha)}
                        >
                          {isRestoring ? 'Restoring…' : 'Restore files only'}
                        </button>
                        <button
                          type="button"
                          className="cake-btn cake-btn--primary cake-btn--sm"
                          disabled={!canMutate || isRestoring}
                          onClick={() => onConfirmRestore(snap.sha, snap.eventSeq!)}
                        >
                          {isRestoring ? 'Restoring…' : 'Restore files & rewind chat'}
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="cake-btn cake-btn--primary cake-btn--sm"
                        disabled={!canMutate || isRestoring}
                        onClick={() => onConfirmRestore(snap.sha)}
                      >
                        {isRestoring ? 'Restoring…' : 'Confirm'}
                      </button>
                    )}
                    <button
                      type="button"
                      className="cake-btn cake-btn--sm"
                      disabled={isRestoring}
                      onClick={() => onRequestRestore(null)}
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <p className="changes-turn-note">
          Restoring saves where you are now first, so you can come back.
        </p>
      </div>
    </div>
  );
}

export function ChangesScreen({
  activeThread,
  threads,
  workers,
  onSelectThread,
  onBackToChat,
  onChecksCompleted,
  onChangesUpdated,
  onThreadRewound,
  onReviewCreated,
  onVerifyApp,
}: ChangesScreenProps) {
  const [changesData, setChangesData] = useState<ThreadChangesResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [previewTurn, setPreviewTurn] = useState<{ sha: string; label: string } | null>(null);
  const [checkCommand, setCheckCommand] = useState('');

  const [runningChecks, setRunningChecks] = useState(false);
  const [requestingReview, setRequestingReview] = useState(false);
  const [startingVerify, setStartingVerify] = useState(false);
  const [checkOutputOpen, setCheckOutputOpen] = useState(false);

  const [revertingFile, setRevertingFile] = useState<string | null>(null);
  const [confirmRevertFile, setConfirmRevertFile] = useState<string | null>(null);
  const [confirmRevertHunkKey, setConfirmRevertHunkKey] = useState<string | null>(null);
  const [revertingHunkKey, setRevertingHunkKey] = useState<string | null>(null);

  const [confirmRestoreSha, setConfirmRestoreSha] = useState<string | null>(null);
  const [restoringSha, setRestoringSha] = useState<string | null>(null);
  const [takingSnapshot, setTakingSnapshot] = useState(false);

  const [commitOpen, setCommitOpen] = useState(false);
  const [commitMessage, setCommitMessage] = useState('');
  const [generatingMessage, setGeneratingMessage] = useState(false);
  const [selectedCommitFiles, setSelectedCommitFiles] = useState<Record<string, boolean>>({});
  const [committing, setCommitting] = useState(false);
  const [commitSuccess, setCommitSuccess] = useState<{ sha: string; summary: string } | null>(
    null,
  );
  const [commitError, setCommitError] = useState<string | null>(null);

  const commitTriggerRef = useRef<HTMLButtonElement | null>(null);
  const commitPhoneTriggerRef = useRef<HTMLButtonElement | null>(null);
  const commitInputRef = useRef<HTMLInputElement | null>(null);
  const fileSectionRefs = useRef<Record<string, HTMLElement | null>>({});

  const threadsWithWorkers = useMemo(
    () => threads.filter((t) => t.environmentId !== null),
    [threads],
  );

  const activeWorker = useMemo(() => {
    if (!activeThread?.environmentId) {
      return undefined;
    }
    return workers.find((w) => w.id === activeThread.environmentId);
  }, [activeThread?.environmentId, workers]);

  const envLabel =
    activeWorker?.name ??
    changesData?.workerName ??
    activeThread?.environmentLabel ??
    'No environment';

  const isWorkerOnline = Boolean(
    activeThread?.environmentId &&
      (activeWorker ? activeWorker.status === 'online' : changesData?.online),
  );

  const fetchChanges = useCallback(
    async (
      threadId: string,
      showLoadingSpinner = true,
      baseSha?: string,
    ): Promise<void> => {
      if (showLoadingSpinner) {
        setLoading(true);
      } else {
        setRefreshing(true);
      }
      setError(null);
      try {
        const res = await getThreadChanges(threadId, baseSha);
        setChangesData(res);
        if (!baseSha) {
          onChangesUpdated?.(threadId, res.diff.files.length);
        }
        setSelectedFilePath((prev) => {
          if (prev && res.diff.files.some((f) => f.path === prev)) {
            return prev;
          }
          return res.diff.files[0]?.path ?? null;
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not load changes.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [onChangesUpdated],
  );

  const checkCommandStorageKey = useMemo(
    () => getCheckCommandStorageKey(activeThread),
    [activeThread?.id, activeThread?.projectId],
  );

  useEffect(() => {
    if (!checkCommandStorageKey) {
      setCheckCommand('');
      return;
    }
    try {
      setCheckCommand(window.localStorage.getItem(checkCommandStorageKey) ?? '');
    } catch {
      setCheckCommand('');
    }
  }, [checkCommandStorageKey]);

  const handleCheckCommandChange = (nextValue: string): void => {
    setCheckCommand(nextValue);
    if (!checkCommandStorageKey) {
      return;
    }
    try {
      if (nextValue.trim()) {
        window.localStorage.setItem(checkCommandStorageKey, nextValue);
      } else {
        window.localStorage.removeItem(checkCommandStorageKey);
      }
    } catch {
      // Ignore storage quota / privacy mode errors.
    }
  };

  useEffect(() => {
    setConfirmRevertFile(null);
    setConfirmRevertHunkKey(null);
    setConfirmRestoreSha(null);
    setPreviewTurn(null);
    setCheckOutputOpen(false);
    setCommitOpen(false);
    setCommitSuccess(null);
    setCommitError(null);

    if (!activeThread || !activeThread.environmentId) {
      setChangesData(null);
      setError(null);
      setLoading(false);
      return;
    }

    void fetchChanges(activeThread.id, true);
  }, [activeThread?.id, activeThread?.environmentId, activeWorker?.status, fetchChanges]);

  useEffect(() => {
    if (!commitOpen) {
      return;
    }
    const handleKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !committing) {
        e.preventDefault();
        setCommitOpen(false);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [commitOpen, committing]);

  const wasCommitOpenRef = useRef(false);
  useEffect(() => {
    if (commitOpen) {
      wasCommitOpenRef.current = true;
      window.requestAnimationFrame(() => {
        commitInputRef.current?.focus();
      });
    } else if (wasCommitOpenRef.current) {
      wasCommitOpenRef.current = false;
      const desktopBtn = commitTriggerRef.current;
      if (desktopBtn && desktopBtn.offsetParent !== null) {
        desktopBtn.focus();
      } else {
        commitPhoneTriggerRef.current?.focus();
      }
    }
  }, [commitOpen]);

  const files = changesData?.diff.files ?? [];
  const snapshots = changesData?.snapshots ?? [];
  const lastCheck = changesData?.lastCheck ?? null;
  const effectiveOnline = Boolean(
    activeThread?.environmentId && (changesData ? changesData.online : isWorkerOnline),
  );
  const canOperate = Boolean(activeThread?.environmentId && effectiveOnline && !loading);
  const canCommit = Boolean(canOperate && files.length > 0 && !committing);

  const handleSelectFile = (filePath: string, index: number): void => {
    setSelectedFilePath(filePath);
    setDrawerOpen(false);
    const el = fileSectionRefs.current[`file-${index}`];
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const handlePreviewTurn = (snap: ShadowSnapshotRecord | null): void => {
    if (!activeThread) {
      return;
    }
    if (!snap) {
      setPreviewTurn(null);
      void fetchChanges(activeThread.id, true);
      return;
    }
    const label =
      snap.label ||
      (snap.turnNumber !== null ? `Turn ${snap.turnNumber}` : snap.sha.slice(0, 7));
    setPreviewTurn({ sha: snap.sha, label });
    setConfirmRevertFile(null);
    setConfirmRevertHunkKey(null);
    void fetchChanges(activeThread.id, true, snap.sha);
  };

  const handleRunChecks = async (): Promise<void> => {
    if (!activeThread || runningChecks || !canOperate) {
      return;
    }
    setRunningChecks(true);
    setError(null);
    try {
      const cmd = checkCommand.trim() || undefined;
      const result = await runThreadChecks(activeThread.id, cmd);
      setChangesData((prev) => (prev ? { ...prev, lastCheck: result.check } : prev));
      if (!result.check.passed && result.check.output.trim()) {
        setCheckOutputOpen(true);
      }
      onChecksCompleted?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not run checks.');
    } finally {
      setRunningChecks(false);
    }
  };

  const handleRevertFile = async (filePath: string): Promise<void> => {
    if (!activeThread || revertingFile) {
      return;
    }
    setRevertingFile(filePath);
    setError(null);
    try {
      await revertChangedFile(activeThread.id, filePath);
      setConfirmRevertFile(null);
      await fetchChanges(activeThread.id, false, previewTurn?.sha);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Could not revert ${filePath}.`);
    } finally {
      setRevertingFile(null);
    }
  };

  const handleRevertHunk = async (
    filePath: string,
    hunk: DiffHunk,
    hunkKey: string,
  ): Promise<void> => {
    if (!activeThread || revertingHunkKey) {
      return;
    }
    setRevertingHunkKey(hunkKey);
    setError(null);
    try {
      await revertChangedHunk(activeThread.id, filePath, hunk.patch);
      setConfirmRevertHunkKey(null);
      await fetchChanges(activeThread.id, false, previewTurn?.sha);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not revert hunk.');
    } finally {
      setRevertingHunkKey(null);
    }
  };

  const handleRestoreSnapshot = async (
    sha: string,
    rewindToSeq?: number,
  ): Promise<void> => {
    if (!activeThread || restoringSha) {
      return;
    }
    setRestoringSha(sha);
    setError(null);
    try {
      await restoreThreadSnapshot(
        activeThread.id,
        sha,
        rewindToSeq !== undefined ? { rewindToSeq } : undefined,
      );
      if (rewindToSeq !== undefined) {
        onThreadRewound?.(activeThread.id, rewindToSeq);
      }
      setConfirmRestoreSha(null);
      setPreviewTurn(null);
      await fetchChanges(activeThread.id, false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not restore snapshot.');
    } finally {
      setRestoringSha(null);
    }
  };

  const handleTakeSnapshot = async (): Promise<void> => {
    if (!activeThread || takingSnapshot || !canOperate) {
      return;
    }
    setTakingSnapshot(true);
    setError(null);
    try {
      await takeThreadSnapshot(activeThread.id);
      await fetchChanges(activeThread.id, false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save snapshot.');
    } finally {
      setTakingSnapshot(false);
    }
  };

  const openCommitDialog = (): void => {
    const initialSelection: Record<string, boolean> = {};
    for (const file of files) {
      initialSelection[file.path] = true;
    }
    setSelectedCommitFiles(initialSelection);
    setCommitMessage('');
    setCommitError(null);
    setCommitSuccess(null);
    setCommitOpen(true);
  };

  const selectedFilesList = files
    .filter((f) => selectedCommitFiles[f.path] !== false)
    .map((f) => f.path);

  const handleGenerateCommitMessage = async (): Promise<void> => {
    if (!activeThread || generatingMessage || committing) {
      return;
    }
    setGeneratingMessage(true);
    setCommitError(null);
    try {
      const res = await generateCommitMessage(activeThread.id);
      if (res.message.trim()) {
        setCommitMessage(res.message.trim());
        window.requestAnimationFrame(() => {
          commitInputRef.current?.focus();
        });
      } else {
        setCommitError('Could not generate a commit message for these changes.');
      }
    } catch (err) {
      setCommitError(
        err instanceof Error ? err.message : 'Could not generate commit message.',
      );
    } finally {
      setGeneratingMessage(false);
    }
  };

  const handleCommitSubmit = async (): Promise<void> => {
    if (!activeThread || committing || !commitMessage.trim() || selectedFilesList.length === 0) {
      return;
    }
    setCommitting(true);
    setCommitError(null);
    try {
      const payload =
        selectedFilesList.length === files.length
          ? { message: commitMessage.trim() }
          : { message: commitMessage.trim(), files: selectedFilesList };
      const res = await commitThreadChanges(activeThread.id, payload);
      setCommitSuccess({ sha: res.sha, summary: res.summary });
      await fetchChanges(activeThread.id, false);
    } catch (err) {
      setCommitError(err instanceof Error ? err.message : 'Commit failed.');
    } finally {
      setCommitting(false);
    }
  };

  const handleSecondOpinion = async (): Promise<void> => {
    if (!activeThread || requestingReview || !canOperate || files.length === 0) {
      return;
    }
    setRequestingReview(true);
    setError(null);
    try {
      const result = await requestSecondOpinionReview(activeThread.id);
      onReviewCreated?.(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not request second opinion.');
    } finally {
      setRequestingReview(false);
    }
  };

  const handleVerifyApp = async (): Promise<void> => {
    if (!activeThread || !onVerifyApp || startingVerify || !canOperate) {
      return;
    }
    setStartingVerify(true);
    setError(null);
    try {
      await onVerifyApp(activeThread);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start app verification.');
    } finally {
      setStartingVerify(false);
    }
  };

  const railElement = (
    <ChangesRail
      files={files}
      snapshots={snapshots}
      selectedFilePath={selectedFilePath}
      previewSha={previewTurn?.sha ?? null}
      onSelectFile={handleSelectFile}
      onPreviewTurn={handlePreviewTurn}
      confirmRestoreSha={confirmRestoreSha}
      restoringSha={restoringSha}
      takingSnapshot={takingSnapshot}
      canMutate={canOperate}
      onRequestRestore={setConfirmRestoreSha}
      onConfirmRestore={(sha, rewindToSeq) => {
        void handleRestoreSnapshot(sha, rewindToSeq);
      }}
      onTakeSnapshot={() => {
        void handleTakeSnapshot();
      }}
    />
  );

  return (
    <>
      <header className="screen-header changes-header">
        <div className="changes-header__left">
          <div className="changes-header__titles">
            <h1 className="screen-header__title">Changes</h1>
            {activeThread && (
              <span className="screen-header__subtitle changes-header__subtitle">
                {activeThread.title}, {envLabel}
              </span>
            )}
          </div>

          {threadsWithWorkers.length > 1 && (
            <select
              aria-label="Switch thread"
              className="cake-select changes-thread-select"
              value={
                activeThread && threadsWithWorkers.some((t) => t.id === activeThread.id)
                  ? activeThread.id
                  : ''
              }
              onChange={(e) => {
                if (e.target.value) {
                  onSelectThread(e.target.value);
                }
              }}
            >
              {(!activeThread || !activeThread.environmentId) && (
                <option value="" disabled>
                  Select a workspace thread…
                </option>
              )}
              {threadsWithWorkers.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title} ({t.environmentLabel ?? 'Worker'})
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="screen-header__actions desktop-only">
          {activeThread?.environmentId && (
            <button
              type="button"
              className="cake-btn"
              disabled={loading || refreshing}
              onClick={() => {
                void fetchChanges(activeThread.id, false, previewTurn?.sha);
              }}
            >
              {refreshing && <span className="changes-spinner" aria-hidden="true" />}
              <span>{refreshing ? 'Refreshing…' : 'Refresh'}</span>
            </button>
          )}
          {onVerifyApp && (
            <button
              type="button"
              className="cake-btn"
              disabled={!canOperate || startingVerify}
              onClick={() => {
                void handleVerifyApp();
              }}
            >
              {startingVerify && <span className="changes-spinner" aria-hidden="true" />}
              <span>{startingVerify ? 'Starting QA…' : 'Verify app'}</span>
            </button>
          )}
          <button
            type="button"
            className="cake-btn"
            disabled={!canOperate || files.length === 0 || requestingReview}
            onClick={() => {
              void handleSecondOpinion();
            }}
          >
            {requestingReview && <span className="changes-spinner" aria-hidden="true" />}
            <span>{requestingReview ? 'Reviewing…' : 'Second opinion'}</span>
          </button>
          <button
            type="button"
            className="cake-btn"
            disabled={!canOperate || runningChecks}
            onClick={() => {
              void handleRunChecks();
            }}
          >
            {runningChecks && <span className="changes-spinner" aria-hidden="true" />}
            <span>{runningChecks ? 'Running checks…' : 'Run checks'}</span>
          </button>
          <button
            ref={commitTriggerRef}
            type="button"
            className="cake-btn cake-btn--primary"
            disabled={!canCommit}
            onClick={openCommitDialog}
          >
            Commit
          </button>
        </div>

        {activeThread && onBackToChat && (
          <div className="screen-header__actions phone-only">
            <button
              type="button"
              className="cake-btn cake-btn--sm"
              onClick={onBackToChat}
            >
              Back to chat
            </button>
          </div>
        )}
      </header>

      <div className="changes-layout">
        {activeThread?.environmentId && (
          <aside className="changes-rail-desktop" aria-label="Changed files and turns">
            {railElement}
          </aside>
        )}

        <section className="changes-main">
          {activeThread?.environmentId && (
            <div className="changes-narrow-controls">
              <div className="changes-phone-actions phone-only">
                {activeThread?.environmentId && (
                  <button
                    type="button"
                    className="cake-btn"
                    disabled={loading || refreshing}
                    onClick={() => {
                      void fetchChanges(activeThread.id, false, previewTurn?.sha);
                    }}
                  >
                    {refreshing && <span className="changes-spinner" aria-hidden="true" />}
                    <span>{refreshing ? 'Refreshing…' : 'Refresh'}</span>
                  </button>
                )}
                {onVerifyApp && (
                  <button
                    type="button"
                    className="cake-btn"
                    disabled={!canOperate || startingVerify}
                    onClick={() => {
                      void handleVerifyApp();
                    }}
                  >
                    {startingVerify && <span className="changes-spinner" aria-hidden="true" />}
                    <span>{startingVerify ? 'Starting QA…' : 'Verify app'}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="cake-btn"
                  disabled={!canOperate || files.length === 0 || requestingReview}
                  onClick={() => {
                    void handleSecondOpinion();
                  }}
                >
                  {requestingReview && <span className="changes-spinner" aria-hidden="true" />}
                  <span>{requestingReview ? 'Reviewing…' : 'Second opinion'}</span>
                </button>
                <button
                  type="button"
                  className="cake-btn"
                  disabled={!canOperate || runningChecks}
                  onClick={() => {
                    void handleRunChecks();
                  }}
                >
                  {runningChecks && <span className="changes-spinner" aria-hidden="true" />}
                  <span>{runningChecks ? 'Running checks…' : 'Run checks'}</span>
                </button>
                <button
                  ref={commitPhoneTriggerRef}
                  type="button"
                  className="cake-btn cake-btn--primary"
                  disabled={!canCommit}
                  onClick={openCommitDialog}
                >
                  Commit
                </button>
              </div>

              <button
                type="button"
                className="cake-btn changes-drawer-toggle"
                aria-expanded={drawerOpen}
                onClick={() => setDrawerOpen((prev) => !prev)}
              >
                <span>
                  Files &amp; turns ({files.length})
                </span>
                <span
                  className={
                    drawerOpen
                      ? 'changes-drawer-chevron changes-drawer-chevron--open'
                      : 'changes-drawer-chevron'
                  }
                >
                  <ChevronIcon size={14} />
                </span>
              </button>

              {drawerOpen && (
                <div className="changes-drawer-panel">{railElement}</div>
              )}
            </div>
          )}

          {activeThread?.environmentId && (
            <div className="changes-check-cmd-bar">
              <label htmlFor="changes-check-cmd-input" className="changes-check-cmd-label">
                Check command
              </label>
              <input
                id="changes-check-cmd-input"
                type="text"
                className="cake-input cake-mono changes-check-cmd-input"
                placeholder={lastCheck?.command || 'pnpm test / pytest / cargo test'}
                value={checkCommand}
                disabled={!canOperate || runningChecks}
                onChange={(e) => handleCheckCommandChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && canOperate && !runningChecks) {
                    e.preventDefault();
                    void handleRunChecks();
                  }
                }}
              />
            </div>
          )}

          {previewTurn && (
            <div className="changes-preview-banner" role="status">
              <span>
                Showing diff since <strong>{previewTurn.label}</strong>
              </span>
              <button
                type="button"
                className="cake-btn cake-btn--sm"
                onClick={() => handlePreviewTurn(null)}
              >
                Back to latest
              </button>
            </div>
          )}

          {error && (
            <div className="changes-notice changes-notice--error" role="alert">
              <span>{error}</span>
              {activeThread?.environmentId && (
                <button
                  type="button"
                  className="cake-btn cake-btn--sm"
                  onClick={() => {
                    void fetchChanges(activeThread.id, true);
                  }}
                >
                  Retry
                </button>
              )}
            </div>
          )}

          {!activeThread && (
            <div className="empty-state">
              <h2 className="empty-state__title">No chat selected</h2>
              <p className="empty-state__body">
                Pick a chat attached to an environment to inspect file diffs, turn snapshots, and
                repo checks.
              </p>
            </div>
          )}

          {activeThread && !activeThread.environmentId && (
            <div className="empty-state">
              <h2 className="empty-state__title">No environment attached</h2>
              <p className="empty-state__body">
                {activeThread.title} does not have an execution environment. Start a chat with a
                paired PC or remote worker to inspect file changes and snapshots.
              </p>
              {threadsWithWorkers.length > 0 && (
                <div>
                  <button
                    type="button"
                    className="cake-btn"
                    onClick={() => {
                      const first = threadsWithWorkers[0];
                      if (first) {
                        onSelectThread(first.id);
                      }
                    }}
                  >
                    Switch to {threadsWithWorkers[0]!.title}
                  </button>
                </div>
              )}
            </div>
          )}

          {activeThread && activeThread.environmentId && loading && !changesData && (
            <div className="empty-state">
              <h2 className="empty-state__title">Loading changes…</h2>
              <p className="empty-state__body">
                Reading workspace diff and turn snapshots from {envLabel}.
              </p>
            </div>
          )}

          {activeThread &&
            activeThread.environmentId &&
            !loading &&
            changesData &&
            !changesData.online && (
              <div className="empty-state">
                <h2 className="empty-state__title">{envLabel} is offline</h2>
                <p className="empty-state__body">
                  Reconnect the worker on {envLabel} to view uncommitted changes, restore turns, run
                  checks, or commit.
                </p>
                <div>
                  <button
                    type="button"
                    className="cake-btn"
                    onClick={() => {
                      void fetchChanges(activeThread.id, true);
                    }}
                  >
                    Check again
                  </button>
                </div>
              </div>
            )}

          {activeThread &&
            activeThread.environmentId &&
            changesData &&
            changesData.online &&
            !changesData.diff.isGitRepo && (
              <div className="empty-state">
                <h2 className="empty-state__title">Not a git repository</h2>
                <p className="empty-state__body">
                  The workspace on {envLabel} does not contain a git repository yet.
                </p>
              </div>
            )}

          {activeThread &&
            activeThread.environmentId &&
            changesData &&
            changesData.online &&
            changesData.diff.isGitRepo && (
              <>
                {(changesData.diff.truncated ||
                  changesData.diff.skippedLargeFiles.length > 0) && (
                  <div className="changes-notice" role="status">
                    <span>
                      {changesData.diff.truncated
                        ? 'Diff preview reached the 256 KB cap; some lines were truncated. '
                        : ''}
                      {changesData.diff.skippedLargeFiles.length > 0
                        ? `Skipped large files: ${changesData.diff.skippedLargeFiles.join(', ')}.`
                        : ''}
                    </span>
                  </div>
                )}

                {files.length === 0 ? (
                  <div className="changes-clean-wrap">
                    <div className="changes-status-bar">
                      <CheckStatusLine
                        lastCheck={lastCheck}
                        runningChecks={runningChecks}
                        outputOpen={checkOutputOpen}
                        onToggleOutput={() => setCheckOutputOpen((prev) => !prev)}
                      />
                    </div>
                    {checkOutputOpen && lastCheck && lastCheck.output.trim() && (
                      <pre className="tool-output-box">{lastCheck.output}</pre>
                    )}
                    <div className="empty-state" style={{ marginLeft: 0 }}>
                      <h2 className="empty-state__title">No uncommitted changes</h2>
                      <p className="empty-state__body">
                        {changesData.diff.branch
                          ? `Working tree on ${changesData.diff.branch} is clean.`
                          : 'Working tree is clean.'}
                        {snapshots.length > 0
                          ? ' Earlier turn snapshots remain available in Turns to restore.'
                          : ''}
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="changes-diff-list">
                    <div className="changes-phone-check-line phone-only">
                      <CheckStatusLine
                        lastCheck={lastCheck}
                        runningChecks={runningChecks}
                        outputOpen={checkOutputOpen}
                        onToggleOutput={() => setCheckOutputOpen((prev) => !prev)}
                      />
                    </div>

                    {checkOutputOpen && lastCheck && lastCheck.output.trim() && (
                      <pre className="tool-output-box">{lastCheck.output}</pre>
                    )}

                    {files.map((file, fileIndex) => {
                      const isConfirmingFile = confirmRevertFile === file.path;
                      const isRevertingThisFile = revertingFile === file.path;
                      const statusTag =
                        file.status === 'A'
                          ? 'Added'
                          : file.status === 'D'
                            ? 'Deleted'
                            : file.status === 'R'
                              ? 'Renamed'
                              : null;

                      return (
                        <article
                          key={file.path}
                          ref={(el) => {
                            fileSectionRefs.current[`file-${fileIndex}`] = el;
                          }}
                          className="changes-file-block"
                        >
                          <div className="changes-file-header">
                            <h2 className="changes-file-header__path cake-mono">
                              {file.path}
                            </h2>
                            {formatFileCounts(file.added, file.removed)}
                            {statusTag && (
                              <span className="changes-file-tag">{statusTag}</span>
                            )}

                            <div className="changes-file-header__right">
                              {fileIndex === 0 && (
                                <span className="desktop-only">
                                  <CheckStatusLine
                                    lastCheck={lastCheck}
                                    runningChecks={runningChecks}
                                    outputOpen={checkOutputOpen}
                                    onToggleOutput={() =>
                                      setCheckOutputOpen((prev) => !prev)
                                    }
                                  />
                                </span>
                              )}

                              {isConfirmingFile ? (
                                <span className="changes-confirm-pair">
                                  <button
                                    type="button"
                                    className="cake-btn cake-btn--primary cake-btn--sm"
                                    disabled={isRevertingThisFile}
                                    onClick={() => {
                                      void handleRevertFile(file.path);
                                    }}
                                  >
                                    {isRevertingThisFile ? 'Reverting…' : 'Confirm revert'}
                                  </button>
                                  <button
                                    type="button"
                                    className="cake-btn cake-btn--sm"
                                    disabled={isRevertingThisFile}
                                    onClick={() => setConfirmRevertFile(null)}
                                  >
                                    Cancel
                                  </button>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  className="cake-btn cake-btn--sm"
                                  disabled={!canOperate || revertingFile !== null}
                                  onClick={() => setConfirmRevertFile(file.path)}
                                >
                                  {isRevertingThisFile ? 'Reverting…' : 'Revert file'}
                                </button>
                              )}
                            </div>
                          </div>

                          {file.binary ? (
                            <div className="changes-hunk-card changes-hunk-empty">
                              Binary file changed — line preview unavailable.
                            </div>
                          ) : file.hunks.length === 0 ? (
                            <div className="changes-hunk-card changes-hunk-empty">
                              {file.truncated
                                ? 'File diff truncated because it exceeds the preview limit.'
                                : 'No text hunks to display.'}
                            </div>
                          ) : (
                            file.hunks.map((hunk) => {
                              const hunkKey = `${file.path}:${hunk.index}:${hunk.header}`;
                              const isConfirmingHunk = confirmRevertHunkKey === hunkKey;
                              const isRevertingHunk = revertingHunkKey === hunkKey;
                              return (
                                <div key={hunkKey} className="changes-hunk-card">
                                  <div className="changes-hunk-header">
                                    <span>{formatHunkRange(hunk)}</span>
                                    {isConfirmingHunk ? (
                                      <span className="changes-confirm-pair">
                                        <button
                                          type="button"
                                          className="cake-btn cake-btn--primary cake-btn--sm"
                                          disabled={isRevertingHunk}
                                          onClick={() => {
                                            void handleRevertHunk(file.path, hunk, hunkKey);
                                          }}
                                        >
                                          {isRevertingHunk ? 'Reverting…' : 'Confirm revert'}
                                        </button>
                                        <button
                                          type="button"
                                          className="cake-btn cake-btn--sm"
                                          disabled={isRevertingHunk}
                                          onClick={() => setConfirmRevertHunkKey(null)}
                                        >
                                          Cancel
                                        </button>
                                      </span>
                                    ) : (
                                      <button
                                        type="button"
                                        className="changes-hunk-revert"
                                        disabled={
                                          !canOperate ||
                                          revertingHunkKey !== null ||
                                          file.status === 'A' ||
                                          previewTurn !== null
                                        }
                                        title={
                                          file.status === 'A'
                                            ? 'Untracked / added files cannot revert individual hunks — use Revert file.'
                                            : previewTurn !== null
                                              ? 'Return to latest diff to revert individual hunks.'
                                              : undefined
                                        }
                                        onClick={() => setConfirmRevertHunkKey(hunkKey)}
                                      >
                                        <RevertIcon size={15} />
                                        <span>
                                          {isRevertingHunk ? 'Reverting…' : 'Revert'}
                                        </span>
                                      </button>
                                    )}
                                  </div>
                                  <div className="changes-hunk-lines">
                                    {hunk.lines.map((line, lineIdx) => {
                                      const rowClass =
                                        line.kind === 'add'
                                          ? 'changes-line changes-line--add'
                                          : line.kind === 'del'
                                            ? 'changes-line changes-line--del'
                                            : 'changes-line';
                                      const symbol =
                                        line.kind === 'add'
                                          ? '+'
                                          : line.kind === 'del'
                                            ? '-'
                                            : ' ';
                                      const singleNum = line.newLine ?? line.oldLine ?? '';
                                      return (
                                        <div key={lineIdx} className={rowClass}>
                                          <span className="changes-col-old">
                                            {line.oldLine ?? ''}
                                          </span>
                                          <span className="changes-col-new">
                                            {line.newLine ?? ''}
                                          </span>
                                          <span className="changes-col-single">
                                            {singleNum}
                                          </span>
                                          <span className="changes-col-sign">{symbol}</span>
                                          <span className="changes-col-text">
                                            {line.text || ' '}
                                          </span>
                                        </div>
                                      );
                                    })}
                                  </div>
                                </div>
                              );
                            })
                          )}
                        </article>
                      );
                    })}
                  </div>
                )}
              </>
            )}
        </section>
      </div>

      {commitOpen && (
        <div
          className="modal-backdrop"
          onClick={() => {
            if (!committing) {
              setCommitOpen(false);
            }
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-label="Commit changes"
            className="modal-card"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-card__header">
              <h2 className="modal-card__title">Commit changes</h2>
              <button
                type="button"
                className="cake-btn cake-btn--icon"
                aria-label="Close"
                style={{ marginLeft: 'auto' }}
                disabled={committing}
                onClick={() => setCommitOpen(false)}
              >
                <CloseIcon />
              </button>
            </div>

            <div className="changes-commit-body">
              {commitSuccess ? (
                <>
                  <div className="changes-commit-success">
                    <div className="changes-commit-success__title">
                      Committed <code className="cake-mono">{commitSuccess.sha.slice(0, 7)}</code>
                    </div>
                    <p className="settings-row__desc" style={{ margin: 0 }}>
                      {commitSuccess.summary}
                    </p>
                  </div>
                  <div className="pair-footer">
                    <button
                      type="button"
                      className="cake-btn cake-btn--primary"
                      onClick={() => setCommitOpen(false)}
                    >
                      Done
                    </button>
                  </div>
                </>
              ) : (
                <>
                  {commitError && (
                    <div className="auth-error" role="alert">
                      {commitError}
                    </div>
                  )}

                  <div className="auth-field">
                    <div className="changes-commit-label-row">
                      <label htmlFor="commit-message-input" className="auth-field__label">
                        Commit message
                      </label>
                      <button
                        type="button"
                        className="cake-btn cake-btn--sm"
                        disabled={committing || generatingMessage}
                        onClick={() => {
                          void handleGenerateCommitMessage();
                        }}
                      >
                        {generatingMessage ? 'Generating…' : 'Generate message'}
                      </button>
                    </div>
                    <input
                      ref={commitInputRef}
                      id="commit-message-input"
                      type="text"
                      className="cake-input"
                      placeholder="Describe what changed"
                      value={commitMessage}
                      disabled={committing || generatingMessage}
                      onChange={(e) => setCommitMessage(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && commitMessage.trim() && selectedFilesList.length > 0) {
                          e.preventDefault();
                          void handleCommitSubmit();
                        }
                      }}
                    />
                  </div>

                  <div className="auth-field">
                    <div className="auth-field__label">
                      Files to include ({selectedFilesList.length} of {files.length})
                    </div>
                    <div className="changes-commit-files">
                      {files.map((file) => {
                        const checked = selectedCommitFiles[file.path] !== false;
                        return (
                          <label key={file.path} className="changes-commit-file-row">
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={committing}
                              onChange={(e) =>
                                setSelectedCommitFiles((prev) => ({
                                  ...prev,
                                  [file.path]: e.target.checked,
                                }))
                              }
                            />
                            <span className="changes-file-item__status cake-mono">
                              {file.status}
                            </span>
                            <span className="changes-commit-file-path cake-mono">
                              {file.path}
                            </span>
                            {formatFileCounts(file.added, file.removed)}
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  <div className="pair-footer">
                    <button
                      type="button"
                      className="cake-btn"
                      disabled={committing}
                      onClick={() => setCommitOpen(false)}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="cake-btn cake-btn--primary"
                      disabled={
                        committing ||
                        !commitMessage.trim() ||
                        selectedFilesList.length === 0
                      }
                      onClick={() => {
                        void handleCommitSubmit();
                      }}
                    >
                      {committing ? 'Committing…' : 'Commit changes'}
                    </button>
                  </div>
                </>
              )}
            </div>
          </section>
        </div>
      )}
    </>
  );
}
