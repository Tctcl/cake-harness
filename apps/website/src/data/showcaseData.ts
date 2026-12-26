export type SurfaceTabId = 'desktop' | 'phone' | 'tui';
export type InspectorTabId = 'live' | 'files' | 'agents' | 'context';
export type CakeStatus = 'running' | 'needs-you' | 'paused' | 'finished' | 'failed';
export type ApprovalResolution = 'pending' | 'allowed' | 'denied';
export type TopologyNodeId = 'clients' | 'hub' | 'workers' | 'mcp';
export type InstanceProfileId = 'personal' | 'business';

export interface ThreadPreview {
  readonly id: string;
  readonly title: string;
  readonly project: string;
  readonly status: CakeStatus;
  readonly model: string;
  readonly active: boolean;
}

export interface InspectorFileDiff {
  readonly path: string;
  readonly added: number;
  readonly removed: number;
  readonly summary: string;
}

export interface VerificationTier {
  readonly id: string;
  readonly step: string;
  readonly title: string;
  readonly command: string;
  readonly detail: string;
}

export interface InstanceProfile {
  readonly id: InstanceProfileId;
  readonly label: string;
  readonly domain: string;
  readonly providerPolicy: string;
  readonly accounting: string;
}

export interface TopologyNodeInfo {
  readonly id: TopologyNodeId;
  readonly title: string;
  readonly transport: string;
  readonly summary: string;
}

export interface SacredZone {
  readonly id: 'data' | 'secrets' | 'permissions' | 'workers';
  readonly title: string;
  readonly summary: string;
  readonly bullets: readonly string[];
}

export interface QuickstartTab {
  readonly id: string;
  readonly label: string;
  readonly command: string;
  readonly note: string;
}

export const STATUS_LEGEND: ReadonlyArray<{ readonly status: CakeStatus; readonly label: string }> = [
  { status: 'running', label: 'Running' },
  { status: 'needs-you', label: 'Needs you' },
  { status: 'paused', label: 'Paused' },
  { status: 'finished', label: 'Finished' },
  { status: 'failed', label: 'Failed' },
];

export const DESKTOP_THREADS: readonly ThreadPreview[] = [
  {
    id: 'thread-1',
    title: 'fix/approval-hash-replay',
    project: 'cake-harness',
    status: 'needs-you',
    model: 'Claude Code · Home PC',
    active: true,
  },
  {
    id: 'thread-2',
    title: 'audit/recipe-import',
    project: 'recipe-box',
    status: 'running',
    model: 'DeepSeek V4.1 Flash',
    active: false,
  },
  {
    id: 'thread-3',
    title: 'chore/update-photo-index',
    project: 'photo-album',
    status: 'finished',
    model: 'OpenCode Go · $0.012',
    active: false,
  },
];

export const INSPECTOR_FILES: readonly InspectorFileDiff[] = [
  {
    path: 'packages/worker/src/approvalGate.ts',
    added: 28,
    removed: 5,
    summary: 'Exact-call SHA-256 callHash check',
  },
  {
    path: 'packages/worker/test/approvalGate.test.ts',
    added: 14,
    removed: 3,
    summary: 'Replay & mutation rejection cases',
  },
];

export const CODING_CLIS: readonly string[] = [
  'OpenCode',
  'Claude Code',
  'Codex',
  'Antigravity',
  'GitHub Copilot',
  'Grok Build',
  'Gemini',
  'Ollama',
  'llama.cpp',
  'OpenRouter',
  'Chutes',
  'Venice',
];

export const VERIFICATION_TIERS: readonly VerificationTier[] = [
  {
    id: 'tier-1',
    step: 'Step 1',
    title: 'Clean build',
    command: 'Type check, lint, build, search for leaked keys',
    detail: 'The quick checks run first, so simple mistakes stop here.',
  },
  {
    id: 'tier-2',
    step: 'Step 2',
    title: 'Tests',
    command: 'Your project\'s own tests',
    detail: 'The agent runs the tests your project already has and reads the result.',
  },
  {
    id: 'tier-3',
    step: 'Step 3',
    title: 'Real browser',
    command: 'Open the app at desktop and phone size',
    detail: 'It looks for errors on the page and for content that does not fit the screen.',
  },
  {
    id: 'tier-4',
    step: 'Step 4',
    title: 'Second opinions',
    command: 'Several reviewers look at the change',
    detail: 'One reads it like a first-time user, one like an attacker, and one uses a different model.',
  },
];

export const INSTANCE_PROFILES: Record<InstanceProfileId, InstanceProfile> = {
  personal: {
    id: 'personal',
    label: 'Personal',
    domain: 'cake.example.com',
    providerPolicy: 'Any provider or local model',
    accounting: '$14.20 a month',
  },
  business: {
    id: 'business',
    label: 'Work',
    domain: 'cake-work.example.com',
    providerPolicy: 'Flags providers that keep data',
    accounting: '$31.50 a month, by project',
  },
};

export const TOPOLOGY_NODES: Record<TopologyNodeId, TopologyNodeInfo> = {
  clients: {
    id: 'clients',
    title: 'Desktop app, phone and terminal',
    transport: 'Encrypted web connection',
    summary: 'Every screen shows the same chats, changes, questions and Pause All switch.',
  },
  hub: {
    id: 'hub',
    title: 'Your Cake server',
    transport: 'Two Docker containers: Cake and its database',
    summary: 'Stays on around the clock, so a task keeps going after you close your laptop.',
  },
  workers: {
    id: 'workers',
    title: 'The machines where agents work',
    transport: 'Connects out, no open port',
    summary: 'Your PC or another server. You decide what an agent may do on each of them.',
  },
  mcp: {
    id: 'mcp',
    title: 'Other tools over MCP',
    transport: 'Set up per person',
    summary: 'Connect services such as GitHub or Context7, or Ghosthands for Android phones.',
  },
};

export const SACRED_ZONES: readonly SacredZone[] = [
  {
    id: 'data',
    title: 'Your data',
    summary: 'It lives on your own server, and changes can be undone.',
    bullets: [
      'Chats and projects are stored in your own database.',
      'Notes and lessons are plain Markdown files you can read.',
      'Cake saves a copy of your files on every Build turn, without touching your Git history.',
    ],
  },
  {
    id: 'secrets',
    title: 'Your keys',
    summary: 'Every person on a server has their own space.',
    bullets: [
      'API keys are encrypted separately for each person.',
      'After you save a key, Cake only shows its last four characters.',
      'Keys are kept out of chats and logs.',
    ],
  },
  {
    id: 'permissions',
    title: 'Your permission',
    summary: 'An agent can suggest a command. You decide whether it runs.',
    bullets: [
      'You see the exact command, and only that command is allowed.',
      'Ask and Plan can read but never change files.',
      'Text from websites and files counts as information, never as an instruction.',
    ],
  },
  {
    id: 'workers',
    title: 'Your machines',
    summary: 'Your PC connects out to Cake. Nothing connects in.',
    bullets: [
      'You pair a machine once with a six-digit code and compare its key.',
      'Browser and desktop control are off until you turn them on.',
      'Pause All stops every agent on every machine.',
    ],
  },
];

export const QUICKSTART_TABS: readonly QuickstartTab[] = [
  {
    id: 'vps',
    label: 'On a server',
    command: `git clone https://github.com/Tctcl/cake-harness.git
cd cake-harness/deploy
cp .env.example .env
openssl rand -hex 32   # put this in .env as CAKE_MASTER_KEY
docker compose up -d --build
docker compose logs cake-hub   # shows the setup token`,
    note: 'Set a database password in .env too. Cake then listens on 127.0.0.1:3100, and you put a web server with HTTPS in front of it.',
  },
  {
    id: 'local',
    label: 'On your computer',
    command: `git clone https://github.com/Tctcl/cake-harness.git
cd cake-harness
pnpm install
pnpm build
pnpm dev:hub   # then open http://127.0.0.1:3100`,
    note: 'Good for a first look. You need Node.js 22 or newer and pnpm, but no Docker. Your phone can\'t reach this one.',
  },
  {
    id: 'tui',
    label: 'Terminal app',
    command: `pnpm tui -- --hub https://cake.example.com`,
    note: 'Run this in the same folder after pnpm build. Alt+P pauses everything, on every device.',
  },
];
