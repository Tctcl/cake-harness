import { MarkdownView } from './MarkdownView.tsx';

/**
 * Renders assistant prose using the safe rich MarkdownView renderer.
 */
export function ProseBlock({ text }: { text: string }) {
  return <MarkdownView text={text} />;
}

export function formatToolVerb(toolName: string): string {
  const lower = toolName.toLowerCase();
  if (lower.includes('read')) return 'Read';
  if (lower.includes('search') || lower.includes('grep') || lower.includes('find')) return 'Search';
  if (lower.includes('edit') || lower.includes('write') || lower.includes('patch')) return 'Edit';
  if (
    lower.includes('bash') ||
    lower.includes('exec') ||
    lower.includes('shell') ||
    lower.includes('run')
  ) {
    return 'Run';
  }
  return toolName;
}

export function summarizeToolTarget(argsJson: string): string {
  try {
    const parsed = JSON.parse(argsJson) as Record<string, unknown>;
    const candidate =
      parsed.path ??
      parsed.filePath ??
      parsed.file ??
      parsed.command ??
      parsed.cmd ??
      parsed.pattern ??
      parsed.query;
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate;
    }
  } catch {
    // Fallback to raw string.
  }
  return argsJson;
}

/**
 * Formats `guest:<name>` author tags cleanly as `<name>, guest`.
 */
export function formatAuthorLabel(authorName: string | undefined): {
  label: string | undefined;
  isGuest: boolean;
} {
  if (!authorName) {
    return { label: undefined, isGuest: false };
  }
  if (authorName.startsWith('guest:')) {
    const guestName = authorName.slice('guest:'.length).trim() || 'Guest';
    return { label: `${guestName}, guest`, isGuest: true };
  }
  return { label: authorName, isGuest: false };
}
