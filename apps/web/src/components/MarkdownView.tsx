import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { usePanelIntent, type PanelIntent } from './PanelIntentContext.tsx';

export interface MarkdownViewProps {
  text: string;
  className?: string | undefined;
}

interface ParsedFileRef {
  path: string;
  line?: number | undefined;
}

type TableAlign = 'left' | 'center' | 'right' | null;

type Block =
  | { kind: 'heading'; level: 1 | 2 | 3 | 4; text: string }
  | { kind: 'code'; lang: string; content: string }
  | { kind: 'hr' }
  | { kind: 'blockquote'; lines: string[] }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'table'; headers: string[]; aligns: TableAlign[]; rows: string[][] }
  | { kind: 'paragraph'; lines: string[] };

const TABLE_SEP_RE = /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/;
const HEADING_RE = /^(#{1,4})\s+(.+)$/;
const HR_RE = /^(?:---+|___+|\*\*\*+)\s*$/;
const UL_RE = /^[-*]\s+(.+)$/;
const OL_RE = /^\d+\.\s+(.+)$/;

function splitTableRow(line: string): string[] {
  const trimmed = line.trim();
  const inner = trimmed.replace(/^\|/, '').replace(/\|$/, '');
  return inner.split('|').map((cell) => cell.trim());
}

function parseTableAligns(line: string): TableAlign[] {
  return splitTableRow(line).map((cell) => {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    if (left) return 'left';
    return null;
  });
}

function isTableStart(lines: string[], idx: number): boolean {
  const headerLine = lines[idx];
  const sepLine = lines[idx + 1];
  if (!headerLine || !sepLine) return false;
  if (!headerLine.includes('|')) return false;
  return TABLE_SEP_RE.test(sepLine.trim());
}

function parseBlocks(raw: string): Block[] {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block (supports unclosed fences while streaming)
    const fenceMatch = /^```([a-zA-Z0-9_+-]*)\s*$/.exec(trimmed);
    if (fenceMatch) {
      const lang = fenceMatch[1] ?? '';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length) {
        const inner = lines[i] ?? '';
        if (/^```\s*$/.test(inner.trim())) {
          i += 1;
          break;
        }
        codeLines.push(inner);
        i += 1;
      }
      blocks.push({
        kind: 'code',
        lang,
        content: codeLines.join('\n').replace(/\n$/, ''),
      });
      continue;
    }

    if (HR_RE.test(trimmed)) {
      blocks.push({ kind: 'hr' });
      i += 1;
      continue;
    }

    const headingMatch = HEADING_RE.exec(trimmed);
    if (headingMatch && headingMatch[1] && headingMatch[2] !== undefined) {
      const level = Math.min(4, Math.max(1, headingMatch[1].length)) as 1 | 2 | 3 | 4;
      blocks.push({ kind: 'heading', level, text: headingMatch[2].trim() });
      i += 1;
      continue;
    }

    if (isTableStart(lines, i)) {
      const headers = splitTableRow(lines[i] ?? '');
      const aligns = parseTableAligns(lines[i + 1] ?? '');
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length) {
        const rowLine = lines[i] ?? '';
        if (!rowLine.trim() || !rowLine.includes('|')) {
          break;
        }
        rows.push(splitTableRow(rowLine));
        i += 1;
      }
      blocks.push({ kind: 'table', headers, aligns, rows });
      continue;
    }

    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const qLine = (lines[i] ?? '').trim();
        if (!qLine.startsWith('>')) break;
        quoteLines.push(qLine.replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ kind: 'blockquote', lines: quoteLines });
      continue;
    }

    const ulMatch = UL_RE.exec(trimmed);
    if (ulMatch) {
      const items: string[] = [];
      while (i < lines.length) {
        const itemLine = (lines[i] ?? '').trim();
        const m = UL_RE.exec(itemLine);
        if (!m || m[1] === undefined) break;
        items.push(m[1]);
        i += 1;
      }
      blocks.push({ kind: 'list', ordered: false, items });
      continue;
    }

    const olMatch = OL_RE.exec(trimmed);
    if (olMatch) {
      const items: string[] = [];
      while (i < lines.length) {
        const itemLine = (lines[i] ?? '').trim();
        const m = OL_RE.exec(itemLine);
        if (!m || m[1] === undefined) break;
        items.push(m[1]);
        i += 1;
      }
      blocks.push({ kind: 'list', ordered: true, items });
      continue;
    }

    const paraLines: string[] = [];
    while (i < lines.length) {
      const pLine = lines[i] ?? '';
      const pTrimmed = pLine.trim();
      if (
        !pTrimmed ||
        /^```/.test(pTrimmed) ||
        HR_RE.test(pTrimmed) ||
        HEADING_RE.test(pTrimmed) ||
        pTrimmed.startsWith('>') ||
        UL_RE.test(pTrimmed) ||
        OL_RE.test(pTrimmed) ||
        isTableStart(lines, i)
      ) {
        break;
      }
      paraLines.push(pLine);
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({ kind: 'paragraph', lines: paraLines });
    } else {
      i += 1;
    }
  }

  return blocks;
}

function parseFileReference(raw: string, allowBareExtension = false): ParsedFileRef | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) {
    return null;
  }

  let candidate = trimmed;
  if (candidate.startsWith('file://')) {
    candidate = candidate.replace(/^file:\/{2,3}/, '');
    try {
      candidate = decodeURIComponent(candidate);
    } catch {
      // Keep raw candidate if URI decode fails.
    }
    // Strip leading Windows drive slash if formed like /C:/...
    if (/^\/[A-Za-z]:\//.test(candidate)) {
      candidate = candidate.slice(1);
    }
  } else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
    return null;
  }

  let line: number | undefined;
  const lineHashMatch = /^(.*)#L(\d+)(?:-L?\d+)?$/i.exec(candidate);
  if (lineHashMatch && lineHashMatch[1] && lineHashMatch[2]) {
    candidate = lineHashMatch[1];
    const parsed = Number.parseInt(lineHashMatch[2], 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      line = parsed;
    }
  } else {
    const lineColonMatch = /^(.*):(\d+)$/.exec(candidate);
    if (lineColonMatch && lineColonMatch[1] && lineColonMatch[2]) {
      // Avoid confusing Windows drive prefix like C:\foo without line number
      if (!/^[A-Za-z]$/.test(lineColonMatch[1])) {
        candidate = lineColonMatch[1];
        const parsed = Number.parseInt(lineColonMatch[2], 10);
        if (Number.isFinite(parsed) && parsed > 0) {
          line = parsed;
        }
      }
    }
  }

  if (!candidate || candidate.length > 260 || /[<>"'`*?{}]/.test(candidate)) {
    return null;
  }

  const hasSlash = candidate.includes('/') || candidate.includes('\\');
  const hasExtension = /\.[A-Za-z0-9]{1,8}$/.test(candidate);

  if (line !== undefined && (hasSlash || hasExtension)) {
    return { path: candidate, line };
  }

  if (allowBareExtension && hasSlash && hasExtension && !candidate.startsWith('/')) {
    return { path: candidate };
  }

  if (trimmed.startsWith('file://') && (hasSlash || hasExtension)) {
    return { path: candidate, ...(line !== undefined ? { line } : {}) };
  }

  return null;
}

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

const INLINE_TOKEN_RE =
  /(`[^`\n]+`|\[[^\]\n]+\]\([^)\n]+\)|\*\*[^*\n]+?\*\*|~~[^~\n]+?~~|\*[^*\n]+?\*|https?:\/\/[^\s<>()]+|(?:[A-Za-z0-9_.\-\\]+(?:\/|\\))+[A-Za-z0-9_.\-]+(?:#L\d+(?:-L?\d+)?|:\d+)?|[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,8}#L\d+(?:-L?\d+)?)/g;

function renderInline(
  text: string,
  panelIntent: PanelIntent | null,
  depth = 0,
): ReactNode[] {
  if (!text) return [];
  if (depth > 4) return [text];

  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  const regex = new RegExp(INLINE_TOKEN_RE.source, 'g');
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }

    const token = match[0];
    const key = `${depth}-${keyIdx}`;
    keyIdx += 1;

    if (token.startsWith('`') && token.endsWith('`') && token.length >= 2) {
      const inner = token.slice(1, -1);
      const fileRef = panelIntent ? parseFileReference(inner, true) : null;
      if (fileRef && panelIntent) {
        nodes.push(
          <button
            key={key}
            type="button"
            className="md-file-link md-file-link--code"
            title={`Inspect ${fileRef.path}${fileRef.line ? ` at line ${fileRef.line}` : ''}`}
            onClick={() => panelIntent.openFile(fileRef)}
          >
            {inner}
          </button>,
        );
      } else {
        nodes.push(<code key={key}>{inner}</code>);
      }
    } else if (token.startsWith('[')) {
      const linkMatch = /^\[([^\]\n]+)\]\(([^)\n]+)\)$/.exec(token);
      if (linkMatch && linkMatch[1] !== undefined && linkMatch[2] !== undefined) {
        const label = linkMatch[1];
        const href = linkMatch[2].trim();
        if (isSafeHttpUrl(href)) {
          nodes.push(
            <a
              key={key}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="md-link"
            >
              {renderInline(label, panelIntent, depth + 1)}
            </a>,
          );
        } else {
          const fileRef = parseFileReference(href, true);
          if (fileRef && panelIntent) {
            nodes.push(
              <button
                key={key}
                type="button"
                className="md-file-link"
                title={`Inspect ${fileRef.path}${fileRef.line ? ` at line ${fileRef.line}` : ''}`}
                onClick={() => panelIntent.openFile(fileRef)}
              >
                {label}
              </button>,
            );
          } else {
            nodes.push(
              <Fragment key={key}>{renderInline(label, panelIntent, depth + 1)}</Fragment>,
            );
          }
        }
      } else {
        nodes.push(token);
      }
    } else if (token.startsWith('**') && token.endsWith('**') && token.length > 4) {
      nodes.push(
        <strong key={key}>
          {renderInline(token.slice(2, -2), panelIntent, depth + 1)}
        </strong>,
      );
    } else if (token.startsWith('~~') && token.endsWith('~~') && token.length > 4) {
      nodes.push(
        <del key={key}>
          {renderInline(token.slice(2, -2), panelIntent, depth + 1)}
        </del>,
      );
    } else if (token.startsWith('*') && token.endsWith('*') && token.length > 2) {
      nodes.push(
        <em key={key}>
          {renderInline(token.slice(1, -1), panelIntent, depth + 1)}
        </em>,
      );
    } else if (/^https?:\/\//i.test(token)) {
      const trailingMatch = /^(.*?)([.,;:!?)\]]*)$/.exec(token);
      const cleanUrl = trailingMatch?.[1] ?? token;
      const trailing = trailingMatch?.[2] ?? '';
      if (isSafeHttpUrl(cleanUrl)) {
        nodes.push(
          <a
            key={key}
            href={cleanUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="md-link"
          >
            {cleanUrl}
          </a>,
        );
        if (trailing) {
          nodes.push(trailing);
        }
      } else {
        nodes.push(token);
      }
    } else {
      const fileRef = panelIntent ? parseFileReference(token, true) : null;
      if (fileRef && panelIntent) {
        nodes.push(
          <button
            key={key}
            type="button"
            className="md-file-link md-file-link--code"
            title={`Inspect ${fileRef.path}${fileRef.line ? ` at line ${fileRef.line}` : ''}`}
            onClick={() => panelIntent.openFile(fileRef)}
          >
            {token}
          </button>,
        );
      } else {
        nodes.push(token);
      }
    }

    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

function CodeBlock({ lang, content }: { lang: string; content: string }) {
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  const handleCopy = async (): Promise<void> => {
    setCopyError(null);
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopyError('Clipboard blocked');
    }
  };

  return (
    <div className="md-code-block">
      <div className="md-code-block__header">
        <span className="md-code-block__lang cake-mono">{lang || 'code'}</span>
        <div className="md-code-block__actions">
          {copyError && (
            <span className="md-code-block__error" role="status">
              {copyError}
            </span>
          )}
          <button
            type="button"
            className="md-code-block__copy"
            onClick={() => {
              void handleCopy();
            }}
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      </div>
      <pre className="md-code-block__pre">
        <code>{content}</code>
      </pre>
    </div>
  );
}

/**
 * Pure React-node Markdown renderer (no dangerouslySetInnerHTML).
 * Supports headings, emphasis, lists, blockquotes, tables, links,
 * fenced code blocks with copy buttons, and clickable `#L42` file references.
 */
export function MarkdownView({ text, className }: MarkdownViewProps) {
  const panelIntent = usePanelIntent();
  const blocks = useMemo(() => parseBlocks(text), [text]);

  return (
    <div className={className ? `chat-prose md-view ${className}` : 'chat-prose md-view'}>
      {blocks.map((block, idx) => {
        if (block.kind === 'code') {
          return <CodeBlock key={idx} lang={block.lang} content={block.content} />;
        }
        if (block.kind === 'hr') {
          return <hr key={idx} className="md-hr" />;
        }
        if (block.kind === 'heading') {
          const content = renderInline(block.text, panelIntent);
          if (block.level === 1) return <h1 key={idx}>{content}</h1>;
          if (block.level === 2) return <h2 key={idx}>{content}</h2>;
          if (block.level === 3) return <h3 key={idx}>{content}</h3>;
          return <h4 key={idx}>{content}</h4>;
        }
        if (block.kind === 'blockquote') {
          return (
            <blockquote key={idx} className="md-blockquote">
              {block.lines.map((line, lIdx) => (
                <Fragment key={lIdx}>
                  {lIdx > 0 && <br />}
                  {renderInline(line, panelIntent)}
                </Fragment>
              ))}
            </blockquote>
          );
        }
        if (block.kind === 'list') {
          const Tag = block.ordered ? 'ol' : 'ul';
          return (
            <Tag key={idx} className="md-list">
              {block.items.map((item, itemIdx) => (
                <li key={itemIdx}>{renderInline(item, panelIntent)}</li>
              ))}
            </Tag>
          );
        }
        if (block.kind === 'table') {
          return (
            <div key={idx} className="md-table-wrap">
              <table className="md-table">
                <thead>
                  <tr>
                    {block.headers.map((head, hIdx) => {
                      const align = block.aligns[hIdx] ?? undefined;
                      return (
                        <th key={hIdx} style={align ? { textAlign: align } : undefined}>
                          {renderInline(head, panelIntent)}
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, rIdx) => (
                    <tr key={rIdx}>
                      {block.headers.map((_, cIdx) => {
                        const align = block.aligns[cIdx] ?? undefined;
                        return (
                          <td key={cIdx} style={align ? { textAlign: align } : undefined}>
                            {renderInline(row[cIdx] ?? '', panelIntent)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        return (
          <p key={idx}>
            {block.lines.map((line, lIdx) => (
              <Fragment key={lIdx}>
                {lIdx > 0 && <br />}
                {renderInline(line, panelIntent)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}
