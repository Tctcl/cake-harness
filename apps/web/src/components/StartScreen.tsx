import { useEffect, useMemo, useState, type RefObject } from 'react';
import type {
  AgentMode,
  CustomEndpointRecord,
  ProjectPriority,
  ProjectRecord,
  SkillSummary,
  ThreadRecord,
  TodaySummary,
  WorkerRecord,
} from '@cake/shared';
import { updateProject } from '../api/client.ts';
import { formatRelativeDate, formatUsd } from '../lib/format.ts';
import { BrandMark } from './BrandMark.tsx';
import {
  AGENT_MODEL_OPTIONS,
  AUDIT_PROJECTS_PROMPT,
  Composer,
  REFRESH_RADAR_PROMPT,
  resolveAgentModelOption,
  STANDARDIZE_REPO_PROMPT,
  VERIFY_APP_PROMPT,
  type AgentModelOption,
  type ComposerAttachment,
  type ComposerSubmitOptions,
} from './Composer.tsx';
import { CloseIcon, PlusIcon, SettingsIcon } from './NavIcons.tsx';
import type { SettingsTab } from './SettingsModal.tsx';
import { StatusSign } from './StatusSign.tsx';

const PRIORITY_LABELS: Record<ProjectPriority, string> = {
  p0: 'P0 (Urgent)',
  p1: 'P1 (High)',
  p2: 'P2 (Normal)',
  p3: 'P3 (Low)',
  archive: 'Archive',
  delete: 'Delete',
};

const PRIORITY_ORDER: Record<ProjectPriority, number> = {
  p0: 0,
  p1: 1,
  p2: 2,
  p3: 3,
  archive: 4,
  delete: 5,
};

const STATUS_ORDER: Record<ProjectRecord['status'], number> = {
  active: 0,
  parked: 1,
  archived: 2,
};

const BASE_PRIORITY_OPTIONS: { value: ProjectPriority | ''; label: string }[] = [
  { value: '', label: 'Unset' },
  { value: 'p0', label: 'P0 (Urgent)' },
  { value: 'p1', label: 'P1 (High)' },
  { value: 'p2', label: 'P2 (Normal)' },
  { value: 'p3', label: 'P3 (Low)' },
];

function sortProjectsForTriage(projects: ProjectRecord[]): ProjectRecord[] {
  return [...projects].sort((a, b) => {
    const statusDiff = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
    if (statusDiff !== 0) {
      return statusDiff;
    }
    const prioA = a.priority ? PRIORITY_ORDER[a.priority] : 3.5;
    const prioB = b.priority ? PRIORITY_ORDER[b.priority] : 3.5;
    if (prioA !== prioB) {
      return prioA - prioB;
    }
    return 0;
  });
}

export interface StartScreenProps {
  projects: ProjectRecord[];
  workers: WorkerRecord[];
  customEndpoints?: CustomEndpointRecord[] | undefined;
  skills?: SkillSummary[] | undefined;
  selectedProjectId: string | null;
  onSelectProject: (projectId: string | null) => void;
  threads: ThreadRecord[];
  todaySummary: TodaySummary | null;
  pausedAll: boolean;
  hasConfiguredProvider?: boolean | undefined;
  defaultModelId: string;
  onSelectThread: (threadId: string) => void;
  onDeleteThread?: ((threadId: string) => Promise<void>) | undefined;
  onOpenSettings: (tab?: SettingsTab) => void;
  onOpenKickstart: () => void;
  onOpenLearning?: (() => void) | undefined;
  onProjectUpdated?: ((project: ProjectRecord) => void) | undefined;
  onCreateProject?:
    | ((input: { name: string; status: 'active' | 'parked' }) => Promise<void>)
    | undefined;
  kickstartTriggerRef?: RefObject<HTMLButtonElement | null> | undefined;
  mobileSettingsTriggerRef?: RefObject<HTMLButtonElement | null> | undefined;
  onStartChat: (input: {
    title?: string;
    text: string;
    projectId: string | null;
    environmentId: string | null;
    useWorktree?: boolean;
    agentEngine: string;
    model: string;
    mode: AgentMode;
  }) => Promise<void>;
}

export function StartScreen({
  projects,
  workers,
  customEndpoints = [],
  skills = [],
  selectedProjectId,
  onSelectProject,
  threads,
  todaySummary,
  pausedAll,
  hasConfiguredProvider = true,
  defaultModelId,
  onSelectThread,
  onDeleteThread,
  onOpenSettings,
  onOpenKickstart,
  onOpenLearning,
  onProjectUpdated,
  onCreateProject,
  kickstartTriggerRef,
  mobileSettingsTriggerRef,
  onStartChat,
}: StartScreenProps) {
  const [draft, setDraft] = useState('');
  const [mode, setMode] = useState<AgentMode>('ask');
  const [environmentId, setEnvironmentId] = useState<string | null>(null);
  const [useWorktree, setUseWorktree] = useState(false);
  const [selectedModel, setSelectedModel] = useState<AgentModelOption>(() =>
    resolveAgentModelOption(defaultModelId, customEndpoints),
  );
  const [submitting, setSubmitting] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);

  const [showNewProjectForm, setShowNewProjectForm] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [creatingProject, setCreatingProject] = useState(false);
  const [newProjectSoftCap, setNewProjectSoftCap] = useState(false);
  const [newProjectError, setNewProjectError] = useState<string | null>(null);

  const [showArchived, setShowArchived] = useState(false);
  const [editingProjectId, setEditingProjectId] = useState<string | null>(null);
  const [editWorkspacePath, setEditWorkspacePath] = useState('');
  const [editPriority, setEditPriority] = useState<ProjectPriority | ''>('');
  const [editStatus, setEditStatus] = useState<ProjectRecord['status']>('active');
  const [editGoal, setEditGoal] = useState('');
  const [editInScopeNow, setEditInScopeNow] = useState('');
  const [editNotNow, setEditNotNow] = useState('');
  const [editCommitments, setEditCommitments] = useState('');
  const [savingProject, setSavingProject] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [chatSearch, setChatSearch] = useState('');
  const [showAllChats, setShowAllChats] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingThreadId, setDeletingThreadId] = useState<string | null>(null);

  useEffect(() => {
    setSelectedModel(resolveAgentModelOption(defaultModelId, customEndpoints));
  }, [defaultModelId, customEndpoints]);

  const archivedCount = useMemo(
    () => projects.filter((p) => p.status === 'archived').length,
    [projects],
  );

  const visibleProjects = useMemo(() => {
    const filtered = showArchived
      ? projects
      : projects.filter((p) => p.status !== 'archived');
    return sortProjectsForTriage(filtered);
  }, [projects, showArchived]);

  const projectScopedThreads = selectedProjectId
    ? threads.filter((t) => t.projectId === selectedProjectId)
    : threads;

  const visibleThreads = useMemo(() => {
    const q = chatSearch.trim().toLowerCase();
    if (!q) return projectScopedThreads;
    return projectScopedThreads.filter((t) =>
      `${t.title} ${t.model} ${t.agentEngine} ${t.environmentLabel ?? ''}`
        .toLowerCase()
        .includes(q),
    );
  }, [projectScopedThreads, chatSearch]);

  const displayedThreads = showAllChats
    ? visibleThreads
    : visibleThreads.slice(0, 8);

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

  const openEditProject = (project: ProjectRecord): void => {
    if (editingProjectId === project.id) {
      setEditingProjectId(null);
      setEditError(null);
      return;
    }
    setEditingProjectId(project.id);
    setEditWorkspacePath(project.workspacePath ?? '');
    setEditPriority(project.priority ?? '');
    setEditStatus(project.status);
    setEditGoal(project.goal);
    setEditInScopeNow(project.inScopeNow);
    setEditNotNow(project.notNow);
    setEditCommitments(project.commitments ?? '');
    setEditError(null);
  };

  const handleSaveProject = async (project: ProjectRecord): Promise<void> => {
    if (savingProject) {
      return;
    }
    setSavingProject(true);
    setEditError(null);
    try {
      const trimmedPath = editWorkspacePath.trim();
      const updated = await updateProject(project.id, {
        workspacePath: trimmedPath ? trimmedPath : null,
        ...(editPriority ? { priority: editPriority } : {}),
        status: editStatus,
        goal: editGoal.trim(),
        inScopeNow: editInScopeNow.trim(),
        notNow: editNotNow.trim(),
        commitments: editCommitments.trim(),
      });
      onProjectUpdated?.(updated);
      setEditingProjectId(null);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Could not update project.');
    } finally {
      setSavingProject(false);
    }
  };

  type BuiltinStartAction = 'audit-projects' | 'verify' | 'standardize' | 'refresh-radar';

  const handleStartBuiltinSkill = async (action: BuiltinStartAction): Promise<void> => {
    if (submitting) {
      return;
    }

    const specs: Record<
      BuiltinStartAction,
      {
        title: string;
        prompt: string;
        projectId: string | null;
        preferOnlineWorker: boolean;
        errorMsg: string;
      }
    > = {
      'audit-projects': {
        title: 'Audit & triage my projects',
        prompt: AUDIT_PROJECTS_PROMPT,
        projectId: null,
        preferOnlineWorker: true,
        errorMsg: 'Could not start project audit.',
      },
      verify: {
        title: '4-tier QA verification',
        prompt: VERIFY_APP_PROMPT,
        projectId: selectedProjectId,
        preferOnlineWorker: true,
        errorMsg: 'Could not start QA verification.',
      },
      standardize: {
        title: 'Standardize repo against spec',
        prompt: STANDARDIZE_REPO_PROMPT,
        projectId: selectedProjectId,
        preferOnlineWorker: true,
        errorMsg: 'Could not start repo standardization audit.',
      },
      'refresh-radar': {
        title: 'Refresh tooling & playbook radar',
        prompt: REFRESH_RADAR_PROMPT,
        projectId: selectedProjectId,
        preferOnlineWorker: false,
        errorMsg: 'Could not start tooling radar refresh.',
      },
    };

    const spec = specs[action];
    const onlineSelected = environmentId
      ? workers.find((w) => w.id === environmentId && w.status === 'online')
      : undefined;
    const targetWorker = spec.preferOnlineWorker
      ? (onlineSelected ?? workers.find((w) => w.status === 'online') ?? null)
      : (workers.find((w) => w.id === environmentId) ?? null);

    const compatibleModel =
      selectedModel.engine.startsWith('acp:') &&
      (!targetWorker ||
        targetWorker.status !== 'online' ||
        !targetWorker.acpAgents.some(
          (a) => `acp:${a.id}` === selectedModel.engine && a.available,
        ))
        ? AGENT_MODEL_OPTIONS[0]!
        : selectedModel;

    setSubmitting(true);
    setComposerError(null);
    try {
      await onStartChat({
        title: spec.title,
        text: spec.prompt,
        projectId: spec.projectId,
        environmentId: targetWorker?.id ?? null,
        agentEngine: compatibleModel.engine,
        model: compatibleModel.model,
        mode: 'plan',
      });
      setDraft('');
      setUseWorktree(false);
    } catch (err) {
      setComposerError(err instanceof Error ? err.message : spec.errorMsg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleAuditProjects = (): Promise<void> => handleStartBuiltinSkill('audit-projects');

  const handleSubmit = async (
    attachments: ComposerAttachment[],
    options?: ComposerSubmitOptions,
  ): Promise<void> => {
    if (submitting) {
      return;
    }
    const baseText = (options?.textOverride ?? draft).trim();
    const attachmentContext =
      attachments.length > 0
        ? `\n\nAttached files:\n${attachments
            .map((file) =>
              file.textPreview
                ? `--- ${file.name} ---\n${file.textPreview}`
                : `- ${file.name} (${file.size} bytes)`,
            )
            .join('\n')}`
        : '';

    const fullText = `${baseText}${attachmentContext}`.trim();
    if (!fullText) {
      return;
    }

    setSubmitting(true);
    setComposerError(null);
    try {
      await onStartChat({
        text: fullText,
        projectId: selectedProjectId,
        environmentId,
        ...(environmentId && useWorktree ? { useWorktree: true } : {}),
        agentEngine: selectedModel.engine,
        model: selectedModel.model,
        mode: options?.modeOverride ?? mode,
      });
      setDraft('');
      setUseWorktree(false);
    } catch (err) {
      setComposerError(
        err instanceof Error ? err.message : 'Could not start chat.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const activeProjectsCount = projects.filter((p) => p.status === 'active').length;

  const handleCreateNewProject = async (status: 'active' | 'parked'): Promise<void> => {
    const trimmed = newProjectName.trim();
    if (!trimmed || creatingProject || !onCreateProject) {
      return;
    }
    if (status === 'active' && activeProjectsCount >= 3 && !newProjectSoftCap) {
      setNewProjectSoftCap(true);
      return;
    }
    setCreatingProject(true);
    setNewProjectError(null);
    try {
      await onCreateProject({ name: trimmed, status });
      setNewProjectName('');
      setShowNewProjectForm(false);
      setNewProjectSoftCap(false);
    } catch (err) {
      setNewProjectError(
        err instanceof Error ? err.message : 'Could not create project.',
      );
    } finally {
      setCreatingProject(false);
    }
  };

  const passSummary =
    !todaySummary || todaySummary.verifiedCount === 0
      ? 'No verified runs yet'
      : `${Math.round(todaySummary.verifiedPassRate * 100)}% verified (${todaySummary.verifiedCount} checked)`;

  const onlineWorkerCount = workers.filter((w) => w.status === 'online').length;
  const effectiveOnlineWorkers = todaySummary?.onlineWorkers ?? onlineWorkerCount;
  const todayText = todaySummary
    ? `${todaySummary.runsToday} ${todaySummary.runsToday === 1 ? 'run' : 'runs'} today · ${passSummary} · ${formatUsd(todaySummary.spendUsd)} · ${effectiveOnlineWorkers} ${effectiveOnlineWorkers === 1 ? 'worker' : 'workers'} online`
    : `0 runs today · No verified runs yet · $0.00 · ${onlineWorkerCount} ${onlineWorkerCount === 1 ? 'worker' : 'workers'} online`;

  return (
    <div className="start-main">
      <div className="start-container">
        <div className="start-phone-bar">
          <BrandMark />
          <button
            ref={mobileSettingsTriggerRef}
            type="button"
            className="cake-btn cake-btn--icon"
            aria-label="Settings"
            onClick={() => onOpenSettings()}
          >
            <SettingsIcon size={21} />
          </button>
        </div>

        <h1 className="start-heading">What needs doing?</h1>

        {!hasConfiguredProvider && (
          <section className="start-onboarding-card" role="status">
            <p className="start-onboarding-card__text">
              Connect an AI provider (OpenCode Go, API key, local Ollama, or pair your PC) to send
              your first message.
            </p>
            <button
              type="button"
              className="cake-btn cake-btn--primary cake-btn--sm"
              onClick={() => onOpenSettings('keys')}
            >
              Open Settings
            </button>
          </section>
        )}

        {composerError && (
          <div className="auth-error" role="alert">
            {composerError}
          </div>
        )}

        <Composer
          variant="start"
          value={draft}
          onChange={setDraft}
          mode={mode}
          onModeChange={setMode}
          selectedModelId={selectedModel.id}
          onModelChange={setSelectedModel}
          environmentId={environmentId}
          onEnvironmentChange={setEnvironmentId}
          useWorktree={useWorktree}
          onUseWorktreeChange={setUseWorktree}
          workers={workers}
          projects={projects}
          customEndpoints={customEndpoints}
          skills={skills}
          selectedProjectId={selectedProjectId}
          onProjectChange={onSelectProject}
          submitting={submitting}
          onSlashAction={(action) => {
            if (action === 'lesson') {
              onOpenLearning?.();
            } else if (
              action === 'audit-projects' ||
              action === 'verify' ||
              action === 'standardize' ||
              action === 'refresh-radar'
            ) {
              void handleStartBuiltinSkill(action);
            }
          }}
          onSubmit={(attachments, options) => {
            void handleSubmit(attachments, options);
          }}
        />

        <section className="start-projects" aria-label="Projects">
          <div className="start-projects__header">
            <div className="start-projects__title-row">
              <h2 className="start-recent__title">Projects</h2>
              {selectedProjectId && (
                <button
                  type="button"
                  className="cake-btn cake-btn--sm start-projects__clear-btn"
                  onClick={() => onSelectProject(null)}
                >
                  All projects
                </button>
              )}
            </div>
            <div className="start-projects__actions">
              <label className="start-projects__archive-toggle">
                <input
                  type="checkbox"
                  checked={showArchived}
                  onChange={(e) => setShowArchived(e.target.checked)}
                />
                <span>
                  Show archived{archivedCount > 0 ? ` (${archivedCount})` : ''}
                </span>
              </label>
              {onCreateProject && (
                <button
                  type="button"
                  className="cake-btn cake-btn--sm phone-only"
                  aria-expanded={showNewProjectForm}
                  onClick={() => {
                    setShowNewProjectForm((prev) => !prev);
                    setNewProjectSoftCap(false);
                    setNewProjectError(null);
                  }}
                >
                  <PlusIcon size={15} />
                  <span>New project</span>
                </button>
              )}
              <button
                type="button"
                className="cake-btn cake-btn--sm start-audit-btn"
                disabled={submitting}
                onClick={() => {
                  void handleAuditProjects();
                }}
              >
                <span>{submitting ? 'Starting audit…' : 'Audit my projects'}</span>
              </button>
              <button
                ref={kickstartTriggerRef}
                type="button"
                className="cake-btn cake-btn--sm"
                onClick={onOpenKickstart}
              >
                <PlusIcon size={15} />
                <span>Kickstart a project</span>
              </button>
            </div>
          </div>

          {showNewProjectForm && onCreateProject && (
            <div className="start-projects__new-form">
              <input
                type="text"
                className="cake-input"
                aria-label="New project name"
                placeholder="Project name"
                value={newProjectName}
                onChange={(e) => {
                  setNewProjectName(e.target.value);
                  setNewProjectSoftCap(false);
                  setNewProjectError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    void handleCreateNewProject('active');
                  } else if (e.key === 'Escape') {
                    setShowNewProjectForm(false);
                    setNewProjectSoftCap(false);
                    setNewProjectError(null);
                  }
                }}
              />
              {newProjectSoftCap && (
                <p className="settings-row__desc" style={{ margin: 0 }}>
                  3 active projects already. Pause one first, or add anyway?
                </p>
              )}
              {newProjectError && (
                <div className="auth-error" role="alert">
                  {newProjectError}
                </div>
              )}
              <div className="start-projects__new-actions">
                <button
                  type="button"
                  className="cake-btn cake-btn--primary cake-btn--sm"
                  disabled={creatingProject || !newProjectName.trim()}
                  onClick={() => {
                    void handleCreateNewProject('active');
                  }}
                >
                  {newProjectSoftCap ? 'Add anyway' : 'Add'}
                </button>
                <button
                  type="button"
                  className="cake-btn cake-btn--sm"
                  disabled={creatingProject || !newProjectName.trim()}
                  onClick={() => {
                    void handleCreateNewProject('parked');
                  }}
                >
                  Pause
                </button>
                <button
                  type="button"
                  className="cake-btn cake-btn--sm"
                  disabled={creatingProject}
                  onClick={() => {
                    setShowNewProjectForm(false);
                    setNewProjectSoftCap(false);
                    setNewProjectError(null);
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {visibleProjects.length === 0 ? (
            <p className="start-projects__empty">
              {archivedCount > 0
                ? `All ${archivedCount} ${archivedCount === 1 ? 'project is' : 'projects are'} archived.`
                : 'No projects yet. Kickstart one or click Audit my projects.'}
            </p>
          ) : (
            <div className="start-projects__grid">
              {visibleProjects.map((project) => {
                const isSelected = selectedProjectId === project.id;
                const isEditing = editingProjectId === project.id;
                const hasWorkspacePath = Boolean(
                  project.workspacePath && project.workspacePath.trim() !== '',
                );
                const hasCommitments = Boolean(
                  project.commitments && project.commitments.trim() !== '',
                );

                return (
                  <article
                    key={project.id}
                    className={
                      isSelected
                        ? 'start-project-card start-project-card--selected'
                        : project.status === 'archived'
                          ? 'start-project-card start-project-card--archived'
                          : 'start-project-card'
                    }
                  >
                    <div className="start-project-card__top">
                      <button
                        type="button"
                        className="start-project-card__select"
                        aria-pressed={isSelected}
                        onClick={() => onSelectProject(isSelected ? null : project.id)}
                      >
                        <span className="start-project-card__name">{project.name}</span>
                        {project.priority && (
                          <span
                            className={`project-priority-pill project-priority-pill--${project.priority}`}
                          >
                            {PRIORITY_LABELS[project.priority]}
                          </span>
                        )}
                        {project.status === 'archived' && (
                          <span className="project-status-badge project-status-badge--archived">
                            Archived
                          </span>
                        )}
                        {project.status === 'parked' && (
                          <span className="project-status-badge project-status-badge--parked">
                            Paused
                          </span>
                        )}
                      </button>

                      <button
                        type="button"
                        className="cake-btn cake-btn--sm start-project-card__edit-btn"
                        aria-expanded={isEditing}
                        onClick={() => openEditProject(project)}
                      >
                        {isEditing ? 'Close' : 'Edit'}
                      </button>
                    </div>

                    {hasWorkspacePath && (
                      <div
                        className="start-project-card__path cake-mono"
                        title={project.workspacePath ?? undefined}
                      >
                        {project.workspacePath}
                      </div>
                    )}

                    {hasCommitments && (
                      <div
                        className="start-project-card__commitments"
                        title={project.commitments}
                      >
                        <span className="start-project-card__commitments-label">
                          Commitments:
                        </span>{' '}
                        {project.commitments?.trim()}
                      </div>
                    )}

                    {isEditing && (
                      <form
                        className="start-project-edit"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void handleSaveProject(project);
                        }}
                      >
                        <div className="start-project-edit__row">
                          <label className="start-project-edit__field">
                            <span className="start-project-edit__label">Priority</span>
                            <select
                              className="cake-select"
                              value={editPriority}
                              onChange={(e) =>
                                setEditPriority(e.target.value as ProjectPriority | '')
                              }
                            >
                              {BASE_PRIORITY_OPTIONS.map((opt) => (
                                <option key={opt.value || 'unset'} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                              {(editPriority === 'archive' || editPriority === 'delete') && (
                                <option value={editPriority}>
                                  {PRIORITY_LABELS[editPriority]}
                                </option>
                              )}
                            </select>
                          </label>

                          <label className="start-project-edit__field">
                            <span className="start-project-edit__label">Status</span>
                            <select
                              className="cake-select"
                              value={editStatus}
                              onChange={(e) =>
                                setEditStatus(e.target.value as ProjectRecord['status'])
                              }
                            >
                              <option value="active">Active</option>
                              <option value="parked">Paused</option>
                              <option value="archived">Archived</option>
                            </select>
                          </label>
                        </div>

                        <label className="start-project-edit__field">
                          <span className="start-project-edit__label">
                            Project folder
                          </span>
                          <input
                            type="text"
                            className="cake-input cake-mono"
                            placeholder="~/Projects/my-app"
                            value={editWorkspacePath}
                            onChange={(e) => setEditWorkspacePath(e.target.value)}
                          />
                        </label>

                        <label className="start-project-edit__field">
                          <span className="start-project-edit__label">Goal</span>
                          <input
                            type="text"
                            className="cake-input"
                            placeholder="What this project is trying to achieve"
                            value={editGoal}
                            onChange={(e) => setEditGoal(e.target.value)}
                          />
                        </label>

                        <div className="start-project-edit__row">
                          <label className="start-project-edit__field">
                            <span className="start-project-edit__label">In scope now</span>
                            <textarea
                              className="start-project-edit__textarea"
                              rows={2}
                              value={editInScopeNow}
                              onChange={(e) => setEditInScopeNow(e.target.value)}
                            />
                          </label>

                          <label className="start-project-edit__field">
                            <span className="start-project-edit__label">Not now</span>
                            <textarea
                              className="start-project-edit__textarea"
                              rows={2}
                              value={editNotNow}
                              onChange={(e) => setEditNotNow(e.target.value)}
                            />
                          </label>
                        </div>

                        <label className="start-project-edit__field">
                          <span className="start-project-edit__label">Commitments</span>
                          <textarea
                            className="start-project-edit__textarea"
                            rows={2}
                            placeholder="Key deadlines, promises, or next milestones"
                            value={editCommitments}
                            onChange={(e) => setEditCommitments(e.target.value)}
                          />
                        </label>

                        {editError && <div className="auth-error">{editError}</div>}

                        <div className="start-project-edit__actions">
                          <button
                            type="submit"
                            className="cake-btn cake-btn--primary cake-btn--sm"
                            disabled={savingProject}
                          >
                            {savingProject ? 'Saving…' : 'Save'}
                          </button>
                          <button
                            type="button"
                            className="cake-btn cake-btn--sm"
                            disabled={savingProject}
                            onClick={() => {
                              setEditingProjectId(null);
                              setEditError(null);
                            }}
                          >
                            Cancel
                          </button>
                        </div>
                      </form>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>

        <section className="start-recent" aria-label="Recent chats">
          <div className="start-recent__header">
            <h2 className="start-recent__title">
              {selectedProjectId
                ? `Chats in ${projects.find((p) => p.id === selectedProjectId)?.name ?? 'project'}`
                : 'Recent chats'}
            </h2>
            {threads.length > 4 && (
              <input
                type="search"
                className="cake-input start-recent__search"
                aria-label="Search chats"
                placeholder="Search chats…"
                value={chatSearch}
                onChange={(e) => setChatSearch(e.target.value)}
              />
            )}
          </div>

          {visibleThreads.length === 0 ? (
            <p className="start-recent__empty">
              {projectScopedThreads.length === 0
                ? 'No chats yet. Ask a question or describe a task above.'
                : 'No chats match your search.'}
            </p>
          ) : (
            <>
              {displayedThreads.map((thread) => {
                const effectiveStatus =
                  pausedAll && thread.status === 'running' ? 'paused' : thread.status;
                const isConfirming = confirmDeleteId === thread.id;
                const isDeleting = deletingThreadId === thread.id;
                return (
                  <div key={thread.id} className="start-chat-row-wrap">
                    <button
                      type="button"
                      className="start-chat-row"
                      onClick={() => onSelectThread(thread.id)}
                    >
                      <StatusSign status={effectiveStatus} size={24} />
                      <span className="start-chat-row__title">{thread.title}</span>
                      <span className="start-chat-row__meta">
                        <span className="start-chat-row__env">
                          {thread.environmentLabel ?? 'No environment'}
                        </span>
                        <span className="start-chat-row__time">
                          {effectiveStatus === 'needs-you' ? (
                            <span className="start-chat-row__needs-you">Needs you</span>
                          ) : effectiveStatus === 'paused' ? (
                            'Paused'
                          ) : effectiveStatus === 'running' ? (
                            'Running'
                          ) : (
                            formatRelativeDate(thread.updatedAt)
                          )}
                        </span>
                      </span>
                    </button>
                    {onDeleteThread && (
                      isConfirming ? (
                        <span className="start-chat-row__confirm">
                          <button
                            type="button"
                            className="cake-btn cake-btn--sm cake-btn--danger"
                            disabled={isDeleting}
                            onClick={() => {
                              void handleConfirmDeleteThread(thread.id);
                            }}
                          >
                            {isDeleting ? 'Deleting…' : 'Delete'}
                          </button>
                          <button
                            type="button"
                            className="cake-btn cake-btn--sm"
                            disabled={isDeleting}
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            Cancel
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="cake-btn cake-btn--icon start-chat-row__delete"
                          aria-label={`Delete ${thread.title}`}
                          title="Delete chat"
                          onClick={() => setConfirmDeleteId(thread.id)}
                        >
                          <CloseIcon size={15} />
                        </button>
                      )
                    )}
                  </div>
                );
              })}
              {visibleThreads.length > 8 && (
                <div className="start-recent__footer">
                  <button
                    type="button"
                    className="cake-btn cake-btn--sm"
                    onClick={() => setShowAllChats((prev) => !prev)}
                  >
                    {showAllChats
                      ? 'Show less'
                      : `Show all (${visibleThreads.length})`}
                  </button>
                </div>
              )}
            </>
          )}
        </section>

        <p className="start-today">{todayText}</p>
      </div>
    </div>
  );
}
