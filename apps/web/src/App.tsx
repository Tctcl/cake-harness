import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ActiveRunSummary,
  AdminAssistState,
  AgentMode,
  ApprovalRecord,
  CustomEndpointRecord,
  InstanceInfo,
  KickstartSessionResult,
  MoveThreadResult,
  PermissionMode,
  ProjectRecord,
  RunLogEntry,
  SecondOpinionReviewResult,
  ShareLinkRecord,
  SkillSummary,
  ThreadEvent,
  ThreadRecord,
  TodaySummary,
  UserPublic,
  WorkerActivityEntry,
  WorkerPairingSession,
  WorkerRecord,
} from '@cake/shared';
import {
  approvePlan,
  connectEventStream,
  createProject,
  createThread,
  deleteProject,
  deleteThread,
  forkThread,
  getActiveRuns,
  getAuthStatus,
  getThread,
  getThreadChanges,
  getThreadDraft,
  getThreadShare,
  getTodaySummary,
  kickstartProjectStep2,
  listCustomEndpoints,
  listKeys,
  listProjects,
  listRuns,
  listSkills,
  listThreads,
  listWorkerActivity,
  listWorkers,
  logout,
  resolveApproval,
  saveThreadDraft,
  sendMessage,
  setPauseAll,
  steerThread,
  stopAdminAssist,
  stopThread,
  subscribePush,
  updateProject,
  updateThread,
  type ImageAttachmentInput,
  type StreamConnectionStatus,
} from './api/client.ts';
import { AppFrame, type ScreenId } from './components/AppFrame.tsx';
import { AuthScreen } from './components/AuthScreen.tsx';
import { ChangesScreen } from './components/ChangesScreen.tsx';
import { ChatScreen, type KickstartPendingState } from './components/ChatScreen.tsx';
import { CommandPalette } from './components/CommandPalette.tsx';
import { VERIFY_APP_PROMPT } from './components/Composer.tsx';
import { EnvironmentsScreen } from './components/EnvironmentsScreen.tsx';
import { KickstartModal } from './components/KickstartModal.tsx';
import { LearningScreen } from './components/LearningScreen.tsx';
import { PublicSharePage } from './components/PublicSharePage.tsx';
import { SettingsModal, type SettingsTab } from './components/SettingsModal.tsx';
import { StartScreen } from './components/StartScreen.tsx';
import { getStoredTheme, type ThemePreference } from './lib/theme.ts';

function getPublicShareToken(): string | null {
  try {
    const match = /^\/s\/([^/?#]+)/.exec(window.location.pathname);
    return match && match[1] ? decodeURIComponent(match[1]) : null;
  } catch {
    return null;
  }
}

const DEFAULT_MODEL_STORAGE_KEY = 'cake.defaultModel';

function getStoredDefaultModel(): string {
  try {
    return window.localStorage.getItem(DEFAULT_MODEL_STORAGE_KEY) || 'pi:auto';
  } catch {
    return 'pi:auto';
  }
}

function getInitialInviteToken(): string | null {
  try {
    const params = new URLSearchParams(window.location.search);
    const token = params.get('invite');
    return token && token.trim() ? token.trim() : null;
  } catch {
    return null;
  }
}

function getInitialResetToken(): string | null {
  try {
    const params = new URLSearchParams(window.location.search);
    const token = params.get('reset');
    return token && token.trim() ? token.trim() : null;
  } catch {
    return null;
  }
}

function getInitialNextSsoPath(): string | null {
  try {
    const params = new URLSearchParams(window.location.search);
    const next = params.get('next');
    if (
      next &&
      next.startsWith('/api/sso/') &&
      !next.startsWith('//') &&
      !next.includes('\\')
    ) {
      return next;
    }
    return null;
  } catch {
    return null;
  }
}

function extractThreadIdFromUrl(url: URL): string | null {
  const threadParam = url.searchParams.get('thread');
  if (threadParam && threadParam.trim()) {
    return threadParam.trim();
  }
  const pathMatch = /^\/threads\/([^/?#]+)/.exec(url.pathname);
  if (pathMatch && pathMatch[1]) {
    try {
      const decoded = decodeURIComponent(pathMatch[1]).trim();
      return decoded || null;
    } catch {
      return pathMatch[1].trim() || null;
    }
  }
  return null;
}

function getInitialThreadId(): string | null {
  try {
    return extractThreadIdFromUrl(new URL(window.location.href));
  } catch {
    return null;
  }
}

function arrayBufferToBase64Url(buf: ArrayBuffer | null): string {
  if (!buf) {
    return '';
  }
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return window
    .btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

const VALID_SCREENS = new Set<ScreenId>([
  'start',
  'chat',
  'changes',
  'environments',
  'learning',
]);

function getInitialScreenId(hasInitialThread: boolean): ScreenId {
  try {
    const params = new URLSearchParams(window.location.search);
    const screen = params.get('screen') as ScreenId | null;
    if (screen && VALID_SCREENS.has(screen)) {
      return screen;
    }
  } catch {
    // Ignore malformed query string.
  }
  return hasInitialThread ? 'chat' : 'start';
}

const DRAFT_SYNC_DEBOUNCE_MS = 600;
const DRAFT_ACTIVE_TYPING_GRACE_MS = 1500;

function mergeEvents(existing: ThreadEvent[], incoming: ThreadEvent): ThreadEvent[] {
  if (incoming.seq <= 0) {
    if (incoming.type === 'assistant_delta') {
      const hasFinal = existing.some(
        (e) =>
          e.seq > 0 &&
          e.type === 'assistant_message' &&
          e.payload.messageId === incoming.payload.messageId,
      );
      if (hasFinal) {
        return existing;
      }
      const existingIdx = existing.findIndex(
        (e) =>
          e.seq <= 0 &&
          e.type === 'assistant_delta' &&
          e.payload.messageId === incoming.payload.messageId,
      );
      if (existingIdx !== -1) {
        const prev = existing[existingIdx];
        if (prev && prev.type === 'assistant_delta') {
          const next = [...existing];
          next[existingIdx] = {
            ...prev,
            timestamp: incoming.timestamp,
            payload: {
              ...prev.payload,
              delta: prev.payload.delta + incoming.payload.delta,
            },
          };
          return next;
        }
      }
    } else if (incoming.type === 'tool_output_delta') {
      const hasResult = existing.some(
        (e) =>
          e.seq > 0 &&
          e.type === 'tool_result' &&
          e.payload.callId === incoming.payload.toolCallId,
      );
      if (hasResult) {
        return existing;
      }
      const existingIdx = existing.findIndex(
        (e) =>
          e.seq <= 0 &&
          e.type === 'tool_output_delta' &&
          e.payload.toolCallId === incoming.payload.toolCallId,
      );
      if (existingIdx !== -1) {
        const prev = existing[existingIdx];
        if (prev && prev.type === 'tool_output_delta') {
          const next = [...existing];
          next[existingIdx] = {
            ...prev,
            timestamp: incoming.timestamp,
            payload: {
              ...prev.payload,
              chunk: prev.payload.chunk + incoming.payload.chunk,
            },
          };
          return next;
        }
      }
    }
    return [...existing, incoming];
  }

  const persisted = existing.filter((e) => e.seq > 0);
  if (persisted.some((e) => e.seq === incoming.seq)) {
    return existing;
  }
  persisted.push(incoming);
  persisted.sort((a, b) => a.seq - b.seq);

  const ephemeral = existing.filter((e) => {
    if (e.seq > 0) {
      return false;
    }
    if (incoming.type === 'assistant_message' && e.type === 'assistant_delta') {
      return e.payload.messageId !== incoming.payload.messageId;
    }
    if (
      (incoming.type === 'run_completed' ||
        incoming.type === 'run_failed' ||
        incoming.type === 'run_paused') &&
      (e.type === 'assistant_delta' || e.type === 'tool_output_delta')
    ) {
      return e.payload.runId !== incoming.payload.runId;
    }
    if (incoming.type === 'tool_result' && e.type === 'tool_output_delta') {
      return e.payload.toolCallId !== incoming.payload.callId;
    }
    return true;
  });

  return [...persisted, ...ephemeral];
}

function deriveThreadFromEvent(thread: ThreadRecord, event: ThreadEvent): ThreadRecord {
  switch (event.type) {
    case 'run_started':
      return { ...thread, status: 'running', updatedAt: event.timestamp };
    case 'run_paused':
      return { ...thread, status: 'paused', updatedAt: event.timestamp };
    case 'run_resumed':
      return { ...thread, status: 'running', updatedAt: event.timestamp };
    case 'approval_requested':
      return { ...thread, status: 'needs-you', updatedAt: event.timestamp };
    case 'approval_resolved':
      return { ...thread, status: 'running', updatedAt: event.timestamp };
    case 'plan_approved':
      return { ...thread, mode: event.payload.nextMode, updatedAt: event.timestamp };
    case 'mode_changed':
      return {
        ...thread,
        mode: event.payload.mode,
        permissionMode: event.payload.permissionMode,
        updatedAt: event.timestamp,
      };
    case 'run_completed':
      return {
        ...thread,
        status: event.payload.outcome === 'pass' ? 'finished' : event.payload.outcome === 'paused' ? 'paused' : 'failed',
        updatedAt: event.timestamp,
      };
    case 'run_failed':
      return { ...thread, status: 'failed', updatedAt: event.timestamp };
    default:
      return { ...thread, updatedAt: event.timestamp };
  }
}

export function App() {
  const shareToken = getPublicShareToken();
  if (shareToken) {
    return <PublicSharePage token={shareToken} />;
  }
  return <AuthenticatedApp />;
}

function AuthenticatedApp() {
  const [authChecked, setAuthChecked] = useState(false);
  const [needsBootstrap, setNeedsBootstrap] = useState(false);
  const [bootstrapTokenRequired, setBootstrapTokenRequired] = useState(false);
  const [user, setUser] = useState<UserPublic | null>(null);
  const [instanceInfo, setInstanceInfo] = useState<InstanceInfo | null>(null);
  const [assistState, setAssistState] = useState<AdminAssistState | null>(null);
  const [hasHubSharedKey, setHasHubSharedKey] = useState(false);
  const [inviteToken] = useState<string | null>(() => getInitialInviteToken());
  const [resetToken] = useState<string | null>(() => getInitialResetToken());
  const [nextSsoPath] = useState<string | null>(() => getInitialNextSsoPath());
  const [initialThreadId] = useState<string | null>(() => getInitialThreadId());

  const [activeScreen, setActiveScreen] = useState<ScreenId>(() =>
    getInitialScreenId(Boolean(getInitialThreadId())),
  );
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [threads, setThreads] = useState<ThreadRecord[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(() => initialThreadId);
  const [threadEvents, setThreadEvents] = useState<Record<string, ThreadEvent[]>>({});
  const [threadApprovals, setThreadApprovals] = useState<Record<string, ApprovalRecord[]>>({});
  const [draftsByThread, setDraftsByThread] = useState<Record<string, string>>({});
  const [changedFilesByThread, setChangedFilesByThread] = useState<Record<string, number>>({});

  const [activeRuns, setActiveRuns] = useState<ActiveRunSummary[]>([]);
  const [pausedAll, setPausedAll] = useState(false);
  const [pauseAllError, setPauseAllError] = useState<string | null>(null);
  const [todaySummary, setTodaySummary] = useState<TodaySummary | null>(null);
  const [runsLog, setRunsLog] = useState<RunLogEntry[]>([]);
  const [loadingRuns, setLoadingRuns] = useState(false);
  const [workers, setWorkers] = useState<WorkerRecord[]>([]);
  const [workerActivity, setWorkerActivity] = useState<WorkerActivityEntry[]>([]);
  const [latestPairingUpdate, setLatestPairingUpdate] = useState<WorkerPairingSession | null>(null);
  const [customEndpoints, setCustomEndpoints] = useState<CustomEndpointRecord[]>([]);
  const [hasApiKeys, setHasApiKeys] = useState(false);
  const [workspaceLoaded, setWorkspaceLoaded] = useState(false);
  const [skills, setSkills] = useState<SkillSummary[]>([]);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab | undefined>(
    undefined,
  );
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [kickstartOpen, setKickstartOpen] = useState(false);
  const [sharesByThread, setSharesByThread] = useState<Record<string, ShareLinkRecord | null>>({});
  const [kickstartPendingByThread, setKickstartPendingByThread] = useState<
    Record<string, KickstartPendingState>
  >({});
  const [theme, setTheme] = useState<ThemePreference>(() => getStoredTheme());
  const [defaultModelId, setDefaultModelId] = useState<string>(() => getStoredDefaultModel());
  const [sseReconnecting, setSseReconnecting] = useState(false);

  const settingsTriggerRef = useRef<HTMLButtonElement | null>(null);
  const mobileSettingsTriggerRef = useRef<HTMLButtonElement | null>(null);
  const kickstartTriggerRef = useRef<HTMLButtonElement | null>(null);
  const latestSeqRef = useRef(0);
  const activeThreadIdRef = useRef<string | null>(null);
  const threadsRef = useRef<ThreadRecord[]>([]);
  const workersRef = useRef<WorkerRecord[]>([]);
  const threadEventsRef = useRef<Record<string, ThreadEvent[]>>({});
  const draftSaveTimersRef = useRef<Record<string, number>>({});
  const lastDraftEditAtRef = useRef<Record<string, number>>({});

  useEffect(() => {
    activeThreadIdRef.current = activeThreadId;
  }, [activeThreadId]);

  useEffect(() => {
    threadsRef.current = threads;
  }, [threads]);

  useEffect(() => {
    workersRef.current = workers;
  }, [workers]);

  useEffect(() => {
    threadEventsRef.current = threadEvents;
  }, [threadEvents]);

  useEffect(() => {
    return () => {
      for (const timerId of Object.values(draftSaveTimersRef.current)) {
        window.clearTimeout(timerId);
      }
      draftSaveTimersRef.current = {};
    };
  }, []);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) {
      return;
    }
    const handleSwMessage = (event: MessageEvent): void => {
      const data = event.data as { type?: unknown; url?: unknown } | null;
      if (!data || data.type !== 'cake:open-url' || typeof data.url !== 'string') {
        return;
      }
      try {
        const parsed = new URL(data.url, window.location.origin);
        const targetThreadId = extractThreadIdFromUrl(parsed);
        if (targetThreadId) {
          setActiveThreadId(targetThreadId);
          setActiveScreen('chat');
        }
      } catch {
        // Ignore malformed deep-link URLs.
      }
    };
    navigator.serviceWorker.addEventListener('message', handleSwMessage);
    return () => {
      navigator.serviceWorker.removeEventListener('message', handleSwMessage);
    };
  }, []);

  const refreshThreadChangesCount = useCallback(async (threadId: string): Promise<void> => {
    try {
      const res = await getThreadChanges(threadId);
      setChangedFilesByThread((prev) =>
        prev[threadId] === res.diff.files.length
          ? prev
          : { ...prev, [threadId]: res.diff.files.length },
      );
    } catch {
      // Ignore transient errors when worker is offline or unavailable.
    }
  }, []);

  const refreshSkills = useCallback(async (): Promise<void> => {
    try {
      const next = await listSkills();
      setSkills(next);
    } catch {
      // Ignore transient errors when loading skills.
    }
  }, []);

  const refreshWorkspace = useCallback(async (): Promise<void> => {
    const [
      projRes,
      thrRes,
      activeRes,
      todayRes,
      runsRes,
      workersRes,
      activityRes,
      endpointsRes,
      skillsRes,
      keysRes,
    ] = await Promise.allSettled([
      listProjects(),
      listThreads(),
      getActiveRuns(),
      getTodaySummary(),
      listRuns(50),
      listWorkers(),
      listWorkerActivity({ limit: 50 }),
      listCustomEndpoints(),
      listSkills(),
      listKeys(),
    ]);

    if (projRes.status === 'fulfilled') {
      setProjects(projRes.value);
    }
    if (thrRes.status === 'fulfilled') {
      setThreads(thrRes.value);
    }
    if (activeRes.status === 'fulfilled') {
      setActiveRuns(activeRes.value.runs);
      setPausedAll(activeRes.value.pausedAll);
    }
    if (todayRes.status === 'fulfilled') {
      setTodaySummary(todayRes.value);
    }
    if (runsRes.status === 'fulfilled') {
      setRunsLog(runsRes.value);
    }
    if (workersRes.status === 'fulfilled') {
      setWorkers(workersRes.value);
    }
    if (activityRes.status === 'fulfilled') {
      setWorkerActivity(activityRes.value);
    }
    if (endpointsRes.status === 'fulfilled') {
      setCustomEndpoints(endpointsRes.value);
    }
    if (skillsRes.status === 'fulfilled') {
      setSkills(skillsRes.value);
    }
    if (keysRes.status === 'fulfilled') {
      setHasApiKeys(keysRes.value.length > 0);
    }
    setWorkspaceLoaded(true);
  }, []);

  const loadThreadDetail = useCallback(async (threadId: string): Promise<void> => {
    const [detail, draftState] = await Promise.all([
      getThread(threadId),
      getThreadDraft(threadId).catch(() => null),
    ]);
    setThreads((prev) => {
      const exists = prev.some((t) => t.id === detail.thread.id);
      if (!exists) {
        return [detail.thread, ...prev];
      }
      return prev.map((t) => (t.id === detail.thread.id ? detail.thread : t));
    });
    setThreadEvents((prev) => ({
      ...prev,
      [threadId]: [...detail.events].sort((a, b) => a.seq - b.seq),
    }));
    if (detail.approvals) {
      const approvals = detail.approvals;
      setThreadApprovals((prev) => ({
        ...prev,
        [threadId]: approvals,
      }));
    }
    if (draftState) {
      const hasPendingSave = draftSaveTimersRef.current[threadId] !== undefined;
      const editedRecently =
        Date.now() - (lastDraftEditAtRef.current[threadId] ?? 0) <
        DRAFT_ACTIVE_TYPING_GRACE_MS;
      if (!hasPendingSave && !editedRecently) {
        setDraftsByThread((prev) =>
          prev[threadId] === draftState.text
            ? prev
            : { ...prev, [threadId]: draftState.text },
        );
      }
    }
    for (const ev of detail.events) {
      if (ev.seq > latestSeqRef.current) {
        latestSeqRef.current = ev.seq;
      }
    }
  }, []);

  useEffect(() => {
    let active = true;
    void getAuthStatus()
      .then((status) => {
        if (!active) return;
        setNeedsBootstrap(status.needsBootstrap);
        setBootstrapTokenRequired(Boolean(status.bootstrapTokenRequired));
        setInstanceInfo(status.instance ?? null);
        setAssistState(status.assist ?? null);
        setHasHubSharedKey(Boolean(status.hasHubSharedKey));
        if (status.authenticated && status.user) {
          if (nextSsoPath && nextSsoPath.startsWith('/api/sso/')) {
            window.location.assign(nextSsoPath);
            return;
          }
          setUser(status.user);
        } else {
          setUser(null);
        }
      })
      .catch(() => {
        if (!active) return;
        setUser(null);
      })
      .finally(() => {
        if (active) setAuthChecked(true);
      });
    return () => {
      active = false;
    };
  }, [nextSsoPath]);

  useEffect(() => {
    if (!user) {
      return;
    }
    void refreshWorkspace();
  }, [user, refreshWorkspace]);

  useEffect(() => {
    if (!user) {
      return;
    }
    if (
      typeof window === 'undefined' ||
      !('serviceWorker' in navigator) ||
      !('PushManager' in window) ||
      !('Notification' in window) ||
      Notification.permission !== 'granted'
    ) {
      return;
    }
    let active = true;
    void (async () => {
      try {
        const reg =
          (await navigator.serviceWorker.getRegistration('/sw.js')) ??
          (await navigator.serviceWorker.register('/sw.js', { scope: '/' }));
        await navigator.serviceWorker.ready;
        if (!active) return;
        const sub = await reg.pushManager.getSubscription();
        if (!sub || !active) return;
        const json = sub.toJSON();
        const p256dh = json.keys?.p256dh || arrayBufferToBase64Url(sub.getKey('p256dh'));
        const auth = json.keys?.auth || arrayBufferToBase64Url(sub.getKey('auth'));
        if (!p256dh || !auth || !active) return;
        await subscribePush({
          endpoint: sub.endpoint,
          keys: { p256dh, auth },
        });
      } catch {
        // Ignore silent push subscription sync failures.
      }
    })();
    return () => {
      active = false;
    };
  }, [user?.id]);

  useEffect(() => {
    if (!user || !activeThreadId) {
      return;
    }
    void loadThreadDetail(activeThreadId);
  }, [user, activeThreadId, loadThreadDetail]);

  useEffect(() => {
    if (!user) {
      return;
    }

    setSseReconnecting(false);
    const disconnect = connectEventStream({
      afterSeq: latestSeqRef.current,
      onStatus: (status: StreamConnectionStatus) => {
        if (status === 'open') {
          setSseReconnecting(false);
        } else if (status === 'reconnecting' || status === 'closed') {
          setSseReconnecting(true);
        }
      },
      onEvent: (event) => {
        if (event.seq > latestSeqRef.current) {
          latestSeqRef.current = event.seq;
        }
        setThreadEvents((prev) => ({
          ...prev,
          [event.threadId]: mergeEvents(prev[event.threadId] ?? [], event),
        }));
        setThreads((prev) =>
          prev.map((t) => (t.id === event.threadId ? deriveThreadFromEvent(t, event) : t)),
        );
        if (event.type === 'run_completed' || event.type === 'run_failed' || event.type === 'run_started') {
          void getActiveRuns()
            .then((res) => {
              setActiveRuns(res.runs);
              setPausedAll(res.pausedAll);
            })
            .catch(() => {});
          if (event.type !== 'run_started') {
            void getTodaySummary().then(setTodaySummary).catch(() => {});
            void listRuns(50).then(setRunsLog).catch(() => {});
          }
          if (event.type === 'run_completed') {
            const eventThread = threadsRef.current.find((t) => t.id === event.threadId);
            const isOnline = Boolean(
              eventThread?.environmentId &&
                workersRef.current.some(
                  (w) => w.id === eventThread.environmentId && w.status === 'online',
                ),
            );
            if (isOnline) {
              void refreshThreadChangesCount(event.threadId);
            }
          }
        }
      },
      onPauseAll: (paused) => {
        setPausedAll(paused);
        void getActiveRuns()
          .then((res) => {
            setActiveRuns(res.runs);
            setPausedAll(res.pausedAll);
          })
          .catch(() => {});
      },
      onRunsUpdated: (payload) => {
        setActiveRuns(payload.runs);
        setPausedAll(payload.pausedAll);
      },
      onWorkersUpdated: (nextWorkers) => {
        if (nextWorkers === null) {
          void listWorkers().then(setWorkers).catch(() => {});
        } else {
          setWorkers(nextWorkers);
        }
      },
      onWorkerActivity: (entry) => {
        setWorkerActivity((prev) => [entry, ...prev.filter((e) => e.id !== entry.id)].slice(0, 100));
      },
      onPairingUpdated: (pairing) => {
        setLatestPairingUpdate(pairing);
        if (pairing.status === 'confirmed') {
          void listWorkers().then(setWorkers).catch(() => {});
        }
      },
      onDraftUpdated: (draft) => {
        const hasPendingSave = draftSaveTimersRef.current[draft.threadId] !== undefined;
        const editedRecently =
          Date.now() - (lastDraftEditAtRef.current[draft.threadId] ?? 0) <
          DRAFT_ACTIVE_TYPING_GRACE_MS;
        if (hasPendingSave || editedRecently) {
          return;
        }
        setDraftsByThread((prev) =>
          prev[draft.threadId] === draft.text
            ? prev
            : { ...prev, [draft.threadId]: draft.text },
        );
      },
      onThreadRewound: ({ threadId, rewindToSeq }) => {
        setThreadEvents((prev) => {
          const existing = prev[threadId];
          if (!existing) {
            return prev;
          }
          return {
            ...prev,
            [threadId]: existing.filter((ev) => ev.seq <= rewindToSeq),
          };
        });
      },
      onParticipantsUpdated: ({ threadId, token, participants }) => {
        let matched = false;
        setSharesByThread((prev) => {
          const next = { ...prev };
          if (threadId && next[threadId]) {
            matched = true;
            next[threadId] = { ...next[threadId], participants };
            return next;
          }
          if (token) {
            for (const [tid, share] of Object.entries(next)) {
              if (share && share.token === token) {
                matched = true;
                next[tid] = { ...share, participants };
              }
            }
          }
          return matched ? next : prev;
        });
        const targetThreadId = threadId ?? activeThreadIdRef.current;
        if (!matched && targetThreadId) {
          void getThreadShare(targetThreadId)
            .then((share) => {
              setSharesByThread((prev) => ({ ...prev, [targetThreadId]: share }));
            })
            .catch(() => {});
        }
      },
      onCatchUp: () => {
        void refreshWorkspace();
        if (activeThreadIdRef.current) {
          void loadThreadDetail(activeThreadIdRef.current);
        }
      },
    });

    return disconnect;
  }, [user, refreshWorkspace, loadThreadDetail]);

  const getLastReadSeqForThread = (threadId: string): number => {
    const events = threadEventsRef.current[threadId];
    if (!events || events.length === 0) {
      return 0;
    }
    let maxSeq = 0;
    for (const ev of events) {
      if (ev.seq > maxSeq) {
        maxSeq = ev.seq;
      }
    }
    return maxSeq;
  };

  const handleDraftChange = (threadId: string, value: string): void => {
    setDraftsByThread((prev) => ({ ...prev, [threadId]: value }));
    lastDraftEditAtRef.current[threadId] = Date.now();
    const existingTimer = draftSaveTimersRef.current[threadId];
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
    }
    draftSaveTimersRef.current[threadId] = window.setTimeout(() => {
      delete draftSaveTimersRef.current[threadId];
      const lastReadSeq = getLastReadSeqForThread(threadId);
      void saveThreadDraft(threadId, { text: value, lastReadSeq }).catch(() => {});
    }, DRAFT_SYNC_DEBOUNCE_MS);
  };

  const flushDraftReset = (threadId: string): void => {
    const existingTimer = draftSaveTimersRef.current[threadId];
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
      delete draftSaveTimersRef.current[threadId];
    }
    lastDraftEditAtRef.current[threadId] = Date.now();
    setDraftsByThread((prev) => ({ ...prev, [threadId]: '' }));
    const lastReadSeq = getLastReadSeqForThread(threadId);
    void saveThreadDraft(threadId, { text: '', lastReadSeq }).catch(() => {});
  };

  const handleSelectThread = (threadId: string): void => {
    setActiveThreadId(threadId);
    setActiveScreen('chat');
  };

  const handleDeleteThread = async (threadId: string): Promise<void> => {
    await deleteThread(threadId);
    const existingTimer = draftSaveTimersRef.current[threadId];
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
      delete draftSaveTimersRef.current[threadId];
    }
    const remaining = threadsRef.current.filter((t) => t.id !== threadId);
    setThreads((prev) => prev.filter((t) => t.id !== threadId));
    setThreadEvents((prev) => {
      if (!(threadId in prev)) return prev;
      const next = { ...prev };
      delete next[threadId];
      return next;
    });
    setThreadApprovals((prev) => {
      if (!(threadId in prev)) return prev;
      const next = { ...prev };
      delete next[threadId];
      return next;
    });
    setDraftsByThread((prev) => {
      if (!(threadId in prev)) return prev;
      const next = { ...prev };
      delete next[threadId];
      return next;
    });
    setChangedFilesByThread((prev) => {
      if (!(threadId in prev)) return prev;
      const next = { ...prev };
      delete next[threadId];
      return next;
    });
    setSharesByThread((prev) => {
      if (!(threadId in prev)) return prev;
      const next = { ...prev };
      delete next[threadId];
      return next;
    });
    setKickstartPendingByThread((prev) => {
      if (!(threadId in prev)) return prev;
      const next = { ...prev };
      delete next[threadId];
      return next;
    });

    if (activeThreadIdRef.current === threadId) {
      setActiveThreadId(remaining[0]?.id ?? null);
      if (activeScreen === 'chat') {
        setActiveScreen('start');
      }
    }
    void getActiveRuns()
      .then((res) => {
        setActiveRuns(res.runs);
        setPausedAll(res.pausedAll);
      })
      .catch(() => {});
  };

  const handleStartChat = async (input: {
    title?: string;
    text: string;
    projectId: string | null;
    environmentId: string | null;
    useWorktree?: boolean;
    agentEngine: string;
    model: string;
    mode: AgentMode;
    attachments?: ImageAttachmentInput[] | undefined;
  }): Promise<void> => {
    const derivedTitle =
      input.title?.trim() || input.text.split('\n')[0]?.slice(0, 64) || 'New chat';
    const selectedWorker = input.environmentId
      ? workers.find((w) => w.id === input.environmentId)
      : undefined;
    const created = await createThread({
      title: derivedTitle,
      projectId: input.projectId,
      environmentId: input.environmentId,
      ...(selectedWorker ? { environmentLabel: selectedWorker.name } : {}),
      ...(input.environmentId && input.useWorktree ? { useWorktree: true } : {}),
      agentEngine: input.agentEngine,
      model: input.model,
      mode: input.mode,
      permissionMode: 'ask',
      initialMessage: input.text,
      ...(input.attachments?.length ? { attachments: input.attachments } : {}),
      clientMutationId: crypto.randomUUID(),
    });

    setThreads((prev) => [created.thread, ...prev.filter((t) => t.id !== created.thread.id)]);
    setThreadEvents((prev) => ({
      ...prev,
      [created.thread.id]: created.events,
    }));
    setActiveThreadId(created.thread.id);
    setActiveScreen('chat');
    void getActiveRuns()
      .then((res) => {
        setActiveRuns(res.runs);
        setPausedAll(res.pausedAll);
      })
      .catch(() => {});
  };

  const handleVerifyApp = async (sourceThread: ThreadRecord): Promise<void> => {
    await handleStartChat({
      title: `Verify: ${sourceThread.title}`,
      text: VERIFY_APP_PROMPT,
      projectId: sourceThread.projectId,
      environmentId: sourceThread.environmentId,
      agentEngine: sourceThread.agentEngine,
      model: sourceThread.model,
      mode: 'plan',
    });
  };

  const handleCreateProject = async (input: {
    name: string;
    status: 'active' | 'parked';
  }): Promise<void> => {
    const project = await createProject(input);
    setProjects((prev) => [project, ...prev]);
    if (project.status === 'active') {
      setSelectedProjectId(project.id);
    }
  };

  const handleToggleProjectStatus = async (project: ProjectRecord): Promise<void> => {
    const nextStatus = project.status === 'active' ? 'parked' : 'active';
    const updated = await updateProject(project.id, { status: nextStatus });
    setProjects((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    if (selectedProjectId === project.id && nextStatus === 'parked') {
      setSelectedProjectId(null);
    }
  };

  const handleProjectUpdated = (updated: ProjectRecord): void => {
    setProjects((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    if (selectedProjectId === updated.id && updated.status === 'archived') {
      setSelectedProjectId(null);
    }
  };

  const handleDeleteProject = async (projectId: string): Promise<void> => {
    await deleteProject(projectId);
    setProjects((prev) => prev.filter((p) => p.id !== projectId));
    if (selectedProjectId === projectId) {
      setSelectedProjectId(null);
    }
    setThreads((prev) =>
      prev.map((t) => (t.projectId === projectId ? { ...t, projectId: null } : t)),
    );
  };

  const handleTogglePauseAll = async (): Promise<void> => {
    const next = !pausedAll;
    setPausedAll(next);
    setPauseAllError(null);
    try {
      const res = await setPauseAll(next);
      setPausedAll(res.pausedAll);
      const active = await getActiveRuns();
      setActiveRuns(active.runs);
      setPausedAll(active.pausedAll);
    } catch (err) {
      setPausedAll(!next);
      setPauseAllError(
        err instanceof Error ? err.message : 'Could not update Pause All state.',
      );
    }
  };

  const openSettings = (tab?: SettingsTab): void => {
    setSettingsInitialTab(tab ?? 'account');
    setSettingsOpen(true);
  };

  const resetScopedWorkspaceView = (): void => {
    setSelectedProjectId(null);
    setActiveThreadId(null);
    setActiveScreen('start');
    setThreads([]);
    setProjects([]);
    setThreadEvents({});
    setThreadApprovals({});
    setDraftsByThread({});
    setChangedFilesByThread({});
    setSharesByThread({});
    setKickstartPendingByThread({});
    setWorkers([]);
    setHasApiKeys(false);
    setWorkspaceLoaded(false);
  };

  const syncAfterAssistChange = async (): Promise<void> => {
    resetScopedWorkspaceView();
    const status = await getAuthStatus();
    setInstanceInfo(status.instance ?? null);
    setAssistState(status.assist ?? null);
    setHasHubSharedKey(Boolean(status.hasHubSharedKey));
    setUser(status.authenticated ? status.user : null);
    if (status.authenticated && status.user) {
      await refreshWorkspace();
    }
  };

  const handleStartAssist = async (): Promise<void> => {
    await syncAfterAssistChange();
  };

  const handleExitAssist = async (): Promise<void> => {
    await stopAdminAssist();
    await syncAfterAssistChange();
  };

  const handlePauseAllHub = async (): Promise<void> => {
    setPausedAll(true);
    const active = await getActiveRuns();
    setActiveRuns(active.runs);
    setPausedAll(active.pausedAll);
  };

  const handleLogout = async (): Promise<void> => {
    await logout();
    setSettingsOpen(false);
    setUser(null);
    setAssistState(null);
    setHasHubSharedKey(false);
    setThreads([]);
    setProjects([]);
    setActiveThreadId(null);
    setActiveRuns([]);
    setWorkers([]);
    setWorkerActivity([]);
    setLatestPairingUpdate(null);
    setCustomEndpoints([]);
    setHasApiKeys(false);
    setWorkspaceLoaded(false);
    setSkills([]);
    setChangedFilesByThread({});
    setSharesByThread({});
    setKickstartPendingByThread({});
  };

  const handleDefaultModelChange = (modelId: string): void => {
    setDefaultModelId(modelId);
    try {
      window.localStorage.setItem(DEFAULT_MODEL_STORAGE_KEY, modelId);
    } catch {
      // Ignore storage errors.
    }
  };

  const currentThread =
    (activeThreadId ? threads.find((t) => t.id === activeThreadId) : undefined) ??
    threads[0] ??
    null;

  const currentThreadId = currentThread?.id ?? null;
  const currentThreadEnvId = currentThread?.environmentId ?? null;
  const currentThreadWorkerOnline = Boolean(
    currentThreadEnvId &&
      workers.some((w) => w.id === currentThreadEnvId && w.status === 'online'),
  );

  useEffect(() => {
    if (!user || !currentThreadId || !currentThreadWorkerOnline) {
      return;
    }
    void refreshThreadChangesCount(currentThreadId);
  }, [user, currentThreadId, currentThreadWorkerOnline, refreshThreadChangesCount]);

  useEffect(() => {
    if (!user) {
      return;
    }
    try {
      const url = new URL(window.location.href);
      if (/^\/threads\/[^/?#]+/.test(url.pathname)) {
        url.pathname = '/';
      }
      url.searchParams.set('screen', activeScreen);
      if (activeThreadId) {
        url.searchParams.set('thread', activeThreadId);
      } else {
        url.searchParams.delete('thread');
      }
      const nextRelative = `${url.pathname}${url.search}${url.hash}`;
      const currentRelative = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (nextRelative !== currentRelative) {
        window.history.replaceState(null, '', nextRelative);
      }
    } catch {
      // Ignore history API errors in restricted environments.
    }
  }, [user, activeScreen, activeThreadId]);

  const hasConfiguredProvider =
    !workspaceLoaded ||
    hasApiKeys ||
    hasHubSharedKey ||
    customEndpoints.length > 0 ||
    workers.some((w) => w.status === 'online');

  if (!authChecked) {
    return <main className="auth-page" aria-busy="true" />;
  }

  if (!user) {
    return (
      <AuthScreen
        needsBootstrap={needsBootstrap}
        bootstrapTokenRequired={bootstrapTokenRequired}
        initialInviteToken={inviteToken}
        initialResetToken={resetToken}
        instanceInfo={instanceInfo}
        onAuthenticated={(authedUser) => {
          setNeedsBootstrap(false);
          setBootstrapTokenRequired(false);
          if (nextSsoPath && nextSsoPath.startsWith('/api/sso/')) {
            window.location.assign(nextSsoPath);
            return;
          }
          setUser(authedUser);
          void getAuthStatus()
            .then((status) => {
              setAssistState(status.assist ?? null);
              setHasHubSharedKey(Boolean(status.hasHubSharedKey));
            })
            .catch(() => {});
        }}
      />
    );
  }

  const effectiveKickstartPending: KickstartPendingState | null = (() => {
    if (!currentThread) return null;
    const localPending = kickstartPendingByThread[currentThread.id];
    if (currentThread.kickstartStep === 2) {
      return null;
    }
    if (currentThread.kickstartStep === 1 && currentThread.projectId) {
      return {
        projectId: currentThread.projectId,
        step2AgentEngine:
          currentThread.kickstartStep2Engine ??
          localPending?.step2AgentEngine ??
          currentThread.agentEngine,
        step2Model:
          currentThread.kickstartStep2Model ??
          localPending?.step2Model ??
          currentThread.model,
      };
    }
    return localPending ?? null;
  })();

  useEffect(() => {
    if (!user) {
      return;
    }
    const handleGlobalShortcuts = (event: KeyboardEvent): void => {
      const mod = event.metaKey || event.ctrlKey;
      if (!mod || event.altKey) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === 'k') {
        event.preventDefault();
        setSettingsOpen(false);
        setKickstartOpen(false);
        setCommandPaletteOpen((prev) => !prev);
        return;
      }
      if (key === 'n' && !event.shiftKey) {
        event.preventDefault();
        setCommandPaletteOpen(false);
        setSettingsOpen(false);
        setKickstartOpen(false);
        setActiveScreen('start');
        return;
      }
      if (event.key === ',') {
        event.preventDefault();
        setCommandPaletteOpen(false);
        setKickstartOpen(false);
        setSettingsInitialTab('account');
        setSettingsOpen(true);
      }
    };
    window.addEventListener('keydown', handleGlobalShortcuts);
    return () => window.removeEventListener('keydown', handleGlobalShortcuts);
  }, [user]);

  return (
    <>
      {sseReconnecting && (
        <div className="sse-reconnecting-pill" role="status" aria-live="polite">
          <span className="sse-reconnecting-pill__dot" aria-hidden="true" />
          <span>Reconnecting…</span>
        </div>
      )}
      <AppFrame
        instanceInfo={instanceInfo}
        assistState={assistState}
        onExitAssist={handleExitAssist}
        activeScreen={activeScreen}
        onNavigate={(screen) => {
          if (screen === 'chat' && !activeThreadId && threads[0]) {
            setActiveThreadId(threads[0].id);
          }
          setActiveScreen(screen);
        }}
        projects={projects}
        activeProjectId={selectedProjectId}
        onSelectProject={setSelectedProjectId}
        onCreateProject={handleCreateProject}
        onToggleProjectStatus={handleToggleProjectStatus}
        threads={threads}
        activeThreadId={currentThreadId}
        onSelectThread={handleSelectThread}
        onDeleteThread={handleDeleteThread}
        activeRuns={activeRuns}
        pausedAll={pausedAll}
        pauseAllError={pauseAllError}
        onDismissPauseAllError={() => setPauseAllError(null)}
        onTogglePauseAll={handleTogglePauseAll}
        onOpenSettings={() => openSettings()}
        onOpenCommandPalette={() => {
          setSettingsOpen(false);
          setCommandPaletteOpen(true);
        }}
        settingsTriggerRef={settingsTriggerRef}
      >
        {activeScreen === 'start' && (
          <StartScreen
            instanceInfo={instanceInfo}
            projects={projects}
            workers={workers}
            customEndpoints={customEndpoints}
            skills={skills}
            selectedProjectId={selectedProjectId}
            onSelectProject={setSelectedProjectId}
            threads={threads}
            todaySummary={todaySummary}
            pausedAll={pausedAll}
            hasConfiguredProvider={hasConfiguredProvider}
            defaultModelId={defaultModelId}
            onSelectThread={handleSelectThread}
            onDeleteThread={handleDeleteThread}
            onOpenSettings={openSettings}
            onOpenEnvironments={() => setActiveScreen('environments')}
            onOpenKickstart={() => setKickstartOpen(true)}
            onOpenLearning={() => setActiveScreen('learning')}
            onProjectUpdated={handleProjectUpdated}
            onDeleteProject={handleDeleteProject}
            onCreateProject={handleCreateProject}
            kickstartTriggerRef={kickstartTriggerRef}
            mobileSettingsTriggerRef={mobileSettingsTriggerRef}
            onStartChat={handleStartChat}
          />
        )}

        {activeScreen === 'chat' && (
          <ChatScreen
            thread={currentThread}
            threads={threads}
            activeRuns={activeRuns}
            workers={workers}
            projects={projects}
            customEndpoints={customEndpoints}
            skills={skills}
            events={currentThreadId ? (threadEvents[currentThreadId] ?? []) : []}
            approvals={currentThreadId ? (threadApprovals[currentThreadId] ?? []) : []}
            changedFilesCount={
              currentThreadId ? (changedFilesByThread[currentThreadId] ?? 0) : 0
            }
            pausedAll={pausedAll}
            draft={currentThreadId ? (draftsByThread[currentThreadId] ?? '') : ''}
            threadShare={currentThreadId ? sharesByThread[currentThreadId] : undefined}
            kickstartPending={effectiveKickstartPending}
            onDraftChange={(value) => {
              if (!currentThreadId) return;
              handleDraftChange(currentThreadId, value);
            }}
            onThreadShareChange={(threadId, share) => {
              setSharesByThread((prev) => ({ ...prev, [threadId]: share }));
            }}
            onStartKickstartStep2={
              currentThread && effectiveKickstartPending
                ? async () => {
                    await kickstartProjectStep2(effectiveKickstartPending.projectId, {
                      threadId: currentThread.id,
                      agentEngine: effectiveKickstartPending.step2AgentEngine,
                      model: effectiveKickstartPending.step2Model,
                    });
                    setThreads((prev) =>
                      prev.map((t) =>
                        t.id === currentThread.id ? { ...t, kickstartStep: 2 } : t,
                      ),
                    );
                    setKickstartPendingByThread((prev) => {
                      const next = { ...prev };
                      delete next[currentThread.id];
                      return next;
                    });
                    void getActiveRuns()
                      .then((res) => {
                        setActiveRuns(res.runs);
                        setPausedAll(res.pausedAll);
                      })
                      .catch(() => {});
                  }
                : undefined
            }
            onBack={() => setActiveScreen('start')}
            onSelectThread={handleSelectThread}
            onDeleteThread={handleDeleteThread}
            onOpenChanges={() => setActiveScreen('changes')}
            onOpenLearning={() => setActiveScreen('learning')}
            onOpenSettings={openSettings}
            onChecksCompleted={() => {
              void getTodaySummary().then(setTodaySummary).catch(() => {});
              void listRuns(50).then(setRunsLog).catch(() => {});
            }}
            onReviewCreated={(result: SecondOpinionReviewResult) => {
              void loadThreadDetail(result.reviewThreadId).catch(() => {});
              void listThreads().then(setThreads).catch(() => {});
              setActiveThreadId(result.reviewThreadId);
              setActiveScreen('chat');
            }}
            onRenameThread={async (title) => {
              if (!currentThreadId) return;
              const updated = await updateThread(currentThreadId, { title });
              setThreads((prev) =>
                prev.map((t) => (t.id === updated.id ? updated : t)),
              );
            }}
            onModeChange={async (mode) => {
              if (!currentThreadId) return;
              const updated = await updateThread(currentThreadId, { mode });
              setThreads((prev) =>
                prev.map((t) => (t.id === updated.id ? updated : t)),
              );
            }}
            onPermissionModeChange={async (permissionMode: PermissionMode) => {
              if (!currentThreadId) return;
              const updated = await updateThread(currentThreadId, { permissionMode });
              setThreads((prev) =>
                prev.map((t) => (t.id === updated.id ? updated : t)),
              );
            }}
            onModelChange={async (agentEngine: string, model: string) => {
              if (!currentThreadId) return;
              const updated = await updateThread(currentThreadId, {
                agentEngine,
                model,
              });
              setThreads((prev) =>
                prev.map((t) => (t.id === updated.id ? updated : t)),
              );
            }}
            onSendMessage={async (text, modeOverride, attachments) => {
              if (!currentThreadId || !currentThread) return;
              await sendMessage(currentThreadId, {
                text,
                mode: modeOverride ?? currentThread.mode,
                permissionMode: currentThread.permissionMode,
                model: currentThread.model,
                ...(attachments?.length ? { attachments } : {}),
                clientMutationId: crypto.randomUUID(),
              });
              flushDraftReset(currentThreadId);
            }}
            onSteerThread={async (steerText) => {
              if (!currentThreadId) return;
              await steerThread(currentThreadId, steerText);
              flushDraftReset(currentThreadId);
            }}
            onForkFromSeq={async (seq) => {
              if (!currentThreadId) return;
              const forked = await forkThread(currentThreadId, seq);
              setThreads((prev) => [
                forked.thread,
                ...prev.filter((t) => t.id !== forked.thread.id),
              ]);
              setThreadEvents((prev) => ({
                ...prev,
                [forked.thread.id]: [...forked.events].sort((a, b) => a.seq - b.seq),
              }));
              if (forked.approvals) {
                const approvals = forked.approvals;
                setThreadApprovals((prev) => ({
                  ...prev,
                  [forked.thread.id]: approvals,
                }));
              }
              setActiveThreadId(forked.thread.id);
              setActiveScreen('chat');
            }}
            onStopThread={async () => {
              if (!currentThreadId) return;
              await stopThread(currentThreadId);
            }}
            onResolveApproval={async (approvalId, decision, denyReason) => {
              if (!currentThreadId) return;
              const recordHash = (threadApprovals[currentThreadId] ?? []).find(
                (a) => a.id === approvalId,
              )?.callHash;
              const eventHash = (threadEvents[currentThreadId] ?? []).find(
                (e) => e.type === 'approval_requested' && e.payload.approvalId === approvalId,
              );
              const callHash =
                recordHash ??
                (eventHash?.type === 'approval_requested' ? eventHash.payload.callHash : undefined);
              await resolveApproval(currentThreadId, approvalId, {
                decision,
                ...(callHash ? { callHash } : {}),
                ...(denyReason ? { denyReason } : {}),
                clientMutationId: crypto.randomUUID(),
              });
            }}
            onApprovePlan={async (planId) => {
              if (!currentThreadId) return;
              const res = await approvePlan(currentThreadId, planId, {
                clientMutationId: crypto.randomUUID(),
              });
              setThreads((prev) =>
                prev.map((t) => (t.id === currentThreadId ? { ...t, mode: res.mode } : t)),
              );
              if (res.runId) {
                void getActiveRuns()
                  .then((active) => {
                    setActiveRuns(active.runs);
                    setPausedAll(active.pausedAll);
                  })
                  .catch(() => {});
              }
            }}
            onThreadMoved={(result: MoveThreadResult) => {
              setThreads((prev) =>
                prev.map((t) => (t.id === result.thread.id ? result.thread : t)),
              );
              if (result.thread.environmentId) {
                void refreshThreadChangesCount(result.thread.id);
              } else {
                setChangedFilesByThread((prev) => ({
                  ...prev,
                  [result.thread.id]: 0,
                }));
              }
            }}
          />
        )}

        {activeScreen === 'changes' && (
          <ChangesScreen
            activeThread={currentThread}
            threads={threads}
            workers={workers}
            onSelectThread={(threadId) => {
              setActiveThreadId(threadId);
            }}
            onBackToChat={() => setActiveScreen('chat')}
            onChecksCompleted={() => {
              void getTodaySummary().then(setTodaySummary).catch(() => {});
              void listRuns(50).then(setRunsLog).catch(() => {});
            }}
            onChangesUpdated={(threadId, count) => {
              setChangedFilesByThread((prev) =>
                prev[threadId] === count ? prev : { ...prev, [threadId]: count },
              );
            }}
            onThreadRewound={(threadId, rewindToSeq) => {
              setThreadEvents((prev) => {
                const existing = prev[threadId];
                if (!existing) {
                  return prev;
                }
                return {
                  ...prev,
                  [threadId]: existing.filter((ev) => ev.seq <= rewindToSeq),
                };
              });
            }}
            onReviewCreated={(result: SecondOpinionReviewResult) => {
              void loadThreadDetail(result.reviewThreadId).catch(() => {});
              void listThreads().then(setThreads).catch(() => {});
              setActiveThreadId(result.reviewThreadId);
              setActiveScreen('chat');
            }}
            onVerifyApp={handleVerifyApp}
          />
        )}
        {activeScreen === 'environments' && (
          <EnvironmentsScreen
            workers={workers}
            activity={workerActivity}
            pairingUpdate={latestPairingUpdate}
            onWorkersChange={setWorkers}
            onRefreshWorkers={async () => {
              const [nextWorkers, nextActivity] = await Promise.all([
                listWorkers(),
                listWorkerActivity({ limit: 50 }),
              ]);
              setWorkers(nextWorkers);
              setWorkerActivity(nextActivity);
            }}
          />
        )}
        {activeScreen === 'learning' && (
          <LearningScreen
            instanceInfo={instanceInfo}
            runs={runsLog}
            loading={loadingRuns}
            projects={projects}
            workers={workers}
            customEndpoints={customEndpoints}
            onCustomEndpointsChange={setCustomEndpoints}
            skills={skills}
            onRefreshSkills={refreshSkills}
            onRefresh={async () => {
              setLoadingRuns(true);
              try {
                const next = await listRuns(50);
                setRunsLog(next);
              } finally {
                setLoadingRuns(false);
              }
            }}
            onRunUpdated={(updatedRun) => {
              setRunsLog((prev) =>
                prev.map((r) => (r.runId === updatedRun.runId ? updatedRun : r)),
              );
              void getTodaySummary().then(setTodaySummary).catch(() => {});
            }}
          />
        )}
      </AppFrame>

      <KickstartModal
        open={kickstartOpen}
        projects={projects}
        workers={workers}
        customEndpoints={customEndpoints}
        defaultModelId={defaultModelId}
        onClose={() => setKickstartOpen(false)}
        returnFocusRef={kickstartTriggerRef}
        onStarted={(result: KickstartSessionResult) => {
          setKickstartOpen(false);
          setProjects((prev) => [
            result.project,
            ...prev.filter((p) => p.id !== result.project.id),
          ]);
          setSelectedProjectId(result.project.id);
          setThreads((prev) => [
            result.thread,
            ...prev.filter((t) => t.id !== result.thread.id),
          ]);
          setKickstartPendingByThread((prev) => ({
            ...prev,
            [result.thread.id]: {
              projectId: result.project.id,
              step2AgentEngine: result.step2AgentEngine,
              step2Model: result.step2Model,
            },
          }));
          setActiveThreadId(result.thread.id);
          setActiveScreen('chat');
          void loadThreadDetail(result.thread.id).catch(() => {});
          void getActiveRuns()
            .then((res) => {
              setActiveRuns(res.runs);
              setPausedAll(res.pausedAll);
            })
            .catch(() => {});
        }}
      />

      <SettingsModal
        open={settingsOpen}
        initialTab={settingsInitialTab}
        instanceInfo={instanceInfo}
        user={user}
        assistState={assistState}
        workers={workers}
        projects={projects}
        customEndpoints={customEndpoints}
        onCustomEndpointsChange={setCustomEndpoints}
        onKeysChanged={setHasApiKeys}
        onHubSharedKeysChanged={setHasHubSharedKey}
        onShareRevoked={(token) => {
          setSharesByThread((prev) => {
            const next = { ...prev };
            for (const [tid, share] of Object.entries(next)) {
              if (share && share.token === token) {
                next[tid] = null;
              }
            }
            return next;
          });
        }}
        onStartAssist={handleStartAssist}
        onExitAssist={handleExitAssist}
        onPauseAllHub={handlePauseAllHub}
        theme={theme}
        onThemeChange={setTheme}
        defaultModelId={defaultModelId}
        onDefaultModelChange={handleDefaultModelChange}
        onLogout={handleLogout}
        onClose={() => setSettingsOpen(false)}
        returnFocusRef={settingsTriggerRef}
        fallbackReturnFocusRef={mobileSettingsTriggerRef}
      />

      <CommandPalette
        open={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        threads={threads}
        projects={projects}
        pausedAll={pausedAll}
        canSeeAdminTab={user.isAdmin || Boolean(assistState?.active)}
        onNavigate={(screen) => {
          if (screen === 'chat' && !activeThreadId && threads[0]) {
            setActiveThreadId(threads[0].id);
          }
          setActiveScreen(screen);
        }}
        onSelectThread={handleSelectThread}
        onSelectProject={setSelectedProjectId}
        onNewChat={() => setActiveScreen('start')}
        onOpenSettings={(tab) => openSettings(tab)}
        onTogglePauseAll={handleTogglePauseAll}
      />
    </>
  );
}
