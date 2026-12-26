import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ActiveRunSummary,
  AgentMode,
  ApprovalRecord,
  ArtifactRecord,
  CustomEndpointRecord,
  MoveThreadResult,
  PermissionMode,
  ProjectRecord,
  SecondOpinionReviewResult,
  ShareLinkRecord,
  SkillSummary,
  ThreadEvent,
  ThreadRecord,
  WorkerRecord,
} from '@cake/shared';
import {
  getThreadShare,
  listThreadArtifacts,
  requestSecondOpinionReview,
  runThreadChecks,
  type ImageAttachmentInput,
} from '../api/client.ts';
import { formatDurationMs, getAcpAgentLabel } from '../lib/format.ts';
import { ArtifactCard } from './ArtifactCard.tsx';
import {
  extractApprovalFilePreview,
  formatAuthorLabel,
  formatToolVerb,
  ProseBlock,
  summarizeToolTarget,
} from './chatTimelineShared.tsx';
import {
  AGENT_MODEL_OPTIONS,
  AUDIT_PROJECTS_PROMPT,
  buildCustomEndpointOptions,
  Composer,
  findAgentModelOptionId,
  REFRESH_RADAR_PROMPT,
  STANDARDIZE_REPO_PROMPT,
  VERIFY_APP_PROMPT,
  type AgentModelOption,
  type ComposerAttachment,
  type ComposerSubmitOptions,
  type SlashAction,
} from './Composer.tsx';
import { MoveChatModal } from './MoveChatModal.tsx';
import {
  BackIcon,
  ChangesIcon,
  CheckIcon,
  ChevronIcon,
  CloseIcon,
  EnvironmentsIcon,
  InfoIcon,
  SessionPeopleIcon,
  ShareIcon,
  WorktreeIcon,
} from './NavIcons.tsx';
import {
  PanelIntentContext,
  type InspectorTab,
  type PanelIntent,
} from './PanelIntentContext.tsx';
import { RightInspectorPanel } from './RightInspectorPanel.tsx';
import type { SettingsTab } from './SettingsModal.tsx';
import { ShareSessionPopover } from './ShareSessionPopover.tsx';
import { StatusSign } from './StatusSign.tsx';

export interface KickstartPendingState {
  projectId: string;
  step2AgentEngine: string;
  step2Model: string;
}

export interface ChatScreenProps {
  thread: ThreadRecord | null;
  threads?: ThreadRecord[] | undefined;
  activeRuns?: ActiveRunSummary[] | undefined;
  workers?: WorkerRecord[] | undefined;
  projects?: ProjectRecord[] | undefined;
  customEndpoints?: CustomEndpointRecord[] | undefined;
  skills?: SkillSummary[] | undefined;
  events: ThreadEvent[];
  approvals: ApprovalRecord[];
  changedFilesCount?: number | undefined;
  pausedAll: boolean;
  draft: string;
  threadShare?: ShareLinkRecord | null | undefined;
  kickstartPending?: KickstartPendingState | null | undefined;
  onDraftChange: (value: string) => void;
  onBack: () => void;
  onSelectThread?: ((threadId: string) => void) | undefined;
  onDeleteThread?: ((threadId: string) => Promise<void>) | undefined;
  onOpenChanges: () => void;
  onOpenLearning?: (() => void) | undefined;
  onOpenSettings?: ((tab?: SettingsTab) => void) | undefined;
  onRenameThread: (title: string) => Promise<void>;
  onModeChange: (mode: AgentMode) => Promise<void>;
  onPermissionModeChange: (mode: PermissionMode) => Promise<void>;
  onModelChange?: ((agentEngine: string, model: string) => Promise<void>) | undefined;
  onSendMessage: (
    text: string,
    modeOverride?: AgentMode,
    attachments?: ImageAttachmentInput[],
  ) => Promise<void>;
  onSteerThread?: ((text: string) => Promise<void>) | undefined;
  onForkFromSeq?: ((seq: number) => Promise<void>) | undefined;
  onStopThread: () => Promise<void>;
  onResolveApproval: (
    approvalId: string,
    decision: 'allow_once' | 'allow_session' | 'denied',
    denyReason?: string,
  ) => Promise<void>;
  onApprovePlan: (planId: string) => Promise<void>;
  onThreadMoved?: ((result: MoveThreadResult) => void) | undefined;
  onThreadShareChange?: ((threadId: string, share: ShareLinkRecord | null) => void) | undefined;
  onStartKickstartStep2?: (() => Promise<void>) | undefined;
  onChecksCompleted?: (() => void) | undefined;
  onReviewCreated?: ((result: SecondOpinionReviewResult) => void) | undefined;
}

function formatEngineAgentLabel(engine: string, model: string): string {
  if (engine.startsWith('acp:')) {
    return `${getAcpAgentLabel(engine)} · Local CLI`;
  }
  const engineLabel = engine === 'pi' ? 'Pi' : engine;
  if (!model || model === 'auto') {
    return `${engineLabel} · Auto`;
  }
  return `${engineLabel} · ${model}`;
}

type TimelineItem =
  | { kind: 'user'; key: string; text: string; authorName?: string | undefined }
  | { kind: 'thought'; key: string; text: string; durationMs?: number | undefined }
  | {
      kind: 'tool';
      key: string;
      callId: string;
      toolName: string;
      argsJson: string;
      output?: string | undefined;
      liveOutput?: string | undefined;
      isError?: boolean | undefined;
      durationMs?: number | undefined;
    }
  | { kind: 'assistant'; key: string; text: string; seq?: number | undefined; isComplete?: boolean | undefined }
  | { kind: 'artifact'; key: string; artifactId: string }
  | { kind: 'notice'; key: string; message: string; level: 'info' | 'error' }
  | {
      kind: 'approval';
      key: string;
      approvalId: string;
      toolName: string;
      argsJson: string;
      reason: string;
      decision?: 'allow_once' | 'allow_session' | 'denied' | undefined;
      denyReason?: string | null | undefined;
    }
  | {
      kind: 'plan';
      key: string;
      planId: string;
      summary: string;
      steps: { title: string; detail?: string | undefined }[];
      targetFiles: string[];
      checks: string[];
      openQuestions: string[];
      approved: boolean;
      approvedAtSeq?: number | undefined;
    };

type ToolTimelineItem = Extract<TimelineItem, { kind: 'tool' }>;
type DisplayTimelineItem =
  | TimelineItem
  | { kind: 'tool_group'; key: string; tools: ToolTimelineItem[] };

function isCollapsibleReadOrSearchTool(item: TimelineItem): item is ToolTimelineItem {
  if (item.kind !== 'tool' || item.output === undefined) {
    return false;
  }
  const verb = formatToolVerb(item.toolName);
  return verb === 'Read' || verb === 'Search';
}

function groupTimelineItems(items: TimelineItem[]): DisplayTimelineItem[] {
  const out: DisplayTimelineItem[] = [];
  let buffer: ToolTimelineItem[] = [];

  const flushBuffer = (): void => {
    if (buffer.length >= 3) {
      out.push({
        kind: 'tool_group',
        key: `tg-${buffer[0]!.key}`,
        tools: buffer,
      });
    } else {
      for (const tool of buffer) {
        out.push(tool);
      }
    }
    buffer = [];
  };

  for (const item of items) {
    if (isCollapsibleReadOrSearchTool(item)) {
      buffer.push(item);
    } else {
      flushBuffer();
      out.push(item);
    }
  }
  flushBuffer();
  return out;
}

function computePlanBuildProgress(
  events: ThreadEvent[],
  approvedAtSeq: number | undefined,
  stepsCount: number,
  isRunning: boolean,
  isFailed: boolean,
): {
  status: 'running' | 'completed' | 'paused';
  activeStepIdx: number;
  completedStepCount: number;
} {
  if (stepsCount <= 0) {
    return { status: isRunning ? 'running' : 'completed', activeStepIdx: -1, completedStepCount: 0 };
  }
  const startSeq = approvedAtSeq ?? 0;
  let completedTools = 0;
  let assistantTurns = 0;
  let completedPass = false;
  let sawFailure = false;

  for (const ev of events) {
    if (ev.seq <= startSeq) continue;
    if (ev.type === 'tool_result' && !ev.payload.isError) {
      completedTools += 1;
    } else if (ev.type === 'assistant_message') {
      assistantTurns += 1;
    } else if (ev.type === 'run_completed') {
      if (ev.payload.outcome === 'pass') {
        completedPass = true;
      } else if (ev.payload.outcome === 'fail') {
        sawFailure = true;
      }
    } else if (ev.type === 'run_failed') {
      sawFailure = true;
    }
  }

  if (!isRunning && completedPass && !isFailed && !sawFailure) {
    return {
      status: 'completed',
      activeStepIdx: -1,
      completedStepCount: stepsCount,
    };
  }

  const progressed = Math.min(
    stepsCount - 1,
    assistantTurns + Math.floor(completedTools / 2),
  );

  if (isRunning) {
    return {
      status: 'running',
      activeStepIdx: progressed,
      completedStepCount: progressed,
    };
  }

  return {
    status: 'paused',
    activeStepIdx: -1,
    completedStepCount: progressed,
  };
}

export function ChatScreen({
  thread,
  threads = [],
  activeRuns = [],
  workers = [],
  projects = [],
  customEndpoints = [],
  skills = [],
  events,
  approvals,
  changedFilesCount = 0,
  pausedAll,
  draft,
  threadShare: propThreadShare,
  kickstartPending = null,
  onDraftChange,
  onBack,
  onSelectThread,
  onDeleteThread,
  onOpenChanges,
  onOpenLearning,
  onOpenSettings,
  onRenameThread,
  onModeChange,
  onPermissionModeChange,
  onModelChange,
  onSendMessage,
  onSteerThread,
  onForkFromSeq,
  onStopThread,
  onResolveApproval,
  onApprovePlan,
  onThreadMoved,
  onThreadShareChange,
  onStartKickstartStep2,
  onChecksCompleted,
  onReviewCreated,
}: ChatScreenProps) {
  const [titleDraft, setTitleDraft] = useState(thread?.title ?? '');
  const [expandedThoughts, setExpandedThoughts] = useState<Record<string, boolean>>({});
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const [expandedToolGroups, setExpandedToolGroups] = useState<Record<string, boolean>>({});
  const [copiedMsgKey, setCopiedMsgKey] = useState<string | null>(null);
  const [forkingSeq, setForkingSeq] = useState<number | null>(null);
  const [denyOpenFor, setDenyOpenFor] = useState<string | null>(null);
  const [denyReasonDraft, setDenyReasonDraft] = useState('');
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [approvingPlanId, setApprovingPlanId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [switchingModel, setSwitchingModel] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [showOutputModal, setShowOutputModal] = useState(false);
  const [moveModalOpen, setMoveModalOpen] = useState(false);
  const [moveWarning, setMoveWarning] = useState<string | null>(null);
  const [slashNotice, setSlashNotice] = useState<{
    text: string;
    showChanges?: boolean;
  } | null>(null);
  const [composerCue, setComposerCue] = useState<string | undefined>(undefined);

  const [fetchedArtifacts, setFetchedArtifacts] = useState<ArtifactRecord[]>([]);
  const [openArtifactId, setOpenArtifactId] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('live');
  const [focusedFile, setFocusedFile] = useState<{ path: string; line?: number | undefined } | null>(
    null,
  );
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deletingThread, setDeletingThread] = useState(false);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  const [localShare, setLocalShare] = useState<ShareLinkRecord | null>(null);
  const [sharePopoverOpen, setSharePopoverOpen] = useState(false);
  const [shareArtifactId, setShareArtifactId] = useState<string | null>(null);
  const [startingStep2, setStartingStep2] = useState(false);

  const timelineRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef(true);
  const prevThreadIdRef = useRef<string | null>(null);
  const composerTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const envPillBtnRef = useRef<HTMLButtonElement | null>(null);
  const shareDesktopBtnRef = useRef<HTMLButtonElement | null>(null);
  const sharePhoneBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    setTitleDraft(thread?.title ?? '');
    setComposerCue(undefined);
    setMoveWarning(null);
    setSlashNotice(null);
    setActionError(null);
    setOpenArtifactId(null);
    setFocusedFile(null);
    setConfirmDeleteOpen(false);
    setSharePopoverOpen(false);
    setShareArtifactId(null);
  }, [thread?.id, thread?.title]);

  // Ctrl+. / Cmd+. toggles the Right Inspector Sidebar
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key === '.') {
        event.preventDefault();
        setInspectorOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const panelIntent = useMemo<PanelIntent>(
    () => ({
      openPanel: (tab) => {
        setInspectorTab(tab);
        setInspectorOpen(true);
      },
      openFile: (input) => {
        setFocusedFile(input);
        setInspectorTab('files');
        setInspectorOpen(true);
      },
      openArtifact: (artifactId) => {
        setOpenArtifactId(artifactId);
        setInspectorTab('live');
        setInspectorOpen(true);
      },
    }),
    [],
  );

  useEffect(() => {
    if (!showOutputModal) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setShowOutputModal(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showOutputModal]);

  useEffect(() => {
    if (!thread?.id) {
      setFetchedArtifacts([]);
      setLocalShare(null);
      return;
    }
    let active = true;
    const targetThreadId = thread.id;
    void listThreadArtifacts(targetThreadId)
      .then((list) => {
        if (active) {
          setFetchedArtifacts(list);
        }
      })
      .catch(() => {});
    void getThreadShare(targetThreadId)
      .then((share) => {
        if (!active) return;
        setLocalShare(share);
        onThreadShareChange?.(targetThreadId, share);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [thread?.id]);

  const {
    items,
    latestFailure,
    lastUserPrompt,
    hasActiveDelta,
    hasPendingTool,
    hasFinalAssistantForCurrentStep,
  } = useMemo(() => {
    const built: TimelineItem[] = [];
    const assistantByMessageId = new Map<string, number>();
    const toolByCallId = new Map<string, number>();
    const approvalById = new Map<string, number>();
    const planById = new Map<string, number>();
    const pendingToolIds = new Set<string>();

    let failure: { title: string; detail: string; fullOutput: string } | null = null;
    let lastUser = '';
    let lastToolErrorOutput = '';
    let activeDelta = false;
    let finalAssistantForCurrentStep = false;

    for (const ev of events) {
      switch (ev.type) {
        case 'user_message': {
          lastUser = ev.payload.text;
          failure = null;
          finalAssistantForCurrentStep = false;
          built.push({
            kind: 'user',
            key: `u-${ev.seq}`,
            text: ev.payload.text,
            authorName: ev.payload.authorName,
          });
          break;
        }
        case 'thought': {
          built.push({
            kind: 'thought',
            key: `th-${ev.seq}`,
            text: ev.payload.text,
            durationMs: ev.payload.durationMs,
          });
          break;
        }
        case 'tool_call': {
          const idx = built.length;
          toolByCallId.set(ev.payload.callId, idx);
          pendingToolIds.add(ev.payload.callId);
          finalAssistantForCurrentStep = false;
          built.push({
            kind: 'tool',
            key: `tc-${ev.payload.callId}-${ev.seq}`,
            callId: ev.payload.callId,
            toolName: ev.payload.toolName,
            argsJson: ev.payload.argsJson,
          });
          break;
        }
        case 'tool_output_delta': {
          const existingIdx = toolByCallId.get(ev.payload.toolCallId);
          if (existingIdx !== undefined) {
            const item = built[existingIdx];
            if (item && item.kind === 'tool' && item.output === undefined) {
              built[existingIdx] = {
                ...item,
                liveOutput: (item.liveOutput ?? '') + ev.payload.chunk,
              };
            }
          }
          break;
        }
        case 'tool_result': {
          pendingToolIds.delete(ev.payload.callId);
          finalAssistantForCurrentStep = false;
          if (ev.payload.isError) {
            lastToolErrorOutput = ev.payload.output;
          }
          const existingIdx = toolByCallId.get(ev.payload.callId);
          if (existingIdx !== undefined) {
            const item = built[existingIdx];
            if (item && item.kind === 'tool') {
              built[existingIdx] = {
                ...item,
                output: ev.payload.output,
                isError: ev.payload.isError,
                durationMs: ev.payload.durationMs,
              };
            }
          } else {
            built.push({
              kind: 'tool',
              key: `tr-${ev.payload.callId}-${ev.seq}`,
              callId: ev.payload.callId,
              toolName: ev.payload.toolName,
              argsJson: '',
              output: ev.payload.output,
              isError: ev.payload.isError,
              durationMs: ev.payload.durationMs,
            });
          }
          break;
        }
        case 'assistant_delta': {
          activeDelta = true;
          finalAssistantForCurrentStep = false;
          const existingIdx = assistantByMessageId.get(ev.payload.messageId);
          if (existingIdx !== undefined) {
            const item = built[existingIdx];
            if (item && item.kind === 'assistant') {
              built[existingIdx] = {
                ...item,
                text: item.text + ev.payload.delta,
              };
            }
          } else {
            assistantByMessageId.set(ev.payload.messageId, built.length);
            built.push({
              kind: 'assistant',
              key: `am-${ev.payload.messageId}`,
              text: ev.payload.delta,
            });
          }
          break;
        }
        case 'assistant_message': {
          finalAssistantForCurrentStep = true;
          const existingIdx = assistantByMessageId.get(ev.payload.messageId);
          if (existingIdx !== undefined) {
            const item = built[existingIdx];
            if (item && item.kind === 'assistant') {
              built[existingIdx] = {
                ...item,
                text: ev.payload.text,
                seq: ev.seq,
                isComplete: true,
              };
            }
          } else {
            assistantByMessageId.set(ev.payload.messageId, built.length);
            built.push({
              kind: 'assistant',
              key: `am-${ev.payload.messageId}`,
              text: ev.payload.text,
              seq: ev.seq,
              isComplete: true,
            });
          }
          break;
        }
        case 'approval_requested': {
          const matchingRecord = approvals.find((a) => a.id === ev.payload.approvalId);
          const resolvedDecision =
            matchingRecord && matchingRecord.status !== 'pending'
              ? matchingRecord.status
              : undefined;
          approvalById.set(ev.payload.approvalId, built.length);
          built.push({
            kind: 'approval',
            key: `ap-${ev.payload.approvalId}`,
            approvalId: ev.payload.approvalId,
            toolName: ev.payload.toolName,
            argsJson: ev.payload.argsJson,
            reason: ev.payload.reason,
            decision: resolvedDecision,
            denyReason: matchingRecord?.denyReason ?? null,
          });
          break;
        }
        case 'approval_resolved': {
          finalAssistantForCurrentStep = false;
          const existingIdx = approvalById.get(ev.payload.approvalId);
          if (existingIdx !== undefined) {
            const item = built[existingIdx];
            if (item && item.kind === 'approval') {
              built[existingIdx] = {
                ...item,
                decision: ev.payload.decision,
                denyReason: ev.payload.denyReason,
              };
            }
          }
          break;
        }
        case 'plan_proposed': {
          planById.set(ev.payload.planId, built.length);
          built.push({
            kind: 'plan',
            key: `pl-${ev.payload.planId}`,
            planId: ev.payload.planId,
            summary: ev.payload.summary,
            steps: ev.payload.steps,
            targetFiles: ev.payload.targetFiles,
            checks: ev.payload.checks,
            openQuestions: ev.payload.openQuestions,
            approved: false,
          });
          break;
        }
        case 'plan_approved': {
          finalAssistantForCurrentStep = false;
          const existingIdx = planById.get(ev.payload.planId);
          if (existingIdx !== undefined) {
            const item = built[existingIdx];
            if (item && item.kind === 'plan') {
              built[existingIdx] = { ...item, approved: true, approvedAtSeq: ev.seq };
            }
          }
          break;
        }
        case 'run_started': {
          failure = null;
          finalAssistantForCurrentStep = false;
          break;
        }
        case 'run_paused': {
          pendingToolIds.clear();
          break;
        }
        case 'run_failed': {
          pendingToolIds.clear();
          const firstLine = ev.payload.error.split('\n')[0] ?? ev.payload.error;
          failure = {
            title: 'Run failed',
            detail: firstLine,
            fullOutput: ev.payload.error || lastToolErrorOutput,
          };
          break;
        }
        case 'run_completed': {
          pendingToolIds.clear();
          if (ev.payload.outcome === 'fail') {
            failure = {
              title: 'Run did not pass',
              detail: 'The latest run stopped without passing.',
              fullOutput: lastToolErrorOutput || 'No additional output recorded.',
            };
          } else if (ev.payload.outcome === 'pass') {
            failure = null;
          }
          break;
        }
        case 'artifact_emitted': {
          const existingIdx = built.findIndex(
            (item) => item.kind === 'artifact' && item.artifactId === ev.payload.artifactId,
          );
          if (existingIdx !== -1) {
            built.splice(existingIdx, 1);
          }
          built.push({
            kind: 'artifact',
            key: `art-${ev.payload.artifactId}`,
            artifactId: ev.payload.artifactId,
          });
          break;
        }
        case 'guest_notice': {
          built.push({
            kind: 'notice',
            key: `gn-${ev.seq}-${built.length}`,
            message: ev.payload.message,
            level: ev.payload.level === 'error' ? 'error' : 'info',
          });
          break;
        }
        default:
          break;
      }
    }

    return {
      items: built,
      latestFailure: failure,
      lastUserPrompt: lastUser,
      hasActiveDelta: activeDelta,
      hasPendingTool: pendingToolIds.size > 0,
      hasFinalAssistantForCurrentStep: finalAssistantForCurrentStep,
    };
  }, [events, approvals]);

  const displayItems = useMemo(() => groupTimelineItems(items), [items]);

  const artifactsById = useMemo(() => {
    const map = new Map<string, ArtifactRecord>();
    for (const art of fetchedArtifacts) {
      map.set(art.id, art);
    }
    for (const ev of events) {
      if (ev.type !== 'artifact_emitted') continue;
      const { artifactId, title, kind, sourceLabel, version, mimeType, content, mcpAppUri } =
        ev.payload;
      const existing = map.get(artifactId);
      if (!existing) {
        map.set(artifactId, {
          id: artifactId,
          threadId: ev.threadId,
          userId: thread?.userId ?? '',
          title,
          kind,
          sourceLabel,
          mcpAppUri: mcpAppUri ?? null,
          latestVersion: version,
          versions: [{ version, content, mimeType, createdAt: ev.timestamp }],
          createdAt: ev.timestamp,
          updatedAt: ev.timestamp,
        });
      } else {
        const hasVer = existing.versions.some((v) => v.version === version);
        const versions = hasVer
          ? existing.versions
          : [...existing.versions, { version, content, mimeType, createdAt: ev.timestamp }];
        map.set(artifactId, {
          ...existing,
          title,
          kind,
          sourceLabel,
          mcpAppUri: mcpAppUri ?? existing.mcpAppUri,
          latestVersion: Math.max(existing.latestVersion, version),
          versions,
          updatedAt: ev.timestamp,
        });
      }
    }
    return map;
  }, [fetchedArtifacts, events, thread?.userId]);

  const unlinkedArtifacts = useMemo(() => {
    const inTimeline = new Set<string>();
    for (const item of items) {
      if (item.kind === 'artifact') {
        inTimeline.add(item.artifactId);
      }
    }
    return [...artifactsById.values()].filter((art) => !inTimeline.has(art.id));
  }, [items, artifactsById]);

  const threadRunning = Boolean(thread && thread.status === 'running' && !pausedAll);

  const streamingSignal = useMemo(() => {
    const last = items[items.length - 1];
    const liveToolChars = items.reduce(
      (sum, it) => (it.kind === 'tool' && it.liveOutput ? sum + it.liveOutput.length : sum),
      0,
    );
    const runFlag = threadRunning ? '1' : '0';
    if (!last) return `0:${liveToolChars}:${runFlag}`;
    if (last.kind === 'assistant' || last.kind === 'thought') {
      return `${items.length}:${last.text.length}:${liveToolChars}:${runFlag}`;
    }
    return `${items.length}:${events.length}:${liveToolChars}:${runFlag}`;
  }, [items, events.length, threadRunning]);

  const handleTimelineScroll = useCallback((): void => {
    const el = timelineRef.current;
    if (!el) {
      return;
    }
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom < 140;
    isNearBottomRef.current = nearBottom;
    const hasScrollableContent = el.scrollHeight > el.clientHeight + 48;
    setShowJumpToLatest(!nearBottom && hasScrollableContent);
  }, []);

  const scrollTimelineToLatest = useCallback((smooth = true): void => {
    const el = timelineRef.current;
    if (!el) {
      return;
    }
    isNearBottomRef.current = true;
    setShowJumpToLatest(false);
    el.scrollTo({
      top: el.scrollHeight,
      behavior: smooth ? 'smooth' : 'auto',
    });
  }, []);

  useEffect(() => {
    const el = timelineRef.current;
    if (!el || !thread?.id) {
      return;
    }
    if (prevThreadIdRef.current !== thread.id) {
      prevThreadIdRef.current = thread.id;
      isNearBottomRef.current = true;
      setShowJumpToLatest(false);
      window.requestAnimationFrame(() => {
        if (timelineRef.current) {
          timelineRef.current.scrollTop = timelineRef.current.scrollHeight;
        }
      });
      return;
    }
    if (isNearBottomRef.current) {
      el.scrollTo({ top: el.scrollHeight, behavior: 'auto' });
    }
  }, [thread?.id, streamingSignal]);

  if (!thread) {
    return (
      <div className="screen-scroll">
        <div className="empty-state">
          <h1 className="empty-state__title">No chat selected</h1>
          <p className="empty-state__body">
            Pick a conversation from Recent chats or start a new task from Start.
          </p>
          <div>
            <button type="button" className="cake-btn cake-btn--primary" onClick={onBack}>
              Go to Start
            </button>
          </div>
        </div>
      </div>
    );
  }

  const isRunning = thread.status === 'running' && !pausedAll;
  const isFailed = Boolean(latestFailure) || thread.status === 'failed';
  const threadWorker = thread.environmentId
    ? workers.find((w) => w.id === thread.environmentId)
    : undefined;
  const envName = threadWorker?.name ?? thread.environmentLabel ?? 'No environment';
  const envLabel = threadWorker
    ? `${threadWorker.name}, ${threadWorker.status === 'online' ? 'online' : 'offline'}`
    : envName;
  const isExternalAcp = thread.agentEngine.startsWith('acp:');
  const acpId = isExternalAcp ? thread.agentEngine.slice('acp:'.length) : null;
  const acpMeta =
    acpId && threadWorker
      ? threadWorker.acpAgents.find((a) => a.id === acpId)
      : undefined;
  const isWorkerOffline = Boolean(threadWorker && threadWorker.status !== 'online');
  const agentLabel = formatEngineAgentLabel(thread.agentEngine, thread.model);

  const acpModelOptions: AgentModelOption[] =
    threadWorker && threadWorker.status === 'online'
      ? threadWorker.acpAgents
          .filter((a) => a.available)
          .map((a) => ({
            id: `acp:${a.id}`,
            label: `${getAcpAgentLabel(a.id, a.label)} (Local CLI)`,
            engine: `acp:${a.id}`,
            model: 'auto',
          }))
      : [];
  const customModelOptions = buildCustomEndpointOptions(customEndpoints);
  const allHeaderModelOptions = [
    ...AGENT_MODEL_OPTIONS,
    ...customModelOptions,
    ...acpModelOptions,
  ];
  const currentModelOptionId = findAgentModelOptionId(
    thread.agentEngine,
    thread.model,
    customEndpoints,
  );
  const hasCurrentModelOption = allHeaderModelOptions.some(
    (opt) => opt.id === currentModelOptionId,
  );

  const handleHeaderModelSelect = async (optionId: string): Promise<void> => {
    if (!onModelChange || switchingModel) {
      return;
    }
    const chosen = allHeaderModelOptions.find((opt) => opt.id === optionId);
    if (!chosen) {
      return;
    }
    if (chosen.engine === thread.agentEngine && chosen.model === thread.model) {
      return;
    }
    setSwitchingModel(true);
    setActionError(null);
    try {
      await onModelChange(chosen.engine, chosen.model);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Could not switch model for this chat.',
      );
    } finally {
      setSwitchingModel(false);
    }
  };

  const commitTitle = async (): Promise<void> => {
    const trimmed = titleDraft.trim();
    if (!trimmed || trimmed === thread.title) {
      setTitleDraft(thread.title);
      return;
    }
    setActionError(null);
    try {
      await onRenameThread(trimmed);
    } catch (err) {
      setTitleDraft(thread.title);
      setActionError(err instanceof Error ? err.message : 'Could not rename chat.');
    }
  };

  const handleComposerSubmit = async (
    attachments: ComposerAttachment[],
    options?: ComposerSubmitOptions,
  ): Promise<void> => {
    if (submitting) {
      return;
    }
    const baseText = (options?.textOverride ?? draft).trim();
    const imageAttachments = attachments
      .filter((file): file is ComposerAttachment & { image: ImageAttachmentInput } =>
        Boolean(file.image),
      )
      .map((file) => file.image);
    const nonImageAttachments = attachments.filter((file) => !file.image);
    const attachmentContext =
      nonImageAttachments.length > 0
        ? `\n\nAttached files:\n${nonImageAttachments
            .map((file) =>
              file.textPreview
                ? `--- ${file.name} ---\n${file.textPreview}`
                : `- ${file.name} (${file.size} bytes)`,
            )
            .join('\n')}`
        : '';
    const combinedText = `${baseText}${attachmentContext}`.trim();
    const fullText =
      combinedText ||
      (imageAttachments.length > 0 ? 'Analyze the attached image(s).' : '');
    if (!fullText) {
      return;
    }

    setSubmitting(true);
    setActionError(null);
    try {
      await onSendMessage(
        fullText,
        options?.modeOverride,
        imageAttachments.length > 0 ? imageAttachments : undefined,
      );
      onDraftChange('');
      setComposerCue(undefined);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not send message.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSteerSubmit = async (steerText: string): Promise<void> => {
    if (!onSteerThread || submitting || !steerText.trim()) {
      return;
    }
    setSubmitting(true);
    setActionError(null);
    try {
      await onSteerThread(steerText);
      onDraftChange('');
      setComposerCue(undefined);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not steer active run.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyAssistantMessage = async (key: string, text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMsgKey(key);
      window.setTimeout(() => {
        setCopiedMsgKey((curr) => (curr === key ? null : curr));
      }, 2000);
    } catch {
      setActionError('Could not copy message to clipboard.');
    }
  };

  const handleForkMessage = async (seq: number): Promise<void> => {
    if (!onForkFromSeq || forkingSeq !== null) {
      return;
    }
    setForkingSeq(seq);
    setActionError(null);
    try {
      await onForkFromSeq(seq);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not fork chat.');
    } finally {
      setForkingSeq(null);
    }
  };

  const handleSlashAction = async (action: SlashAction): Promise<void> => {
    if (action === 'move') {
      setMoveModalOpen(true);
      return;
    }
    if (action === 'share') {
      handleOpenShare(null);
      return;
    }
    if (action === 'lesson') {
      onOpenLearning?.();
      return;
    }
    const builtinPrompts: Partial<
      Record<SlashAction, { prompt: string; errorMsg: string }>
    > = {
      'audit-projects': {
        prompt: AUDIT_PROJECTS_PROMPT,
        errorMsg: 'Could not start project audit.',
      },
      verify: {
        prompt: VERIFY_APP_PROMPT,
        errorMsg: 'Could not start QA verification.',
      },
      standardize: {
        prompt: STANDARDIZE_REPO_PROMPT,
        errorMsg: 'Could not start repo standardization audit.',
      },
      'refresh-radar': {
        prompt: REFRESH_RADAR_PROMPT,
        errorMsg: 'Could not start tooling radar refresh.',
      },
    };
    const builtinSpec = builtinPrompts[action];
    if (builtinSpec) {
      if (submitting) {
        return;
      }
      setSubmitting(true);
      setActionError(null);
      try {
        await onSendMessage(builtinSpec.prompt, 'plan');
        onDraftChange('');
        setComposerCue(undefined);
      } catch (err) {
        setActionError(err instanceof Error ? err.message : builtinSpec.errorMsg);
      } finally {
        setSubmitting(false);
      }
      return;
    }
    if (action === 'checks') {
      if (!threadWorker || threadWorker.status !== 'online') {
        onOpenChanges();
        return;
      }
      setSlashNotice({ text: 'Running repo checks…' });
      try {
        const result = await runThreadChecks(thread.id);
        setSlashNotice({
          text: result.check.passed
            ? `Checks passed (${formatDurationMs(result.check.durationMs)}): ${result.check.command}`
            : `Checks failed (${formatDurationMs(result.check.durationMs)}): ${result.check.command}`,
          showChanges: true,
        });
        onChecksCompleted?.();
      } catch (err) {
        setSlashNotice({
          text: err instanceof Error ? err.message : 'Could not run checks.',
        });
      }
      return;
    }
    if (action === 'review') {
      if (!threadWorker || threadWorker.status !== 'online') {
        setSlashNotice({
          text: 'Connect an online worker environment with changed files to request a second-opinion review.',
        });
        return;
      }
      setSlashNotice({ text: 'Requesting second-opinion review…' });
      try {
        const result = await requestSecondOpinionReview(thread.id);
        setSlashNotice(null);
        onReviewCreated?.(result);
      } catch (err) {
        setSlashNotice({
          text: err instanceof Error ? err.message : 'Could not request second opinion.',
        });
      }
    }
  };

  const handleApprovalDecision = async (
    approvalId: string,
    decision: 'allow_once' | 'allow_session' | 'denied',
    reason?: string,
  ): Promise<void> => {
    if (resolvingId) {
      return;
    }
    setResolvingId(approvalId);
    setActionError(null);
    try {
      await onResolveApproval(approvalId, decision, reason);
      setDenyOpenFor(null);
      setDenyReasonDraft('');
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Could not resolve approval.',
      );
    } finally {
      setResolvingId(null);
    }
  };

  const handleSafeModeChange = async (nextMode: AgentMode): Promise<void> => {
    setActionError(null);
    try {
      await onModeChange(nextMode);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not change mode.');
    }
  };

  const handleSafePermissionChange = async (nextPerm: PermissionMode): Promise<void> => {
    setActionError(null);
    try {
      await onPermissionModeChange(nextPerm);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Could not change permission mode.',
      );
    }
  };

  const handleSafeStopThread = async (): Promise<void> => {
    setActionError(null);
    try {
      await onStopThread();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not stop run.');
    }
  };

  const handleRetryLastPrompt = async (): Promise<void> => {
    if (!lastUserPrompt || submitting) {
      return;
    }
    setSubmitting(true);
    setActionError(null);
    try {
      await onSendMessage(lastUserPrompt);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not retry run.');
    } finally {
      setSubmitting(false);
    }
  };

  const needsApiKey = /no api key configured/i.test(
    `${latestFailure?.detail ?? ''} ${latestFailure?.fullOutput ?? ''}`,
  );

  const effectiveShare = propThreadShare !== undefined ? propThreadShare : localShare;
  const activeShare = effectiveShare && !effectiveShare.revokedAt ? effectiveShare : null;
  const sessionCount = activeShare ? 1 + activeShare.participants.length : 0;
  const allArtifacts = useMemo(() => [...artifactsById.values()], [artifactsById]);
  const threadProject = thread.projectId
    ? projects.find((p) => p.id === thread.projectId)
    : undefined;
  const guestNames = activeShare?.participants.map((p) => p.displayName).filter(Boolean) ?? [];
  const defaultSessionPlaceholder =
    guestNames.length > 0 ? `Write to Cake and ${guestNames.join(', ')}` : undefined;

  const handleOpenShare = (artifactIdForShare: string | null = null): void => {
    setShareArtifactId(artifactIdForShare);
    setSharePopoverOpen((prev) => (artifactIdForShare ? true : !prev));
  };

  const handleConfirmDeleteThread = async (): Promise<void> => {
    if (!onDeleteThread || deletingThread) return;
    setDeletingThread(true);
    setActionError(null);
    try {
      await onDeleteThread(thread.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not delete chat.');
      setDeletingThread(false);
    }
  };

  return (
    <div className="chat-screen-root">
      <header className="screen-header">
        <button
          type="button"
          className="cake-btn cake-btn--icon phone-only"
          aria-label="Back"
          onClick={onBack}
        >
          <BackIcon />
        </button>

        <div className="desktop-only" style={{ display: 'flex', alignItems: 'center', gap: '8px', flex: 1, minWidth: 0 }}>
          <input
            type="text"
            aria-label="Chat title"
            className="chat-header-title-input"
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={() => {
              void commitTitle();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                (e.currentTarget as HTMLInputElement).blur();
              } else if (e.key === 'Escape') {
                setTitleDraft(thread.title);
                (e.currentTarget as HTMLInputElement).blur();
              }
            }}
          />
          <button
            ref={envPillBtnRef}
            type="button"
            className="header-pill header-pill--btn"
            aria-label="Move chat to another environment"
            title="Move chat to another environment"
            onClick={() => setMoveModalOpen(true)}
          >
            {threadWorker ? (
              <span
                aria-hidden="true"
                className={
                  threadWorker.status === 'online'
                    ? 'env-status-dot env-status-dot--online env-status-dot--sm'
                    : 'env-status-dot env-status-dot--offline env-status-dot--sm'
                }
              />
            ) : (
              <EnvironmentsIcon size={15} />
            )}
            <span>{envLabel}</span>
          </button>
          {thread.worktreePath && (
            <span
              className="header-pill header-pill--worktree"
              title={`Isolated branch copy: ${thread.worktreePath}`}
            >
              <WorktreeIcon size={14} />
              <span>Branch copy</span>
            </span>
          )}
          {onModelChange ? (
            <div className="composer__select-wrap chat-header-model-wrap">
              <select
                aria-label="Model and engine"
                className="composer__picker-select chat-header-model-select"
                value={currentModelOptionId}
                disabled={switchingModel}
                onChange={(e) => {
                  void handleHeaderModelSelect(e.target.value);
                }}
              >
                {!hasCurrentModelOption && (
                  <option value={currentModelOptionId}>{agentLabel}</option>
                )}
                {AGENT_MODEL_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
                {customModelOptions.length > 0 && (
                  <optgroup label="Local & custom endpoints">
                    {customModelOptions.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </optgroup>
                )}
                {acpModelOptions.length > 0 && threadWorker && (
                  <optgroup label={`Local CLIs on ${threadWorker.name}`}>
                    {acpModelOptions.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
              <span className="composer__picker-chevron">
                <ChevronIcon size={12} />
              </span>
            </div>
          ) : (
            <span className="header-pill">{agentLabel}</span>
          )}
        </div>

        <div className="phone-only" style={{ flex: 1, minWidth: 0, flexDirection: 'column' }}>
          <h1 className="screen-header__title">{thread.title}</h1>
          <div className="chat-phone-subrow">
            <button
              type="button"
              className="chat-phone-env-btn"
              aria-label="Move chat to another environment"
              onClick={() => setMoveModalOpen(true)}
            >
              {envLabel}
              {thread.worktreePath ? ' · Branch copy' : ''}
            </button>
            {onModelChange && (
              <div className="composer__select-wrap">
                <select
                  aria-label="Model and engine"
                  className="composer__picker-select chat-phone-model-select"
                  value={currentModelOptionId}
                  disabled={switchingModel}
                  onChange={(e) => {
                    void handleHeaderModelSelect(e.target.value);
                  }}
                >
                  {!hasCurrentModelOption && (
                    <option value={currentModelOptionId}>{agentLabel}</option>
                  )}
                  {allHeaderModelOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <span className="composer__picker-chevron">
                  <ChevronIcon size={11} />
                </span>
              </div>
            )}
          </div>
        </div>

        <div className="screen-header__actions">
          {(changedFilesCount > 0 || Boolean(thread.environmentId)) && (
            <button
              type="button"
              className="cake-btn cake-btn--sm phone-only"
              aria-label={
                changedFilesCount > 0
                  ? `Changes (${changedFilesCount} ${changedFilesCount === 1 ? 'file' : 'files'})`
                  : 'Changes'
              }
              onClick={onOpenChanges}
            >
              <ChangesIcon size={16} />
              {changedFilesCount > 0 && <span>{changedFilesCount}</span>}
            </button>
          )}
          <button
            type="button"
            className="cake-btn cake-btn--sm desktop-only"
            onClick={onOpenChanges}
          >
            <ChangesIcon size={15} />
            <span>
              {changedFilesCount} {changedFilesCount === 1 ? 'file' : 'files'} changed
            </span>
          </button>
          <button
            ref={shareDesktopBtnRef}
            type="button"
            className={
              activeShare
                ? 'cake-btn cake-btn--sm desktop-only header-share-btn header-share-btn--active'
                : 'cake-btn cake-btn--sm desktop-only header-share-btn'
            }
            aria-expanded={sharePopoverOpen}
            onClick={() => handleOpenShare(null)}
          >
            {activeShare ? (
              <>
                <SessionPeopleIcon size={17} />
                <span>{sessionCount} in session</span>
              </>
            ) : (
              <>
                <ShareIcon size={15} />
                <span>Share</span>
              </>
            )}
          </button>
          <button
            ref={sharePhoneBtnRef}
            type="button"
            className={
              activeShare
                ? 'cake-btn cake-btn--sm phone-only header-share-btn header-share-btn--active'
                : 'cake-btn cake-btn--icon phone-only'
            }
            aria-label={activeShare ? `${sessionCount} in session` : 'Share'}
            aria-expanded={sharePopoverOpen}
            onClick={() => handleOpenShare(null)}
          >
            {activeShare ? (
              <>
                <SessionPeopleIcon size={17} />
                <span>{sessionCount} in session</span>
              </>
            ) : (
              <ShareIcon size={20} />
            )}
          </button>
          <button
            type="button"
            className={
              inspectorOpen
                ? 'cake-btn cake-btn--sm header-inspect-btn header-inspect-btn--active'
                : 'cake-btn cake-btn--sm header-inspect-btn'
            }
            aria-expanded={inspectorOpen}
            title="Toggle inspector panel (Ctrl+.)"
            onClick={() => setInspectorOpen((prev) => !prev)}
          >
            <span>Inspect</span>
          </button>
          {onDeleteThread && (
            confirmDeleteOpen ? (
              <span className="chat-delete-confirm">
                <button
                  type="button"
                  className="cake-btn cake-btn--sm cake-btn--danger"
                  disabled={deletingThread}
                  onClick={() => {
                    void handleConfirmDeleteThread();
                  }}
                >
                  {deletingThread ? 'Deleting…' : 'Confirm delete'}
                </button>
                <button
                  type="button"
                  className="cake-btn cake-btn--sm"
                  disabled={deletingThread}
                  onClick={() => setConfirmDeleteOpen(false)}
                >
                  Cancel
                </button>
              </span>
            ) : (
              <button
                type="button"
                className="cake-btn cake-btn--sm cake-btn--danger desktop-only"
                onClick={() => setConfirmDeleteOpen(true)}
              >
                Delete
              </button>
            )
          )}
        </div>
      </header>

      <ShareSessionPopover
        open={sharePopoverOpen}
        threadId={thread.id}
        share={activeShare}
        artifactId={shareArtifactId}
        onShareChange={(nextShare) => {
          setLocalShare(nextShare);
          onThreadShareChange?.(thread.id, nextShare);
        }}
        onClose={() => setSharePopoverOpen(false)}
        returnFocusRef={shareDesktopBtnRef}
        ignoreRefs={[shareDesktopBtnRef, sharePhoneBtnRef]}
      />

      {actionError && (
        <div className="chat-notice-bar changes-notice--error" role="alert">
          <span>{actionError}</span>
          <button
            type="button"
            className="cake-btn cake-btn--sm"
            onClick={() => setActionError(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {moveWarning && (
        <div className="chat-notice-bar" role="status">
          <span>{moveWarning}</span>
          <button
            type="button"
            className="cake-btn cake-btn--sm"
            onClick={() => setMoveWarning(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {slashNotice && (
        <div className="chat-notice-bar" role="status">
          <span>{slashNotice.text}</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            {slashNotice.showChanges && (
              <button
                type="button"
                className="cake-btn cake-btn--sm"
                onClick={onOpenChanges}
              >
                Open Changes
              </button>
            )}
            <button
              type="button"
              className="cake-btn cake-btn--sm"
              onClick={() => setSlashNotice(null)}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      <PanelIntentContext.Provider value={panelIntent}>
        <div className="chat-split-body">
          <section className="chat-split-main">
            <div className="chat-timeline-viewport">
              <div
                className="chat-timeline-scroll"
                ref={timelineRef}
                onScroll={handleTimelineScroll}
              >
                <div className="chat-timeline">
              {items.length === 0 && unlinkedArtifacts.length === 0 && (
                <p className="settings-row__desc" style={{ margin: 0 }}>
                  Waiting for the first message in this thread.
                </p>
              )}

              {displayItems.map((item) => {
                if (item.kind === 'user') {
                  const author = formatAuthorLabel(item.authorName);
                  return (
                    <div key={item.key} className="chat-bubble-wrap">
                      {author.label && (
                        <div className="chat-bubble-author">{author.label}</div>
                      )}
                      <div className="chat-bubble-user">{item.text}</div>
                    </div>
                  );
                }

            if (item.kind === 'thought') {
              const isOpen = Boolean(expandedThoughts[item.key]);
              const label = item.durationMs
                ? `Thought for ${Math.max(1, Math.round(item.durationMs / 1000))}s`
                : 'Thought';
              return (
                <div key={item.key}>
                  <button
                    type="button"
                    className="chat-thought-toggle"
                    aria-expanded={isOpen}
                    onClick={() =>
                      setExpandedThoughts((prev) => ({
                        ...prev,
                        [item.key]: !prev[item.key],
                      }))
                    }
                  >
                    <span>{label}</span>
                    <span>{isOpen ? '▴' : '▾'}</span>
                  </button>
                  {isOpen && <div className="chat-thought-body">{item.text}</div>}
                </div>
              );
            }

            if (item.kind === 'tool_group') {
              const isGroupOpen = Boolean(expandedToolGroups[item.key]);
              const totalMs = item.tools.reduce(
                (sum, t) => sum + (t.durationMs ?? 0),
                0,
              );
              return (
                <div key={item.key} className="tool-group">
                  <button
                    type="button"
                    className="tool-group__toggle"
                    aria-expanded={isGroupOpen}
                    onClick={() =>
                      setExpandedToolGroups((prev) => ({
                        ...prev,
                        [item.key]: !prev[item.key],
                      }))
                    }
                  >
                    <span className="tool-group__label">
                      Explored {item.tools.length} files
                    </span>
                    <span className="tool-group__meta">
                      {totalMs > 0 ? formatDurationMs(totalMs) : ''}
                      <span>{isGroupOpen ? '▴' : '▾'}</span>
                    </span>
                  </button>
                  {isGroupOpen && (
                    <div className="tool-group__list">
                      {item.tools.map((tool) => {
                        const verb = formatToolVerb(tool.toolName);
                        const target = summarizeToolTarget(tool.argsJson);
                        const isExpanded = Boolean(expandedTools[tool.key]);
                        return (
                          <div key={tool.key}>
                            <div className="tool-row">
                              <span className="tool-row__verb">{verb}</span>
                              <code className="tool-row__target">{target}</code>
                              <span className="tool-row__right">
                                {tool.isError ? (
                                  <span style={{ color: 'var(--cake-removed)' }}>Failed</span>
                                ) : tool.durationMs !== undefined ? (
                                  <span>{formatDurationMs(tool.durationMs)}</span>
                                ) : (
                                  <span>Done</span>
                                )}
                                {tool.output !== undefined && tool.output.trim() !== '' && (
                                  <button
                                    type="button"
                                    className="cake-btn cake-btn--sm"
                                    style={{ height: '26px', padding: '0 8px' }}
                                    aria-expanded={isExpanded}
                                    onClick={() =>
                                      setExpandedTools((prev) => ({
                                        ...prev,
                                        [tool.key]: !prev[tool.key],
                                      }))
                                    }
                                  >
                                    {isExpanded ? 'Hide' : 'Output'}
                                  </button>
                                )}
                              </span>
                            </div>
                            {isExpanded && tool.output !== undefined && (
                              <pre className="tool-output-box">{tool.output}</pre>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            }

            if (item.kind === 'tool') {
              const verb = formatToolVerb(item.toolName);
              const target = summarizeToolTarget(item.argsJson);
              const isPending = item.output === undefined;
              const isToolPaused = pausedAll && isPending;
              const isExpanded = Boolean(expandedTools[item.key]);
              const hasLiveOutput = isPending && Boolean(item.liveOutput);
              const displayOutput = item.output ?? item.liveOutput;

              return (
                <div key={item.key}>
                  <div className="tool-row">
                    {isToolPaused ? (
                      <StatusSign status="paused" size={20} />
                    ) : (
                      <span className="tool-row__verb">{verb}</span>
                    )}
                    <code className="tool-row__target">{target}</code>
                    <span className="tool-row__right">
                      {isToolPaused ? (
                        <span>Paused</span>
                      ) : isPending ? (
                        <span>Running</span>
                      ) : item.isError ? (
                        <span style={{ color: 'var(--cake-removed)' }}>Failed</span>
                      ) : item.durationMs !== undefined ? (
                        <span>{formatDurationMs(item.durationMs)}</span>
                      ) : (
                        <span>Done</span>
                      )}
                      {item.output !== undefined && item.output.trim() !== '' && (
                        <button
                          type="button"
                          className="cake-btn cake-btn--sm"
                          style={{ height: '26px', padding: '0 8px' }}
                          aria-expanded={isExpanded}
                          onClick={() =>
                            setExpandedTools((prev) => ({
                              ...prev,
                              [item.key]: !prev[item.key],
                            }))
                          }
                        >
                          {isExpanded ? 'Hide' : 'Output'}
                        </button>
                      )}
                    </span>
                  </div>
                  {(hasLiveOutput || (isExpanded && item.output !== undefined)) &&
                    displayOutput !== undefined && (
                      <pre
                        className={
                          hasLiveOutput
                            ? 'tool-output-box tool-output-box--live'
                            : 'tool-output-box'
                        }
                      >
                        {displayOutput}
                      </pre>
                    )}
                </div>
              );
            }

            if (item.kind === 'assistant') {
              const showActions = Boolean(item.isComplete);
              const seqNum = item.seq;
              return (
                <div key={item.key} className="chat-assistant-block">
                  <ProseBlock text={item.text} />
                  {showActions && (
                    <div className="chat-msg-actions">
                      <button
                        type="button"
                        className="chat-msg-action-btn"
                        onClick={() => {
                          void handleCopyAssistantMessage(item.key, item.text);
                        }}
                      >
                        {copiedMsgKey === item.key ? 'Copied' : 'Copy'}
                      </button>
                      {onForkFromSeq && seqNum !== undefined && seqNum > 0 && (
                        <button
                          type="button"
                          className="chat-msg-action-btn"
                          disabled={forkingSeq !== null}
                          onClick={() => {
                            void handleForkMessage(seqNum);
                          }}
                        >
                          {forkingSeq === seqNum ? 'Forking…' : 'Fork from here'}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            }

            if (item.kind === 'notice') {
              return (
                <div
                  key={item.key}
                  role={item.level === 'error' ? 'alert' : 'status'}
                  className={
                    item.level === 'error'
                      ? 'public-guest-notice public-guest-notice--error'
                      : 'public-guest-notice'
                  }
                >
                  {item.message}
                </div>
              );
            }

            if (item.kind === 'artifact') {
              const art = artifactsById.get(item.artifactId);
              if (!art) {
                return null;
              }
              return (
                <ArtifactCard
                  key={item.key}
                  artifact={art}
                  onOpen={(id) => panelIntent.openArtifact(id)}
                  onShare={(id) => handleOpenShare(id)}
                />
              );
            }

            if (item.kind === 'approval') {
              if (item.decision) {
                const summaryVerb =
                  item.decision === 'allow_once'
                    ? 'Allowed once'
                    : item.decision === 'allow_session'
                      ? 'Allowed for session'
                      : item.denyReason
                        ? `Denied (${item.denyReason})`
                        : 'Denied';
                return (
                  <div key={item.key} className="question-card question-card--resolved">
                    <span className="cake-mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {summarizeToolTarget(item.argsJson)}
                    </span>
                    <span style={{ flex: 'none', marginLeft: '12px' }}>{summaryVerb}</span>
                  </div>
                );
              }

              const isBusy = resolvingId === item.approvalId;
              const isDenyOpen = denyOpenFor === item.approvalId;
              const targetSummary = summarizeToolTarget(item.argsJson);
              const filePreview = extractApprovalFilePreview(item.toolName, item.argsJson);

              return (
                <section key={item.key} className="question-card" aria-label="Approval requested">
                  <div className="question-card__header">
                    <StatusSign status="needs-you" size={22} />
                    <h2 className="question-card__title">
                      Run {item.toolName} on {envLabel}?
                    </h2>
                  </div>
                  <code className="question-card__cmd">{targetSummary}</code>
                  {filePreview && (
                    <div className="question-card__diff">
                      {filePreview.kind === 'edit' ? (
                        <>
                          {filePreview.oldText !== undefined && (
                            <pre className="question-card__diff-del">
                              {filePreview.oldText
                                .split('\n')
                                .map((l) => `- ${l}`)
                                .join('\n')}
                            </pre>
                          )}
                          {filePreview.newText !== undefined && (
                            <pre className="question-card__diff-add">
                              {filePreview.newText
                                .split('\n')
                                .map((l) => `+ ${l}`)
                                .join('\n')}
                            </pre>
                          )}
                        </>
                      ) : (
                        filePreview.content !== undefined && (
                          <pre className="question-card__diff-add">
                            {filePreview.content}
                          </pre>
                        )
                      )}
                      {filePreview.truncated && (
                        <div className="question-card__diff-note">Preview truncated…</div>
                      )}
                    </div>
                  )}
                  {item.reason && <p className="question-card__reason">{item.reason}</p>}

                  {isDenyOpen ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      <input
                        type="text"
                        className="cake-input"
                        aria-label="Reason for denying"
                        placeholder="Optional reason for denying"
                        value={denyReasonDraft}
                        onChange={(e) => setDenyReasonDraft(e.target.value)}
                      />
                      <div className="question-card__actions">
                        <button
                          type="button"
                          className="cake-btn cake-btn--primary"
                          disabled={isBusy}
                          onClick={() => {
                            void handleApprovalDecision(
                              item.approvalId,
                              'denied',
                              denyReasonDraft.trim() || undefined,
                            );
                          }}
                        >
                          Confirm deny
                        </button>
                        <button
                          type="button"
                          className="cake-btn"
                          disabled={isBusy}
                          onClick={() => {
                            setDenyOpenFor(null);
                            setDenyReasonDraft('');
                          }}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="question-card__actions">
                      <button
                        type="button"
                        className="cake-btn cake-btn--primary"
                        disabled={isBusy}
                        onClick={() => {
                          void handleApprovalDecision(item.approvalId, 'allow_once');
                        }}
                      >
                        Allow once
                      </button>
                      <button
                        type="button"
                        className="cake-btn"
                        disabled={isBusy}
                        onClick={() => {
                          void handleApprovalDecision(item.approvalId, 'allow_session');
                        }}
                      >
                        Allow for session
                      </button>
                      <button
                        type="button"
                        className="cake-btn"
                        disabled={isBusy}
                        onClick={() => setDenyOpenFor(item.approvalId)}
                      >
                        Deny
                      </button>
                    </div>
                  )}
                </section>
              );
            }

            if (item.kind === 'plan') {
              if (item.approved) {
                const progress = computePlanBuildProgress(
                  events,
                  item.approvedAtSeq,
                  item.steps.length,
                  isRunning,
                  isFailed,
                );
                const headingText =
                  progress.status === 'completed'
                    ? 'Plan completed'
                    : progress.status === 'paused'
                      ? 'Build stopped'
                      : 'Building the plan';
                return (
                  <section key={item.key} className="plan-card plan-card--approved">
                    <h2 className="plan-card__approved-title">{headingText}</h2>
                    <ol className="plan-card__steps plan-card__steps--approved">
                      {item.steps.map((step, idx) => {
                        const isDone = idx < progress.completedStepCount;
                        const isActiveStep =
                          progress.status === 'running' && idx === progress.activeStepIdx;
                        return (
                          <li
                            key={idx}
                            className={
                              isActiveStep
                                ? 'plan-card__step plan-card__step--active'
                                : isDone
                                  ? 'plan-card__step plan-card__step--done'
                                  : 'plan-card__step plan-card__step--muted'
                            }
                          >
                            <span className="plan-card__step-num">
                              {isActiveStep ? (
                                <StatusSign status="running" size={20} />
                              ) : isDone ? (
                                <CheckIcon size={15} />
                              ) : (
                                idx + 1
                              )}
                            </span>
                            <span style={{ flex: 1, minWidth: 0 }}>{step.title}</span>
                          </li>
                        );
                      })}
                    </ol>
                  </section>
                );
              }

              const isApproving = approvingPlanId === item.planId;
              return (
                <section key={item.key} className="plan-card" aria-label="Plan approval">
                  <div className="question-card__header">
                    <StatusSign status="needs-you" size={22} />
                    <h2 className="question-card__title">Build this plan?</h2>
                  </div>

                  {item.summary && (
                    <p style={{ margin: 0, fontSize: '15px', lineHeight: 1.5 }}>{item.summary}</p>
                  )}

                  <ol className="plan-card__steps">
                    {item.steps.map((step, idx) => (
                      <li key={idx} className="plan-card__step">
                        <span className="plan-card__step-num">{idx + 1}</span>
                        <span style={{ flex: 1, minWidth: 0 }}>
                          <span style={{ display: 'block' }}>{step.title}</span>
                          {step.detail && (
                            <code className="plan-card__step-detail">{step.detail}</code>
                          )}
                        </span>
                      </li>
                    ))}
                  </ol>

                  {item.targetFiles.length > 0 && (
                    <div className="plan-card__section">
                      <h3 className="plan-card__subhead">Files</h3>
                      <div className="cake-mono" style={{ color: 'var(--cake-ink-muted)' }}>
                        {item.targetFiles.join(', ')}
                      </div>
                    </div>
                  )}

                  {item.checks.length > 0 && (
                    <div className="plan-card__section">
                      <h3 className="plan-card__subhead">How I will check it</h3>
                      <div style={{ fontSize: '14px', lineHeight: 1.6 }}>
                        {item.checks.map((check, idx) => (
                          <div key={idx} className="cake-mono">
                            {check}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {item.openQuestions.length > 0 && (
                    <div className="plan-card__section">
                      <h3 className="plan-card__subhead">Open questions</h3>
                      <ul style={{ margin: 0, paddingLeft: '18px', fontSize: '14px', lineHeight: 1.55 }}>
                        {item.openQuestions.map((q, idx) => (
                          <li key={idx}>{q}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <div className="question-card__actions">
                    <button
                      type="button"
                      className="cake-btn cake-btn--primary"
                      disabled={isApproving}
                      onClick={async () => {
                        setApprovingPlanId(item.planId);
                        setActionError(null);
                        try {
                          await onApprovePlan(item.planId);
                        } catch (err) {
                          setActionError(
                            err instanceof Error ? err.message : 'Could not approve plan.',
                          );
                        } finally {
                          setApprovingPlanId(null);
                        }
                      }}
                    >
                      {isApproving ? 'Starting build…' : 'Approve and build'}
                    </button>
                    <button
                      type="button"
                      className="cake-btn"
                      disabled={isApproving}
                      onClick={() => {
                        setComposerCue('Tell me what to change in this plan');
                        window.requestAnimationFrame(() => {
                          composerTextareaRef.current?.focus();
                        });
                      }}
                    >
                      Change it
                    </button>
                  </div>
                </section>
              );
            }

            return null;
          })}

          {unlinkedArtifacts.map((art) => (
            <ArtifactCard
              key={`extra-${art.id}`}
              artifact={art}
              onOpen={(id) => panelIntent.openArtifact(id)}
              onShare={(id) => handleOpenShare(id)}
            />
          ))}

          {isRunning && !hasActiveDelta && !hasFinalAssistantForCurrentStep && (
            <div className="chat-streaming-row" role="status" aria-live="polite">
              <span className="chat-streaming-cursor" aria-hidden="true" />
              <span className="chat-streaming-label">
                {hasPendingTool ? 'Working…' : 'Thinking…'}
              </span>
            </div>
          )}

          {isRunning && hasActiveDelta && (
            <div className="chat-streaming-row chat-streaming-row--cursor-only" aria-hidden="true">
              <span className="chat-streaming-cursor" />
            </div>
          )}
        </div>
      </div>
      {showJumpToLatest && (
        <button
          type="button"
          className="chat-jump-latest-pill"
          onClick={() => scrollTimelineToLatest(true)}
        >
          ↓ Jump to latest
        </button>
      )}
    </div>

      <div className="chat-composer-dock">
        <div className="chat-composer-inner">
          {(kickstartPending || (thread.kickstartStep === 1 && thread.projectId)) &&
            thread.status === 'finished' &&
            onStartKickstartStep2 && (
            <section className="kickstart-step2-banner" role="status">
              <div className="kickstart-step2-banner__text">
                <div className="kickstart-step2-banner__title">
                  Step 1 finished — ready for step 2
                </div>
                <div className="kickstart-step2-banner__desc">
                  Pick a look and sketch the screens (brand.md and a clickable sketch)
                </div>
              </div>
              <button
                type="button"
                className="cake-btn cake-btn--primary"
                disabled={startingStep2}
                onClick={async () => {
                  setStartingStep2(true);
                  setActionError(null);
                  try {
                    await onStartKickstartStep2();
                  } catch (err) {
                    setActionError(
                      err instanceof Error
                        ? err.message
                        : 'Could not start Kickstart step 2.',
                    );
                  } finally {
                    setStartingStep2(false);
                  }
                }}
              >
                {startingStep2 ? 'Starting step 2…' : 'Continue to step 2'}
              </button>
            </section>
          )}

          {isFailed && (
            <section className="failed-banner" role="status">
              <StatusSign status="failed" size={26} />
              <div className="failed-banner__text">
                <div className="failed-banner__title">
                  {latestFailure?.title ?? 'Run failed'}
                </div>
                <div className="failed-banner__detail">
                  {latestFailure?.detail ?? 'The latest run ended without passing.'}
                </div>
              </div>
              <div className="failed-banner__actions">
                {needsApiKey && onOpenSettings && (
                  <button
                    type="button"
                    className="cake-btn cake-btn--primary"
                    onClick={() => onOpenSettings('keys')}
                  >
                    Open API keys
                  </button>
                )}
                <button
                  type="button"
                  className="cake-btn"
                  onClick={() => setShowOutputModal(true)}
                >
                  Show output
                </button>
                <button
                  type="button"
                  className={needsApiKey && onOpenSettings ? 'cake-btn' : 'cake-btn cake-btn--primary'}
                  disabled={!lastUserPrompt || submitting}
                  onClick={() => {
                    void handleRetryLastPrompt();
                  }}
                >
                  Try again
                </button>
              </div>
            </section>
          )}

          <Composer
            variant="chat"
            value={draft}
            onChange={onDraftChange}
            placeholderOverride={composerCue ?? defaultSessionPlaceholder}
            textareaRef={composerTextareaRef}
            skills={skills}
            mode={thread.mode}
            onModeChange={(nextMode) => {
              void handleSafeModeChange(nextMode);
            }}
            permissionMode={thread.permissionMode}
            onPermissionModeChange={(nextPerm) => {
              void handleSafePermissionChange(nextPerm);
            }}
            isRunning={isRunning}
            isFailed={isFailed}
            submitting={submitting}
            onSlashAction={(action) => {
              void handleSlashAction(action);
            }}
            onSubmit={(attachments, options) => {
              void handleComposerSubmit(attachments, options);
            }}
            onSteer={
              onSteerThread
                ? (steerText) => {
                    void handleSteerSubmit(steerText);
                  }
                : undefined
            }
            onStop={() => {
              void handleSafeStopThread();
            }}
          />

          {isExternalAcp && (
            <div
              className={
                isWorkerOffline ? 'capability-note capability-note--offline' : 'capability-note'
              }
            >
              <InfoIcon size={15} />
              <span>
                {isWorkerOffline
                  ? `${envName} is offline — reconnect your worker to continue`
                  : `Local CLI (${getAcpAgentLabel(thread.agentEngine)}) on ${envName} · Runs directly in worker folder · ${acpMeta?.supportsMidTurnSteer ? 'Supports mid-turn steer' : 'No mid-turn steer'}`}
              </span>
            </div>
          )}

          {!isExternalAcp && thread.agentEngine !== 'pi' && (
            <div className="capability-note">
              <InfoIcon size={15} />
              <span>
                {thread.agentEngine} runs on {envLabel}. It can&apos;t take mid-turn steering while it works.
              </span>
            </div>
          )}
        </div>
      </div>
        </section>

        <RightInspectorPanel
          open={inspectorOpen}
          activeTab={inspectorTab}
          onTabChange={setInspectorTab}
          onClose={() => setInspectorOpen(false)}
          thread={thread}
          worker={threadWorker}
          project={threadProject}
          events={events}
          artifacts={allArtifacts}
          selectedArtifactId={openArtifactId}
          onSelectArtifact={(id) => setOpenArtifactId(id)}
          onShareArtifact={(id) => handleOpenShare(id)}
          focusedFile={focusedFile}
          onFocusFile={(input) => panelIntent.openFile(input)}
          onClearFocusedFile={() => setFocusedFile(null)}
          threads={threads}
          activeRuns={activeRuns}
          skills={skills}
          onSelectThread={onSelectThread}
          onOpenChanges={onOpenChanges}
          onChecksCompleted={onChecksCompleted}
          onSendPrompt={async (promptText) => {
            await onSendMessage(promptText);
          }}
        />
      </div>
      </PanelIntentContext.Provider>

      {showOutputModal && (
        <div
          className="modal-backdrop"
          onClick={() => setShowOutputModal(false)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setShowOutputModal(false);
            }
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-label="Run failure output"
            className="modal-card"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-card__header">
              <h2 className="modal-card__title">Run output</h2>
              <button
                type="button"
                className="cake-btn cake-btn--icon"
                aria-label="Close"
                style={{ marginLeft: 'auto' }}
                onClick={() => setShowOutputModal(false)}
              >
                <CloseIcon />
              </button>
            </div>
            <div className="settings-pane">
              <pre className="tool-output-box" style={{ maxHeight: '360px' }}>
                {latestFailure?.fullOutput ?? 'No additional error output recorded.'}
              </pre>
            </div>
          </section>
        </div>
      )}

      <MoveChatModal
        open={moveModalOpen}
        thread={thread}
        workers={workers}
        projects={projects}
        customEndpoints={customEndpoints}
        onClose={() => setMoveModalOpen(false)}
        returnFocusRef={envPillBtnRef}
        onMoved={(result) => {
          setMoveWarning(result.transferWarning ?? null);
          onThreadMoved?.(result);
        }}
      />
    </div>
  );
}
