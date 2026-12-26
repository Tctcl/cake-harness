import {
  truncateToWidth,
  type EditorTheme,
  type MarkdownTheme,
  type SelectListTheme,
} from '@earendil-works/pi-tui';

const RESET = '\x1b[0m';

export const ansi = {
  bold: (text: string): string => `\x1b[1m${text}\x1b[22m`,
  dim: (text: string): string => `\x1b[2m${text}\x1b[22m`,
  italic: (text: string): string => `\x1b[3m${text}\x1b[23m`,
  underline: (text: string): string => `\x1b[4m${text}\x1b[24m`,
  strikethrough: (text: string): string => `\x1b[9m${text}\x1b[29m`,
  red: (text: string): string => `\x1b[31m${text}\x1b[39m`,
  green: (text: string): string => `\x1b[32m${text}\x1b[39m`,
  yellow: (text: string): string => `\x1b[33m${text}\x1b[39m`,
  blue: (text: string): string => `\x1b[34m${text}\x1b[39m`,
  magenta: (text: string): string => `\x1b[35m${text}\x1b[39m`,
  cyan: (text: string): string => `\x1b[36m${text}\x1b[39m`,
  inverse: (text: string): string => `\x1b[7m${text}\x1b[27m`,
  reset: RESET,
} as const;

/**
 * Formats a unified diff with terminal-native ANSI colors and width-safe truncation.
 */
export function formatUnifiedDiff(diffText: string, maxWidth: number): string {
  const safeWidth = Math.max(16, maxWidth);
  const lines = diffText.split(/\r?\n/);
  const out: string[] = [];

  for (const line of lines) {
    const clipped = truncateToWidth(line, safeWidth, '…');
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git')) {
      out.push(ansi.bold(ansi.dim(clipped)));
    } else if (line.startsWith('@@')) {
      out.push(ansi.cyan(clipped));
    } else if (line.startsWith('+')) {
      out.push(ansi.green(clipped));
    } else if (line.startsWith('-')) {
      out.push(ansi.red(clipped));
    } else {
      out.push(ansi.dim(clipped));
    }
  }

  return out.join('\n');
}

/**
 * Copies text to the terminal clipboard via OSC 52, wrapping in tmux DCS passthrough when needed.
 */
export function copyToClipboardOsc52(
  text: string,
  write: (seq: string) => void = (seq) => {
    process.stdout.write(seq);
  },
  inTmux: boolean = Boolean(process.env.TMUX),
): void {
  const b64 = Buffer.from(text, 'utf8').toString('base64');
  const osc52 = `\x1b]52;c;${b64}\x07`;
  if (inTmux) {
    write(`\x1bPtmux;\x1b${osc52}\x1b\\`);
    return;
  }
  write(osc52);
}

export function buildMarkdownTheme(): MarkdownTheme {
  return {
    heading: (text) => ansi.bold(ansi.cyan(text)),
    link: (text) => ansi.underline(ansi.blue(text)),
    linkUrl: (text) => ansi.dim(text),
    code: (text) => ansi.yellow(text),
    codeBlock: (text) => text,
    codeBlockBorder: (text) => ansi.dim(text),
    quote: (text) => ansi.italic(ansi.dim(text)),
    quoteBorder: (text) => ansi.dim(text),
    hr: (text) => ansi.dim(text),
    listBullet: (text) => ansi.cyan(text),
    bold: (text) => ansi.bold(text),
    italic: (text) => ansi.italic(text),
    strikethrough: (text) => ansi.strikethrough(text),
    underline: (text) => ansi.underline(text),
    highlightCode: (code) => code.split(/\r?\n/),
  };
}

export function buildSelectListTheme(): SelectListTheme {
  return {
    selectedPrefix: (text) => ansi.cyan(ansi.bold(text)),
    selectedText: (text) => ansi.bold(ansi.cyan(text)),
    description: (text) => ansi.dim(text),
    scrollInfo: (text) => ansi.dim(text),
    noMatch: (text) => ansi.dim(text),
  };
}

export function buildEditorTheme(): EditorTheme {
  return {
    borderColor: (text) => ansi.dim(text),
    selectList: buildSelectListTheme(),
  };
}
