import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ActiveRunSummary,
  ArtifactKind,
  ArtifactRecord,
  NocaObservation,
  ProjectRecord,
  SkillSummary,
  ThreadChangesResponse,
  ThreadEvent,
  ThreadRecord,
  WorkerRecord,
} from '@cake/shared';
import {
  getThreadChanges,
  observeWorkerNoca,
  readThreadFile,
  runThreadChecks,
  type ThreadFileReadResult,
} from '../api/client.ts';
import {
  formatDurationMs,
  formatRelativeDate,
  formatUsd,
  getAcpAgentLabel,
} from '../lib/format.ts';
import { formatToolVerb, summarizeToolTarget } from './chatTimelineShared.tsx';
import { CloseIcon, ShareIcon } from './NavIcons.tsx';
import type { InspectorTab } from './PanelIntentContext.tsx';
import { SandboxedFrame } from './SandboxedFrame.tsx';
import { StatusSign } from './StatusSign.tsx';

export interface RightInspectorPanelProps {
  open: boolean;
  activeTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  onClose: () => void;
  thread: ThreadRecord;
  worker: WorkerRecord | undefined;
  project: ProjectRecord | undefined;
  events: ThreadEvent[];
  artifacts: ArtifactRecord[];
  selectedArtifactId: string | null;
  onSelectArtifact: (artifactId: string) => void;
  onShareArtifact?: ((artifactId: string) => void) | undefined;
  focusedFile: { path: string; line?: number | undefined } | null;
  onFocusFile: (input: { path: string; line?: number | undefined }) => void;
  onClearFocusedFile: () => void;
  threads: ThreadRecord[];
  activeRuns: ActiveRunSummary[];
  skills: SkillSummary[];
  onSelectThread?: ((threadId: string) => void) | undefined;
  onOpenChanges: () => void;
  onChecksCompleted?: (() => void) | undefined;
  onSendPrompt?: ((text: string) => Promise<void>) | undefined;
}

const WIDTH_STORAGE_KEY = 'cake.inspector.width';
const MIN_WIDTH = 320;
const MAX_WIDTH = 720;
const DEFAULT_WIDTH = 440;

function readStoredWidth(): number {
  try {
    const raw = window.localStorage.getItem(WIDTH_STORAGE_KEY);
    if (!raw) return DEFAULT_WIDTH;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed)) return DEFAULT_WIDTH;
    return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, parsed));
  } catch {
    return DEFAULT_WIDTH;
  }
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

function normalizePath(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
}

function pathsMatch(diffPath: string, targetPath: string): boolean {
  const a = normalizePath(diffPath);
  const b = normalizePath(targetPath);
  return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
}

interface ParsedObservation extends NocaObservation {
  screenshotDataUrl?: string | undefined;
}

function tryExtractObservationFromEvents(events: ThreadEvent[]): ParsedObservation | null {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i];
    if (!ev || ev.type !== 'tool_result' || ev.payload.isError) continue;
    const name = ev.payload.toolName.toLowerCase();
    if (!name.includes('noca')) continue;
    try {
      const parsed = JSON.parse(ev.payload.output) as Record<string, unknown> | null;
      if (!parsed || typeof parsed !== 'object') continue;
      const obs =
        typeof parsed.observation === 'object' && parsed.observation !== null
          ? (parsed.observation as Record<string, unknown>)
          : parsed;
      if (
        (obs.lane === 'browser' || obs.lane === 'desktop') &&
        typeof obs.stateId === 'string' &&
        Array.isArray(obs.nodes)
      ) {
        const rawShot =
          typeof obs.screenshotDataUrl === 'string'
            ? obs.screenshotDataUrl
            : typeof obs.screenshot === 'string'
              ? obs.screenshot
              : undefined;
        const safeShot =
          rawShot && rawShot.startsWith('data:image/') ? rawShot : undefined;
        return {
          ...(obs as unknown as NocaObservation),
          ...(safeShot ? { screenshotDataUrl: safeShot } : {}),
        };
      }
    } catch {
      // Ignore non-JSON tool output.
    }
  }
  return null;
}

function formatEngineLabel(engine: string, model: string): string {
  if (engine.startsWith('acp:')) {
    return `${getAcpAgentLabel(engine)} (Local CLI)`;
  }
  const base = engine === 'pi' ? 'Pi' : engine;
  return !model || model === 'auto' ? `${base} · Auto` : `${base} · ${model}`;
}

export function RightInspectorPanel({
  open,
  activeTab,
  onTabChange,
  onClose,
  thread,
  worker,
  project,
  events,
  artifacts,
  selectedArtifactId,
  onSelectArtifact,
  onShareArtifact,
  focusedFile,
  onFocusFile,
  onClearFocusedFile,
  threads,
  activeRuns,
  skills,
  onSelectThread,
  onOpenChanges,
  onChecksCompleted,
  onSendPrompt,
}: RightInspectorPanelProps) {
  const [panelWidth, setPanelWidth] = useState<number>(() => readStoredWidth());
  const dragStateRef = useRef<{ startX: number; startWidth: number } | null>(null);

  // Live -> Artifact state
  const activeArtifact = useMemo(() => {
    if (artifacts.length === 0) return null;
    if (selectedArtifactId) {
      const found = artifacts.find((a) => a.id === selectedArtifactId);
      if (found) return found;
    }
    return artifacts[artifacts.length - 1] ?? null;
  }, [artifacts, selectedArtifactId]);

  const [selectedVersion, setSelectedVersion] = useState<number>(
    activeArtifact?.latestVersion ?? 1,
  );
  const [copiedArtifact, setCopiedArtifact] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [appStatus, setAppStatus] = useState<string | null>(null);
  const [pendingAppMessage, setPendingAppMessage] = useState<string | null>(null);
  const [sendingAppMessage, setSendingAppMessage] = useState(false);

  // Live -> NOCA observe state
  const [manualObservation, setManualObservation] = useState<ParsedObservation | null>(null);
  const [observingLane, setObservingLane] = useState<'browser' | 'desktop' | null>(null);
  const [nocaError, setNocaError] = useState<string | null>(null);

  // Files state
  const [changes, setChanges] = useState<ThreadChangesResponse | null>(null);
  const [loadingChanges, setLoadingChanges] = useState(false);
  const [changesError, setChangesError] = useState<string | null>(null);
  const [expandedFilePaths, setExpandedFilePaths] = useState<Record<string, boolean>>({});
  const [runningChecks, setRunningChecks] = useState(false);

  // Unmodified #L42 file viewer state
  const [viewedFile, setViewedFile] = useState<ThreadFileReadResult | null>(null);
  const [loadingViewedFile, setLoadingViewedFile] = useState(false);
  const [viewedFileError, setViewedFileError] = useState<string | null>(null);
  const targetLineRef = useRef<HTMLDivElement | null>(null);
  const lastFilesRefreshKeyRef = useRef<string | null>(null);

  // Agents -> Tool log expanded items
  const [expandedToolKeys, setExpandedToolKeys] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (activeArtifact) {
      setSelectedVersion(activeArtifact.latestVersion);
    }
    setCopyError(null);
    setAppStatus(null);
    setPendingAppMessage(null);
  }, [activeArtifact?.id, activeArtifact?.latestVersion]);

  useEffect(() => {
    setManualObservation(null);
    setNocaError(null);
    setChanges(null);
    setChangesError(null);
    setExpandedFilePaths({});
    setViewedFile(null);
    setViewedFileError(null);
    lastFilesRefreshKeyRef.current = null;
  }, [thread.id]);

  // Load thread changes when Files tab is open on a worker-backed thread
  const loadFiles = useCallback(async (): Promise<void> => {
    if (!thread.environmentId) {
      setChanges(null);
      return;
    }
    setLoadingChanges(true);
    setChangesError(null);
    try {
      const res = await getThreadChanges(thread.id);
      setChanges(res);
    } catch (err) {
      setChangesError(
        err instanceof Error ? err.message : 'Could not load modified files.',
      );
    } finally {
      setLoadingChanges(false);
    }
  }, [thread.id, thread.environmentId]);

  useEffect(() => {
    if (open && activeTab === 'files' && thread.environmentId) {
      void loadFiles();
    }
  }, [open, activeTab, thread.environmentId, loadFiles]);

  // Auto-refresh Files tab when a new run_completed or tool_result arrives while Files tab is open
  const filesRefreshKey = useMemo(() => {
    let lastMatchSeq = 0;
    let matchCount = 0;
    for (const ev of events) {
      if (ev.type === 'run_completed' || ev.type === 'tool_result') {
        matchCount += 1;
        if (ev.seq > lastMatchSeq) {
          lastMatchSeq = ev.seq;
        }
      }
    }
    return `${thread.id}:${events.length}:${matchCount}:${lastMatchSeq}`;
  }, [thread.id, events]);

  useEffect(() => {
    if (!open || activeTab !== 'files' || !thread.environmentId) {
      lastFilesRefreshKeyRef.current = null;
      return;
    }
    if (lastFilesRefreshKeyRef.current === null) {
      lastFilesRefreshKeyRef.current = filesRefreshKey;
      return;
    }
    if (lastFilesRefreshKeyRef.current !== filesRefreshKey) {
      lastFilesRefreshKeyRef.current = filesRefreshKey;
      void loadFiles();
    }
  }, [open, activeTab, thread.environmentId, filesRefreshKey, loadFiles]);

  // Auto-expand focused file when present in diff, or read unmodified file via readThreadFile
  useEffect(() => {
    if (!focusedFile) {
      setViewedFile(null);
      setViewedFileError(null);
      setLoadingViewedFile(false);
      return;
    }
    if (!open || activeTab !== 'files' || !thread.environmentId) {
      return;
    }
    if (!changes || loadingChanges) {
      return;
    }
    const matched = changes.diff.files.find((f) => pathsMatch(f.path, focusedFile.path));
    if (matched) {
      setExpandedFilePaths((prev) => ({ ...prev, [matched.path]: true }));
      setViewedFile(null);
      setViewedFileError(null);
      return;
    }
    if (!changes.online) {
      setViewedFile(null);
      setViewedFileError(null);
      return;
    }

    let cancelled = false;
    setLoadingViewedFile(true);
    setViewedFileError(null);
    void readThreadFile(thread.id, focusedFile.path)
      .then((res) => {
        if (!cancelled) {
          setViewedFile(res);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setViewedFile(null);
          setViewedFileError(
            err instanceof Error ? err.message : `Could not read ${focusedFile.path}.`,
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingViewedFile(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    focusedFile,
    open,
    activeTab,
    thread.id,
    thread.environmentId,
    changes,
    loadingChanges,
  ]);

  useEffect(() => {
    if (focusedFile?.line && targetLineRef.current) {
      targetLineRef.current.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }, [focusedFile?.path, focusedFile?.line, viewedFile?.path, expandedFilePaths]);

  // Persist width on change
  useEffect(() => {
    try {
      window.localStorage.setItem(WIDTH_STORAGE_KEY, String(panelWidth));
    } catch {
      // Ignore storage errors.
    }
  }, [panelWidth]);

  // Drag resize handlers
  useEffect(() => {
    const handlePointerMove = (e: PointerEvent): void => {
      const drag = dragStateRef.current;
      if (!drag) return;
      const deltaX = drag.startX - e.clientX;
      const next = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(drag.startWidth + deltaX)));
      setPanelWidth(next);
    };
    const handlePointerUp = (): void => {
      dragStateRef.current = null;
    };
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };
  }, []);

  const eventObservation = useMemo(
    () => tryExtractObservationFromEvents(events),
    [events],
  );
  const displayObservation = manualObservation ?? eventObservation;

  const { latestPlan, toolActivity, stats } = useMemo(() => {
    interface PlanSnapshot {
      planId: string;
      summary: string;
      steps: { title: string; detail?: string | undefined }[];
      targetFiles: string[];
      approved: boolean;
    }
    let plan: PlanSnapshot | null = null;
    const approvedPlanIds = new Set<string>();
    const tools: {
      key: string;
      callId: string;
      toolName: string;
      argsJson: string;
      output?: string | undefined;
      isError?: boolean | undefined;
      durationMs?: number | undefined;
    }[] = [];
    const toolIndexByCallId = new Map<string, number>();

    let userMessages = 0;
    let assistantMessages = 0;
    const assistantMsgIds = new Set<string>();
    let totalChars = 0;
    let totalCostUsd = 0;
    let completedRuns = 0;

    for (const ev of events) {
      if (ev.type === 'user_message') {
        userMessages += 1;
        totalChars += ev.payload.text.length;
      } else if (ev.type === 'assistant_message') {
        totalChars += ev.payload.text.length;
        if (!assistantMsgIds.has(ev.payload.messageId)) {
          assistantMsgIds.add(ev.payload.messageId);
          assistantMessages += 1;
        }
      } else if (ev.type === 'assistant_delta') {
        if (!assistantMsgIds.has(ev.payload.messageId)) {
          assistantMsgIds.add(ev.payload.messageId);
          assistantMessages += 1;
        }
      } else if (ev.type === 'thought') {
        totalChars += ev.payload.text.length;
      } else if (ev.type === 'run_completed') {
        completedRuns += 1;
        if (typeof ev.payload.costUsd === 'number' && Number.isFinite(ev.payload.costUsd)) {
          totalCostUsd += ev.payload.costUsd;
        }
      } else if (ev.type === 'plan_proposed') {
        totalChars += ev.payload.summary.length;
        plan = {
          planId: ev.payload.planId,
          summary: ev.payload.summary,
          steps: ev.payload.steps,
          targetFiles: ev.payload.targetFiles,
          approved: approvedPlanIds.has(ev.payload.planId),
        };
      } else if (ev.type === 'plan_approved') {
        approvedPlanIds.add(ev.payload.planId);
        if (plan) {
          plan.approved = plan.approved || plan.planId === ev.payload.planId;
        }
      } else if (ev.type === 'tool_call') {
        totalChars += ev.payload.argsJson.length;
        toolIndexByCallId.set(ev.payload.callId, tools.length);
        tools.push({
          key: `tc-${ev.payload.callId}-${ev.seq}`,
          callId: ev.payload.callId,
          toolName: ev.payload.toolName,
          argsJson: ev.payload.argsJson,
        });
      } else if (ev.type === 'tool_result') {
        totalChars += ev.payload.output.length;
        const idx = toolIndexByCallId.get(ev.payload.callId);
        const existing = idx !== undefined ? tools[idx] : undefined;
        if (idx !== undefined && existing) {
          tools[idx] = {
            ...existing,
            output: ev.payload.output,
            isError: ev.payload.isError,
            durationMs: ev.payload.durationMs,
          };
        } else {
          tools.push({
            key: `tr-${ev.payload.callId}-${ev.seq}`,
            callId: ev.payload.callId,
            toolName: ev.payload.toolName,
            argsJson: '',
            output: ev.payload.output,
            isError: ev.payload.isError,
            durationMs: ev.payload.durationMs,
          });
        }
      }
    }

    return {
      latestPlan: plan,
      toolActivity: tools.reverse(),
      stats: {
        totalEvents: events.length,
        userMessages,
        assistantMessages,
        toolCalls: tools.length,
        artifactsCount: artifacts.length,
        estimatedTokens: Math.round(totalChars / 4),
        totalCostUsd,
        completedRuns,
      },
    };
  }, [events, artifacts.length]);

  const relatedThreads = useMemo(() => {
    const activeRunByThreadId = new Map<string, ActiveRunSummary>();
    for (const run of activeRuns) {
      if (run.threadId !== thread.id) {
        activeRunByThreadId.set(run.threadId, run);
      }
    }
    const list: { thread: ThreadRecord; activeRun?: ActiveRunSummary | undefined }[] = [];
    const seen = new Set<string>();
    for (const run of activeRuns) {
      if (run.threadId === thread.id) continue;
      const t = threads.find((item) => item.id === run.threadId);
      if (t) {
        seen.add(t.id);
        list.push({ thread: t, activeRun: run });
      }
    }
    if (thread.projectId) {
      for (const t of threads) {
        if (t.id === thread.id || seen.has(t.id)) continue;
        if (t.projectId === thread.projectId) {
          seen.add(t.id);
          list.push({ thread: t, activeRun: activeRunByThreadId.get(t.id) });
        }
      }
    }
    return list.slice(0, 12);
  }, [threads, activeRuns, thread.id, thread.projectId]);

  if (!open) {
    return null;
  }

  const versions = activeArtifact
    ? [...activeArtifact.versions].sort((a, b) => a.version - b.version)
    : [];
  const activeVersion =
    versions.find((v) => v.version === selectedVersion) ?? versions[versions.length - 1];
  const artifactContent = activeVersion?.content ?? '';

  const handleCopyArtifact = async (): Promise<void> => {
    setCopyError(null);
    try {
      await navigator.clipboard.writeText(artifactContent);
      setCopiedArtifact(true);
      window.setTimeout(() => setCopiedArtifact(false), 2000);
    } catch {
      setCopyError('Clipboard unavailable in this context — use Download instead.');
    }
  };

  const handleDownloadArtifact = (): void => {
    if (!activeArtifact) return;
    const mime = activeVersion?.mimeType || 'text/plain;charset=utf-8';
    const blob = new Blob([artifactContent], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${slugifyFilename(activeArtifact.title)}-v${activeVersion?.version ?? activeArtifact.latestVersion}.${extensionForKind(activeArtifact.kind)}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const handleObserveNoca = async (lane: 'browser' | 'desktop'): Promise<void> => {
    if (!worker || worker.status !== 'online' || observingLane) return;
    setObservingLane(lane);
    setNocaError(null);
    try {
      const obs = await observeWorkerNoca(worker.id, lane);
      setManualObservation(obs);
    } catch (err) {
      setNocaError(
        err instanceof Error ? err.message : `Could not observe ${lane} on ${worker.name}.`,
      );
    } finally {
      setObservingLane(null);
    }
  };

  const handleRunChecks = async (): Promise<void> => {
    if (!thread.environmentId || runningChecks) return;
    setRunningChecks(true);
    setChangesError(null);
    try {
      await runThreadChecks(thread.id);
      await loadFiles();
      onChecksCompleted?.();
    } catch (err) {
      setChangesError(err instanceof Error ? err.message : 'Could not run checks.');
    } finally {
      setRunningChecks(false);
    }
  };

  const handleSendPendingAppMessage = async (): Promise<void> => {
    if (!pendingAppMessage || !onSendPrompt || sendingAppMessage) return;
    setSendingAppMessage(true);
    try {
      await onSendPrompt(pendingAppMessage);
      setPendingAppMessage(null);
    } catch {
      // Keep banner visible if send fails.
    } finally {
      setSendingAppMessage(false);
    }
  };

  const isWorkerOnline = Boolean(worker && worker.status === 'online');
  const bridgedMcpToolCount = worker
    ? worker.mcpServers.reduce((sum, s) => sum + (s.online ? s.toolCount : 0), 0)
    : 0;

  return (
    <div className="inspector-panel-wrap">
      <div className="inspector-panel-scrim" onClick={onClose} aria-hidden="true" />
      <aside
        className="inspector-panel"
        aria-label="Inspector"
        style={{ '--inspector-width': `${panelWidth}px` } as React.CSSProperties}
      >
        <div
          className="inspector-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize inspector panel"
          aria-valuemin={MIN_WIDTH}
          aria-valuemax={MAX_WIDTH}
          aria-valuenow={panelWidth}
          tabIndex={0}
          onPointerDown={(e) => {
            e.preventDefault();
            dragStateRef.current = { startX: e.clientX, startWidth: panelWidth };
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              setPanelWidth((w) => Math.min(MAX_WIDTH, w + 24));
            } else if (e.key === 'ArrowRight') {
              e.preventDefault();
              setPanelWidth((w) => Math.max(MIN_WIDTH, w - 24));
            }
          }}
        />

        <div className="inspector-panel__header">
          <div className="inspector-tabs" role="tablist" aria-label="Inspector views">
            {(
              [
                { id: 'live', label: 'Live' },
                { id: 'files', label: 'Files' },
                { id: 'agents', label: 'Agents' },
                { id: 'context', label: 'Context' },
              ] as { id: InspectorTab; label: string }[]
            ).map((t) => {
              const selected = activeTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  className={
                    selected
                      ? 'inspector-tab inspector-tab--active'
                      : 'inspector-tab'
                  }
                  onClick={() => onTabChange(t.id)}
                >
                  {t.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            className="cake-btn cake-btn--icon"
            aria-label="Close inspector"
            title="Close inspector (Ctrl+.)"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>

        <div className="inspector-panel__body">
          {activeTab === 'live' && (
            <div className="inspector-section-stack">
              {activeArtifact && (
                <section className="inspector-card inspector-card--flush">
                  <div className="inspector-artifact-bar">
                    <div className="inspector-artifact-bar__title-row">
                      {artifacts.length > 1 ? (
                        <select
                          aria-label="Select artifact"
                          className="cake-select inspector-artifact-select"
                          value={activeArtifact.id}
                          onChange={(e) => onSelectArtifact(e.target.value)}
                        >
                          {artifacts.map((art) => (
                            <option key={art.id} value={art.id}>
                              {art.title}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <h3 className="inspector-card__title">{activeArtifact.title}</h3>
                      )}
                    </div>

                    <div className="inspector-artifact-bar__actions">
                      {versions.length > 1 && (
                        <div
                          className="seg-control"
                          role="group"
                          aria-label="Artifact versions"
                        >
                          {versions.map((ver) => {
                            const isActive =
                              ver.version ===
                              (activeVersion?.version ?? activeArtifact.latestVersion);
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
                          void handleCopyArtifact();
                        }}
                      >
                        {copiedArtifact ? 'Copied' : 'Copy'}
                      </button>
                      <button
                        type="button"
                        className="cake-btn cake-btn--sm"
                        onClick={handleDownloadArtifact}
                      >
                        Download
                      </button>
                      {onShareArtifact && (
                        <button
                          type="button"
                          className="cake-btn cake-btn--sm"
                          onClick={() => onShareArtifact(activeArtifact.id)}
                        >
                          <ShareIcon size={14} />
                          <span>Share</span>
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="inspector-artifact-frame">
                    <SandboxedFrame
                      title={activeArtifact.title}
                      kind={activeArtifact.kind}
                      content={artifactContent}
                      mimeType={activeVersion?.mimeType}
                      mcpAppUri={activeArtifact.mcpAppUri}
                      variant="panel"
                      onStatusMessage={setAppStatus}
                      onAppMessage={setPendingAppMessage}
                    />
                  </div>

                  <div className="inspector-artifact-footer">
                    {copyError && (
                      <div className="auth-error" role="alert">
                        {copyError}
                      </div>
                    )}
                    {pendingAppMessage && (
                      <div className="inspector-app-msg-card" role="status">
                        <div className="inspector-app-msg-card__label">
                          App wants to send to chat:
                        </div>
                        <div className="inspector-app-msg-card__text">
                          {pendingAppMessage}
                        </div>
                        <div className="inspector-inline-actions">
                          {onSendPrompt && (
                            <button
                              type="button"
                              className="cake-btn cake-btn--primary cake-btn--sm"
                              disabled={sendingAppMessage}
                              onClick={() => {
                                void handleSendPendingAppMessage();
                              }}
                            >
                              {sendingAppMessage ? 'Sending…' : 'Send as prompt'}
                            </button>
                          )}
                          <button
                            type="button"
                            className="cake-btn cake-btn--sm"
                            onClick={() => setPendingAppMessage(null)}
                          >
                            Dismiss
                          </button>
                        </div>
                      </div>
                    )}
                    <p className="inspector-muted-note">
                      Runs in a sealed frame. It can&apos;t reach your Cake account or files.
                    </p>
                    {appStatus && !pendingAppMessage && (
                      <p className="inspector-muted-note">App message: {appStatus}</p>
                    )}
                  </div>
                </section>
              )}

              {isWorkerOnline && worker && (
                <section className="inspector-card">
                  <div className="inspector-card__header">
                    <div>
                      <h3 className="inspector-card__title">Live Browser &amp; Desktop</h3>
                      <p className="inspector-card__sub">
                        Inspect what {worker.name} sees right now
                      </p>
                    </div>
                    <div className="inspector-inline-actions">
                      <button
                        type="button"
                        className="cake-btn cake-btn--sm"
                        disabled={observingLane !== null}
                        onClick={() => {
                          void handleObserveNoca('browser');
                        }}
                      >
                        {observingLane === 'browser' ? 'Observing…' : 'Observe Browser'}
                      </button>
                      <button
                        type="button"
                        className="cake-btn cake-btn--sm"
                        disabled={observingLane !== null}
                        onClick={() => {
                          void handleObserveNoca('desktop');
                        }}
                      >
                        {observingLane === 'desktop' ? 'Observing…' : 'Observe Desktop'}
                      </button>
                    </div>
                  </div>

                  {nocaError && (
                    <div className="auth-error" role="alert">
                      {nocaError}
                    </div>
                  )}

                  {displayObservation ? (
                    <div className="inspector-noca-view">
                      <div className="inspector-noca-meta">
                        <span className="inspector-pill">
                          {displayObservation.lane === 'browser' ? 'Browser' : 'Desktop'}
                        </span>
                        <span className="inspector-noca-title">
                          {displayObservation.title || 'Untitled window'}
                        </span>
                        <span className="inspector-muted-note cake-tabular">
                          {formatDurationMs(displayObservation.durationMs)}
                        </span>
                      </div>
                      {displayObservation.url && (
                        <div className="inspector-noca-url cake-mono">
                          {displayObservation.url}
                        </div>
                      )}
                      <div className="inspector-muted-note cake-mono">
                        state_id: {displayObservation.stateId}
                        {displayObservation.capturedAt
                          ? ` · ${formatRelativeDate(displayObservation.capturedAt)}`
                          : ''}
                      </div>

                      {displayObservation.screenshotDataUrl && (
                        <img
                          src={displayObservation.screenshotDataUrl}
                          alt={`${displayObservation.lane} observation preview`}
                          className="inspector-noca-screenshot"
                        />
                      )}

                      {displayObservation.nodes.length > 0 ? (
                        <div className="inspector-noca-nodes">
                          {displayObservation.nodes.slice(0, 60).map((node) => (
                            <div key={node.index} className="inspector-noca-node">
                              <span className="inspector-noca-node__idx cake-mono">
                                [{node.index}]
                              </span>
                              <span className="inspector-noca-node__role">
                                {node.role}
                              </span>
                              <span className="inspector-noca-node__name">
                                {node.name || node.text || node.selector || '—'}
                              </span>
                            </div>
                          ))}
                          {displayObservation.nodes.length > 60 && (
                            <div className="inspector-muted-note">
                              +{displayObservation.nodes.length - 60} more elements
                            </div>
                          )}
                        </div>
                      ) : (
                        <p className="inspector-muted-note">
                          No interactive nodes returned in this observation.
                        </p>
                      )}
                    </div>
                  ) : (
                    <p className="inspector-muted-note">
                      Click <strong>Observe Browser</strong> or <strong>Observe Desktop</strong> to
                      capture live interactive elements from {worker.name}.
                    </p>
                  )}
                </section>
              )}

              {!activeArtifact && !isWorkerOnline && (
                <div className="inspector-empty">
                  <p className="inspector-empty__title">Nothing live yet</p>
                  <p className="inspector-muted-note">
                    Interactive artifacts, MCP apps, and live browser or desktop previews from an
                    online environment appear here.
                  </p>
                </div>
              )}
            </div>
          )}

          {activeTab === 'files' && (
            <div className="inspector-section-stack">
              {focusedFile && (
                <div className="inspector-focus-banner">
                  <div className="inspector-focus-banner__text">
                    <span className="inspector-muted-note">Referenced in chat:</span>
                    <code className="cake-mono">
                      {focusedFile.path}
                      {focusedFile.line ? `:${focusedFile.line}` : ''}
                    </code>
                  </div>
                  <div className="inspector-inline-actions">
                    <button
                      type="button"
                      className="cake-btn cake-btn--sm"
                      onClick={onOpenChanges}
                    >
                      Open Changes
                    </button>
                    <button
                      type="button"
                      className="cake-btn cake-btn--sm"
                      onClick={onClearFocusedFile}
                    >
                      Clear
                    </button>
                  </div>
                </div>
              )}

              {!thread.environmentId ? (
                <div className="inspector-empty">
                  <p className="inspector-empty__title">No environment attached</p>
                  <p className="inspector-muted-note">
                    Attach or move this chat to an online paired environment to inspect modified
                    files, diffs, and checks.
                  </p>
                </div>
              ) : (
                <>
                  <div className="inspector-files-toolbar">
                    <div className="inspector-inline-actions">
                      <button
                        type="button"
                        className="cake-btn cake-btn--sm"
                        disabled={loadingChanges}
                        onClick={() => {
                          void loadFiles();
                        }}
                      >
                        {loadingChanges ? 'Loading…' : 'Refresh'}
                      </button>
                      <button
                        type="button"
                        className="cake-btn cake-btn--sm"
                        disabled={runningChecks || !isWorkerOnline}
                        onClick={() => {
                          void handleRunChecks();
                        }}
                      >
                        {runningChecks ? 'Running checks…' : 'Run checks'}
                      </button>
                    </div>
                    <button
                      type="button"
                      className="cake-btn cake-btn--sm"
                      onClick={onOpenChanges}
                    >
                      Full Changes
                    </button>
                  </div>

                  {changesError && (
                    <div className="auth-error" role="alert">
                      {changesError}
                    </div>
                  )}

                  {changes && (
                    <div className="inspector-files-meta">
                      {changes.snapshots[0] && (
                        <div className="inspector-muted-note">
                          Latest snapshot: <strong>{changes.snapshots[0].label}</strong> ·{' '}
                          {formatRelativeDate(changes.snapshots[0].createdAt)}
                        </div>
                      )}
                      {changes.lastCheck && (
                        <div className="inspector-muted-note">
                          Last check:{' '}
                          <span
                            className={
                              changes.lastCheck.passed
                                ? 'inspector-status-pass'
                                : 'inspector-status-fail'
                            }
                          >
                            {changes.lastCheck.passed
                              ? `Passed (${formatDurationMs(changes.lastCheck.durationMs)})`
                              : `Failed (exit ${changes.lastCheck.exitCode})`}
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  {focusedFile &&
                    changes &&
                    !changes.diff.files.some((f) => pathsMatch(f.path, focusedFile.path)) && (
                      <div className="inspector-file-viewer">
                        <div className="inspector-file-viewer__header">
                          <span className="cake-mono inspector-file-viewer__path">
                            {viewedFile?.path ?? focusedFile.path}
                            {focusedFile.line ? `#L${focusedFile.line}` : ''}
                          </span>
                          {viewedFile?.truncated && (
                            <span className="inspector-pill">Truncated</span>
                          )}
                        </div>
                        {loadingViewedFile ? (
                          <p className="inspector-muted-note" style={{ padding: '10px' }}>
                            Reading {focusedFile.path}…
                          </p>
                        ) : viewedFileError ? (
                          <div className="auth-error" role="alert" style={{ margin: '8px' }}>
                            {viewedFileError}
                          </div>
                        ) : viewedFile?.binary ? (
                          <p className="inspector-muted-note" style={{ padding: '10px' }}>
                            Binary file — preview unavailable.
                          </p>
                        ) : viewedFile ? (
                          <div className="inspector-file-viewer__lines">
                            {viewedFile.content.replace(/\r\n/g, '\n').split('\n').map((lineText, idx) => {
                              const lineNum = idx + 1;
                              const isTarget = focusedFile.line === lineNum;
                              return (
                                <div
                                  key={lineNum}
                                  ref={isTarget ? targetLineRef : undefined}
                                  className={
                                    isTarget
                                      ? 'inspector-diff-line inspector-diff-line--target inspector-file-viewer__line--target'
                                      : 'inspector-diff-line'
                                  }
                                >
                                  <span className="inspector-diff-line__num cake-mono">
                                    {lineNum}
                                  </span>
                                  <code className="inspector-diff-line__code">
                                    {lineText || ' '}
                                  </code>
                                </div>
                              );
                            })}
                          </div>
                        ) : null}
                      </div>
                    )}

                  {loadingChanges && !changes ? (
                    <p className="inspector-muted-note">Loading changed files…</p>
                  ) : changes && !changes.online ? (
                    <p className="inspector-muted-note">
                      Environment is offline — reconnect your worker to view live workspace diffs.
                    </p>
                  ) : changes && changes.diff.files.length === 0 ? (
                    <p className="inspector-muted-note">
                      No modified files in this workspace right now.
                    </p>
                  ) : changes ? (
                    <div className="inspector-diff-list">
                      {changes.diff.files.map((file) => {
                        const isExpanded = Boolean(expandedFilePaths[file.path]);
                        const isFocused = Boolean(
                          focusedFile && pathsMatch(file.path, focusedFile.path),
                        );
                        return (
                          <div
                            key={file.path}
                            className={
                              isFocused
                                ? 'inspector-diff-file inspector-diff-file--focused'
                                : 'inspector-diff-file'
                            }
                          >
                            <button
                              type="button"
                              className="inspector-diff-file__header"
                              aria-expanded={isExpanded}
                              onClick={() =>
                                setExpandedFilePaths((prev) => ({
                                  ...prev,
                                  [file.path]: !prev[file.path],
                                }))
                              }
                            >
                              <span className="inspector-diff-file__status cake-mono">
                                {file.status}
                              </span>
                              <span className="inspector-diff-file__path cake-mono">
                                {file.path}
                              </span>
                              <span className="inspector-diff-file__counts cake-mono">
                                <span className="changes-counts__add">+{file.added}</span>{' '}
                                <span className="changes-counts__del">-{file.removed}</span>
                              </span>
                            </button>

                            {isExpanded && (
                              <div className="inspector-diff-file__body">
                                {file.binary ? (
                                  <div className="inspector-muted-note">Binary file changed</div>
                                ) : file.hunks.length === 0 ? (
                                  <div className="inspector-muted-note">No text hunks</div>
                                ) : (
                                  file.hunks.map((hunk) => (
                                    <div key={hunk.index} className="inspector-diff-hunk">
                                      <div className="inspector-diff-hunk__hdr cake-mono">
                                        {hunk.header}
                                      </div>
                                      <div className="inspector-diff-lines">
                                        {hunk.lines.slice(0, 120).map((line, lIdx) => {
                                          const lineNum = line.newLine ?? line.oldLine;
                                          const isTargetLine = Boolean(
                                            isFocused &&
                                              focusedFile?.line &&
                                              lineNum === focusedFile.line,
                                          );
                                          return (
                                            <div
                                              key={lIdx}
                                              ref={isTargetLine ? targetLineRef : undefined}
                                              className={
                                                line.kind === 'add'
                                                  ? `inspector-diff-line inspector-diff-line--add${isTargetLine ? ' inspector-diff-line--target' : ''}`
                                                  : line.kind === 'del'
                                                    ? `inspector-diff-line inspector-diff-line--del${isTargetLine ? ' inspector-diff-line--target' : ''}`
                                                    : `inspector-diff-line${isTargetLine ? ' inspector-diff-line--target' : ''}`
                                              }
                                            >
                                              <span className="inspector-diff-line__num cake-mono">
                                                {lineNum ?? ''}
                                              </span>
                                              <span className="inspector-diff-line__sign cake-mono">
                                                {line.kind === 'add'
                                                  ? '+'
                                                  : line.kind === 'del'
                                                    ? '-'
                                                    : ' '}
                                              </span>
                                              <code className="inspector-diff-line__code">
                                                {line.text}
                                              </code>
                                            </div>
                                          );
                                        })}
                                      </div>
                                    </div>
                                  ))
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                </>
              )}
            </div>
          )}

          {activeTab === 'agents' && (
            <div className="inspector-section-stack">
              <section className="inspector-card">
                <div className="inspector-card__header">
                  <h3 className="inspector-card__title">Plan steps</h3>
                  {latestPlan && (
                    <span className="inspector-pill">
                      {latestPlan.approved ? 'Approved' : 'Pending'}
                    </span>
                  )}
                </div>
                {latestPlan ? (
                  <div className="inspector-plan">
                    {latestPlan.summary && (
                      <p className="inspector-muted-note">{latestPlan.summary}</p>
                    )}
                    <ol className="inspector-plan__list">
                      {latestPlan.steps.map((step, idx) => (
                        <li key={idx} className="inspector-plan__step">
                          <span className="inspector-plan__num cake-tabular">{idx + 1}.</span>
                          <div className="inspector-plan__text">
                            <div>{step.title}</div>
                            {step.detail && (
                              <code className="inspector-muted-note cake-mono">
                                {step.detail}
                              </code>
                            )}
                          </div>
                        </li>
                      ))}
                    </ol>
                    {latestPlan.targetFiles.length > 0 && (
                      <div className="inspector-plan__files">
                        <span className="inspector-muted-note">Target files:</span>
                        <div className="inspector-file-chips">
                          {latestPlan.targetFiles.map((path) => (
                            <button
                              key={path}
                              type="button"
                              className="md-file-link md-file-link--code"
                              onClick={() => onFocusFile({ path })}
                            >
                              {path}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="inspector-muted-note">
                    No plan proposed in this chat yet. Switch to Plan mode to draft one.
                  </p>
                )}
              </section>

              <section className="inspector-card">
                <h3 className="inspector-card__title">Related &amp; running chats</h3>
                {relatedThreads.length === 0 ? (
                  <p className="inspector-muted-note">
                    No other active or project sibling chats right now.
                  </p>
                ) : (
                  <div className="inspector-related-list">
                    {relatedThreads.map(({ thread: rel, activeRun }) => (
                      <button
                        key={rel.id}
                        type="button"
                        className="inspector-related-row"
                        onClick={() => onSelectThread?.(rel.id)}
                      >
                        <StatusSign
                          status={activeRun ? activeRun.status : rel.status}
                          size={18}
                        />
                        <div className="inspector-related-row__meta">
                          <span className="inspector-related-row__title">{rel.title}</span>
                          <span className="inspector-muted-note">
                            {activeRun?.step
                              ? activeRun.step
                              : rel.environmentLabel ?? 'No environment'}
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </section>

              <section className="inspector-card">
                <h3 className="inspector-card__title">
                  Tool &amp; shell activity ({toolActivity.length})
                </h3>
                {toolActivity.length === 0 ? (
                  <p className="inspector-muted-note">No tool calls recorded in this chat yet.</p>
                ) : (
                  <div className="inspector-tools-list">
                    {toolActivity.map((tool) => {
                      const isExpanded = Boolean(expandedToolKeys[tool.key]);
                      const verb = formatToolVerb(tool.toolName);
                      const target = summarizeToolTarget(tool.argsJson);
                      const isPending = tool.output === undefined;
                      return (
                        <div key={tool.key} className="inspector-tool-item">
                          <button
                            type="button"
                            className="inspector-tool-item__btn"
                            aria-expanded={isExpanded}
                            onClick={() =>
                              setExpandedToolKeys((prev) => ({
                                ...prev,
                                [tool.key]: !prev[tool.key],
                              }))
                            }
                          >
                            <span className="inspector-tool-item__verb">{verb}</span>
                            <code className="inspector-tool-item__target cake-mono">
                              {target || tool.toolName}
                            </code>
                            <span className="inspector-tool-item__status">
                              {isPending
                                ? 'Running'
                                : tool.isError
                                  ? 'Failed'
                                  : tool.durationMs !== undefined
                                    ? formatDurationMs(tool.durationMs)
                                    : 'Done'}
                            </span>
                          </button>
                          {isExpanded && (
                            <div className="inspector-tool-item__detail">
                              {tool.argsJson && (
                                <pre className="tool-output-box">{tool.argsJson}</pre>
                              )}
                              {tool.output !== undefined && (
                                <pre className="tool-output-box">
                                  {tool.output || '(empty output)'}
                                </pre>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          )}

          {activeTab === 'context' && (
            <div className="inspector-section-stack">
              <section className="inspector-card">
                <div className="inspector-card__header">
                  <h3 className="inspector-card__title">Context &amp; usage meter</h3>
                  <span className="inspector-pill cake-tabular">
                    ~{stats.estimatedTokens.toLocaleString()} tokens
                  </span>
                </div>
                <div className="inspector-meter-wrap" aria-label="Estimated context window usage">
                  <div className="inspector-meter-track">
                    <div
                      className="inspector-meter-fill"
                      style={{
                        width: `${Math.min(
                          100,
                          Math.max(
                            stats.estimatedTokens > 0 ? 2 : 0,
                            Math.round((stats.estimatedTokens / 128_000) * 100),
                          ),
                        )}%`,
                      }}
                    />
                  </div>
                  <div className="inspector-meter-labels cake-tabular">
                    <span>~{stats.estimatedTokens.toLocaleString()} est. tokens</span>
                    <span>128k reference</span>
                  </div>
                </div>
                <dl className="inspector-kv-list">
                  <div className="inspector-kv-row">
                    <dt>Engine &amp; model</dt>
                    <dd>{formatEngineLabel(thread.agentEngine, thread.model)}</dd>
                  </div>
                  <div className="inspector-kv-row">
                    <dt>Tool call count</dt>
                    <dd className="cake-tabular">{stats.toolCalls}</dd>
                  </div>
                  <div className="inspector-kv-row">
                    <dt>Thread cost summary</dt>
                    <dd className="cake-tabular">
                      {formatUsd(stats.totalCostUsd)} ({stats.completedRuns}{' '}
                      {stats.completedRuns === 1 ? 'run' : 'runs'})
                    </dd>
                  </div>
                </dl>
              </section>

              <section className="inspector-card">
                <h3 className="inspector-card__title">Chat context</h3>
                <dl className="inspector-kv-list">
                  <div className="inspector-kv-row">
                    <dt>Project</dt>
                    <dd>{project?.name ?? 'None'}</dd>
                  </div>
                  <div className="inspector-kv-row">
                    <dt>Project folder</dt>
                    <dd className="cake-mono">
                      {project?.workspacePath?.trim() || 'Not set'}
                    </dd>
                  </div>
                  <div className="inspector-kv-row">
                    <dt>Environment</dt>
                    <dd>
                      {worker
                        ? `${worker.name} (${worker.status})`
                        : thread.environmentLabel ?? 'No environment'}
                    </dd>
                  </div>
                  {thread.worktreePath && (
                    <div className="inspector-kv-row">
                      <dt>Isolated branch copy</dt>
                      <dd className="cake-mono">{thread.worktreePath}</dd>
                    </div>
                  )}
                  <div className="inspector-kv-row">
                    <dt>Engine &amp; model</dt>
                    <dd>{formatEngineLabel(thread.agentEngine, thread.model)}</dd>
                  </div>
                  <div className="inspector-kv-row">
                    <dt>Mode</dt>
                    <dd style={{ textTransform: 'capitalize' }}>{thread.mode}</dd>
                  </div>
                  <div className="inspector-kv-row">
                    <dt>Approval setting</dt>
                    <dd>
                      {thread.permissionMode === 'yolo' ? 'Auto-approve' : 'Asks first'}
                    </dd>
                  </div>
                  <div className="inspector-kv-row">
                    <dt>Loaded skills</dt>
                    <dd>
                      {skills.length === 0
                        ? '0'
                        : `${skills.length} (${skills
                            .slice(0, 5)
                            .map((s) => `/${s.name}`)
                            .join(', ')}${skills.length > 5 ? '…' : ''})`}
                    </dd>
                  </div>
                  <div className="inspector-kv-row">
                    <dt>Bridged MCP tools</dt>
                    <dd>
                      {worker ? `${bridgedMcpToolCount} on ${worker.name}` : 'None'}
                    </dd>
                  </div>
                  <div className="inspector-kv-row">
                    <dt>Thread activity</dt>
                    <dd className="cake-tabular">
                      {stats.userMessages} user · {stats.assistantMessages} assistant ·{' '}
                      {stats.toolCalls} tools · {stats.artifactsCount} artifacts ·{' '}
                      {stats.totalEvents} events
                    </dd>
                  </div>
                </dl>
              </section>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
