import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type {
  CustomEndpointRecord,
  KickstartSessionResult,
  ProjectRecord,
  WorkerRecord,
} from '@cake/shared';
import { kickstartProject } from '../api/client.ts';
import { getAcpAgentLabel } from '../lib/format.ts';
import {
  AGENT_MODEL_OPTIONS,
  buildCustomEndpointOptions,
  resolveAgentModelOption,
  type AgentModelOption,
} from './Composer.tsx';
import { ChevronIcon, CloseIcon, EnvironmentsIcon } from './NavIcons.tsx';

export interface KickstartModalProps {
  open: boolean;
  projects: ProjectRecord[];
  workers: WorkerRecord[];
  customEndpoints?: CustomEndpointRecord[] | undefined;
  defaultModelId: string;
  onClose: () => void;
  onStarted: (result: KickstartSessionResult) => void;
  returnFocusRef: RefObject<HTMLButtonElement | null>;
}

function formatOrdinalProjectNote(activeCount: number): string {
  const next = activeCount + 1;
  const ordinals: Record<number, string> = {
    1: 'first',
    2: 'second',
    3: 'third',
    4: 'fourth',
    5: 'fifth',
  };
  const ord = ordinals[next];
  if (ord) {
    return `This will be your ${ord} active project.`;
  }
  return `This will be active project #${next}.`;
}

/**
 * 620px desktop dialog / phone sheet stopping above the Running Strip
 * for launching two-step Kickstart project sessions.
 */
export function KickstartModal({
  open,
  projects,
  workers,
  customEndpoints = [],
  defaultModelId,
  onClose,
  onStarted,
  returnFocusRef,
}: KickstartModalProps) {
  const [idea, setIdea] = useState('');
  const [projectName, setProjectName] = useState('');
  const [environmentId, setEnvironmentId] = useState<string>('');
  const [step1Id, setStep1Id] = useState<string>(defaultModelId);
  const [step2Id, setStep2Id] = useState<string>(defaultModelId);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ideaRef = useRef<HTMLTextAreaElement | null>(null);
  const wasOpenRef = useRef(false);

  const onlineWorkers = useMemo(
    () => workers.filter((w) => w.status === 'online'),
    [workers],
  );

  const acpWorkerMap = useMemo(() => {
    const map = new Map<string, string>();
    const scopedWorkers = environmentId
      ? onlineWorkers.filter((w) => w.id === environmentId)
      : onlineWorkers;
    for (const w of scopedWorkers) {
      for (const agent of w.acpAgents) {
        if (!agent.available) continue;
        const optId = `acp:${agent.id}`;
        if (!map.has(optId)) {
          map.set(optId, w.id);
        }
      }
    }
    return map;
  }, [onlineWorkers, environmentId]);

  const allAgentOptions = useMemo<AgentModelOption[]>(() => {
    const custom = buildCustomEndpointOptions(customEndpoints);
    const acp: AgentModelOption[] = [];
    const scopedWorkers = environmentId
      ? onlineWorkers.filter((w) => w.id === environmentId)
      : onlineWorkers;
    for (const w of scopedWorkers) {
      for (const agent of w.acpAgents) {
        if (!agent.available) continue;
        if (acp.some((item) => item.id === `acp:${agent.id}`)) continue;
        acp.push({
          id: `acp:${agent.id}`,
          label: `${getAcpAgentLabel(agent.id, agent.label)} (ACP · ${w.name})`,
          engine: `acp:${agent.id}`,
          model: 'auto',
        });
      }
    }
    return [...AGENT_MODEL_OPTIONS, ...custom, ...acp];
  }, [customEndpoints, onlineWorkers, environmentId]);

  useEffect(() => {
    if (open) {
      wasOpenRef.current = true;
      setError(null);
      setEnvironmentId('');
      setStep1Id(defaultModelId);
      setStep2Id(defaultModelId);
      window.requestAnimationFrame(() => {
        ideaRef.current?.focus();
      });
    } else if (wasOpenRef.current) {
      wasOpenRef.current = false;
      returnFocusRef.current?.focus();
    }
  }, [open, defaultModelId, returnFocusRef]);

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

  if (!open) {
    return null;
  }

  const activeProjectsCount = projects.filter((p) => p.status === 'active').length;

  const resolveOption = (id: string): AgentModelOption =>
    allAgentOptions.find((opt) => opt.id === id) ??
    resolveAgentModelOption(id, customEndpoints);

  const handleStepOptionChange = (step: 1 | 2, optionId: string): void => {
    if (step === 1) {
      setStep1Id(optionId);
    } else {
      setStep2Id(optionId);
    }
    if (!environmentId && optionId.startsWith('acp:')) {
      const matchedWorker = acpWorkerMap.get(optionId);
      if (matchedWorker) {
        setEnvironmentId(matchedWorker);
      }
    }
  };

  const handleSubmit = async (): Promise<void> => {
    const trimmedIdea = idea.trim();
    if (!trimmedIdea || submitting) {
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const s1 = resolveOption(step1Id);
      const s2 = resolveOption(step2Id);
      const trimmedName = projectName.trim();
      const resolvedEnvId =
        environmentId ||
        acpWorkerMap.get(s1.id) ||
        acpWorkerMap.get(s2.id) ||
        null;
      const result = await kickstartProject({
        idea: trimmedIdea,
        ...(trimmedName ? { name: trimmedName } : {}),
        ...(resolvedEnvId ? { environmentId: resolvedEnvId } : {}),
        step1AgentEngine: s1.engine,
        step1Model: s1.model,
        step2AgentEngine: s2.engine,
        step2Model: s2.model,
      });
      setIdea('');
      setProjectName('');
      onStarted(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start kickstart.');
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
        aria-label="Kickstart a project"
        className="modal-card modal-card--kickstart"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-card__header">
          <h2 className="modal-card__title">Kickstart a project</h2>
          <button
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

        <div className="kickstart-body">
          {error && (
            <div className="auth-error" role="alert">
              {error}
            </div>
          )}

          <div>
            <label htmlFor="kickstart-idea" className="kickstart-label">
              Your idea
            </label>
            <textarea
              id="kickstart-idea"
              ref={ideaRef}
              className="kickstart-textarea"
              placeholder="An app that tells the whole house which bin goes out tomorrow."
              rows={3}
              value={idea}
              onChange={(e) => setIdea(e.target.value)}
            />
          </div>

          <div>
            <label htmlFor="kickstart-name" className="kickstart-label">
              Project name (optional)
            </label>
            <input
              id="kickstart-name"
              type="text"
              className="cake-input"
              placeholder="Leave blank to name it from your idea"
              value={projectName}
              onChange={(e) => setProjectName(e.target.value)}
            />
          </div>

          {workers.some((w) => w.status !== 'revoked') && (
            <div>
              <label htmlFor="kickstart-env" className="kickstart-label">
                Environment / Worker (optional)
              </label>
              <div className="composer__select-wrap" style={{ width: '100%' }}>
                <span className="composer__picker-icon-left">
                  <EnvironmentsIcon size={16} />
                </span>
                <select
                  id="kickstart-env"
                  aria-label="Kickstart environment"
                  className="composer__picker-select composer__picker-select--with-icon"
                  style={{ width: '100%' }}
                  value={environmentId}
                  onChange={(e) => {
                    const nextEnv = e.target.value;
                    setEnvironmentId(nextEnv);
                    if (nextEnv) {
                      const nextWorker = onlineWorkers.find((w) => w.id === nextEnv);
                      if (
                        step1Id.startsWith('acp:') &&
                        !nextWorker?.acpAgents.some(
                          (a) => `acp:${a.id}` === step1Id && a.available,
                        )
                      ) {
                        setStep1Id(defaultModelId);
                      }
                      if (
                        step2Id.startsWith('acp:') &&
                        !nextWorker?.acpAgents.some(
                          (a) => `acp:${a.id}` === step2Id && a.available,
                        )
                      ) {
                        setStep2Id(defaultModelId);
                      }
                    }
                  }}
                >
                  <option value="">No environment (run on Hub)</option>
                  {workers
                    .filter((w) => w.status !== 'revoked')
                    .map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name} ({w.status === 'online' ? 'online' : 'offline'}) · {w.rootPath}
                      </option>
                    ))}
                </select>
                <span className="composer__picker-chevron">
                  <ChevronIcon size={13} />
                </span>
              </div>
            </div>
          )}

          <div className="kickstart-steps">
            <div className="kickstart-step-row">
              <span className="kickstart-step-num">1</span>
              <div className="kickstart-step-content">
                <div className="kickstart-step-text">
                  <div className="kickstart-step-title">Check the idea and write it down</div>
                  <div className="kickstart-step-desc">Makes spec.md and scope.md</div>
                </div>
                <div className="composer__select-wrap kickstart-step-picker">
                  <select
                    aria-label="Step 1 agent and model"
                    className="composer__picker-select"
                    value={
                      allAgentOptions.some((o) => o.id === step1Id)
                        ? step1Id
                        : (allAgentOptions[0]?.id ?? 'pi:auto')
                    }
                    onChange={(e) => handleStepOptionChange(1, e.target.value)}
                  >
                    {allAgentOptions.map((opt) => (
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

            <div className="kickstart-step-row">
              <span className="kickstart-step-num">2</span>
              <div className="kickstart-step-content">
                <div className="kickstart-step-text">
                  <div className="kickstart-step-title">Pick a look and sketch the screens</div>
                  <div className="kickstart-step-desc">
                    Makes brand.md and a sketch you can click
                  </div>
                </div>
                <div className="composer__select-wrap kickstart-step-picker">
                  <select
                    aria-label="Step 2 agent and model"
                    className="composer__picker-select"
                    value={
                      allAgentOptions.some((o) => o.id === step2Id)
                        ? step2Id
                        : (allAgentOptions[0]?.id ?? 'pi:auto')
                    }
                    onChange={(e) => handleStepOptionChange(2, e.target.value)}
                  >
                    {allAgentOptions.map((opt) => (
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
          </div>

          <p className="kickstart-note">
            Cake asks you between the two steps. {formatOrdinalProjectNote(activeProjectsCount)}
          </p>
        </div>

        <div className="kickstart-footer">
          <button type="button" className="cake-btn" disabled={submitting} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="cake-btn cake-btn--primary"
            disabled={submitting || !idea.trim()}
            onClick={() => {
              void handleSubmit();
            }}
          >
            {submitting ? 'Starting…' : 'Start with step 1'}
          </button>
        </div>
      </section>
    </div>
  );
}
