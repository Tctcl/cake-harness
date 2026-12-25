/**
 * Formats an elapsed duration in `Mm SSs` (zero-padded seconds) for tabular display.
 */
export function formatElapsed(startedAtIso: string, pausedAtIso: string | null, nowMs: number): string {
  const startMs = Date.parse(startedAtIso);
  if (Number.isNaN(startMs)) {
    return '0m 00s';
  }
  const endMs = pausedAtIso ? Date.parse(pausedAtIso) : nowMs;
  const totalSeconds = Math.max(0, Math.floor((endMs - startMs) / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}

/**
 * Formats a duration in milliseconds as `Mm SSs` or `Ns`.
 */
export function formatDurationMs(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.round(durationMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}

/**
 * Formats an ISO timestamp into a calm, compact human label.
 */
export function formatRelativeDate(iso: string): string {
  const dateMs = Date.parse(iso);
  if (Number.isNaN(dateMs)) {
    return '';
  }

  const now = new Date();
  const target = new Date(dateMs);
  const diffMs = now.getTime() - target.getTime();
  const diffMinutes = Math.floor(diffMs / 60_000);

  if (diffMinutes < 1) {
    return 'Just now';
  }
  if (diffMinutes < 60) {
    return `${diffMinutes}m ago`;
  }

  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfTarget = new Date(target.getFullYear(), target.getMonth(), target.getDate()).getTime();
  const dayDiff = Math.round((startOfToday - startOfTarget) / 86_400_000);

  if (dayDiff === 0) {
    return target.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  if (dayDiff === 1) {
    return 'Yesterday';
  }
  if (dayDiff < 7) {
    return target.toLocaleDateString([], { weekday: 'long' });
  }
  return target.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

/**
 * Formats USD cost cleanly with real precision.
 */
export function formatUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) {
    return '$0.00';
  }
  if (amount < 0.01) {
    return `$${amount.toFixed(4)}`;
  }
  return `$${amount.toFixed(2)}`;
}

/**
 * Formats an ISO timestamp as `HH:MM` for tables.
 */
export function formatClockTime(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) {
    return '';
  }
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/**
 * Formats an ISO timestamp as `HH:MM:SS` in 24-hour tabular form for activity logs.
 */
export function formatClockTimeSeconds(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) {
    return '';
  }
  return new Date(ms).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

/**
 * Formats remaining milliseconds until `expiresAtIso` as `Xm YYs` or `Ys`.
 */
export function formatCountdown(expiresAtIso: string, nowMs: number): { label: string; expired: boolean } {
  const expiresMs = Date.parse(expiresAtIso);
  if (Number.isNaN(expiresMs)) {
    return { label: '0s', expired: true };
  }
  const remainingSec = Math.max(0, Math.floor((expiresMs - nowMs) / 1000));
  if (remainingSec <= 0) {
    return { label: '0s', expired: true };
  }
  const minutes = Math.floor(remainingSec / 60);
  const seconds = remainingSec % 60;
  if (minutes > 0) {
    return { label: `${minutes}m ${String(seconds).padStart(2, '0')}s`, expired: false };
  }
  return { label: `${seconds}s`, expired: false };
}

export const ACP_AGENT_LABELS: Record<string, string> = {
  opencode: 'OpenCode',
  claude: 'Claude Code',
  gemini: 'Gemini CLI',
  agy: 'Antigravity',
  codex: 'Codex',
  copilot: 'GitHub Copilot',
  grok: 'Grok Build',
};

export const ALL_ACP_AGENT_IDS = [
  'opencode',
  'claude',
  'gemini',
  'agy',
  'codex',
  'copilot',
  'grok',
] as const;

/**
 * Returns the friendly display label for any ACP agent ID.
 */
export function getAcpAgentLabel(id: string, fallback?: string): string {
  const cleanId = id.startsWith('acp:') ? id.slice('acp:'.length) : id;
  return ACP_AGENT_LABELS[cleanId] ?? fallback ?? cleanId;
}
