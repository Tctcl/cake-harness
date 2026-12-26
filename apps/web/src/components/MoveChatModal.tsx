import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type {
  CustomEndpointRecord,
  MoveThreadResult,
  ProjectRecord,
  ThreadRecord,
  WorkspaceDiffResult,
  WorkerRecord,
} from '@cake/shared';
import { getThreadChanges, moveThread } from '../api/client.ts';
import { getAcpAgentLabel } from '../lib/format.ts';
import {
  AGENT_MODEL_OPTIONS,
  buildCustomEndpointOptions,
  type AgentModelOption,
} from './Composer.tsx';
import { CheckIcon, ChevronIcon, CloseIcon, EnvironmentsIcon } from './NavIcons.tsx';

export interface MoveChatModalProps {
  open: boolean;
  thread: ThreadRecord;
  workers: WorkerRecord[];
  projects?: ProjectRecord[] | undefined;
  customEndpoints?: CustomEndpointRecord[] | undefined;
  onClose: () => void;
  onMoved: (result: MoveThreadResult) => void;
  returnFocusRef: RefObject<HTMLButtonElement | null>;
}

const MODE_LABELS: Record<ThreadRecord['mode'], string> = {
  ask: 'Ask',
  plan: 'Plan',
  build: 'Build',
};

function formatCurrentAgentName(
  engine: string,
  model: string,
  customEndpoints: CustomEndpointRecord[] = [],
): string {
  if (engine.startsWith('acp:')) {
    return getAcpAgentLabel(engine);
  }
  const all = [...AGENT_MODEL_OPTIONS, ...buildCustomEndpointOptions(customEndpoints)];
  const found = all.find((opt) => opt.engine === engine && opt.model === model);
  if (found) {
    return found.label.replace(' · ', ', ');
  }
  return engine === 'pi' && model === 'auto' ? 'Pi, Auto' : `${engine} (${model})`;
}

export function MoveChatModal({
  open,
  thread,
  workers,
  projects = [],
  customEndpoints = [],
  onClose,
  onMoved,
  returnFocusRef,
}: MoveChatModalProps) {
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const wasOpenRef = useRef(false);
  const prevInitRef = useRef<{ open: boolean; threadId: string }>({
    open: false,
    threadId: '',
  });

  const pairedWorkers = useMemo(
    () => workers.filter((w) => w.status !== 'revoked'),
    [workers],
  );

  const targetWorkers = useMemo(
    () => pairedWorkers.filter((w) => w.id !== thread.environmentId),
    [pairedWorkers, thread.environmentId],
  );

  const canMoveToNoEnv = thread.environmentId !== null;
  const hasAnyTarget = canMoveToNoEnv || targetWorkers.length > 0;

  const [targetValue, setTargetValue] = useState<string>('none');
  const [transferChanges, setTransferChanges] = useState<boolean>(true);
  const [useWorktree, setUseWorktree] = useState<boolean>(false);
  const [nextAgentId, setNextAgentId] = useState<string>('pi:auto');
  const [diff, setDiff] = useState<WorkspaceDiffResult | null>(null);
  const [loadingDiff, setLoadingDiff] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const sourceWorker = useMemo(
    () =>
      thread.environmentId
        ? workers.find((w) => w.id === thread.environmentId)
        : undefined,
    [workers, thread.environmentId],
  );

  // Initialize defaults only when opening (false -> true) or thread changes
  useEffect(() => {
    const prev = prevInitRef.current;
    prevInitRef.current = { open, threadId: thread.id };
    if (!open) {
      return;
    }
    if (prev.open && prev.threadId === thread.id) {
      return;
    }
    const onlineTarget = targetWorkers.find((w) => w.status === 'online');
    const firstWorker = onlineTarget ?? targetWorkers[0];
    if (firstWorker) {
      setTargetValue(firstWorker.id);
    } else if (canMoveToNoEnv) {
      setTargetValue('none');
    } else {
      setTargetValue('none');
    }
    setTransferChanges(true);
    setUseWorktree(false);
    setNextAgentId('pi:auto');
    setError(null);
  }, [open, thread.id, canMoveToNoEnv, targetWorkers]);

  // Focus & return focus
  useEffect(() => {
    if (open) {
      wasOpenRef.current = true;
      closeBtnRef.current?.focus();
    } else if (wasOpenRef.current) {
      wasOpenRef.current = false;
      returnFocusRef.current?.focus();
    }
  }, [open, returnFocusRef]);

  // Escape closes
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

  // Fetch diff/branch info from online source worker when modal opens
  useEffect(() => {
    if (!open || !thread.environmentId || sourceWorker?.status !== 'online') {
      setDiff(null);
      setLoadingDiff(false);
      return;
    }
    let active = true;
    setLoadingDiff(true);
    void getThreadChanges(thread.id)
      .then((res) => {
        if (!active) return;
        setDiff(res.diff);
        setTransferChanges(res.diff.files.length > 0);
      })
      .catch(() => {
        if (!active) return;
        setDiff(null);
      })
      .finally(() => {
        if (active) setLoadingDiff(false);
      });
    return () => {
      active = false;
    };
  }, [open, thread.id, thread.environmentId, sourceWorker?.status]);

  const targetWorker = useMemo(
    () =>
      targetValue !== 'none'
        ? targetWorkers.find((w) => w.id === targetValue)
        : undefined,
    [targetValue, targetWorkers],
  );

  const sourceOnline = Boolean(
    thread.environmentId && sourceWorker?.status === 'online',
  );
  const targetOnline = Boolean(targetWorker && targetWorker.status === 'online');

  const targetAgentOptions = useMemo<AgentModelOption[]>(() => {
    const base: AgentModelOption[] = AGENT_MODEL_OPTIONS.map((opt) =>
      opt.id === 'pi:auto' ? { ...opt, label: 'Pi, Auto' } : opt,
    );
    const customOpts = buildCustomEndpointOptions(customEndpoints);
    if (targetWorker && targetWorker.status === 'online') {
      const acps = targetWorker.acpAgents
        .filter((a) => a.available)
        .map((a) => ({
          id: `acp:${a.id}`,
          label: `${getAcpAgentLabel(a.id, a.label)} (ACP)`,
          engine: `acp:${a.id}`,
          model: 'auto',
        }));
      return [...base, ...customOpts, ...acps];
    }
    return [...base, ...customOpts];
  }, [targetWorker, customEndpoints]);

  const isCurrentAgentAvailableOnTarget = useMemo(() => {
    if (!thread.agentEngine.startsWith('acp:')) {
      return true;
    }
    if (!targetWorker || targetWorker.status !== 'online') {
      return false;
    }
    const acpId = thread.agentEngine.slice('acp:'.length);
    return targetWorker.acpAgents.some((a) => a.id === acpId && a.available);
  }, [thread.agentEngine, targetWorker]);

  // Keep nextAgentId valid when target changes
  useEffect(() => {
    if (!targetAgentOptions.some((opt) => opt.id === nextAgentId)) {
      setNextAgentId(targetAgentOptions[0]?.id ?? 'pi:auto');
    }
  }, [targetAgentOptions, nextAgentId]);

  if (!open) {
    return null;
  }

  const sourceLabel =
    sourceWorker?.name ?? thread.environmentLabel ?? 'current environment';
  const targetLabel = targetWorker?.name ?? 'No environment';

  const whereToSubtitle =
    targetValue === 'none'
      ? 'General chat, no files'
      : targetWorker?.status === 'online'
        ? targetWorker.latencyMs !== null
          ? `Online, ${targetWorker.latencyMs} ms`
          : 'Online'
        : 'Offline';

  const diffSubtitle = loadingDiff
    ? 'Checking uncommitted changes…'
    : diff && diff.files.length > 0
      ? `${diff.files.length} ${diff.files.length === 1 ? 'file' : 'files'}, +${diff.totalAdded} -${diff.totalRemoved}`
      : 'No uncommitted changes';

  const projectName = thread.projectId
    ? projects.find((p) => p.id === thread.projectId)?.name
    : undefined;

  const currentAgentLabel = formatCurrentAgentName(
    thread.agentEngine,
    thread.model,
    customEndpoints,
  );

  const handleSubmit = async (): Promise<void> => {
    if (submitting || !hasAnyTarget) {
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const targetEnvironmentId = targetValue === 'none' ? null : targetValue;
      const shouldTransfer = Boolean(
        sourceOnline && targetOnline && transferChanges,
      );
      const shouldWorktree = Boolean(targetOnline && useWorktree);
      const chosenAgent = !isCurrentAgentAvailableOnTarget
        ? targetAgentOptions.find((opt) => opt.id === nextAgentId)
        : undefined;

      const result = await moveThread(thread.id, {
        targetEnvironmentId,
        transferChanges: shouldTransfer,
        ...(shouldWorktree ? { useWorktree: true } : {}),
        ...(chosenAgent
          ? {
              nextAgentEngine: chosenAgent.engine,
              nextModel: chosenAgent.model,
            }
          : {}),
      });
      onMoved(result);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not move this chat.');
    } finally {
      setSubmitting(false);
    }
  };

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
        aria-label="Move this chat"
        className="modal-card modal-card--move"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-card__header">
          <h2 className="modal-card__title">Move this chat</h2>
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

        <div className="move-body">
          {error && (
            <div className="auth-error" role="alert">
              {error}
            </div>
          )}

          {!hasAnyTarget ? (
            <p className="pair-lead">
              Pair a worker in Environments before moving a general chat to a machine.
            </p>
          ) : (
            <>
              <div className="move-rows">
                {/* Row 1: Where to */}
                <div className="move-row">
                  <div className="move-row__meta">
                    <div className="settings-row__label">Where to</div>
                    <div className="settings-row__desc">{whereToSubtitle}</div>
                  </div>
                  <div className="move-row__control">
                    <div className="composer__select-wrap">
                      <span className="composer__picker-icon-left">
                        <EnvironmentsIcon size={16} />
                      </span>
                      <select
                        aria-label="Where to"
                        className="composer__picker-select composer__picker-select--with-icon move-select"
                        value={targetValue}
                        disabled={submitting}
                        onChange={(e) => setTargetValue(e.target.value)}
                      >
                        {targetWorkers.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.name}
                          </option>
                        ))}
                        {canMoveToNoEnv && (
                          <option value="none">No environment</option>
                        )}
                      </select>
                      <span className="composer__picker-chevron">
                        <ChevronIcon size={13} />
                      </span>
                    </div>
                  </div>
                </div>

                {/* Row 2: Take uncommitted changes (both source & target online) */}
                {sourceOnline && targetOnline && (
                  <div className="move-row">
                    <div className="move-row__meta">
                      <div className="settings-row__label">
                        Take uncommitted changes
                      </div>
                      <div className="settings-row__desc">{diffSubtitle}</div>
                    </div>
                    <div className="move-row__control">
                      <button
                        type="button"
                        aria-pressed={transferChanges}
                        aria-label={`Take uncommitted changes: ${transferChanges ? 'on' : 'off'}`}
                        className={
                          transferChanges
                            ? 'move-toggle-btn move-toggle-btn--on'
                            : 'move-toggle-btn'
                        }
                        disabled={submitting}
                        onClick={() => setTransferChanges((prev) => !prev)}
                      >
                        {transferChanges ? 'On' : 'Off'}
                      </button>
                    </div>
                  </div>
                )}

                {/* Row 3: Isolated branch copy (target is online worker) */}
                {targetOnline && (
                  <div className="move-row">
                    <div className="move-row__meta">
                      <div className="settings-row__label">Isolated branch copy</div>
                      <div className="settings-row__desc">
                        Uses a separate git worktree so parallel chats never collide
                      </div>
                    </div>
                    <div className="move-row__control">
                      <button
                        type="button"
                        aria-pressed={useWorktree}
                        aria-label={`Isolated branch copy: ${useWorktree ? 'on' : 'off'}`}
                        className={
                          useWorktree
                            ? 'move-toggle-btn move-toggle-btn--on'
                            : 'move-toggle-btn'
                        }
                        disabled={submitting}
                        onClick={() => setUseWorktree((prev) => !prev)}
                      >
                        {useWorktree ? 'On' : 'Off'}
                      </button>
                    </div>
                  </div>
                )}

                {/* Row 4: Continue with (only if current agent isn't available on target) */}
                {!isCurrentAgentAvailableOnTarget && (
                  <div className="move-row">
                    <div className="move-row__meta">
                      <div className="settings-row__label">Continue with</div>
                      <div className="settings-row__desc">
                        {currentAgentLabel} isn&apos;t on {targetLabel}
                      </div>
                    </div>
                    <div className="move-row__control">
                      <div className="composer__select-wrap">
                        <select
                          aria-label="Continue with"
                          className="composer__picker-select move-select"
                          value={nextAgentId}
                          disabled={submitting}
                          onChange={(e) => setNextAgentId(e.target.value)}
                        >
                          {targetAgentOptions.map((opt) => (
                            <option key={opt.id} value={opt.id}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                        <span className="composer__picker-chevron">
                          <ChevronIcon size={13} />
                        </span>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Pre-flight two-column checklist */}
              <div className="move-checklist">
                <div>
                  <h3 className="move-checklist__heading">Moves</h3>
                  <div className="move-checklist__item">
                    <span className="move-checklist__icon move-checklist__icon--add">
                      <CheckIcon size={16} />
                    </span>
                    <span>
                      The whole chat, still in {MODE_LABELS[thread.mode]} mode
                    </span>
                  </div>
                  {diff?.isGitRepo && diff.branch && (
                    <div className="move-checklist__item">
                      <span className="move-checklist__icon move-checklist__icon--add">
                        <CheckIcon size={16} />
                      </span>
                      <span>Branch {diff.branch}</span>
                    </div>
                  )}
                  <div className="move-checklist__item">
                    <span className="move-checklist__icon move-checklist__icon--add">
                      <CheckIcon size={16} />
                    </span>
                    <span>
                      {projectName
                        ? `Lessons for ${projectName}`
                        : 'Project context & lessons'}
                    </span>
                  </div>
                </div>

                <div>
                  <h3 className="move-checklist__heading">
                    Stays on {sourceLabel}
                  </h3>
                  <div className="move-checklist__item">
                    <span className="move-checklist__icon move-checklist__icon--stay">
                      <CloseIcon size={16} />
                    </span>
                    <span>Running commands and dev servers</span>
                  </div>
                  <div className="move-checklist__item">
                    <span className="move-checklist__icon move-checklist__icon--stay">
                      <CloseIcon size={16} />
                    </span>
                    <span>Logins, SSH keys and .env files</span>
                  </div>
                  <div className="move-checklist__item">
                    <span className="move-checklist__icon move-checklist__icon--stay">
                      <CloseIcon size={16} />
                    </span>
                    <span>Host-only MCP servers and local agents</span>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>

        <div className="move-footer">
          <button
            type="button"
            className="cake-btn"
            disabled={submitting}
            onClick={onClose}
          >
            Cancel
          </button>
          {hasAnyTarget && (
            <button
              type="button"
              className="cake-btn cake-btn--primary"
              disabled={submitting}
              onClick={() => {
                void handleSubmit();
              }}
            >
              {submitting ? 'Moving…' : `Move to ${targetLabel}`}
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
