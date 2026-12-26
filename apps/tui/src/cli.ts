#!/usr/bin/env node
import fs from 'node:fs';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { AgentMode } from '@cake/shared';
import { CakeTuiApp, runPrintMode } from './app.js';
import {
  ACP_ENGINE_IDS,
  CakeHubClient,
  normalizeAgentEngine,
} from './client.js';
import { isTmuxLayout, type TmuxLayout } from './tmux.js';

export const TUI_VERSION = '0.1.0';
export { ACP_ENGINE_IDS, normalizeAgentEngine };

export interface ParsedCliArgs {
  hub?: string | undefined;
  thread?: string | undefined;
  env?: string | undefined;
  worktree: boolean;
  session?: string | undefined;
  mini: boolean;
  autoExit: boolean;
  altScreen: boolean;
  tmuxEnabled?: boolean | undefined;
  tmuxLayout?: TmuxLayout | undefined;
  printPrompt?: string | undefined;
  mode?: AgentMode | undefined;
  agentEngine?: string | undefined;
  model?: string | undefined;
  login: boolean;
  help: boolean;
  version: boolean;
  prompt?: string | undefined;
}

export const CLI_HELP_TEXT = `Cake v2 Terminal UI (cake)

Usage:
  cake [options] [prompt]

Options:
  --hub <url>           Cake Hub URL (default: $CAKE_HUB_URL or http://127.0.0.1:3100)
  --thread <id>         Attach to an existing thread ID
  --env <worker>        Attach new thread to a paired worker (ID or name prefix)
  --worktree            Request an isolated git worktree when creating with --env
  --session <path>      Override session file path (default: ~/.cake/tui-session.json)
  --mini                Compact single-pane live mode (used for tmux subagent splits)
  --auto-exit           Exit automatically when the active run completes (--mini)
  --alt-screen          Use alternate screen buffer instead of main scrollback
  --tmux <mode>         Configure tmux subagent splits: on | off | main-vertical |
                        main-horizontal | tiled | even-horizontal | even-vertical
  -p, --print <prompt>  Headless print mode: stream assistant reply to stdout & exit
  --mode <mode>         Initial thread mode: ask | plan | build
  --agent <engine>      Initial agent engine: pi | opencode | claude | gemini |
                        agy | codex | copilot | grok | acp:<id>
  --model <id>          Initial model identifier
  --login               Force interactive login / bootstrap prompt
  -h, --help            Show this help text
  -v, --version         Show version
`;

function requireValue(argv: readonly string[], index: number, flag: string): string {
  const val = argv[index + 1];
  if (val === undefined || val.startsWith('-')) {
    throw new Error(`Missing value for ${flag}`);
  }
  return val;
}

/**
 * Parses CLI flags for `cake`.
 */
export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const parsed: ParsedCliArgs = {
    worktree: false,
    mini: false,
    autoExit: false,
    altScreen: false,
    login: false,
    help: false,
    version: false,
  };

  const positionals: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) {
      continue;
    }

    switch (arg) {
      case '-h':
      case '--help':
        parsed.help = true;
        break;
      case '-v':
      case '--version':
        parsed.version = true;
        break;
      case '--mini':
        parsed.mini = true;
        break;
      case '--auto-exit':
        parsed.autoExit = true;
        break;
      case '--alt-screen':
        parsed.altScreen = true;
        break;
      case '--login':
        parsed.login = true;
        break;
      case '--hub':
        parsed.hub = requireValue(argv, i, arg);
        i += 1;
        break;
      case '--thread':
        parsed.thread = requireValue(argv, i, arg);
        i += 1;
        break;
      case '--env':
        parsed.env = requireValue(argv, i, arg);
        i += 1;
        break;
      case '--worktree':
        parsed.worktree = true;
        break;
      case '--session':
        parsed.session = requireValue(argv, i, arg);
        i += 1;
        break;
      case '--model':
        parsed.model = requireValue(argv, i, arg);
        i += 1;
        break;
      case '--agent': {
        const val = requireValue(argv, i, arg);
        parsed.agentEngine = normalizeAgentEngine(val);
        i += 1;
        break;
      }
      case '-p':
      case '--print':
        parsed.printPrompt = requireValue(argv, i, arg);
        i += 1;
        break;
      case '--mode': {
        const val = requireValue(argv, i, arg);
        if (val !== 'ask' && val !== 'plan' && val !== 'build') {
          throw new Error(`Invalid --mode "${val}". Expected ask, plan, or build.`);
        }
        parsed.mode = val;
        i += 1;
        break;
      }
      case '--tmux': {
        const val = requireValue(argv, i, arg).toLowerCase();
        if (val === 'on') {
          parsed.tmuxEnabled = true;
        } else if (val === 'off') {
          parsed.tmuxEnabled = false;
        } else if (isTmuxLayout(val)) {
          parsed.tmuxEnabled = true;
          parsed.tmuxLayout = val;
        } else {
          throw new Error(
            `Invalid --tmux value "${val}". Expected on, off, or a tmux layout.`,
          );
        }
        i += 1;
        break;
      }
      default: {
        if (arg.startsWith('-')) {
          throw new Error(`Unknown flag: ${arg}`);
        }
        positionals.push(arg);
        break;
      }
    }
  }

  if (positionals.length > 0) {
    parsed.prompt = positionals.join(' ');
  }

  return parsed;
}

class PromptCancelledError extends Error {
  constructor() {
    super('Cancelled');
    this.name = 'PromptCancelledError';
  }
}

async function promptVisible(question: string): Promise<string> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  return new Promise((resolve, reject) => {
    let settled = false;
    rl.on('SIGINT', () => {
      if (settled) return;
      settled = true;
      process.stderr.write('\n');
      rl.close();
      reject(new PromptCancelledError());
    });
    rl.question(question, (answer) => {
      if (settled) return;
      settled = true;
      rl.close();
      resolve(answer.trim());
    });
  });
}

async function promptMaskedPassword(question: string): Promise<string> {
  if (!process.stdin.isTTY) {
    return promptVisible(question);
  }

  process.stderr.write(question);
  const wasRaw = process.stdin.isRaw;
  process.stdin.setRawMode(true);
  process.stdin.resume();

  return new Promise((resolve, reject) => {
    let value = '';

    const cleanup = (): void => {
      process.stdin.removeListener('data', onData);
      if (process.stdin.isTTY) {
        process.stdin.setRawMode(Boolean(wasRaw));
      }
      process.stdin.pause();
    };

    const onData = (chunk: Buffer): void => {
      const str = chunk.toString('utf8');
      for (const ch of str) {
        if (ch === '\r' || ch === '\n') {
          process.stderr.write('\n');
          cleanup();
          resolve(value);
          return;
        }
        if (ch === '\u0003') {
          process.stderr.write('\n');
          cleanup();
          reject(new PromptCancelledError());
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          if (value.length > 0) {
            value = value.slice(0, -1);
          }
          continue;
        }
        if (ch >= ' ') {
          value += ch;
        }
      }
    };

    process.stdin.on('data', onData);
  });
}

async function ensureAuthenticated(
  client: CakeHubClient,
  forceLogin: boolean,
  headless: boolean,
): Promise<boolean> {
  const status = await client.getAuthStatus();
  if (status.authenticated && !forceLogin) {
    return true;
  }

  if (headless) {
    process.stderr.write(
      `[cake] Not authenticated against ${client.hubUrl}. Run "cake --login" interactively first.\n`,
    );
    return false;
  }

  if (status.needsBootstrap) {
    process.stderr.write(
      `First-run setup on ${client.hubUrl}: create the admin account.\n`,
    );
  } else {
    process.stderr.write(`Sign in to Cake Hub (${client.hubUrl})\n`);
  }

  const username = await promptVisible('Username: ');
  const password = await promptMaskedPassword('Password: ');

  if (!username || !password) {
    process.stderr.write('Username and password are required.\n');
    return false;
  }

  if (status.needsBootstrap) {
    await client.bootstrap(username, password);
  } else {
    await client.login(username, password);
  }
  return true;
}

export async function runCli(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  let args: ParsedCliArgs;
  try {
    args = parseCliArgs(argv);
  } catch (err) {
    process.stderr.write(
      `cake: ${err instanceof Error ? err.message : String(err)}\nRun "cake --help" for usage.\n`,
    );
    return 1;
  }

  if (args.help) {
    process.stdout.write(CLI_HELP_TEXT);
    return 0;
  }

  if (args.version) {
    process.stdout.write(`cake ${TUI_VERSION}\n`);
    return 0;
  }

  if (args.worktree && !args.env) {
    process.stderr.write('cake: --worktree requires --env <worker>.\n');
    return 1;
  }

  const client = new CakeHubClient({
    ...(args.hub !== undefined ? { hubUrl: args.hub } : {}),
    ...(args.session !== undefined ? { sessionPath: args.session } : {}),
  });

  const isPrintMode = args.printPrompt !== undefined;
  let authed: boolean;
  try {
    authed = await ensureAuthenticated(client, args.login, isPrintMode);
  } catch (err) {
    if (err instanceof PromptCancelledError) {
      return 0;
    }
    throw err;
  }
  if (!authed) {
    return 1;
  }

  if (isPrintMode) {
    return runPrintMode({
      client,
      prompt: args.printPrompt ?? '',
      ...(args.thread !== undefined ? { threadId: args.thread } : {}),
      ...(args.env !== undefined ? { env: args.env } : {}),
      ...(args.worktree ? { worktree: true } : {}),
      ...(args.mode !== undefined ? { mode: args.mode } : {}),
      ...(args.agentEngine !== undefined ? { agentEngine: args.agentEngine } : {}),
      ...(args.model !== undefined ? { model: args.model } : {}),
    });
  }

  const app = new CakeTuiApp({
    client,
    ...(args.thread !== undefined ? { initialThreadId: args.thread } : {}),
    ...(args.env !== undefined ? { initialEnv: args.env } : {}),
    ...(args.worktree ? { initialWorktree: true } : {}),
    ...(args.mode !== undefined ? { initialMode: args.mode } : {}),
    ...(args.agentEngine !== undefined ? { initialAgentEngine: args.agentEngine } : {}),
    ...(args.model !== undefined ? { initialModel: args.model } : {}),
    ...(args.prompt !== undefined ? { initialPrompt: args.prompt } : {}),
    mini: args.mini,
    autoExit: args.autoExit,
    altScreen: args.altScreen,
    ...(args.tmuxEnabled !== undefined ? { tmuxEnabled: args.tmuxEnabled } : {}),
    ...(args.tmuxLayout !== undefined ? { tmuxLayout: args.tmuxLayout } : {}),
  });

  return app.run();
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  try {
    const resolvedEntry = fs.realpathSync(entry);
    const resolvedSelf = fs.realpathSync(fileURLToPath(import.meta.url));
    return pathToFileURL(resolvedEntry).href === pathToFileURL(resolvedSelf).href;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  runCli()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      process.stderr.write(
        `cake fatal: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      process.exitCode = 1;
    });
}
