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

type HighlightLang =
  | 'ts'
  | 'tsx'
  | 'js'
  | 'jsx'
  | 'py'
  | 'rs'
  | 'go'
  | 'sh'
  | 'bash'
  | 'json'
  | 'css'
  | 'html'
  | 'sql';

type TokenKind = 'plain' | 'comment' | 'string' | 'keyword' | 'number' | 'type';

interface CodeToken {
  kind: TokenKind;
  text: string;
}

function normalizeHighlightLang(rawLang: string): HighlightLang | null {
  const clean = rawLang.trim().toLowerCase();
  switch (clean) {
    case 'ts':
    case 'typescript':
    case 'mts':
    case 'cts':
      return 'ts';
    case 'tsx':
      return 'tsx';
    case 'js':
    case 'javascript':
    case 'mjs':
    case 'cjs':
      return 'js';
    case 'jsx':
      return 'jsx';
    case 'py':
    case 'python':
      return 'py';
    case 'rs':
    case 'rust':
      return 'rs';
    case 'go':
    case 'golang':
      return 'go';
    case 'sh':
    case 'shell':
    case 'zsh':
      return 'sh';
    case 'bash':
      return 'bash';
    case 'json':
    case 'jsonc':
      return 'json';
    case 'css':
    case 'scss':
      return 'css';
    case 'html':
    case 'xml':
    case 'svg':
      return 'html';
    case 'sql':
      return 'sql';
    default:
      return null;
  }
}

const JS_TS_KEYWORDS = new Set([
  'as',
  'async',
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'from',
  'function',
  'if',
  'implements',
  'import',
  'in',
  'instanceof',
  'interface',
  'let',
  'new',
  'null',
  'of',
  'package',
  'private',
  'protected',
  'public',
  'readonly',
  'return',
  'satisfies',
  'static',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'type',
  'typeof',
  'undefined',
  'var',
  'void',
  'while',
  'with',
  'yield',
]);

const JS_TS_TYPES = new Set([
  'any',
  'bigint',
  'boolean',
  'never',
  'number',
  'object',
  'string',
  'symbol',
  'unknown',
  'Array',
  'Date',
  'Error',
  'Map',
  'Omit',
  'Partial',
  'Pick',
  'Promise',
  'Readonly',
  'Record',
  'RegExp',
  'Required',
  'Set',
  'ReactNode',
]);

const PY_KEYWORDS = new Set([
  'and',
  'as',
  'assert',
  'async',
  'await',
  'break',
  'case',
  'class',
  'continue',
  'def',
  'del',
  'elif',
  'else',
  'except',
  'False',
  'finally',
  'for',
  'from',
  'global',
  'if',
  'import',
  'in',
  'is',
  'lambda',
  'match',
  'None',
  'nonlocal',
  'not',
  'or',
  'pass',
  'raise',
  'return',
  'True',
  'try',
  'while',
  'with',
  'yield',
]);

const PY_TYPES = new Set([
  'Any',
  'Callable',
  'Dict',
  'Exception',
  'Iterable',
  'List',
  'Mapping',
  'Optional',
  'Sequence',
  'Set',
  'Tuple',
  'Union',
  'bool',
  'bytes',
  'cls',
  'dict',
  'float',
  'int',
  'list',
  'object',
  'self',
  'set',
  'str',
  'tuple',
]);

const RS_KEYWORDS = new Set([
  'as',
  'async',
  'await',
  'break',
  'const',
  'continue',
  'crate',
  'dyn',
  'else',
  'enum',
  'extern',
  'false',
  'fn',
  'for',
  'if',
  'impl',
  'in',
  'let',
  'loop',
  'match',
  'mod',
  'move',
  'mut',
  'pub',
  'ref',
  'return',
  'self',
  'Self',
  'static',
  'struct',
  'super',
  'trait',
  'true',
  'type',
  'unsafe',
  'use',
  'where',
  'while',
]);

const RS_TYPES = new Set([
  'bool',
  'char',
  'f32',
  'f64',
  'i8',
  'i16',
  'i32',
  'i64',
  'i128',
  'isize',
  'str',
  'u8',
  'u16',
  'u32',
  'u64',
  'u128',
  'usize',
  'Box',
  'Option',
  'Result',
  'String',
  'Vec',
]);

const GO_KEYWORDS = new Set([
  'break',
  'case',
  'chan',
  'const',
  'continue',
  'default',
  'defer',
  'else',
  'fallthrough',
  'false',
  'for',
  'func',
  'go',
  'goto',
  'if',
  'import',
  'interface',
  'map',
  'nil',
  'package',
  'range',
  'return',
  'select',
  'struct',
  'switch',
  'true',
  'type',
  'var',
]);

const GO_TYPES = new Set([
  'any',
  'bool',
  'byte',
  'comparable',
  'complex64',
  'complex128',
  'error',
  'float32',
  'float64',
  'int',
  'int8',
  'int16',
  'int32',
  'int64',
  'rune',
  'string',
  'uint',
  'uint8',
  'uint16',
  'uint32',
  'uint64',
  'uintptr',
]);

const SH_KEYWORDS = new Set([
  'case',
  'cd',
  'do',
  'done',
  'echo',
  'elif',
  'else',
  'esac',
  'exit',
  'export',
  'false',
  'fi',
  'for',
  'function',
  'if',
  'in',
  'local',
  'printf',
  'readonly',
  'return',
  'set',
  'shift',
  'source',
  'test',
  'then',
  'true',
  'unset',
  'until',
  'while',
]);

const SQL_KEYWORDS = new Set([
  'ALL',
  'ALTER',
  'AND',
  'AS',
  'ASC',
  'BEGIN',
  'BETWEEN',
  'BY',
  'CASCADE',
  'CASE',
  'COMMIT',
  'CONSTRAINT',
  'CREATE',
  'DEFAULT',
  'DELETE',
  'DESC',
  'DISTINCT',
  'DROP',
  'ELSE',
  'END',
  'EXISTS',
  'FALSE',
  'FOREIGN',
  'FROM',
  'GROUP',
  'HAVING',
  'IF',
  'IN',
  'INDEX',
  'INNER',
  'INSERT',
  'INTO',
  'IS',
  'JOIN',
  'KEY',
  'LEFT',
  'LIKE',
  'LIMIT',
  'NOT',
  'NULL',
  'OFFSET',
  'ON',
  'OR',
  'ORDER',
  'OUTER',
  'PRIMARY',
  'REFERENCES',
  'RETURNING',
  'RIGHT',
  'ROLLBACK',
  'SELECT',
  'SET',
  'TABLE',
  'THEN',
  'TRANSACTION',
  'TRUE',
  'UNION',
  'UNIQUE',
  'UPDATE',
  'VALUES',
  'VIEW',
  'WHEN',
  'WHERE',
  'WITH',
]);

const SQL_TYPES = new Set([
  'BIGINT',
  'BOOL',
  'BOOLEAN',
  'BYTEA',
  'CHAR',
  'DATE',
  'DECIMAL',
  'DOUBLE',
  'FLOAT',
  'INT',
  'INTEGER',
  'JSON',
  'JSONB',
  'NUMERIC',
  'SERIAL',
  'SMALLINT',
  'TEXT',
  'TIMESTAMP',
  'TIMESTAMPTZ',
  'UUID',
  'VARCHAR',
]);

function pushToken(tokens: CodeToken[], kind: TokenKind, text: string): void {
  if (!text) return;
  const last = tokens[tokens.length - 1];
  if (last && last.kind === 'plain' && kind === 'plain') {
    last.text += text;
  } else {
    tokens.push({ kind, text });
  }
}

function scanQuoted(code: string, start: number, quote: string): number {
  let i = start + quote.length;
  while (i < code.length) {
    const ch = code[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (quote.length === 3) {
      if (code.startsWith(quote, i)) {
        return i + 3;
      }
      i += 1;
      continue;
    }
    if (ch === quote) {
      return i + 1;
    }
    if (quote !== '`' && ch === '\n') {
      return i;
    }
    i += 1;
  }
  return code.length;
}

function isIdentStart(ch: string): boolean {
  return /[A-Za-z_$]/.test(ch);
}

function isIdentPart(ch: string): boolean {
  return /[A-Za-z0-9_$]/.test(ch);
}

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

function scanNumber(code: string, start: number): number {
  let i = start;
  if (code[i] === '0' && (code[i + 1] === 'x' || code[i + 1] === 'X' || code[i + 1] === 'b' || code[i + 1] === 'B' || code[i + 1] === 'o' || code[i + 1] === 'O')) {
    i += 2;
    while (i < code.length && /[0-9A-Fa-f_]/.test(code[i] ?? '')) {
      i += 1;
    }
    return i;
  }
  while (i < code.length && /[0-9_]/.test(code[i] ?? '')) {
    i += 1;
  }
  if (code[i] === '.' && isDigit(code[i + 1] ?? '')) {
    i += 1;
    while (i < code.length && /[0-9_]/.test(code[i] ?? '')) {
      i += 1;
    }
  }
  if ((code[i] === 'e' || code[i] === 'E') && (isDigit(code[i + 1] ?? '') || code[i + 1] === '+' || code[i + 1] === '-')) {
    i += 1;
    if (code[i] === '+' || code[i] === '-') {
      i += 1;
    }
    while (i < code.length && /[0-9_]/.test(code[i] ?? '')) {
      i += 1;
    }
  }
  return i;
}

function tokenizeHtml(code: string): CodeToken[] {
  const tokens: CodeToken[] = [];
  let i = 0;
  while (i < code.length) {
    if (code.startsWith('<!--', i)) {
      const end = code.indexOf('-->', i + 4);
      const next = end === -1 ? code.length : end + 3;
      pushToken(tokens, 'comment', code.slice(i, next));
      i = next;
      continue;
    }
    if (code[i] === '<') {
      const closeBracket = code.indexOf('>', i + 1);
      if (closeBracket === -1) {
        pushToken(tokens, 'plain', code.slice(i));
        break;
      }
      const tagBody = code.slice(i, closeBracket + 1);
      const tagMatch = /^(<\/?)([A-Za-z0-9:_-]+)/.exec(tagBody);
      if (!tagMatch) {
        pushToken(tokens, 'plain', tagBody);
        i = closeBracket + 1;
        continue;
      }
      pushToken(tokens, 'plain', tagMatch[1] ?? '<');
      pushToken(tokens, 'keyword', tagMatch[2] ?? '');
      let j = tagMatch[0].length;
      while (j < tagBody.length) {
        const ch = tagBody[j] ?? '';
        if (ch === '"' || ch === "'") {
          const endStr = scanQuoted(tagBody, j, ch);
          pushToken(tokens, 'string', tagBody.slice(j, endStr));
          j = endStr;
          continue;
        }
        if (/[A-Za-z_:]/.test(ch)) {
          let k = j + 1;
          while (k < tagBody.length && /[A-Za-z0-9_:-]/.test(tagBody[k] ?? '')) {
            k += 1;
          }
          pushToken(tokens, 'type', tagBody.slice(j, k));
          j = k;
          continue;
        }
        pushToken(tokens, 'plain', ch);
        j += 1;
      }
      i = closeBracket + 1;
      continue;
    }
    pushToken(tokens, 'plain', code[i] ?? '');
    i += 1;
  }
  return tokens;
}

function tokenizeCode(code: string, rawLang: string): CodeToken[] | null {
  if (!code || code.length > 50_000) {
    return null;
  }
  const lang = normalizeHighlightLang(rawLang);
  if (!lang) {
    return null;
  }
  if (lang === 'html') {
    return tokenizeHtml(code);
  }

  const tokens: CodeToken[] = [];
  let i = 0;

  while (i < code.length) {
    const ch = code[i] ?? '';
    const next = code[i + 1] ?? '';

    // Comments
    if ((lang === 'py' || lang === 'sh' || lang === 'bash') && ch === '#') {
      const nl = code.indexOf('\n', i);
      const end = nl === -1 ? code.length : nl;
      pushToken(tokens, 'comment', code.slice(i, end));
      i = end;
      continue;
    }
    if (lang === 'sql' && ch === '-' && next === '-') {
      const nl = code.indexOf('\n', i);
      const end = nl === -1 ? code.length : nl;
      pushToken(tokens, 'comment', code.slice(i, end));
      i = end;
      continue;
    }
    if (
      lang !== 'py' &&
      lang !== 'sh' &&
      lang !== 'bash' &&
      ch === '/' &&
      next === '/'
    ) {
      const nl = code.indexOf('\n', i);
      const end = nl === -1 ? code.length : nl;
      pushToken(tokens, 'comment', code.slice(i, end));
      i = end;
      continue;
    }
    if (
      (lang === 'ts' ||
        lang === 'tsx' ||
        lang === 'js' ||
        lang === 'jsx' ||
        lang === 'rs' ||
        lang === 'go' ||
        lang === 'css' ||
        lang === 'sql' ||
        lang === 'json') &&
      ch === '/' &&
      next === '*'
    ) {
      const endIdx = code.indexOf('*/', i + 2);
      const end = endIdx === -1 ? code.length : endIdx + 2;
      pushToken(tokens, 'comment', code.slice(i, end));
      i = end;
      continue;
    }

    // Python triple-quoted or prefixed strings
    if (
      lang === 'py' &&
      /[frbuFRBU]/.test(ch) &&
      (next === '"' || next === "'")
    ) {
      const quote =
        code.startsWith(next.repeat(3), i + 1) ? next.repeat(3) : next;
      const end = scanQuoted(code, i + 1, quote);
      pushToken(tokens, 'string', code.slice(i, end));
      i = end;
      continue;
    }
    if (lang === 'py' && (code.startsWith('"""', i) || code.startsWith("'''", i))) {
      const quote = code.slice(i, i + 3);
      const end = scanQuoted(code, i, quote);
      pushToken(tokens, 'string', code.slice(i, end));
      i = end;
      continue;
    }

    // Strings
    if (ch === '"' || ch === "'" || (ch === '`' && lang !== 'sql' && lang !== 'css' && lang !== 'json')) {
      if (lang === 'rs' && ch === "'") {
        // Distinguish Rust char literals ('a', '\n') from lifetime annotations ('a, 'static)
        const charMatch = /^'(?:\\.|[^'\\\n])'/.exec(code.slice(i, i + 6));
        if (charMatch) {
          pushToken(tokens, 'string', charMatch[0]);
          i += charMatch[0].length;
          continue;
        }
        const lifeMatch = /^'[A-Za-z_][A-Za-z0-9_]*/.exec(code.slice(i));
        if (lifeMatch) {
          pushToken(tokens, 'type', lifeMatch[0]);
          i += lifeMatch[0].length;
          continue;
        }
      }
      const end = scanQuoted(code, i, ch);
      const literal = code.slice(i, end);
      if (lang === 'json' && ch === '"') {
        let look = end;
        while (look < code.length && (code[look] === ' ' || code[look] === '\t')) {
          look += 1;
        }
        pushToken(tokens, code[look] === ':' ? 'type' : 'string', literal);
      } else {
        pushToken(tokens, 'string', literal);
      }
      i = end;
      continue;
    }

    // Shell variables ($VAR / ${VAR})
    if ((lang === 'sh' || lang === 'bash') && ch === '$') {
      const varMatch = /^\$(?:\{[A-Za-z0-9_:-]+\}|[A-Za-z_][A-Za-z0-9_]*|[0-9?*@#$-])/.exec(
        code.slice(i),
      );
      if (varMatch) {
        pushToken(tokens, 'type', varMatch[0]);
        i += varMatch[0].length;
        continue;
      }
    }

    // CSS @rules
    if (lang === 'css' && ch === '@') {
      const atMatch = /^@[A-Za-z-]+/.exec(code.slice(i));
      if (atMatch) {
        pushToken(tokens, 'keyword', atMatch[0]);
        i += atMatch[0].length;
        continue;
      }
    }

    // Numbers
    if (isDigit(ch) && (i === 0 || !isIdentPart(code[i - 1] ?? ''))) {
      const end = scanNumber(code, i);
      if (lang === 'css') {
        let unitEnd = end;
        while (unitEnd < code.length && /[A-Za-z%]/.test(code[unitEnd] ?? '')) {
          unitEnd += 1;
        }
        pushToken(tokens, 'number', code.slice(i, unitEnd));
        i = unitEnd;
      } else {
        pushToken(tokens, 'number', code.slice(i, end));
        i = end;
      }
      continue;
    }

    // Identifiers & keywords
    if (isIdentStart(ch)) {
      let end = i + 1;
      while (end < code.length && (isIdentPart(code[end] ?? '') || (lang === 'css' && code[end] === '-'))) {
        end += 1;
      }
      const word = code.slice(i, end);
      let kind: TokenKind = 'plain';

      if (lang === 'ts' || lang === 'tsx' || lang === 'js' || lang === 'jsx') {
        if (JS_TS_KEYWORDS.has(word)) {
          kind = 'keyword';
        } else if (JS_TS_TYPES.has(word) || (/^[A-Z][A-Za-z0-9_]*$/.test(word) && word.length > 1)) {
          kind = 'type';
        }
      } else if (lang === 'py') {
        if (PY_KEYWORDS.has(word)) {
          kind = 'keyword';
        } else if (PY_TYPES.has(word) || (/^[A-Z][A-Za-z0-9_]*$/.test(word) && word.length > 1)) {
          kind = 'type';
        }
      } else if (lang === 'rs') {
        if (RS_KEYWORDS.has(word)) {
          kind = 'keyword';
        } else if (RS_TYPES.has(word) || (/^[A-Z][A-Za-z0-9_]*$/.test(word) && word.length > 1)) {
          kind = 'type';
        }
      } else if (lang === 'go') {
        if (GO_KEYWORDS.has(word)) {
          kind = 'keyword';
        } else if (GO_TYPES.has(word) || (/^[A-Z][A-Za-z0-9_]*$/.test(word) && word.length > 1)) {
          kind = 'type';
        }
      } else if (lang === 'sh' || lang === 'bash') {
        if (SH_KEYWORDS.has(word)) {
          kind = 'keyword';
        }
      } else if (lang === 'json') {
        if (word === 'true' || word === 'false' || word === 'null') {
          kind = 'keyword';
        }
      } else if (lang === 'sql') {
        const upper = word.toUpperCase();
        if (SQL_KEYWORDS.has(upper)) {
          kind = 'keyword';
        } else if (SQL_TYPES.has(upper)) {
          kind = 'type';
        }
      } else if (lang === 'css') {
        let look = end;
        while (look < code.length && (code[look] === ' ' || code[look] === '\t')) {
          look += 1;
        }
        if (code[look] === ':') {
          kind = 'type';
        } else if (word === 'important') {
          kind = 'keyword';
        }
      }

      pushToken(tokens, kind, word);
      i = end;
      continue;
    }

    pushToken(tokens, 'plain', ch);
    i += 1;
  }

  return tokens;
}

function CodeBlock({ lang, content }: { lang: string; content: string }) {
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const tokens = useMemo(() => tokenizeCode(content, lang), [content, lang]);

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
        <code>
          {tokens
            ? tokens.map((tok, idx) =>
                tok.kind === 'plain' ? (
                  <Fragment key={idx}>{tok.text}</Fragment>
                ) : (
                  <span key={idx} className={`md-tok-${tok.kind}`}>
                    {tok.text}
                  </span>
                ),
              )
            : content}
        </code>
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
