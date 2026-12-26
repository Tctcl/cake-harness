import { useEffect, useMemo, useState, type ReactNode, type RefObject } from 'react';
import type {
  ActiveRunSummary,
  AdminAssistState,
  InstanceInfo,
  ProjectRecord,
  ThreadRecord,
} from '@cake/shared';
import { formatElapsed } from '../lib/format.ts';
import { BrandMark } from './BrandMark.tsx';
import {
  ChangesIcon,
  ChatIcon,
  ChevronIcon,
  CloseIcon,
  EnvironmentsIcon,
  LearningIcon,
  OpenBesideIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  StartIcon,
} from './NavIcons.tsx';
import { StatusSign } from './StatusSign.tsx';

export type ScreenId = 'start' | 'chat' | 'changes' | 'environments' | 'learning';

export interface AppFrameProps {
  instanceInfo?: InstanceInfo | null | undefined;
  assistState?: AdminAssistState | null | undefined;
  onExitAssist?: (() => Promise<void>) | undefined;
  activeScreen: ScreenId;
  onNavigate: (screen: ScreenId) => void;
  projects: ProjectRecord[];
  activeProjectId: string | null;
  onSelectProject: (projectId: string | null) => void;
  onCreateProject: (input: { name: string; status: 'active' | 'parked' }) => Promise<void>;
  onToggleProjectStatus: (project: ProjectRecord) => Promise<void>;
  threads: ThreadRecord[];
  activeThreadId: string | null;
  onSelectThread: (threadId: string) => void;
  onDeleteThread?: ((threadId: string) => Promise<void>) | undefined;
  activeRuns: ActiveRunSummary[];
  pausedAll: boolean;
  pauseAllError?: string | null | undefined;
  onDismissPauseAllError?: (() => void) | undefined;
  onTogglePauseAll: () => Promise<void>;
  onOpenSettings: () => void;
  onOpenCommandPalette?: (() => void) | undefined;
  settingsTriggerRef: RefObject<HTMLButtonElement | null>;
  children: ReactNode;
}

const NAV_ITEMS: { id: ScreenId; label: string }[] = [
  { id: 'start', label: 'Start' },
  { id: 'chat', label: 'Chat' },
  { id: 'changes', label: 'Changes' },
  { id: 'environments', label: 'Environments' },
  { id: 'learning', label: 'Learning' },
];

function renderNavIcon(id: ScreenId, size: number) {
  switch (id) {
    case 'start':
      return <StartIcon size={size} />;
    case 'chat':
      return <ChatIcon size={size} />;
    case 'changes':
      return <ChangesIcon size={size} />;
    case 'environments':
      return <EnvironmentsIcon size={size} />;
    case 'learning':
      return <LearningIcon size={size} />;
  }
}

export function AppFrame({
  instanceInfo = null,
  assistState = null,
  onExitAssist,
  activeScreen,
  onNavigate,
  projects,
  activeProjectId,
  onSelectProject,
  onCreateProject,
  onToggleProjectStatus,
  threads,
  activeThreadId,
  onSelectThread,
  onDeleteThread,
  activeRuns,
  pausedAll,
  pauseAllError,
  onDismissPauseAllError,
  onTogglePauseAll,
  onOpenSettings,
  onOpenCommandPalette,
  settingsTriggerRef,
  children,
}: AppFrameProps) {
  const [parkedExpanded, setParkedExpanded] = useState(false);
  const [showNewProject, setShowNewProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [creatingProject, setCreatingProject] = useState(false);
  const [togglingProjectId, setTogglingProjectId] = useState<string | null>(null);
  const [projectError, setProjectError] = useState<string | null>(null);
  const [softCapWarning, setSoftCapWarning] = useState(false);
  const [chatSearch, setChatSearch] = useState('');
  const [showAllChats, setShowAllChats] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingThreadId, setDeletingThreadId] = useState<string | null>(null);
  const [exitingAssist, setExitingAssist] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (activeRuns.length === 0 || pausedAll) {
      return;
    }
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [activeRuns.length, pausedAll]);

  const activeProjects = projects.filter((p) => p.status === 'active');
  const parkedProjects = projects.filter((p) => p.status === 'parked');

  const filteredThreads = useMemo(() => {
    const q = chatSearch.trim().toLowerCase();
    if (!q) return threads;
    return threads.filter((t) =>
      `${t.title} ${t.model} ${t.agentEngine} ${t.environmentLabel ?? ''}`
        .toLowerCase()
        .includes(q),
    );
  }, [threads, chatSearch]);

  const recentThreads = showAllChats
    ? filteredThreads
    : filteredThreads.slice(0, 6);

  const handleConfirmDeleteThread = async (threadId: string): Promise<void> => {
    if (!onDeleteThread || deletingThreadId) return;
    setDeletingThreadId(threadId);
    try {
      await onDeleteThread(threadId);
      setConfirmDeleteId(null);
    } finally {
      setDeletingThreadId(null);
    }
  };

  const handleCreateProject = async (status: 'active' | 'parked'): Promise<void> => {
    const trimmed = newProjectName.trim();
    if (!trimmed || creatingProject) {
      return;
    }
    if (status === 'active' && activeProjects.length >= 3 && !softCapWarning) {
      setSoftCapWarning(true);
      return;
    }
    setCreatingProject(true);
    setProjectError(null);
    try {
      await onCreateProject({ name: trimmed, status });
      setNewProjectName('');
      setShowNewProject(false);
      setSoftCapWarning(false);
    } catch (err) {
      setProjectError(
        err instanceof Error ? err.message : 'Could not create project.',
      );
    } finally {
      setCreatingProject(false);
    }
  };

  const handleToggleStatus = async (project: ProjectRecord): Promise<void> => {
    if (togglingProjectId) {
      return;
    }
    setTogglingProjectId(project.id);
    setProjectError(null);
    try {
      await onToggleProjectStatus(project);
    } catch (err) {
      setProjectError(
        err instanceof Error ? err.message : 'Could not update project status.',
      );
    } finally {
      setTogglingProjectId(null);
    }
  };

  const brandName = instanceInfo?.name?.trim() || 'Cake';
  const showWordmark = brandName.toLowerCase() === 'cake';
  const isBusinessProfile = instanceInfo?.profile === 'business';
  const dashOrigin = useMemo(() => {
    const raw = instanceInfo?.defaultDashMcpUrl;
    if (!raw) return null;
    try {
      return new URL(raw).origin;
    } catch {
      return null;
    }
  }, [instanceInfo?.defaultDashMcpUrl]);

  const handleExitAssistClick = async (): Promise<void> => {
    if (!onExitAssist || exitingAssist) return;
    setExitingAssist(true);
    try {
      await onExitAssist();
    } finally {
      setExitingAssist(false);
    }
  };

  const shellClass =
    activeScreen === 'chat' ? 'app-shell app-shell--in-chat' : 'app-shell';

  return (
    <div className={shellClass}>
      {assistState?.active && (
        <div className="admin-assist-banner" role="status" aria-live="polite">
          <span className="admin-assist-banner__text">
            Viewing as <strong>{assistState.targetUsername}</strong> · Admin assist
          </span>
          {onExitAssist && (
            <button
              type="button"
              className="cake-btn cake-btn--sm admin-assist-banner__btn"
              disabled={exitingAssist}
              onClick={() => {
                void handleExitAssistClick();
              }}
            >
              {exitingAssist ? 'Exiting…' : 'Exit assist'}
            </button>
          )}
        </div>
      )}
      <div className="app-body">
        <nav className="sidebar" aria-label="Main">
          <div className="sidebar__brand">
            <BrandMark showWord={showWordmark} />
            {!showWordmark && (
              <span className="sidebar__brand-name">{brandName}</span>
            )}
            {isBusinessProfile && (
              <span className="sidebar__brand-badge">Business · ZDR</span>
            )}
          </div>

          {onOpenCommandPalette && (
            <button
              type="button"
              className="sidebar__palette-btn"
              onClick={onOpenCommandPalette}
              title="Command palette (Ctrl/Cmd + K)"
            >
              <SearchIcon size={15} />
              <span>Quick jump…</span>
              <kbd className="sidebar__palette-kbd cake-mono">⌘K</kbd>
            </button>
          )}

          <div className="sidebar__nav">
            {NAV_ITEMS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={
                  activeScreen === item.id
                    ? 'sidebar__nav-item sidebar__nav-item--active'
                    : 'sidebar__nav-item'
                }
                aria-current={activeScreen === item.id ? 'page' : undefined}
                onClick={() => onNavigate(item.id)}
              >
                {renderNavIcon(item.id, 18)}
                <span>{item.label}</span>
              </button>
            ))}
          </div>

          <div className="sidebar__section">
            <h2 className="sidebar__heading">
              <span>Active projects</span>
              <span className="sidebar__heading-right">
                <span>{activeProjects.length} of 3</span>
                <button
                  type="button"
                  className="sidebar__mini-btn"
                  aria-label="New project"
                  aria-expanded={showNewProject}
                  onClick={() => {
                    setShowNewProject((prev) => !prev);
                    setSoftCapWarning(false);
                    setProjectError(null);
                  }}
                >
                  <PlusIcon size={14} />
                </button>
              </span>
            </h2>

            {projectError && (
              <div className="auth-error" role="alert" style={{ marginBottom: '6px' }}>
                <span>{projectError}</span>{' '}
                <button
                  type="button"
                  className="cake-btn cake-btn--sm"
                  onClick={() => setProjectError(null)}
                >
                  Dismiss
                </button>
              </div>
            )}

            {showNewProject && (
              <div className="sidebar__inline-form">
                <input
                  type="text"
                  className="cake-input"
                  aria-label="Project name"
                  placeholder="Project name"
                  value={newProjectName}
                  onChange={(e) => {
                    setNewProjectName(e.target.value);
                    setSoftCapWarning(false);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      void handleCreateProject('active');
                    } else if (e.key === 'Escape') {
                      setShowNewProject(false);
                      setSoftCapWarning(false);
                    }
                  }}
                />
                {softCapWarning && (
                  <p className="settings-row__desc" style={{ margin: 0 }}>
                    3 active projects already. Pause one first, or add anyway?
                  </p>
                )}
                <div style={{ display: 'flex', gap: '6px' }}>
                  <button
                    type="button"
                    className="cake-btn cake-btn--primary cake-btn--sm"
                    disabled={creatingProject || !newProjectName.trim()}
                    onClick={() => {
                      void handleCreateProject('active');
                    }}
                  >
                    {softCapWarning ? 'Add anyway' : 'Add'}
                  </button>
                  <button
                    type="button"
                    className="cake-btn cake-btn--sm"
                    disabled={creatingProject || !newProjectName.trim()}
                    onClick={() => {
                      void handleCreateProject('parked');
                    }}
                  >
                    Pause
                  </button>
                </div>
              </div>
            )}

            {activeProjects.map((project) => (
              <div
                key={project.id}
                className={
                  activeProjectId === project.id
                    ? 'sidebar__project-row sidebar__project-row--active'
                    : 'sidebar__project-row'
                }
              >
                <button
                  type="button"
                  className="sidebar__project-btn"
                  onClick={() =>
                    onSelectProject(activeProjectId === project.id ? null : project.id)
                  }
                >
                  {project.name}
                </button>
                <button
                  type="button"
                  className="sidebar__project-action"
                  aria-label={`Pause ${project.name}`}
                  disabled={togglingProjectId === project.id}
                  onClick={() => {
                    void handleToggleStatus(project);
                  }}
                >
                  Pause
                </button>
              </div>
            ))}

            {parkedProjects.length > 0 && (
              <>
                <button
                  type="button"
                  className="sidebar__parked-toggle"
                  aria-expanded={parkedExpanded}
                  onClick={() => setParkedExpanded((prev) => !prev)}
                >
                  <span>{parkedProjects.length} paused</span>
                  <ChevronIcon size={14} />
                </button>
                {parkedExpanded &&
                  parkedProjects.map((project) => (
                    <div key={project.id} className="sidebar__project-row">
                      <button
                        type="button"
                        className="sidebar__project-btn"
                        style={{ color: 'var(--cake-ink-muted)' }}
                        onClick={() =>
                          onSelectProject(activeProjectId === project.id ? null : project.id)
                        }
                      >
                        {project.name}
                      </button>
                      <button
                        type="button"
                        className="sidebar__project-action"
                        aria-label={`Activate ${project.name}`}
                        disabled={togglingProjectId === project.id}
                        onClick={() => {
                          void handleToggleStatus(project);
                        }}
                      >
                        Activate
                      </button>
                    </div>
                  ))}
              </>
            )}
          </div>

          <div className="sidebar__section">
            <h2 className="sidebar__heading">
              <span>Recent chats</span>
            </h2>
            {threads.length > 4 && (
              <div className="sidebar__search-wrap">
                <input
                  type="search"
                  className="cake-input sidebar__search-input"
                  aria-label="Search chats"
                  placeholder="Search chats…"
                  value={chatSearch}
                  onChange={(e) => setChatSearch(e.target.value)}
                />
              </div>
            )}
            {recentThreads.length === 0 ? (
              <div className="settings-row__desc" style={{ padding: '4px 10px' }}>
                {threads.length === 0 ? 'No chats yet' : 'No matching chats'}
              </div>
            ) : (
              <>
                {recentThreads.map((thread) => {
                  const effectiveStatus =
                    pausedAll && thread.status === 'running' ? 'paused' : thread.status;
                  const isConfirming = confirmDeleteId === thread.id;
                  const isDeleting = deletingThreadId === thread.id;
                  return (
                    <div
                      key={thread.id}
                      className={
                        activeScreen === 'chat' && activeThreadId === thread.id
                          ? 'sidebar__chat-row sidebar__chat-row--active'
                          : 'sidebar__chat-row'
                      }
                    >
                      <button
                        type="button"
                        className="sidebar__chat-main-btn"
                        onClick={() => onSelectThread(thread.id)}
                      >
                        <StatusSign status={effectiveStatus} size={20} />
                        <span className="sidebar__chat-meta">
                          <span className="sidebar__chat-title">{thread.title}</span>
                          <span className="sidebar__chat-sub">
                            {thread.environmentLabel ?? 'No environment'}
                          </span>
                        </span>
                      </button>
                      {onDeleteThread && (
                        isConfirming ? (
                          <span className="sidebar__chat-confirm">
                            <button
                              type="button"
                              className="sidebar__chat-confirm-btn sidebar__chat-confirm-btn--danger"
                              disabled={isDeleting}
                              onClick={() => {
                                void handleConfirmDeleteThread(thread.id);
                              }}
                            >
                              {isDeleting ? '…' : 'Delete'}
                            </button>
                            <button
                              type="button"
                              className="sidebar__chat-confirm-btn"
                              disabled={isDeleting}
                              onClick={() => setConfirmDeleteId(null)}
                            >
                              Cancel
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="sidebar__chat-delete"
                            aria-label={`Delete ${thread.title}`}
                            title="Delete chat"
                            onClick={() => setConfirmDeleteId(thread.id)}
                          >
                            <CloseIcon size={13} />
                          </button>
                        )
                      )}
                    </div>
                  );
                })}
                {filteredThreads.length > 6 && (
                  <button
                    type="button"
                    className="sidebar__show-all-btn"
                    onClick={() => setShowAllChats((prev) => !prev)}
                  >
                    {showAllChats
                      ? 'Show less'
                      : `Show all (${filteredThreads.length})`}
                  </button>
                )}
              </>
            )}
          </div>

          <div className="sidebar__footer">
            {dashOrigin && (
              <a
                href={dashOrigin}
                target="_blank"
                rel="noopener noreferrer"
                className="sidebar__nav-item sidebar__dash-link"
                title={instanceInfo?.defaultDashMcpName ?? 'Dash'}
              >
                <OpenBesideIcon size={17} />
                <span>Open Dash ↗</span>
              </a>
            )}
            <button
              ref={settingsTriggerRef}
              type="button"
              className="sidebar__nav-item"
              onClick={onOpenSettings}
            >
              <SettingsIcon size={18} />
              <span>Settings</span>
            </button>
          </div>
        </nav>

        <main className="main-pane">{children}</main>
      </div>

      {pauseAllError && (
        <div className="app-pause-error-banner" role="alert">
          <span>{pauseAllError}</span>
          {onDismissPauseAllError && (
            <button
              type="button"
              className="cake-btn cake-btn--sm"
              onClick={onDismissPauseAllError}
            >
              Dismiss
            </button>
          )}
        </div>
      )}

      <aside className="running-strip" aria-label="Running work">
        <div className="running-strip__items">
          {activeRuns.length === 0 ? (
            <span className="running-strip__quiet">
              <StatusSign status={pausedAll ? 'paused' : 'finished'} size={18} />
              <span>{pausedAll ? 'All paused' : 'Nothing running'}</span>
            </span>
          ) : (
            activeRuns.map((run) => {
              const displayStatus = pausedAll ? 'paused' : run.status;
              const timingLabel = pausedAll
                ? 'Paused'
                : `${run.step ? `${run.step}, ` : ''}${formatElapsed(run.startedAt, run.pausedAt, nowMs)}`;
              return (
                <button
                  key={run.runId}
                  type="button"
                  className="running-strip__item"
                  onClick={() => onSelectThread(run.threadId)}
                >
                  <StatusSign status={displayStatus} size={20} />
                  <span>{run.title}</span>
                  <span className="running-strip__step">{timingLabel}</span>
                </button>
              );
            })
          )}
        </div>

        <div className="running-strip__phone-count">
          {activeRuns.length === 0 ? (
            <span className="running-strip__quiet">
              <StatusSign status={pausedAll ? 'paused' : 'finished'} size={18} />
              <span>{pausedAll ? 'All paused' : 'Nothing running'}</span>
            </span>
          ) : (
            <>
              <StatusSign status={pausedAll ? 'paused' : 'running'} size={20} />
              <span>{pausedAll ? 'Paused' : `${activeRuns.length} running`}</span>
            </>
          )}
        </div>

        <div className="running-strip__pause">
          <button
            type="button"
            className="cake-btn cake-btn--sm"
            onClick={() => {
              void onTogglePauseAll();
            }}
          >
            {pausedAll ? 'Resume All' : 'Pause All'}
          </button>
        </div>
      </aside>

      <nav className="phone-bottom-nav" aria-label="Main">
        {NAV_ITEMS.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-label={item.label}
            aria-current={activeScreen === item.id ? 'page' : undefined}
            className={
              activeScreen === item.id
                ? 'phone-bottom-nav__btn phone-bottom-nav__btn--active'
                : 'phone-bottom-nav__btn'
            }
            onClick={() => onNavigate(item.id)}
          >
            {renderNavIcon(item.id, 21)}
            <span>{item.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
