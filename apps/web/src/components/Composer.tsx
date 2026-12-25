import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import type {
  AgentMode,
  CustomEndpointRecord,
  PermissionMode,
  ProjectRecord,
  SkillSummary,
  WorkerRecord,
} from '@cake/shared';
import { getAcpAgentLabel } from '../lib/format.ts';
import {
  AttachIcon,
  ChevronIcon,
  EnvironmentsIcon,
  SendIcon,
  StopIcon,
  WorktreeIcon,
} from './NavIcons.tsx';

export interface AgentModelOption {
  id: string;
  label: string;
  engine: string;
  model: string;
}

export const AGENT_MODEL_OPTIONS: AgentModelOption[] = [
  { id: 'pi:auto', label: 'Pi · Auto', engine: 'pi', model: 'auto' },
  {
    id: 'opencode-go:deepseek-v4.1-flash',
    label: 'OpenCode Go · DeepSeek V4.1 Flash',
    engine: 'pi',
    model: 'opencode-go/deepseek-v4.1-flash',
  },
  {
    id: 'pi:claude-sonnet-5-6',
    label: 'Pi · Claude Sonnet 5.6',
    engine: 'pi',
    model: 'anthropic/claude-sonnet-5-6',
  },
  {
    id: 'pi:claude-opus-5-6',
    label: 'Pi · Claude Opus 5.6',
    engine: 'pi',
    model: 'anthropic/claude-opus-5-6',
  },
  { id: 'pi:gpt-5.4', label: 'Pi · GPT-5.4', engine: 'pi', model: 'openai/gpt-5.4' },
  {
    id: 'pi:gemini-3.6-flash',
    label: 'Pi · Gemini 3.6 Flash',
    engine: 'pi',
    model: 'google/gemini-3.6-flash',
  },
  {
    id: 'pi:deepseek-flash',
    label: 'Pi · DeepSeek Flash',
    engine: 'pi',
    model: 'deepseek/deepseek-flash',
  },
];

export function buildCustomEndpointOptions(
  endpoints: CustomEndpointRecord[] = [],
): AgentModelOption[] {
  const options: AgentModelOption[] = [];
  for (const ep of endpoints) {
    const prefix = ep.isLocal ? 'Local' : ep.name;
    for (const model of ep.models) {
      const trimmed = model.trim();
      if (!trimmed) {
        continue;
      }
      options.push({
        id: `endpoint:${ep.id}:${trimmed}`,
        label: `${prefix} · ${trimmed}`,
        engine: ep.providerId,
        model: trimmed,
      });
    }
  }
  return options;
}

export function resolveAgentModelOption(
  id: string,
  endpoints: CustomEndpointRecord[] = [],
): AgentModelOption {
  const all = [...AGENT_MODEL_OPTIONS, ...buildCustomEndpointOptions(endpoints)];
  return all.find((opt) => opt.id === id) ?? AGENT_MODEL_OPTIONS[0]!;
}

export function findAgentModelOptionId(
  engine: string,
  model: string,
  endpoints: CustomEndpointRecord[] = [],
): string {
  const all = [...AGENT_MODEL_OPTIONS, ...buildCustomEndpointOptions(endpoints)];
  const exact = all.find((opt) => opt.engine === engine && opt.model === model);
  if (exact) {
    return exact.id;
  }
  if (engine.startsWith('acp:')) {
    return engine;
  }
  return `${engine}::${model}`;
}

export interface ComposerAttachment {
  name: string;
  size: number;
  textPreview?: string | undefined;
}

export type SlashAction =
  | 'checks'
  | 'review'
  | 'move'
  | 'share'
  | 'lesson'
  | 'audit-projects'
  | 'verify'
  | 'standardize'
  | 'refresh-radar';

export const AUDIT_PROJECTS_PROMPT =
  '/cake-audit-projects Scan my paired PC workspace roots, inventory all projects/git repos, check git status & commitments, and build a prioritized triage board.';

export const VERIFY_APP_PROMPT =
  '/cake-qa-verify Run 4-tier autonomous QA on this workspace: (1) static checks (typecheck, lint, build), (2) unit and integration tests, (3) live browser E2E & visual verification, and (4) multi-persona code, UX, and security review with evidence-gated findings.';

export const STANDARDIZE_REPO_PROMPT =
  '/cake-standardize Audit this repository against the Golden Standard and product spec, identify drift or tech debt, and propose a clean standardization plan.';

export const REFRESH_RADAR_PROMPT =
  '/cake-refresh-radar Research the latest stable tooling, libraries, and model/protocol updates relevant to this stack and propose playbook updates.';

const BUILTIN_SLASH_PROMPT_BY_ACTION: Partial<Record<SlashAction, string>> = {
  'audit-projects': AUDIT_PROJECTS_PROMPT,
  verify: VERIFY_APP_PROMPT,
  standardize: STANDARDIZE_REPO_PROMPT,
  'refresh-radar': REFRESH_RADAR_PROMPT,
};

export interface ComposerSubmitOptions {
  textOverride?: string | undefined;
  modeOverride?: AgentMode | undefined;
}

interface SlashCommandItem {
  id: string;
  name: string;
  description: string;
  kind: 'mode' | 'action' | 'skill';
  mode?: AgentMode | undefined;
  action?: SlashAction | undefined;
  badge?: string | undefined;
}

const SLASH_MODE_PREFIX_RE = /^\/(ask|plan|build)(?:\s+([\s\S]*))?$/i;
const SLASH_PROMPT_PREFIXES: readonly { re: RegExp; prompt: string }[] = [
  { re: /^\/audit-projects(?:\s+([\s\S]*))?$/i, prompt: AUDIT_PROJECTS_PROMPT },
  { re: /^\/verify(?:\s+([\s\S]*))?$/i, prompt: VERIFY_APP_PROMPT },
  { re: /^\/standardize(?:\s+([\s\S]*))?$/i, prompt: STANDARDIZE_REPO_PROMPT },
  { re: /^\/refresh-radar(?:\s+([\s\S]*))?$/i, prompt: REFRESH_RADAR_PROMPT },
];
const SLASH_TOKEN_RE = /^\/([^\s\n]*)$/;

export interface ComposerProps {
  variant: 'start' | 'chat';
  value: string;
  onChange: (value: string) => void;
  mode: AgentMode;
  onModeChange: (mode: AgentMode) => void;
  permissionMode?: PermissionMode | undefined;
  onPermissionModeChange?: ((mode: PermissionMode) => void) | undefined;
  selectedModelId?: string | undefined;
  onModelChange?: ((option: AgentModelOption) => void) | undefined;
  environmentId?: string | null | undefined;
  onEnvironmentChange?: ((envId: string | null) => void) | undefined;
  useWorktree?: boolean | undefined;
  onUseWorktreeChange?: ((useWorktree: boolean) => void) | undefined;
  workers?: WorkerRecord[] | undefined;
  projects?: ProjectRecord[] | undefined;
  customEndpoints?: CustomEndpointRecord[] | undefined;
  skills?: SkillSummary[] | undefined;
  selectedProjectId?: string | null | undefined;
  onProjectChange?: ((projectId: string | null) => void) | undefined;
  isRunning?: boolean | undefined;
  isFailed?: boolean | undefined;
  submitting?: boolean | undefined;
  placeholderOverride?: string | undefined;
  textareaRef?: RefObject<HTMLTextAreaElement | null> | undefined;
  onSlashAction?: ((action: SlashAction) => void) | undefined;
  onSubmit: (attachments: ComposerAttachment[], options?: ComposerSubmitOptions) => void;
  onStop?: (() => void) | undefined;
}

const MODES: { id: AgentMode; label: string }[] = [
  { id: 'ask', label: 'Ask' },
  { id: 'plan', label: 'Plan' },
  { id: 'build', label: 'Build' },
];

export function Composer({
  variant,
  value,
  onChange,
  mode,
  onModeChange,
  permissionMode = 'ask',
  onPermissionModeChange,
  selectedModelId = 'pi:auto',
  onModelChange,
  environmentId = null,
  onEnvironmentChange,
  useWorktree = false,
  onUseWorktreeChange,
  workers = [],
  projects = [],
  customEndpoints = [],
  skills = [],
  selectedProjectId = null,
  onProjectChange,
  isRunning = false,
  isFailed = false,
  submitting = false,
  placeholderOverride,
  textareaRef,
  onSlashAction,
  onSubmit,
  onStop,
}: ComposerProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const internalTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const activeTextareaRef = textareaRef ?? internalTextareaRef;
  const slashOptionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);

  const placeholder =
    placeholderOverride ??
    (variant === 'start'
      ? 'Ask a question or describe a task'
      : isRunning
        ? 'Add something while it works'
        : isFailed
          ? 'Tell it what to do next'
          : 'Add something');

  const slashMatch = SLASH_TOKEN_RE.exec(value);
  const slashQuery = slashMatch ? (slashMatch[1] ?? '').toLowerCase() : null;

  const allSlashCommands = useMemo<SlashCommandItem[]>(() => {
    const builtins: SlashCommandItem[] = [
      {
        id: 'mode:ask',
        name: 'ask',
        description: 'Switch to Ask mode (read-only answers)',
        kind: 'mode',
        mode: 'ask',
      },
      {
        id: 'mode:plan',
        name: 'plan',
        description: 'Switch to Plan mode (explore & propose a plan)',
        kind: 'mode',
        mode: 'plan',
      },
      {
        id: 'mode:build',
        name: 'build',
        description: 'Switch to Build mode (edit files & run checks)',
        kind: 'mode',
        mode: 'build',
      },
    ];

    if (variant === 'chat') {
      builtins.push(
        {
          id: 'action:checks',
          name: 'checks',
          description: 'Run repo checks & log verification',
          kind: 'action',
          action: 'checks',
        },
        {
          id: 'action:review',
          name: 'review',
          description: 'Ask a different model for a second opinion',
          kind: 'action',
          action: 'review',
        },
        {
          id: 'action:move',
          name: 'move',
          description: 'Move this chat to another environment',
          kind: 'action',
          action: 'move',
        },
        {
          id: 'action:share',
          name: 'share',
          description: 'Share this chat or start a live guest session',
          kind: 'action',
          action: 'share',
        },
      );
    }

    builtins.push(
      {
        id: 'action:verify',
        name: 'verify',
        description: 'Run 4-tier autonomous QA: static checks, tests, live browser E2E & multi-persona review',
        kind: 'action',
        action: 'verify',
      },
      {
        id: 'action:standardize',
        name: 'standardize',
        description: 'Audit repo against Golden Standard & clean up tech debt from spec',
        kind: 'action',
        action: 'standardize',
      },
      {
        id: 'action:refresh-radar',
        name: 'refresh-radar',
        description: 'Research latest stable tooling & propose playbook updates',
        kind: 'action',
        action: 'refresh-radar',
      },
      {
        id: 'action:audit-projects',
        name: 'audit-projects',
        description: 'Audit and triage local projects into priorities & commitments',
        kind: 'action',
        action: 'audit-projects',
      },
      {
        id: 'action:lesson',
        name: 'lesson',
        description: 'Open Learning to capture a new lesson',
        kind: 'action',
        action: 'lesson',
      },
    );

    const skillItems: SlashCommandItem[] = skills.map((skill) => ({
      id: `skill:${skill.name}`,
      name: skill.name,
      description: skill.description || 'User skill',
      kind: 'skill',
      badge: 'Skill',
    }));

    return [...builtins, ...skillItems];
  }, [variant, skills]);

  const filteredCommands = useMemo<SlashCommandItem[]>(() => {
    if (slashQuery === null) {
      return [];
    }
    if (!slashQuery) {
      return allSlashCommands;
    }
    const prefixMatches: SlashCommandItem[] = [];
    const nameMatches: SlashCommandItem[] = [];
    const descMatches: SlashCommandItem[] = [];
    for (const item of allSlashCommands) {
      const lowerName = item.name.toLowerCase();
      const lowerDesc = item.description.toLowerCase();
      if (lowerName.startsWith(slashQuery)) {
        prefixMatches.push(item);
      } else if (lowerName.includes(slashQuery)) {
        nameMatches.push(item);
      } else if (lowerDesc.includes(slashQuery)) {
        descMatches.push(item);
      }
    }
    return [...prefixMatches, ...nameMatches, ...descMatches];
  }, [allSlashCommands, slashQuery]);

  const slashMenuOpen =
    slashQuery !== null && !slashDismissed && filteredCommands.length > 0;

  useEffect(() => {
    setHighlightedIndex(0);
  }, [slashQuery, filteredCommands.length]);

  useEffect(() => {
    if (!slashMenuOpen) {
      return;
    }
    const el = slashOptionRefs.current[highlightedIndex];
    el?.scrollIntoView({ block: 'nearest' });
  }, [highlightedIndex, slashMenuOpen]);

  const focusTextareaAtEnd = (): void => {
    window.requestAnimationFrame(() => {
      const el = activeTextareaRef.current;
      if (!el) return;
      el.focus();
      const len = el.value.length;
      el.setSelectionRange(len, len);
    });
  };

  const selectSlashCommand = (item: SlashCommandItem): void => {
    setSlashDismissed(false);
    if (item.kind === 'mode' && item.mode) {
      onModeChange(item.mode);
      const trailing = value.replace(/^\/[^\s\n]*\s?/, '');
      onChange(trailing);
      focusTextareaAtEnd();
      return;
    }
    if (item.kind === 'action' && item.action) {
      const builtinPrompt = BUILTIN_SLASH_PROMPT_BY_ACTION[item.action];
      if (builtinPrompt !== undefined) {
        onChange('');
        if (onSlashAction) {
          onSlashAction(item.action);
        } else {
          onModeChange('plan');
          onSubmit(attachments, {
            textOverride: builtinPrompt,
            modeOverride: 'plan',
          });
          setAttachments([]);
        }
        return;
      }
      const trailing = value.replace(/^\/[^\s\n]*\s?/, '');
      onChange(trailing);
      onSlashAction?.(item.action);
      return;
    }
    if (item.kind === 'skill') {
      const trailing = value.replace(/^\/[^\s\n]*/, '');
      onChange(`Use skill /${item.name}: ${trailing}`);
      focusTextareaAtEnd();
    }
  };

  const handleSubmit = (): void => {
    const trimmed = value.trim();
    if (!trimmed && attachments.length === 0) {
      return;
    }
    if (submitting) {
      return;
    }

    const modeCommandMatch = SLASH_MODE_PREFIX_RE.exec(value);
    if (modeCommandMatch) {
      const nextMode = modeCommandMatch[1]!.toLowerCase() as AgentMode;
      const restText = (modeCommandMatch[2] ?? '').trim();
      onModeChange(nextMode);
      setSlashDismissed(false);
      if (!restText && attachments.length === 0) {
        onChange('');
        focusTextareaAtEnd();
        return;
      }
      onChange('');
      onSubmit(attachments, {
        textOverride: restText,
        modeOverride: nextMode,
      });
      setAttachments([]);
      return;
    }

    for (const matcher of SLASH_PROMPT_PREFIXES) {
      const match = matcher.re.exec(value);
      if (match) {
        const extraText = (match[1] ?? '').trim();
        setSlashDismissed(false);
        onModeChange('plan');
        onChange('');
        onSubmit(attachments, {
          textOverride: extraText
            ? `${matcher.prompt}\n\n${extraText}`
            : matcher.prompt,
          modeOverride: 'plan',
        });
        setAttachments([]);
        return;
      }
    }

    onSubmit(attachments);
    setAttachments([]);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (slashMenuOpen) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setHighlightedIndex((prev) => (prev + 1) % filteredCommands.length);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setHighlightedIndex(
          (prev) => (prev - 1 + filteredCommands.length) % filteredCommands.length,
        );
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setSlashDismissed(true);
        return;
      }
      if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
        const chosen = filteredCommands[highlightedIndex] ?? filteredCommands[0];
        if (chosen) {
          event.preventDefault();
          selectSlashCommand(chosen);
          return;
        }
      }
    }

    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (!isRunning) {
        handleSubmit();
      }
    }
  };

  const handleFilesSelected = async (files: FileList | null): Promise<void> => {
    if (!files || files.length === 0) {
      return;
    }
    const next: ComposerAttachment[] = [];
    for (const file of Array.from(files)) {
      let textPreview: string | undefined;
      if (file.size <= 64_000 && (file.type.startsWith('text/') || /\.(md|txt|ts|tsx|js|json|css|html)$/i.test(file.name))) {
        try {
          textPreview = await file.text();
        } catch {
          textPreview = undefined;
        }
      }
      next.push({ name: file.name, size: file.size, textPreview });
    }
    setAttachments((prev) => [...prev, ...next]);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const pairedWorkers = workers.filter((w) => w.status !== 'revoked');
  const selectedWorker = environmentId
    ? pairedWorkers.find((w) => w.id === environmentId)
    : undefined;
  const acpOptions: AgentModelOption[] =
    selectedWorker && selectedWorker.status === 'online'
      ? selectedWorker.acpAgents
          .filter((acp) => acp.available)
          .map((acp) => ({
            id: `acp:${acp.id}`,
            label: `${getAcpAgentLabel(acp.id, acp.label)} (Local CLI)`,
            engine: `acp:${acp.id}`,
            model: 'auto',
          }))
      : [];
  const customOptions = buildCustomEndpointOptions(customEndpoints);
  const allAgentOptions = [...AGENT_MODEL_OPTIONS, ...customOptions, ...acpOptions];

  const activeProjects = projects.filter((p) => p.status === 'active');
  const envValue = environmentId ?? 'none';

  const handleEnvSelect = (val: string): void => {
    if (val === 'none') {
      onEnvironmentChange?.(null);
      onUseWorktreeChange?.(false);
      if (selectedModelId.startsWith('acp:')) {
        onModelChange?.(AGENT_MODEL_OPTIONS[0]!);
      }
      return;
    }
    onEnvironmentChange?.(val);
    const targetWorker = pairedWorkers.find((w) => w.id === val);
    if (selectedModelId.startsWith('acp:')) {
      const acpId = selectedModelId.slice('acp:'.length);
      const stillAvailable =
        targetWorker?.status === 'online' &&
        targetWorker.acpAgents.some((a) => a.id === acpId && a.available);
      if (!stillAvailable) {
        onModelChange?.(AGENT_MODEL_OPTIONS[0]!);
      }
    }
  };

  return (
    <div className={variant === 'start' ? 'composer composer--start' : 'composer'}>
      {slashMenuOpen && (
        <div
          className={
            variant === 'start'
              ? 'composer-slash-menu composer__slash-menu composer__slash-menu--down'
              : 'composer-slash-menu composer__slash-menu'
          }
          role="listbox"
          aria-label="Slash commands and skills"
        >
          {filteredCommands.map((item, idx) => {
            const isActive = idx === highlightedIndex;
            const isCurrentMode = item.kind === 'mode' && item.mode === mode;
            const badgeText = item.badge ?? (isCurrentMode ? 'Active' : undefined);
            return (
              <button
                key={item.id}
                ref={(el) => {
                  slashOptionRefs.current[idx] = el;
                }}
                type="button"
                role="option"
                aria-selected={isActive}
                className={
                  isActive
                    ? 'composer-slash-item composer-slash-item--active'
                    : 'composer-slash-item'
                }
                onMouseEnter={() => setHighlightedIndex(idx)}
                onMouseDown={(e) => {
                  e.preventDefault();
                }}
                onClick={() => selectSlashCommand(item)}
              >
                <span className="composer-slash-item__cmd cake-mono">/{item.name}</span>
                <span className="composer-slash-item__desc">{item.description}</span>
                {badgeText && (
                  <span
                    className={
                      item.kind === 'skill'
                        ? 'composer-slash-item__badge composer-slash-item__badge--skill'
                        : 'composer-slash-item__badge'
                    }
                  >
                    {badgeText}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      <textarea
        ref={activeTextareaRef}
        className="composer__textarea"
        aria-label={placeholder}
        placeholder={placeholder}
        rows={variant === 'start' ? 2 : 1}
        value={value}
        onChange={(e) => {
          setSlashDismissed(false);
          onChange(e.target.value);
        }}
        onKeyDown={handleKeyDown}
      />

      {attachments.length > 0 && (
        <div className="composer__attachments">
          {attachments.map((file, idx) => (
            <span key={`${file.name}-${idx}`} className="composer__file-pill">
              <span>{file.name}</span>
              <button
                type="button"
                className="composer__file-remove"
                aria-label={`Remove ${file.name}`}
                onClick={() =>
                  setAttachments((prev) => prev.filter((_, itemIdx) => itemIdx !== idx))
                }
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}

      <div className="composer__bar">
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            void handleFilesSelected(e.target.files);
          }}
        />
        <button
          type="button"
          className="cake-btn cake-btn--icon"
          aria-label="Attach a file"
          onClick={() => fileInputRef.current?.click()}
        >
          <AttachIcon />
        </button>

        {variant === 'start' && (
          <>
            <div className="composer__select-wrap">
              <span className="composer__picker-icon-left">
                <EnvironmentsIcon size={16} />
              </span>
              <select
                aria-label="Environment"
                className="composer__picker-select composer__picker-select--with-icon"
                value={envValue}
                onChange={(e) => handleEnvSelect(e.target.value)}
              >
                <option value="none">No environment</option>
                {pairedWorkers.length > 0 && (
                  <optgroup label="Paired machines">
                    {pairedWorkers.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name} ({w.status === 'online' ? 'online' : 'offline'}) · {w.rootPath}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
              <span className="composer__picker-chevron">
                <ChevronIcon size={13} />
              </span>
            </div>

            {(activeProjects.length > 0 || selectedProjectId) && onProjectChange && (
              <div className="composer__select-wrap">
                <select
                  aria-label="Project"
                  className="composer__picker-select"
                  value={selectedProjectId ?? 'none'}
                  onChange={(e) =>
                    onProjectChange(e.target.value === 'none' ? null : e.target.value)
                  }
                >
                  <option value="none">No project</option>
                  {activeProjects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <span className="composer__picker-chevron">
                  <ChevronIcon size={13} />
                </span>
              </div>
            )}

            <div className="composer__select-wrap">
              <select
                aria-label="Agent and model"
                className="composer__picker-select"
                value={
                  allAgentOptions.some((opt) => opt.id === selectedModelId)
                    ? selectedModelId
                    : AGENT_MODEL_OPTIONS[0]!.id
                }
                onChange={(e) => {
                  const found = allAgentOptions.find((opt) => opt.id === e.target.value);
                  if (found) {
                    onModelChange?.(found);
                  }
                }}
              >
                {AGENT_MODEL_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
                {customOptions.length > 0 && (
                  <optgroup label="Local & custom endpoints">
                    {customOptions.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </optgroup>
                )}
                {acpOptions.length > 0 && selectedWorker && (
                  <optgroup label={`Local CLIs on ${selectedWorker.name}`}>
                    {acpOptions.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
              <span className="composer__picker-chevron">
                <ChevronIcon size={13} />
              </span>
            </div>

            {selectedWorker && onUseWorktreeChange && (
              <button
                type="button"
                aria-pressed={useWorktree}
                className={
                  useWorktree
                    ? 'composer__worktree-chip composer__worktree-chip--on'
                    : 'composer__worktree-chip'
                }
                title="Uses a separate git worktree so parallel chats never collide"
                onClick={() => onUseWorktreeChange(!useWorktree)}
              >
                <WorktreeIcon size={14} />
                <span>Isolated branch copy</span>
              </button>
            )}
          </>
        )}

        <div className="mode-group" role="group" aria-label="Agent mode">
          {MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              aria-pressed={mode === m.id}
              className={mode === m.id ? 'mode-group__btn mode-group__btn--active' : 'mode-group__btn'}
              onClick={() => onModeChange(m.id)}
            >
              {m.label}
            </button>
          ))}
        </div>

        {variant === 'chat' && onPermissionModeChange && (
          <button
            type="button"
            aria-pressed={permissionMode === 'yolo'}
            className={
              permissionMode === 'yolo'
                ? 'composer__yolo-btn composer__yolo-btn--on'
                : 'composer__yolo-btn'
            }
            title={
              permissionMode === 'yolo'
                ? 'Skips routine prompts; Ask/Plan limits and deny rules still apply'
                : 'Asks before shell or sensitive tools'
            }
            onClick={() =>
              onPermissionModeChange(permissionMode === 'yolo' ? 'ask' : 'yolo')
            }
          >
            {permissionMode === 'yolo' ? 'Auto-approve' : 'Asks first'}
          </button>
        )}

        {variant === 'chat' && isRunning && onStop ? (
          <button
            type="button"
            className="composer__send"
            aria-label="Stop"
            onClick={onStop}
          >
            <StopIcon />
          </button>
        ) : (
          <button
            type="button"
            className="composer__send"
            aria-label="Send"
            disabled={submitting || (!value.trim() && attachments.length === 0)}
            onClick={handleSubmit}
          >
            <SendIcon />
          </button>
        )}
      </div>
    </div>
  );
}
