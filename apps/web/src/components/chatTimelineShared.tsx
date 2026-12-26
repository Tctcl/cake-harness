import { MarkdownView } from './MarkdownView.tsx';

/**
 * Renders assistant prose using the safe rich MarkdownView renderer.
 */
export function ProseBlock({ text }: { text: string }) {
  return <MarkdownView text={text} />;
}

const EXACT_TOOL_VERBS: Record<string, string> = {
  cake_noca_observe: 'Observe screen',
  cake_noca_action: 'Interact',
  cake_mcp_list_tools: 'List tools',
  cake_mcp_call_tool: 'Run MCP tool',
  cake_emit_artifact: 'Create artifact',
  cake_spawn_subagent: 'Delegate agent',
  cake_inspect_self: 'Inspect Cake',
  cake_propose_lesson: 'Propose lesson',
  cake_web_fetch: 'Fetch web',
};

export function formatToolVerb(toolName: string): string {
  const lower = toolName.toLowerCase();
  const exact = EXACT_TOOL_VERBS[lower];
  if (exact) return exact;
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
      parsed.query ??
      parsed.url ??
      parsed.title ??
      parsed.toolName ??
      parsed.serverName ??
      parsed.task ??
      parsed.lane ??
      parsed.action;
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate;
    }
  } catch {
    // Fallback to raw string.
  }
  return argsJson;
}

export interface ApprovalFilePreview {
  path?: string | undefined;
  kind: 'edit' | 'write';
  oldText?: string | undefined;
  newText?: string | undefined;
  content?: string | undefined;
  truncated: boolean;
}

function capSnippet(raw: string, maxChars = 480, maxLines = 10): { text: string; truncated: boolean } {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  let truncated = false;
  let joined = lines.slice(0, maxLines).join('\n');
  if (lines.length > maxLines) {
    truncated = true;
  }
  if (joined.length > maxChars) {
    joined = joined.slice(0, maxChars);
    truncated = true;
  }
  return { text: joined, truncated };
}

export function extractApprovalFilePreview(
  toolName: string,
  argsJson: string,
): ApprovalFilePreview | null {
  const lower = toolName.toLowerCase();
  if (lower !== 'cake_write_file' && lower !== 'cake_edit_file') {
    return null;
  }
  try {
    const parsed = JSON.parse(argsJson) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }
    const path =
      typeof parsed.path === 'string'
        ? parsed.path
        : typeof parsed.filePath === 'string'
          ? parsed.filePath
          : undefined;

    if (lower === 'cake_edit_file') {
      const rawOld =
        typeof parsed.oldText === 'string'
          ? parsed.oldText
          : typeof parsed.old_string === 'string'
            ? parsed.old_string
            : typeof parsed.target === 'string'
              ? parsed.target
              : undefined;
      const rawNew =
        typeof parsed.newText === 'string'
          ? parsed.newText
          : typeof parsed.new_string === 'string'
            ? parsed.new_string
            : typeof parsed.replacement === 'string'
              ? parsed.replacement
              : undefined;
      if (rawOld === undefined && rawNew === undefined) {
        return null;
      }
      const oldCap = rawOld !== undefined ? capSnippet(rawOld, 320, 7) : null;
      const newCap = rawNew !== undefined ? capSnippet(rawNew, 320, 7) : null;
      return {
        kind: 'edit',
        path,
        oldText: oldCap?.text,
        newText: newCap?.text,
        truncated: Boolean(oldCap?.truncated || newCap?.truncated),
      };
    }

    const rawContent =
      typeof parsed.content === 'string'
        ? parsed.content
        : typeof parsed.text === 'string'
          ? parsed.text
          : undefined;
    if (rawContent === undefined) {
      return null;
    }
    const contentCap = capSnippet(rawContent, 520, 12);
    return {
      kind: 'write',
      path,
      content: contentCap.text,
      truncated: contentCap.truncated,
    };
  } catch {
    return null;
  }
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
