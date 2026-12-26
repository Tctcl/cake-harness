import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AnonymizedBenchmarkExport,
  CustomEndpointRecord,
  InstanceInfo,
  KnowledgeFileRecord,
  LessonRecord,
  ProjectCostRollup,
  ProjectRecord,
  RunLogEntry,
  SkillSummary,
  SubscriptionPlanRecord,
  TaskRouteRule,
  WorkerRecord,
} from '@cake/shared';
import {
  applyMeasuredDefaults,
  deleteKnowledgeFile,
  deleteSkill,
  deleteSubscriptionPlan,
  exportAnonymizedBenchmarks,
  getLearningAnalytics,
  listKnowledgeFiles,
  listLessons,
  mutateLesson,
  proposeLesson,
  saveKnowledgeFile,
  saveSkill,
  saveSubscriptionPlan,
  updateTaskRoute,
  verifyRunHuman,
  type LearningCostWindow,
} from '../api/client.ts';
import {
  ALL_ACP_AGENT_IDS,
  formatClockTime,
  formatDurationMs,
  formatUsd,
  getAcpAgentLabel,
} from '../lib/format.ts';
import {
  AGENT_MODEL_OPTIONS,
  buildCustomEndpointOptions,
  type AgentModelOption,
} from './Composer.tsx';
import { LearningMarketSection } from './LearningMarketSection.tsx';
import { MarkdownView } from './MarkdownView.tsx';
import { CheckIcon, ChevronIcon, CloseIcon, PlusIcon, RevertIcon } from './NavIcons.tsx';
import { StatusSign } from './StatusSign.tsx';

export interface LearningScreenProps {
  instanceInfo?: InstanceInfo | null | undefined;
  runs: RunLogEntry[];
  loading: boolean;
  projects: ProjectRecord[];
  workers: WorkerRecord[];
  customEndpoints: CustomEndpointRecord[];
  skills?: SkillSummary[] | undefined;
  onRefresh: () => Promise<void>;
  onRefreshSkills?: (() => Promise<void>) | undefined;
  onRunUpdated?: ((run: RunLogEntry) => void) | undefined;
  onCustomEndpointsChange?: ((endpoints: CustomEndpointRecord[]) => void) | undefined;
}

type LearningTab = 'lessons' | 'routing' | 'files';

interface ScopeFilterPill {
  id: string;
  label: string;
  matches: (lesson: LessonRecord) => boolean;
}

function slugifyScopePart(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function formatRunVerification(run: RunLogEntry): string {
  if (run.verificationTier === 'unverified') {
    return 'No verified runs yet';
  }
  if (run.verificationTier === 'human') {
    if (run.outcome === 'fail') {
      return run.verifiedBy ? `Flagged (${run.verifiedBy})` : 'Flagged by you';
    }
    return run.verifiedBy ? `Accepted (${run.verifiedBy})` : 'Accepted by you';
  }
  if (run.verificationTier === 'deterministic') {
    const verb = run.outcome === 'pass' ? 'Passed' : 'Failed';
    return run.verifiedBy ? `${verb}, ${run.verifiedBy}` : verb;
  }
  return run.verifiedBy ? `LLM judge (${run.verifiedBy})` : 'No verified runs yet';
}

function formatLessonChecks(lesson: LessonRecord): string {
  const { baselinePassRate, withLessonPassRate, withLessonRuns } = lesson.metrics;
  if (lesson.status === 'proposed' || withLessonRuns === 0) {
    return 'No verified runs yet';
  }
  if (withLessonPassRate === null) {
    return 'No verified runs yet';
  }
  const withPct = Math.round(withLessonPassRate * 100);
  if (baselinePassRate !== null) {
    const basePct = Math.round(baselinePassRate * 100);
    if (basePct === withPct && lesson.status === 'testing') {
      return 'Same so far';
    }
    return `${basePct}% to ${withPct}%`;
  }
  return `${withPct}%`;
}

function formatLessonTime(lesson: LessonRecord): string {
  const { withLessonRuns, medianDurationDeltaPct } = lesson.metrics;
  if (lesson.status === 'proposed' || withLessonRuns === 0 || medianDurationDeltaPct === null) {
    return 'No verified runs yet';
  }
  const rounded = Math.round(medianDurationDeltaPct);
  if (rounded < 0) {
    return `${Math.abs(rounded)}% faster`;
  }
  if (rounded > 0) {
    return `${rounded}% slower`;
  }
  return 'Same speed';
}

function formatLessonCost(lesson: LessonRecord): string {
  const { withLessonRuns, medianCostDeltaPct } = lesson.metrics;
  if (lesson.status === 'proposed' || withLessonRuns === 0 || medianCostDeltaPct === null) {
    return 'No verified runs yet';
  }
  const rounded = Math.round(medianCostDeltaPct);
  if (rounded < 0) {
    return `${Math.abs(rounded)}% cheaper`;
  }
  if (rounded > 0) {
    return `${rounded}% pricier`;
  }
  return 'Same cost';
}

function formatRouteCost(route: TaskRouteRule): string {
  if (route.isSubscription) {
    return 'In your plan';
  }
  if (route.runs === 0 || route.medianCostUsd === null) {
    return 'No verified runs yet';
  }
  if (route.medianCostUsd === 0) {
    return '$0';
  }
  return formatUsd(route.medianCostUsd);
}

function formatEngineModelDisplay(engine: string, model: string): string {
  const cleanModel = model.trim();
  if (engine === 'pi') {
    return !cleanModel || cleanModel === 'auto' ? 'Pi, Auto' : `Pi, ${cleanModel}`;
  }
  if (engine.startsWith('acp:')) {
    const label = `${getAcpAgentLabel(engine)} (Local CLI)`;
    return !cleanModel || cleanModel === 'auto' ? label : `${label}, ${cleanModel}`;
  }
  if (engine.startsWith('helper:')) {
    return `${engine.slice('helper:'.length)} helper`;
  }
  return [engine.trim(), cleanModel].filter(Boolean).join(' · ') || '—';
}

function KnowledgeMarkdownPreview({ content }: { content: string }) {
  if (!content.trim()) {
    return (
      <div className="learning-file-empty">
        This file is empty. Click Edit to add instructions or context.
      </div>
    );
  }

  return <MarkdownView text={content} className="learning-file-prose" />;
}

const STANDARD_ACP_ROUTE_OPTIONS: AgentModelOption[] = ALL_ACP_AGENT_IDS.map((id) => ({
  id: `acp:${id}::auto`,
  label: `${getAcpAgentLabel(id)} (Local CLI) · Auto`,
  engine: `acp:${id}`,
  model: 'auto',
}));

const SUBSCRIPTION_ENGINE_PRESETS = [
  { engineKey: 'acp:claude', label: 'Claude Max' },
  { engineKey: 'acp:agy', label: 'Google AI Pro' },
  { engineKey: 'acp:opencode', label: 'OpenCode Go' },
  { engineKey: 'acp:codex', label: 'ChatGPT Pro (Codex)' },
  { engineKey: 'acp:copilot', label: 'GitHub Copilot' },
  { engineKey: 'acp:gemini', label: 'Gemini CLI' },
  { engineKey: 'acp:grok', label: 'SuperGrok (Grok Build)' },
  { engineKey: 'local', label: 'Local GPU' },
];

const COST_WINDOW_OPTIONS: Array<{ id: LearningCostWindow; label: string }> = [
  { id: 'month', label: 'This month' },
  { id: '30d', label: 'Last 30 days' },
  { id: 'all', label: 'All time' },
];

export function LearningScreen({
  instanceInfo = null,
  runs,
  loading,
  projects,
  workers,
  customEndpoints,
  skills = [],
  onRefresh,
  onRefreshSkills,
  onRunUpdated,
  onCustomEndpointsChange,
}: LearningScreenProps) {
  const [tab, setTab] = useState<LearningTab>('lessons');
  const [error, setError] = useState<string | null>(null);

  // Lessons state
  const [lessons, setLessons] = useState<LessonRecord[]>([]);
  const [activeTokens, setActiveTokens] = useState(0);
  const [tokenBudget, setTokenBudget] = useState(500);
  const [loadingLessons, setLoadingLessons] = useState(false);
  const [scopeFilter, setScopeFilter] = useState<string>('all');
  const [expandedLessonId, setExpandedLessonId] = useState<string | null>(null);
  const [mutatingLessonId, setMutatingLessonId] = useState<string | null>(null);
  const [proposeOpen, setProposeOpen] = useState(false);
  const [proposeScope, setProposeScope] = useState('global');
  const [proposeTitle, setProposeTitle] = useState('');
  const [proposeRule, setProposeRule] = useState('');
  const [submittingProposal, setSubmittingProposal] = useState(false);

  // Routing & runs state
  const [routes, setRoutes] = useState<TaskRouteRule[]>([]);
  const [subscriptions, setSubscriptions] = useState<SubscriptionPlanRecord[]>([]);
  const [projectCosts, setProjectCosts] = useState<ProjectCostRollup[]>([]);
  const [costWindow, setCostWindow] = useState<LearningCostWindow>('month');
  const [proAnalyticsOpen, setProAnalyticsOpen] = useState<boolean>(() => runs.length > 0);
  const proToggledByUserRef = useRef(false);
  const [loadingRouting, setLoadingRouting] = useState(false);
  const [updatingTaskType, setUpdatingTaskType] = useState<string | null>(null);
  const [applyingDefaults, setApplyingDefaults] = useState(false);
  const [planFormOpen, setPlanFormOpen] = useState(false);
  const [planEngineKey, setPlanEngineKey] = useState('acp:claude');
  const [planLabel, setPlanLabel] = useState('Claude Max');
  const [planMonthlyCost, setPlanMonthlyCost] = useState('100');
  const [savingPlan, setSavingPlan] = useState(false);
  const [removingPlanId, setRemovingPlanId] = useState<string | null>(null);
  const [verifyingRunId, setVerifyingRunId] = useState<string | null>(null);
  const [selectedRun, setSelectedRun] = useState<RunLogEntry | null>(null);
  const [exportPreview, setExportPreview] = useState<AnonymizedBenchmarkExport | null>(null);
  const [exportingBenchmarks, setExportingBenchmarks] = useState(false);
  const [copiedExport, setCopiedExport] = useState(false);

  // Files & skills state
  const [files, setFiles] = useState<KnowledgeFileRecord[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [editingFile, setEditingFile] = useState(false);
  const [fileDraft, setFileDraft] = useState('');
  const [savingFile, setSavingFile] = useState(false);
  const [confirmDeleteFilePath, setConfirmDeleteFilePath] = useState<string | null>(null);
  const [deletingFile, setDeletingFile] = useState(false);
  const [newFileOpen, setNewFileOpen] = useState(false);
  const [newFilePath, setNewFilePath] = useState('');
  const [creatingFile, setCreatingFile] = useState(false);
  const [newSkillOpen, setNewSkillOpen] = useState(false);
  const [newSkillName, setNewSkillName] = useState('');
  const [newSkillDescription, setNewSkillDescription] = useState('');
  const [newSkillContent, setNewSkillContent] = useState('');
  const [creatingSkill, setCreatingSkill] = useState(false);

  const loadLessonsData = useCallback(async (): Promise<void> => {
    setLoadingLessons(true);
    setError(null);
    try {
      const res = await listLessons();
      setLessons(res.lessons);
      setActiveTokens(res.activeTokens);
      setTokenBudget(res.tokenBudget);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load lessons.');
    } finally {
      setLoadingLessons(false);
    }
  }, []);

  const loadRoutingData = useCallback(
    async (windowOverride?: LearningCostWindow): Promise<void> => {
      setLoadingRouting(true);
      setError(null);
      try {
        const res = await getLearningAnalytics(windowOverride ?? costWindow);
        setRoutes(res.routes);
        setSubscriptions(res.subscriptions);
        setProjectCosts(res.projectCosts);
        if (!proToggledByUserRef.current && (res.subscriptions.length > 0 || runs.length > 0)) {
          setProAnalyticsOpen(true);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not load routing and cost data.');
      } finally {
        setLoadingRouting(false);
      }
    },
    [costWindow, runs.length],
  );

  const loadFilesData = useCallback(async (): Promise<void> => {
    setLoadingFiles(true);
    setError(null);
    try {
      const list = await listKnowledgeFiles();
      setFiles(list);
      setSelectedFilePath((prev) => {
        if (prev && list.some((f) => f.relativePath === prev)) {
          return prev;
        }
        return list[0]?.relativePath ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load knowledge files.');
    } finally {
      setLoadingFiles(false);
    }
  }, []);

  useEffect(() => {
    if (tab === 'lessons') {
      void loadLessonsData();
    } else if (tab === 'routing') {
      void loadRoutingData();
    } else if (tab === 'files') {
      void loadFilesData();
    }
  }, [tab, loadLessonsData, loadRoutingData, loadFilesData]);

  useEffect(() => {
    if (!exportPreview && !selectedRun) {
      return;
    }
    const handleKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        if (exportPreview) setExportPreview(null);
        if (selectedRun) setSelectedRun(null);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [exportPreview, selectedRun]);

  // Scope filter pills
  const scopePills = useMemo<ScopeFilterPill[]>(() => {
    const base: ScopeFilterPill[] = [
      { id: 'all', label: 'All', matches: () => true },
      {
        id: 'me',
        label: 'About you',
        matches: (l) => l.scopeKind === 'me' || l.scope === 'me',
      },
      {
        id: 'global',
        label: 'Everywhere',
        matches: (l) => l.scopeKind === 'global' || l.scope === 'global',
      },
      {
        id: 'domain',
        label: 'Coding',
        matches: (l) => l.scopeKind === 'domain' || l.scope.startsWith('domain'),
      },
    ];

    const seenScopes = new Set<string>(['all', 'me', 'global', 'domain']);

    for (const project of projects) {
      if (project.status !== 'active') continue;
      const slug = slugifyScopePart(project.name);
      const scopeKey = `project/${slug}`;
      if (seenScopes.has(scopeKey)) continue;
      seenScopes.add(scopeKey);
      base.push({
        id: scopeKey,
        label: project.name,
        matches: (l) =>
          l.scope === scopeKey ||
          l.scope === `project/${project.id}` ||
          l.scopeLabel.toLowerCase() === project.name.toLowerCase(),
      });
    }

    for (const lesson of lessons) {
      if (lesson.scopeKind !== 'project' && lesson.scopeKind !== 'app') {
        continue;
      }
      if (seenScopes.has(lesson.scope)) {
        continue;
      }
      const matchesExisting = base.some((pill) => pill.id !== 'all' && pill.matches(lesson));
      if (matchesExisting) {
        continue;
      }
      seenScopes.add(lesson.scope);
      const targetScope = lesson.scope;
      base.push({
        id: targetScope,
        label: lesson.scopeLabel || targetScope.replace(/^(project|app)\//, ''),
        matches: (l) => l.scope === targetScope,
      });
    }

    return base;
  }, [projects, lessons]);

  const activePill =
    scopePills.find((p) => p.id === scopeFilter) ?? scopePills[0]!;

  const filteredLessons = useMemo(
    () => lessons.filter((l) => activePill.matches(l)),
    [lessons, activePill],
  );

  const handleProposeLesson = async (): Promise<void> => {
    const title = proposeTitle.trim();
    const rule = proposeRule.trim() || title;
    if (!title || submittingProposal) {
      return;
    }
    setSubmittingProposal(true);
    setError(null);
    try {
      await proposeLesson({
        scope: proposeScope,
        title,
        rule,
      });
      setProposeTitle('');
      setProposeRule('');
      setProposeOpen(false);
      await loadLessonsData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not propose lesson.');
    } finally {
      setSubmittingProposal(false);
    }
  };

  const handleLessonAction = async (
    lesson: LessonRecord,
    action: 'test' | 'stop' | 'promote' | 'revert' | 'retry' | 'promote_scope',
    targetScope?: string,
  ): Promise<void> => {
    if (mutatingLessonId) {
      return;
    }
    setMutatingLessonId(lesson.id);
    setError(null);
    try {
      await mutateLesson(lesson.id, {
        action,
        ...(targetScope ? { targetScope } : {}),
      });
      await loadLessonsData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update lesson.');
    } finally {
      setMutatingLessonId(null);
    }
  };

  // Routing options (Pi + Custom/Local endpoints + ACP)
  const routeModelOptions = useMemo(() => {
    const customOpts = buildCustomEndpointOptions(customEndpoints).map((opt) => ({
      key: `${opt.engine}::${opt.model}`,
      label: opt.label,
      engine: opt.engine,
      model: opt.model,
    }));
    const piOpts = AGENT_MODEL_OPTIONS.map((opt) => ({
      key: `${opt.engine}::${opt.model}`,
      label: opt.label,
      engine: opt.engine,
      model: opt.model,
    }));
    const acpMap = new Map<string, { key: string; label: string; engine: string; model: string }>();
    for (const opt of STANDARD_ACP_ROUTE_OPTIONS) {
      acpMap.set(`${opt.engine}::${opt.model}`, {
        key: `${opt.engine}::${opt.model}`,
        label: opt.label,
        engine: opt.engine,
        model: opt.model,
      });
    }
    for (const w of workers) {
      if (w.status === 'revoked') continue;
      for (const acp of w.acpAgents) {
        if (!acp.available) continue;
        const engine = `acp:${acp.id}`;
        const key = `${engine}::auto`;
        if (!acpMap.has(key)) {
          acpMap.set(key, {
            key,
            label: `${getAcpAgentLabel(acp.id, acp.label)} (Local CLI) · Auto`,
            engine,
            model: 'auto',
          });
        }
      }
    }
    return {
      piOpts,
      customOpts,
      acpOpts: Array.from(acpMap.values()),
    };
  }, [customEndpoints, workers]);

  const handleRouteChange = async (
    taskType: string,
    encodedValue: string,
  ): Promise<void> => {
    const sepIndex = encodedValue.indexOf('::');
    if (sepIndex <= 0 || updatingTaskType) {
      return;
    }
    const agentEngine = encodedValue.slice(0, sepIndex);
    const model = encodedValue.slice(sepIndex + 2);
    setUpdatingTaskType(taskType);
    setError(null);
    try {
      const updated = await updateTaskRoute(taskType, { agentEngine, model });
      setRoutes((prev) =>
        prev.map((r) => (r.taskType === updated.taskType ? updated : r)),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update task route.');
    } finally {
      setUpdatingTaskType(null);
    }
  };

  const handleApplyMeasuredDefaults = async (): Promise<void> => {
    if (applyingDefaults) {
      return;
    }
    setApplyingDefaults(true);
    setError(null);
    try {
      const res = await applyMeasuredDefaults();
      setRoutes(res.routes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not apply measured defaults.');
    } finally {
      setApplyingDefaults(false);
    }
  };

  const handleOpenExportModal = async (): Promise<void> => {
    if (exportingBenchmarks) {
      return;
    }
    setExportingBenchmarks(true);
    setError(null);
    try {
      const data = await exportAnonymizedBenchmarks();
      setExportPreview(data);
      setCopiedExport(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not export benchmarks.');
    } finally {
      setExportingBenchmarks(false);
    }
  };

  const handleCopyExportJson = async (): Promise<void> => {
    if (!exportPreview) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(exportPreview, null, 2));
      setCopiedExport(true);
      window.setTimeout(() => setCopiedExport(false), 2000);
    } catch {
      setError('Could not copy benchmark JSON to clipboard.');
    }
  };

  const handleDownloadExportJson = (): void => {
    if (!exportPreview) return;
    const blob = new Blob([JSON.stringify(exportPreview, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `cake-benchmarks-${exportPreview.exportedAt.slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const handleSaveSubscriptionPlan = async (): Promise<void> => {
    const engineKey = planEngineKey.trim();
    const label = planLabel.trim();
    const monthlyCostUsd = Number.parseFloat(planMonthlyCost);
    if (!engineKey || !label || !Number.isFinite(monthlyCostUsd) || monthlyCostUsd < 0 || savingPlan) {
      return;
    }
    setSavingPlan(true);
    setError(null);
    try {
      await saveSubscriptionPlan({ engineKey, label, monthlyCostUsd });
      setPlanFormOpen(false);
      await loadRoutingData(costWindow);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save subscription plan.');
    } finally {
      setSavingPlan(false);
    }
  };

  const handleRemoveSubscriptionPlan = async (planId: string): Promise<void> => {
    if (removingPlanId) {
      return;
    }
    setRemovingPlanId(planId);
    setError(null);
    try {
      await deleteSubscriptionPlan(planId);
      await loadRoutingData(costWindow);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove subscription plan.');
    } finally {
      setRemovingPlanId(null);
    }
  };

  const handleDeleteSelectedFileOrSkill = async (file: KnowledgeFileRecord): Promise<void> => {
    if (deletingFile) {
      return;
    }
    setDeletingFile(true);
    setError(null);
    try {
      const matchingSkill = skills.find((s) => s.relativePath === file.relativePath);
      const skillMatch = /^skills\/([^/]+)\/SKILL\.md$/i.exec(file.relativePath);
      const skillSlug = matchingSkill?.name ?? skillMatch?.[1];
      if (skillSlug) {
        await deleteSkill(skillSlug);
      } else {
        await deleteKnowledgeFile(file.relativePath);
      }
      setConfirmDeleteFilePath(null);
      setEditingFile(false);
      await Promise.all([
        loadFilesData(),
        skillSlug && onRefreshSkills ? onRefreshSkills() : Promise.resolve(),
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete file.');
    } finally {
      setDeletingFile(false);
    }
  };

  const handleVerifyRun = async (
    runId: string,
    outcome: 'pass' | 'fail',
  ): Promise<void> => {
    if (verifyingRunId) {
      return;
    }
    setVerifyingRunId(runId);
    setError(null);
    try {
      const updated = await verifyRunHuman(runId, outcome);
      onRunUpdated?.(updated);
      if (selectedRun?.runId === updated.runId) {
        setSelectedRun(updated);
      }
      await Promise.all([onRefresh(), loadRoutingData()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not verify run.');
    } finally {
      setVerifyingRunId(null);
    }
  };

  const selectedFile = useMemo(
    () => files.find((f) => f.relativePath === selectedFilePath) ?? files[0] ?? null,
    [files, selectedFilePath],
  );

  const confirmDiscardUnsavedFile = (): boolean => {
    if (editingFile && selectedFile && fileDraft !== selectedFile.content) {
      return window.confirm('Discard unsaved edits to this file?');
    }
    return true;
  };

  const handleSwitchTab = (nextTab: LearningTab): void => {
    if (nextTab === tab) return;
    if (!confirmDiscardUnsavedFile()) return;
    setEditingFile(false);
    setTab(nextTab);
  };

  const handleStartEditFile = (): void => {
    if (!selectedFile) return;
    setFileDraft(selectedFile.content);
    setEditingFile(true);
  };

  const handleSaveFile = async (): Promise<void> => {
    if (!selectedFile || savingFile) return;
    setSavingFile(true);
    setError(null);
    try {
      const saved = await saveKnowledgeFile(selectedFile.relativePath, fileDraft);
      setFiles((prev) =>
        prev.map((f) => (f.relativePath === saved.relativePath ? saved : f)),
      );
      setEditingFile(false);
      if (saved.relativePath.startsWith('skills/')) {
        await onRefreshSkills?.();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save file.');
    } finally {
      setSavingFile(false);
    }
  };

  const handleCreateNewFile = async (): Promise<void> => {
    const cleanPath = newFilePath.trim().replace(/^\/+/, '');
    if (!cleanPath || creatingFile) return;
    const normalized = cleanPath.endsWith('.md') ? cleanPath : `${cleanPath}.md`;
    setCreatingFile(true);
    setError(null);
    try {
      const initialContent = '# Notes\n\n';
      const created = await saveKnowledgeFile(normalized, initialContent);
      setFiles((prev) => [
        ...prev.filter((f) => f.relativePath !== created.relativePath),
        created,
      ]);
      setSelectedFilePath(created.relativePath);
      setFileDraft(created.content);
      setEditingFile(true);
      setNewFileOpen(false);
      setNewFilePath('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create file.');
    } finally {
      setCreatingFile(false);
    }
  };

  const handleCreateSkill = async (): Promise<void> => {
    const name = newSkillName.trim();
    const description = newSkillDescription.trim();
    const content = newSkillContent.trim();
    if (!name || !description || !content || creatingSkill) return;
    setCreatingSkill(true);
    setError(null);
    try {
      const created = await saveSkill({ name, description, content });
      await Promise.all([
        loadFilesData(),
        onRefreshSkills ? onRefreshSkills() : Promise.resolve(),
      ]);
      setSelectedFilePath(created.relativePath);
      setEditingFile(false);
      setNewSkillOpen(false);
      setNewSkillName('');
      setNewSkillDescription('');
      setNewSkillContent('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save skill.');
    } finally {
      setCreatingSkill(false);
    }
  };

  return (
    <>
      <header className="screen-header">
        <h1 className="screen-header__title">Learning</h1>
        <div className="screen-header__actions">
          <div className="seg-control" role="group" aria-label="Learning sections">
            <button
              type="button"
              aria-pressed={tab === 'lessons'}
              className={
                tab === 'lessons'
                  ? 'seg-control__btn seg-control__btn--active'
                  : 'seg-control__btn'
              }
              onClick={() => handleSwitchTab('lessons')}
            >
              Lessons
            </button>
            <button
              type="button"
              aria-pressed={tab === 'routing'}
              className={
                tab === 'routing'
                  ? 'seg-control__btn seg-control__btn--active'
                  : 'seg-control__btn'
              }
              onClick={() => handleSwitchTab('routing')}
            >
              Routing and runs
            </button>
            <button
              type="button"
              aria-pressed={tab === 'files'}
              className={
                tab === 'files'
                  ? 'seg-control__btn seg-control__btn--active'
                  : 'seg-control__btn'
              }
              onClick={() => handleSwitchTab('files')}
            >
              Files
            </button>
          </div>
        </div>
      </header>

      <div className="screen-scroll">
        <div className="learning-page">
          {error && (
            <div className="changes-notice changes-notice--error" role="alert">
              <span>{error}</span>
            </div>
          )}

          {tab === 'lessons' && (
            <section className="learning-lessons-section">
              <div className="learning-lessons-bar">
                <div className="learning-scope-pills" role="group" aria-label="Lesson scope filter">
                  {scopePills.map((pill) => {
                    const active = scopeFilter === pill.id;
                    return (
                      <button
                        key={pill.id}
                        type="button"
                        aria-pressed={active}
                        className={
                          active
                            ? 'learning-scope-pill learning-scope-pill--active'
                            : 'learning-scope-pill'
                        }
                        onClick={() => setScopeFilter(pill.id)}
                      >
                        {pill.label}
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  className="cake-btn cake-btn--sm learning-propose-toggle"
                  onClick={() => setProposeOpen((prev) => !prev)}
                >
                  <PlusIcon size={15} />
                  <span>{proposeOpen ? 'Close' : 'Propose lesson'}</span>
                </button>
              </div>

              {proposeOpen && (
                <div className="learning-inline-card">
                  <div className="learning-inline-grid">
                    <div className="auth-field">
                      <label htmlFor="lesson-scope-select" className="auth-field__label">
                        Scope
                      </label>
                      <select
                        id="lesson-scope-select"
                        className="cake-select"
                        value={proposeScope}
                        onChange={(e) => setProposeScope(e.target.value)}
                      >
                        <option value="global">Everywhere (global)</option>
                        <option value="me">About you (me)</option>
                        <option value="domain/typescript">Coding (domain/typescript)</option>
                        {projects
                          .filter((p) => p.status === 'active')
                          .map((p) => (
                            <option
                              key={p.id}
                              value={`project/${slugifyScopePart(p.name)}`}
                            >
                              {p.name}
                            </option>
                          ))}
                      </select>
                    </div>

                    <div className="auth-field">
                      <label htmlFor="lesson-title-input" className="auth-field__label">
                        Lesson title
                      </label>
                      <input
                        id="lesson-title-input"
                        type="text"
                        className="cake-input"
                        placeholder="e.g. Run hub tests with --filter hub, not the whole workspace"
                        value={proposeTitle}
                        onChange={(e) => setProposeTitle(e.target.value)}
                      />
                    </div>
                  </div>

                  <div className="auth-field">
                    <label htmlFor="lesson-rule-input" className="auth-field__label">
                      Rule (applied when testing or proven)
                    </label>
                    <textarea
                      id="lesson-rule-input"
                      rows={2}
                      className="cake-input learning-rule-textarea"
                      placeholder="Concise instruction injected into matching runs"
                      value={proposeRule}
                      onChange={(e) => setProposeRule(e.target.value)}
                    />
                  </div>

                  <div className="learning-inline-actions">
                    <button
                      type="button"
                      className="cake-btn cake-btn--sm"
                      disabled={submittingProposal}
                      onClick={() => setProposeOpen(false)}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="cake-btn cake-btn--primary cake-btn--sm"
                      disabled={submittingProposal || !proposeTitle.trim()}
                      onClick={() => {
                        void handleProposeLesson();
                      }}
                    >
                      {submittingProposal ? 'Saving…' : 'Save proposal'}
                    </button>
                  </div>
                </div>
              )}

              {loadingLessons && lessons.length === 0 ? (
                <p className="settings-row__desc" style={{ margin: 0 }}>
                  Loading lessons…
                </p>
              ) : filteredLessons.length === 0 ? (
                <p className="settings-row__desc" style={{ margin: 0 }}>
                  No lessons in this scope yet. Propose one above to test it against repeated runs.
                </p>
              ) : (
                <div className="learning-table-wrap">
                  <table className="cake-table learning-lessons-table">
                    <thead>
                      <tr>
                        <th scope="col" style={{ width: '36%' }}>Lesson</th>
                        <th scope="col" style={{ width: '16%' }}>Status</th>
                        <th scope="col" style={{ width: '13%' }}>Checks passed</th>
                        <th scope="col" style={{ width: '12%' }}>Time</th>
                        <th scope="col" style={{ width: '12%' }}>Cost</th>
                        <th scope="col" style={{ width: '11%' }}>
                          <span className="sr-only">Action</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredLessons.map((lesson) => {
                        const isMutating = mutatingLessonId === lesson.id;
                        const isExpanded = expandedLessonId === lesson.id;
                        return (
                          <tr key={lesson.id}>
                            <th scope="row">
                              <button
                                type="button"
                                className="learning-lesson-trigger"
                                aria-expanded={isExpanded}
                                onClick={() =>
                                  setExpandedLessonId((curr) =>
                                    curr === lesson.id ? null : lesson.id,
                                  )
                                }
                              >
                                <span className="learning-lesson-title">{lesson.title}</span>
                                <span className="learning-lesson-scope">
                                  {lesson.scopeLabel}
                                </span>
                                {isExpanded && lesson.rule && (
                                  <span className="learning-lesson-rule">{lesson.rule}</span>
                                )}
                              </button>
                            </th>
                            <td>
                              <span className="learning-status-cell">
                                {lesson.status === 'proven' && (
                                  <>
                                    <span className="learning-status-icon learning-status-icon--proven">
                                      <CheckIcon size={16} />
                                    </span>
                                    <span>Proven</span>
                                  </>
                                )}
                                {lesson.status === 'testing' && (
                                  <>
                                    <StatusSign status="running" size={20} />
                                    <span>
                                      Testing {lesson.metrics.withLessonRuns} of 5
                                    </span>
                                  </>
                                )}
                                {lesson.status === 'proposed' && (
                                  <>
                                    <StatusSign status="needs-you" size={20} />
                                    <span>Proposed</span>
                                  </>
                                )}
                                {lesson.status === 'reverted' && (
                                  <>
                                    <span className="learning-status-icon learning-status-icon--muted">
                                      <RevertIcon size={16} />
                                    </span>
                                    <span>Taken back</span>
                                  </>
                                )}
                              </span>
                            </td>
                            <td>{formatLessonChecks(lesson)}</td>
                            <td>{formatLessonTime(lesson)}</td>
                            <td>{formatLessonCost(lesson)}</td>
                            <td>
                              <div className="learning-row-actions">
                                {lesson.status === 'proven' && (
                                  <>
                                    {lesson.scopeKind === 'project' && (
                                      <button
                                        type="button"
                                        className="cake-btn cake-btn--sm"
                                        title="Promote to Everywhere"
                                        disabled={isMutating}
                                        onClick={() => {
                                          void handleLessonAction(
                                            lesson,
                                            'promote_scope',
                                            'global',
                                          );
                                        }}
                                      >
                                        Promote
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      className="cake-btn cake-btn--sm"
                                      disabled={isMutating}
                                      onClick={() => {
                                        void handleLessonAction(lesson, 'revert');
                                      }}
                                    >
                                      Undo
                                    </button>
                                  </>
                                )}
                                {lesson.status === 'testing' && (
                                  <button
                                    type="button"
                                    className="cake-btn cake-btn--sm"
                                    disabled={isMutating}
                                    onClick={() => {
                                      void handleLessonAction(lesson, 'stop');
                                    }}
                                  >
                                    Stop
                                  </button>
                                )}
                                {lesson.status === 'proposed' && (
                                  <button
                                    type="button"
                                    className="cake-btn cake-btn--sm"
                                    disabled={isMutating}
                                    onClick={() => {
                                      void handleLessonAction(lesson, 'test');
                                    }}
                                  >
                                    Test it
                                  </button>
                                )}
                                {lesson.status === 'reverted' && (
                                  <button
                                    type="button"
                                    className="cake-btn cake-btn--sm"
                                    disabled={isMutating}
                                    onClick={() => {
                                      void handleLessonAction(lesson, 'retry');
                                    }}
                                  >
                                    Try again
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              <p className="learning-budget-note">
                A lesson stays only if repeated runs get better. Lessons use {activeTokens} of{' '}
                {tokenBudget} tokens.
              </p>
            </section>
          )}

          {tab === 'routing' && (
            <section className="learning-routing-section">
              <div>
                <div className="learning-section-header">
                  <h2 className="learning-section-title">What each kind of task uses</h2>
                  <div className="learning-section-actions">
                    <button
                      type="button"
                      className="cake-btn cake-btn--sm"
                      disabled={exportingBenchmarks}
                      onClick={() => {
                        void handleOpenExportModal();
                      }}
                    >
                      {exportingBenchmarks ? 'Preparing…' : 'Export benchmarks'}
                    </button>
                    <button
                      type="button"
                      className="cake-btn cake-btn--sm"
                      disabled={applyingDefaults || loadingRouting}
                      onClick={() => {
                        void handleApplyMeasuredDefaults();
                      }}
                    >
                      {applyingDefaults ? 'Applying…' : 'Apply measured defaults'}
                    </button>
                  </div>
                </div>

                {loadingRouting && routes.length === 0 ? (
                  <p className="settings-row__desc" style={{ margin: 0 }}>
                    Loading task routes…
                  </p>
                ) : (
                  <div className="learning-table-wrap">
                    <table className="cake-table learning-routing-table">
                      <thead>
                        <tr>
                          <th scope="col" style={{ width: '18%' }}>Task</th>
                          <th scope="col" style={{ width: '28%' }}>Uses</th>
                          <th scope="col" style={{ width: '10%' }}>Runs</th>
                          <th scope="col" style={{ width: '15%' }}>Checks passed</th>
                          <th scope="col" style={{ width: '14%' }}>Typical time</th>
                          <th scope="col" style={{ width: '15%' }}>Typical cost</th>
                        </tr>
                      </thead>
                      <tbody>
                        {routes.map((route) => {
                          const currentKey = `${route.agentEngine}::${route.model}`;
                          const allStandardKeys = new Set([
                            ...routeModelOptions.piOpts.map((o) => o.key),
                            ...routeModelOptions.customOpts.map((o) => o.key),
                            ...routeModelOptions.acpOpts.map((o) => o.key),
                          ]);
                          const hasCustomFallback = !allStandardKeys.has(currentKey);
                          const hasRecommendation = Boolean(
                            route.recommendedEngine &&
                              route.recommendedModel &&
                              (route.recommendedEngine !== route.agentEngine ||
                                route.recommendedModel !== route.model),
                          );

                          return (
                            <tr key={route.taskType}>
                              <th scope="row">{route.label}</th>
                              <td>
                                <select
                                  aria-label={`Agent and model for ${route.label}`}
                                  className="cake-select learning-route-select"
                                  value={currentKey}
                                  disabled={updatingTaskType === route.taskType}
                                  onChange={(e) => {
                                    void handleRouteChange(route.taskType, e.target.value);
                                  }}
                                >
                                  {hasCustomFallback && (
                                    <option value={currentKey}>
                                      {formatEngineModelDisplay(
                                        route.agentEngine,
                                        route.model,
                                      )}
                                    </option>
                                  )}
                                  <optgroup label="Pi">
                                    {routeModelOptions.piOpts.map((opt) => (
                                      <option key={opt.key} value={opt.key}>
                                        {opt.label}
                                      </option>
                                    ))}
                                  </optgroup>
                                  {routeModelOptions.customOpts.length > 0 && (
                                    <optgroup label="Local & custom endpoints">
                                      {routeModelOptions.customOpts.map((opt) => (
                                        <option key={opt.key} value={opt.key}>
                                          {opt.label}
                                        </option>
                                      ))}
                                    </optgroup>
                                  )}
                                  <optgroup label="Local CLIs">
                                    {routeModelOptions.acpOpts.map((opt) => (
                                      <option key={opt.key} value={opt.key}>
                                        {opt.label}
                                      </option>
                                    ))}
                                  </optgroup>
                                </select>
                                {hasRecommendation && (
                                  <div className="learning-route-rec">
                                    Measured best:{' '}
                                    {formatEngineModelDisplay(
                                      route.recommendedEngine!,
                                      route.recommendedModel!,
                                    )}
                                  </div>
                                )}
                              </td>
                              <td className="cake-tabular">
                                {route.runs === 0 ? 'No verified runs yet' : route.runs}
                              </td>
                              <td>
                                {route.verifiedRuns === 0 || route.passRate === null
                                  ? 'No verified runs yet'
                                  : `${Math.round(route.passRate * 100)}%`}
                              </td>
                              <td className="cake-tabular">
                                {route.medianDurationMs === null
                                  ? 'No verified runs yet'
                                  : formatDurationMs(route.medianDurationMs)}
                              </td>
                              <td className="cake-tabular">{formatRouteCost(route)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div className="learning-pro-drawer">
                <button
                  type="button"
                  className="cake-btn learning-pro-drawer__toggle"
                  aria-expanded={proAnalyticsOpen}
                  onClick={() => {
                    proToggledByUserRef.current = true;
                    setProAnalyticsOpen((prev) => !prev);
                  }}
                >
                  <span className="learning-pro-drawer__title">
                    Pro Analytics &amp; Model Market
                  </span>
                  <span className="learning-pro-drawer__summary cake-tabular">
                    {subscriptions.length} {subscriptions.length === 1 ? 'plan' : 'plans'} ·{' '}
                    {runs.length} {runs.length === 1 ? 'run' : 'runs'}
                  </span>
                  <span
                    className={
                      proAnalyticsOpen
                        ? 'market-collapse-icon market-collapse-icon--open'
                        : 'market-collapse-icon'
                    }
                  >
                    <ChevronIcon size={15} />
                  </span>
                </button>

                {proAnalyticsOpen && (
                  <div className="learning-pro-drawer__body">
                    <div>
                      <div className="learning-section-header">
                        <h2 className="learning-section-title">
                          Subscriptions &amp; project cost
                        </h2>
                        <div className="learning-section-actions">
                          <div
                            className="seg-control"
                            role="group"
                            aria-label="Project cost timeframe"
                          >
                            {COST_WINDOW_OPTIONS.map((opt) => (
                              <button
                                key={opt.id}
                                type="button"
                                aria-pressed={costWindow === opt.id}
                                className={
                                  costWindow === opt.id
                                    ? 'seg-control__btn seg-control__btn--active'
                                    : 'seg-control__btn'
                                }
                                onClick={() => {
                                  if (costWindow !== opt.id) {
                                    setCostWindow(opt.id);
                                  }
                                }}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                          <button
                            type="button"
                            className="cake-btn cake-btn--sm"
                            onClick={() => setPlanFormOpen((prev) => !prev)}
                          >
                            <PlusIcon size={15} />
                            <span>{planFormOpen ? 'Close' : 'Add / update plan'}</span>
                          </button>
                        </div>
                      </div>

                      {planFormOpen && (
                        <div className="learning-inline-card" style={{ marginBottom: '16px' }}>
                          <div className="learning-endpoint-presets">
                            {SUBSCRIPTION_ENGINE_PRESETS.map((preset) => (
                              <button
                                key={preset.engineKey}
                                type="button"
                                className="cake-btn cake-btn--sm"
                                onClick={() => {
                                  setPlanEngineKey(preset.engineKey);
                                  setPlanLabel(preset.label);
                                }}
                              >
                                {preset.label}
                              </button>
                            ))}
                          </div>
                          <div className="learning-plan-grid">
                            <div className="auth-field">
                              <label htmlFor="plan-engine-input" className="auth-field__label">
                                Engine key
                              </label>
                              <input
                                id="plan-engine-input"
                                type="text"
                                className="cake-input cake-mono"
                                placeholder="acp:claude"
                                value={planEngineKey}
                                onChange={(e) => setPlanEngineKey(e.target.value)}
                              />
                            </div>
                            <div className="auth-field">
                              <label htmlFor="plan-label-input" className="auth-field__label">
                                Plan name
                              </label>
                              <input
                                id="plan-label-input"
                                type="text"
                                className="cake-input"
                                placeholder="Claude Max"
                                value={planLabel}
                                onChange={(e) => setPlanLabel(e.target.value)}
                              />
                            </div>
                            <div className="auth-field">
                              <label htmlFor="plan-cost-input" className="auth-field__label">
                                Monthly cost (USD)
                              </label>
                              <input
                                id="plan-cost-input"
                                type="number"
                                min="0"
                                step="1"
                                className="cake-input cake-tabular"
                                value={planMonthlyCost}
                                onChange={(e) => setPlanMonthlyCost(e.target.value)}
                              />
                            </div>
                          </div>
                          <div className="learning-inline-actions">
                            <button
                              type="button"
                              className="cake-btn cake-btn--sm"
                              disabled={savingPlan}
                              onClick={() => setPlanFormOpen(false)}
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              className="cake-btn cake-btn--primary cake-btn--sm"
                              disabled={
                                savingPlan || !planEngineKey.trim() || !planLabel.trim()
                              }
                              onClick={() => {
                                void handleSaveSubscriptionPlan();
                              }}
                            >
                              {savingPlan ? 'Saving…' : 'Save plan'}
                            </button>
                          </div>
                        </div>
                      )}

                      <div className="learning-cost-stack">
                        {subscriptions.length > 0 && (
                          <div className="learning-table-wrap">
                            <table className="cake-table">
                              <thead>
                                <tr>
                                  <th scope="col">Plan</th>
                                  <th scope="col">Monthly</th>
                                  <th scope="col">Runs this month</th>
                                  <th scope="col">API value</th>
                                  <th scope="col">Effective / run</th>
                                  <th scope="col">Value multiplier</th>
                                  <th scope="col">
                                    <span className="sr-only">Actions</span>
                                  </th>
                                </tr>
                              </thead>
                              <tbody>
                                {subscriptions.map((plan) => (
                                  <tr
                                    key={plan.id}
                                    style={{ cursor: 'pointer' }}
                                    onClick={() => {
                                      setPlanEngineKey(plan.engineKey);
                                      setPlanLabel(plan.label);
                                      setPlanMonthlyCost(String(plan.monthlyCostUsd));
                                      setPlanFormOpen(true);
                                    }}
                                  >
                                    <th scope="row">
                                      <span>{plan.label}</span>{' '}
                                      <span className="cake-mono learning-sub-engine">
                                        ({plan.engineKey})
                                      </span>
                                    </th>
                                    <td className="cake-tabular">
                                      {plan.monthlyCostUsd === 0
                                        ? '$0'
                                        : formatUsd(plan.monthlyCostUsd)}
                                    </td>
                                    <td className="cake-tabular">{plan.runsThisMonth}</td>
                                    <td className="cake-tabular">
                                      {formatUsd(plan.apiEquivalentUsd)}
                                    </td>
                                    <td className="cake-tabular">
                                      {plan.effectiveCostPerRunUsd === null
                                        ? 'Not used yet'
                                        : formatUsd(plan.effectiveCostPerRunUsd)}
                                    </td>
                                    <td className="cake-tabular">
                                      {plan.valueMultiplier === null
                                        ? 'Not used yet'
                                        : `${plan.valueMultiplier.toFixed(1)}×`}
                                    </td>
                                    <td onClick={(e) => e.stopPropagation()}>
                                      <button
                                        type="button"
                                        className="cake-btn cake-btn--sm cake-btn--danger"
                                        disabled={removingPlanId === plan.id}
                                        onClick={() => {
                                          void handleRemoveSubscriptionPlan(plan.id);
                                        }}
                                      >
                                        {removingPlanId === plan.id ? 'Removing…' : 'Remove'}
                                      </button>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}

                        {projectCosts.length > 0 && (
                          <div className="learning-table-wrap">
                            <table className="cake-table">
                              <thead>
                                <tr>
                                  <th scope="col">Project</th>
                                  <th scope="col">Runs</th>
                                  <th scope="col">Checks passed</th>
                                  <th scope="col">Direct API</th>
                                  <th scope="col">Plan share</th>
                                  <th scope="col">Total cost</th>
                                </tr>
                              </thead>
                              <tbody>
                                {projectCosts.map((proj) => (
                                  <tr key={proj.projectId ?? '__none__'}>
                                    <th scope="row">{proj.projectName}</th>
                                    <td className="cake-tabular">{proj.runs}</td>
                                    <td>
                                      {proj.verifiedPassRate === null
                                        ? 'No verified runs yet'
                                        : `${Math.round(proj.verifiedPassRate * 100)}%`}
                                    </td>
                                    <td className="cake-tabular">
                                      {formatUsd(proj.directApiCostUsd)}
                                    </td>
                                    <td className="cake-tabular">
                                      {formatUsd(proj.amortizedSubCostUsd)}
                                    </td>
                                    <td className="cake-tabular">
                                      {formatUsd(proj.totalEffectiveCostUsd)}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}

                        {subscriptions.length === 0 &&
                          projectCosts.length === 0 &&
                          !loadingRouting && (
                            <p className="settings-row__desc" style={{ margin: 0 }}>
                              Add a subscription plan or complete runs to see amortized cost per
                              run and project spend.
                            </p>
                          )}
                      </div>
                    </div>

                    <LearningMarketSection
                      instanceInfo={instanceInfo}
                      subscriptions={subscriptions}
                      customEndpoints={customEndpoints}
                      onSubscriptionsUpdated={() => loadRoutingData(costWindow)}
                      onCustomEndpointsChange={onCustomEndpointsChange}
                    />

                    <div>
                      <div className="learning-section-header">
                        <h2 className="learning-section-title">Latest runs</h2>
                        <button
                          type="button"
                          className="cake-btn cake-btn--sm"
                          disabled={loading}
                          onClick={() => {
                            void onRefresh();
                          }}
                        >
                          {loading ? 'Refreshing…' : 'Refresh'}
                        </button>
                      </div>

                      {runs.length === 0 ? (
                        <p className="settings-row__desc" style={{ margin: 0 }}>
                          No runs recorded in run history yet. Start a chat to record your first
                          run.
                        </p>
                      ) : (
                        <div className="learning-table-wrap">
                          <table className="cake-table">
                            <thead>
                              <tr>
                                <th scope="col" style={{ width: '10%' }}>Time</th>
                                <th scope="col" style={{ width: '15%' }}>Task</th>
                                <th scope="col" style={{ width: '25%' }}>Used</th>
                                <th scope="col" style={{ width: '11%' }}>Took</th>
                                <th scope="col" style={{ width: '12%' }}>Cost</th>
                                <th scope="col" style={{ width: '27%' }}>Result</th>
                              </tr>
                            </thead>
                            <tbody>
                              {runs.map((run) => {
                                const isVerifying = verifyingRunId === run.runId;
                                return (
                                  <tr
                                    key={run.runId}
                                    onClick={() => setSelectedRun(run)}
                                    style={{ cursor: 'pointer' }}
                                  >
                                    <th
                                      scope="row"
                                      className="cake-tabular"
                                      style={{ color: 'var(--cake-ink-muted)' }}
                                    >
                                      {formatClockTime(run.timestamp)}
                                    </th>
                                    <td>{run.taskType}</td>
                                    <td>
                                      {[run.agent, run.model]
                                        .map((part) => part?.trim())
                                        .filter(Boolean)
                                        .join(' · ') || '—'}
                                    </td>
                                    <td className="cake-tabular">
                                      {formatDurationMs(run.durationMs)}
                                    </td>
                                    <td className="cake-tabular">
                                      {run.costUsd === 0 ? '$0' : formatUsd(run.costUsd)}
                                    </td>
                                    <td>
                                      <div className="learning-run-result">
                                        <span>{formatRunVerification(run)}</span>
                                        {run.verificationTier === 'unverified' && (
                                          <span
                                            className="learning-verify-actions"
                                            onClick={(e) => e.stopPropagation()}
                                          >
                                            <button
                                              type="button"
                                              className="cake-btn cake-btn--sm"
                                              disabled={isVerifying}
                                              onClick={() => {
                                                void handleVerifyRun(run.runId, 'pass');
                                              }}
                                            >
                                              Accept
                                            </button>
                                            <button
                                              type="button"
                                              className="cake-btn cake-btn--sm cake-btn--danger"
                                              disabled={isVerifying}
                                              onClick={() => {
                                                void handleVerifyRun(run.runId, 'fail');
                                              }}
                                            >
                                              Flag
                                            </button>
                                          </span>
                                        )}
                                      </div>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </section>
          )}

          {tab === 'files' && (
            <section className="learning-files-shell" aria-label="Knowledge files">
              <div className="learning-files-rail">
                {loadingFiles && files.length === 0 ? (
                  <div className="learning-files-rail-empty">Loading files…</div>
                ) : (
                  <div className="learning-files-list">
                    {files.map((file) => {
                      const active = !newSkillOpen && selectedFile?.relativePath === file.relativePath;
                      const matchingSkill = skills.find(
                        (s) => s.relativePath === file.relativePath,
                      );
                      const isSkillFile =
                        Boolean(matchingSkill) || /^skills\/[^/]+\/SKILL\.md$/i.test(file.relativePath);
                      const lineCount = file.content
                        ? file.content.split('\n').filter((l) => l.trim().length > 0).length
                        : 0;
                      const subtitle = matchingSkill
                        ? `/${matchingSkill.name} · ${matchingSkill.description}`
                        : file.tokenLimit !== null
                          ? `${file.scopeLabel}, ${file.tokenCount} of ${file.tokenLimit} tokens`
                          : file.description
                            ? `${file.scopeLabel}, ${file.description}`
                            : `${file.scopeLabel}, ${lineCount} ${lineCount === 1 ? 'line' : 'lines'}`;

                      return (
                        <button
                          key={file.relativePath}
                          type="button"
                          className={
                            active
                              ? 'learning-file-item learning-file-item--active'
                              : 'learning-file-item'
                          }
                          onClick={() => {
                            if (!confirmDiscardUnsavedFile()) return;
                            setSelectedFilePath(file.relativePath);
                            setNewSkillOpen(false);
                            setEditingFile(false);
                            setConfirmDeleteFilePath(null);
                          }}
                        >
                          <span className="learning-file-item__name-row">
                            <span className="learning-file-item__name cake-mono">
                              {file.displayName || file.relativePath}
                            </span>
                            {isSkillFile && (
                              <span className="learning-file-item__badge">Skill</span>
                            )}
                          </span>
                          <span className="learning-file-item__meta">{subtitle}</span>
                        </button>
                      );
                    })}
                  </div>
                )}

                <div className="learning-files-rail-footer">
                  {newFileOpen ? (
                    <div className="learning-new-file-form">
                      <input
                        type="text"
                        className="cake-input cake-mono"
                        aria-label="New file path"
                        placeholder="me/style.md"
                        value={newFilePath}
                        onChange={(e) => setNewFilePath(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && newFilePath.trim()) {
                            e.preventDefault();
                            void handleCreateNewFile();
                          }
                        }}
                      />
                      <div className="learning-inline-actions">
                        <button
                          type="button"
                          className="cake-btn cake-btn--sm"
                          disabled={creatingFile}
                          onClick={() => {
                            setNewFileOpen(false);
                            setNewFilePath('');
                          }}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="cake-btn cake-btn--primary cake-btn--sm"
                          disabled={creatingFile || !newFilePath.trim()}
                          onClick={() => {
                            void handleCreateNewFile();
                          }}
                        >
                          {creatingFile ? 'Creating…' : 'Create'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="learning-files-rail-actions">
                      <button
                        type="button"
                        className="cake-btn cake-btn--sm learning-new-file-btn"
                        onClick={() => {
                          if (!confirmDiscardUnsavedFile()) return;
                          setEditingFile(false);
                          setNewSkillOpen(false);
                          setNewFileOpen(true);
                        }}
                      >
                        <PlusIcon size={15} />
                        <span>New file</span>
                      </button>
                      <button
                        type="button"
                        className="cake-btn cake-btn--sm learning-new-file-btn"
                        onClick={() => {
                          if (!confirmDiscardUnsavedFile()) return;
                          setNewFileOpen(false);
                          setEditingFile(false);
                          setNewSkillOpen(true);
                        }}
                      >
                        <PlusIcon size={15} />
                        <span>New skill</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <div className="learning-files-editor-pane">
                {newSkillOpen ? (
                  <>
                    <div className="learning-files-editor-header">
                      <div className="learning-files-editor-title">
                        <span>New skill</span>
                        <span className="learning-files-token-badge cake-mono">
                          skills/{slugifyScopePart(newSkillName) || '<name>'}/SKILL.md
                        </span>
                      </div>
                      <div className="learning-files-editor-actions">
                        <button
                          type="button"
                          className="cake-btn cake-btn--sm"
                          disabled={creatingSkill}
                          onClick={() => setNewSkillOpen(false)}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="cake-btn cake-btn--primary cake-btn--sm"
                          disabled={
                            creatingSkill ||
                            !newSkillName.trim() ||
                            !newSkillDescription.trim() ||
                            !newSkillContent.trim()
                          }
                          onClick={() => {
                            void handleCreateSkill();
                          }}
                        >
                          {creatingSkill ? 'Saving…' : 'Save skill'}
                        </button>
                      </div>
                    </div>

                    <div className="learning-files-editor-body learning-new-skill-body">
                      <div className="learning-inline-grid">
                        <div className="auth-field">
                          <label htmlFor="skill-name-input" className="auth-field__label">
                            Skill name (slash command)
                          </label>
                          <input
                            id="skill-name-input"
                            type="text"
                            className="cake-input cake-mono"
                            placeholder="e.g. code-review"
                            value={newSkillName}
                            onChange={(e) => setNewSkillName(e.target.value)}
                          />
                        </div>
                        <div className="auth-field">
                          <label htmlFor="skill-description-input" className="auth-field__label">
                            Short description
                          </label>
                          <input
                            id="skill-description-input"
                            type="text"
                            className="cake-input"
                            placeholder="e.g. Audit changes for bugs, edge cases, and test coverage"
                            value={newSkillDescription}
                            onChange={(e) => setNewSkillDescription(e.target.value)}
                          />
                        </div>
                      </div>

                      <div className="auth-field learning-new-skill-content-field">
                        <label htmlFor="skill-content-input" className="auth-field__label">
                          Instructions (SKILL.md body)
                        </label>
                        <textarea
                          id="skill-content-input"
                          className="learning-files-textarea cake-mono"
                          placeholder="# Instructions&#10;&#10;Step-by-step instructions for how Cake should execute this skill."
                          value={newSkillContent}
                          onChange={(e) => setNewSkillContent(e.target.value)}
                        />
                      </div>
                    </div>
                  </>
                ) : selectedFile ? (
                  <>
                    <div className="learning-files-editor-header">
                      <div className="learning-files-editor-title">
                        <span className="cake-mono">{selectedFile.relativePath}</span>
                        {selectedFile.tokenLimit !== null && (
                          <span className="learning-files-token-badge">
                            {selectedFile.tokenCount} of {selectedFile.tokenLimit} tokens
                          </span>
                        )}
                      </div>

                      <div className="learning-files-editor-actions">
                        {editingFile ? (
                          <>
                            <button
                              type="button"
                              className="cake-btn cake-btn--sm"
                              disabled={savingFile}
                              onClick={() => setEditingFile(false)}
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              className="cake-btn cake-btn--primary cake-btn--sm"
                              disabled={savingFile}
                              onClick={() => {
                                void handleSaveFile();
                              }}
                            >
                              {savingFile ? 'Saving…' : 'Save'}
                            </button>
                          </>
                        ) : confirmDeleteFilePath === selectedFile.relativePath ? (
                          <>
                            <button
                              type="button"
                              className="cake-btn cake-btn--sm cake-btn--danger"
                              disabled={deletingFile}
                              onClick={() => {
                                void handleDeleteSelectedFileOrSkill(selectedFile);
                              }}
                            >
                              {deletingFile ? 'Deleting…' : 'Confirm delete'}
                            </button>
                            <button
                              type="button"
                              className="cake-btn cake-btn--sm"
                              disabled={deletingFile}
                              onClick={() => setConfirmDeleteFilePath(null)}
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="cake-btn cake-btn--sm cake-btn--danger"
                              onClick={() => setConfirmDeleteFilePath(selectedFile.relativePath)}
                            >
                              Delete
                            </button>
                            <button
                              type="button"
                              className="cake-btn cake-btn--sm"
                              onClick={handleStartEditFile}
                            >
                              Edit
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="learning-files-editor-body">
                      {editingFile ? (
                        <textarea
                          aria-label={`Edit ${selectedFile.relativePath}`}
                          className="learning-files-textarea cake-mono"
                          value={fileDraft}
                          onChange={(e) => setFileDraft(e.target.value)}
                          autoFocus
                        />
                      ) : (
                        <KnowledgeMarkdownPreview content={selectedFile.content} />
                      )}
                    </div>
                  </>
                ) : (
                  <div className="learning-file-empty" style={{ padding: '22px' }}>
                    Select a Markdown knowledge file on the left, or create a new one.
                  </div>
                )}
              </div>
            </section>
          )}
        </div>
      </div>

      {exportPreview && (
        <div className="modal-backdrop" onClick={() => setExportPreview(null)}>
          <section
            role="dialog"
            aria-modal="true"
            aria-label="Export anonymized benchmarks"
            className="modal-card"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-card__header">
              <h2 className="modal-card__title">Anonymized benchmarks</h2>
              <button
                type="button"
                className="cake-btn cake-btn--icon"
                aria-label="Close"
                style={{ marginLeft: 'auto' }}
                onClick={() => setExportPreview(null)}
              >
                <CloseIcon />
              </button>
            </div>
            <div className="learning-modal-body">
              <p className="settings-row__desc" style={{ margin: 0 }}>
                Zero prompts, code, or file paths are included — only task types, engines, models,
                timings, token counts, costs, and pass/fail outcomes ({exportPreview.entries.length}{' '}
                {exportPreview.entries.length === 1 ? 'entry' : 'entries'}).
              </p>
              <pre className="tool-output-box" style={{ maxHeight: '340px' }}>
                {JSON.stringify(exportPreview, null, 2)}
              </pre>
              <div className="pair-footer">
                <button
                  type="button"
                  className="cake-btn cake-btn--sm"
                  onClick={() => {
                    void handleCopyExportJson();
                  }}
                >
                  {copiedExport ? 'Copied' : 'Copy JSON'}
                </button>
                <button
                  type="button"
                  className="cake-btn cake-btn--primary cake-btn--sm"
                  onClick={handleDownloadExportJson}
                >
                  Download JSON
                </button>
              </div>
            </div>
          </section>
        </div>
      )}

      {selectedRun && (
        <div className="modal-backdrop" onClick={() => setSelectedRun(null)}>
          <section
            role="dialog"
            aria-modal="true"
            aria-label="Run details"
            className="modal-card"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-card__header">
              <h2 className="modal-card__title">Run {selectedRun.runId}</h2>
              <button
                type="button"
                className="cake-btn cake-btn--icon"
                aria-label="Close"
                style={{ marginLeft: 'auto' }}
                onClick={() => setSelectedRun(null)}
              >
                <CloseIcon />
              </button>
            </div>
            <div className="learning-modal-body">
              {selectedRun.verificationTier === 'unverified' && (
                <div className="learning-modal-verify-bar">
                  <span className="settings-row__desc">Mark human check outcome:</span>
                  <div className="learning-verify-actions">
                    <button
                      type="button"
                      className="cake-btn cake-btn--sm"
                      disabled={verifyingRunId === selectedRun.runId}
                      onClick={() => {
                        void handleVerifyRun(selectedRun.runId, 'pass');
                      }}
                    >
                      Accept
                    </button>
                    <button
                      type="button"
                      className="cake-btn cake-btn--sm cake-btn--danger"
                      disabled={verifyingRunId === selectedRun.runId}
                      onClick={() => {
                        void handleVerifyRun(selectedRun.runId, 'fail');
                      }}
                    >
                      Flag
                    </button>
                  </div>
                </div>
              )}
              <dl className="learning-run-detail-grid">
                <div className="learning-run-detail-item">
                  <dt>Model</dt>
                  <dd>
                    {[selectedRun.agent, selectedRun.model]
                      .map((part) => part?.trim())
                      .filter(Boolean)
                      .join(' · ') || '—'}
                  </dd>
                </div>
                <div className="learning-run-detail-item">
                  <dt>Mode</dt>
                  <dd style={{ textTransform: 'capitalize' }}>{selectedRun.mode}</dd>
                </div>
                <div className="learning-run-detail-item">
                  <dt>Outcome</dt>
                  <dd style={{ textTransform: 'capitalize' }}>{selectedRun.outcome}</dd>
                </div>
                <div className="learning-run-detail-item">
                  <dt>Verified by</dt>
                  <dd>{formatRunVerification(selectedRun)}</dd>
                </div>
                <div className="learning-run-detail-item">
                  <dt>Tokens</dt>
                  <dd className="cake-tabular">
                    {selectedRun.tokensIn.toLocaleString()} in ·{' '}
                    {selectedRun.tokensOut.toLocaleString()} out
                    {selectedRun.tokensCacheRead > 0
                      ? ` · ${selectedRun.tokensCacheRead.toLocaleString()} cached`
                      : ''}
                  </dd>
                </div>
                <div className="learning-run-detail-item">
                  <dt>Cost</dt>
                  <dd className="cake-tabular">
                    {selectedRun.costUsd === 0 ? '$0' : formatUsd(selectedRun.costUsd)}
                  </dd>
                </div>
                <div className="learning-run-detail-item">
                  <dt>Duration</dt>
                  <dd className="cake-tabular">{formatDurationMs(selectedRun.durationMs)}</dd>
                </div>
                <div className="learning-run-detail-item">
                  <dt>Lessons applied</dt>
                  <dd>
                    {selectedRun.lessonsApplied.length > 0
                      ? selectedRun.lessonsApplied.join(', ')
                      : 'None'}
                  </dd>
                </div>
              </dl>

              <details className="learning-raw-json-details">
                <summary>Raw JSON</summary>
                <pre className="tool-output-box" style={{ maxHeight: '280px', marginTop: '8px' }}>
                  {JSON.stringify(selectedRun, null, 2)}
                </pre>
              </details>
            </div>
          </section>
        </div>
      )}
    </>
  );
}
