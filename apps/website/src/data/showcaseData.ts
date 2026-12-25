export type ThemeMode = 'dark' | 'light';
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
  readonly billingNote: string;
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

export const GITHUB_URL = 'https://github.com/Tctcl/cake-harness';
export const DISCORD_URL = 'https://discord.gg/8jUj3m6ceK';
export const SECURITY_EMAIL = 'mailto:security@tctcl.de';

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
    title: 'audit/invoice-vat-exports',
    project: 'writeoff-api',
    status: 'running',
    model: 'DeepSeek V4.1 Flash',
    active: false,
  },
  {
    id: 'thread-3',
    title: 'chore/sync-market-index',
    project: 'cake-dash',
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
    step: 'Tier 1',
    title: 'Static & hygiene',
    command: 'pnpm -r typecheck && rg --hidden --no-ignore-vcs "TODO|hex"',
    detail: 'Strict TypeScript, ESM hygiene, zero secret leakage, and token-only styling checks.',
  },
  {
    id: 'tier-2',
    step: 'Tier 2',
    title: 'Invariant tests',
    command: 'pnpm -r test -- approvalGate shadowGit workerPin',
    detail: 'Deterministic Vitest suites over ChordStore SQLite, callHash pinning, and Job Objects.',
  },
  {
    id: 'tier-3',
    step: 'Tier 3',
    title: 'Live Desktop + Mobile E2E',
    command: 'cake verify --e2e 1280x800,390x844 --evidence',
    detail: 'Real headless browser pass checking keyboard flow, 44 px phone targets, and Pause All.',
  },
  {
    id: 'tier-4',
    step: 'Tier 4',
    title: 'Multi-persona review',
    command: 'cake verify --reviewers dad,hostile-sec,second-opinion',
    detail: 'Parallel Dad Test clarity pass, hostile security auditor, and independent second opinion.',
  },
];

export const INSTANCE_PROFILES: Record<InstanceProfileId, InstanceProfile> = {
  personal: {
    id: 'personal',
    label: 'Personal (tctcl)',
    domain: 'cake.tctcl.de',
    providerPolicy: 'All local + OpenCode Go + OpenRouter',
    accounting: 'Personal pool · $14.20 / mo (10x pool value)',
    billingNote: 'Share links with invited friends & family, zero setup on their phone.',
  },
  business: {
    id: 'business',
    label: 'Business / GmbH (writeoff.industries)',
    domain: 'cake.writeoff.industries',
    providerPolicy: 'DSGVO / ZDR-only endpoints enforced',
    accounting: 'Per-project cost center tags · VAT-ready CSV',
    billingNote: 'Strict zero-data-retention model routing with audit exports per client repo.',
  },
};

export const TOPOLOGY_NODES: Record<TopologyNodeId, TopologyNodeInfo> = {
  clients: {
    id: 'clients',
    title: 'Desktop Electron, Phone PWA & Terminal TUI',
    transport: 'HTTPS + SSE + Web Push',
    summary:
      'Every surface renders the exact same live thread state, diffs, approvals, and Pause All switch.',
  },
  hub: {
    id: 'hub',
    title: '2-Container VPS Hub (Fastify + Postgres)',
    transport: '127.0.0.1:3100 behind Caddy / Traefik',
    summary:
      'Runs 24/7 with ChordStore state, encrypted per-user vaults, market ROI sync, and zero open worker ports.',
  },
  workers: {
    id: 'workers',
    title: 'Outbound cake-worker Nodes (Home PC, VPS, Termux)',
    transport: 'Outbound-only WSS · Ed25519 mutual pinning',
    summary:
      'Bridges pi-env shell, Windows Job Objects, NOCA Browser/Desktop controllers, and 7 local coding CLIs.',
  },
  mcp: {
    id: 'mcp',
    title: 'Remote HTTP MCP & SEP-1865 Apps',
    transport: 'Per-user scoped MCP + sandboxed Artifact frame',
    summary:
      'Connects cake-dash, Context7, GitHub, and Ghosthands with sealed inline UI cards.',
  },
};

export const SACRED_ZONES: readonly SacredZone[] = [
  {
    id: 'data',
    title: 'User data',
    summary: 'Durable local-or-Postgres state that stays readable and reversible.',
    bullets: [
      'ChordStore on Postgres in production or node:sqlite in local dev.',
      'Scoped Markdown lessons under a strict 500-token budget plus runs.jsonl.',
      'Out-of-tree shadow git snapshots on every Build turn without touching .git.',
    ],
  },
  {
    id: 'secrets',
    title: 'Secrets and credentials',
    summary: 'Invite-only multi-tenant isolation from the first row.',
    bullets: [
      'Every row, provider key, and worker belongs strictly to one userId.',
      'Per-user HKDF AES-256-GCM encryption at rest with zero plaintext in logs or transcripts.',
      'Never scrapes or proxies third-party consumer OAuth tokens.',
    ],
  },
  {
    id: 'permissions',
    title: 'Permissions and approvals',
    summary: 'Proposal is separate from authority across every tool surface.',
    bullets: [
      'Unified gate across built-in tools, MCP servers, ACP CLIs, and subagents.',
      'Exact-call SHA-256 callHash verification plus observation-bound state_id checks.',
      'Mode ceilings (Ask, Plan, Build) and explicit guest / untrusted-data isolation.',
    ],
  },
  {
    id: 'workers',
    title: 'Outbound env workers',
    summary: 'Zero open inbound ports on your PC, build box, or phone.',
    bullets: [
      'Outbound-only WSS pairing with 6-digit code and Ed25519 key pinning.',
      'Worker-local policy.json ceilings enforced on every shell, file, and GUI frame.',
      'Windows Job Objects & POSIX process-group kill, append-only log, instant revoke & Pause All.',
    ],
  },
];

export const QUICKSTART_TABS: readonly QuickstartTab[] = [
  {
    id: 'vps',
    label: '2-Container VPS',
    command: `git clone https://github.com/Tctcl/cake-harness.git
cd cake-harness/deploy
cp .env.example .env
openssl rand -hex 32   # paste into CAKE_MASTER_KEY in .env
docker compose up -d --build`,
    note: 'Hub binds 127.0.0.1:3100. Point Caddy, Traefik, or Coolify with HTTPS + WebSocket Upgrade to create your admin account.',
  },
  {
    id: 'local',
    label: 'Local Dev',
    command: `git clone https://github.com/Tctcl/cake-harness.git
cd cake-harness
pnpm install
pnpm dev:hub   # Terminal 1: Fastify Hub on :3100 (SQLite)
pnpm dev:web   # Terminal 2: Vite Web & PWA on :5173`,
    note: 'Uses ChordStore node:sqlite out of the box—no Postgres container required for local hacking.',
  },
  {
    id: 'desktop',
    label: 'Electron Desktop',
    command: `pnpm --filter @cake/desktop build
pnpm desktop`,
    note: 'Wraps the exact same web & PWA UI and embeds a local cake-worker that pairs outbound over WSS in one click.',
  },
  {
    id: 'tui',
    label: 'Terminal TUI + psmux',
    command: `pnpm --filter @cake/tui build
pnpm tui -- --hub https://cake.example.com
# Spawn parallel --mini subagent split panes (60/40 main-vertical):
psmux split-window -h -p 40 "cake --mini --thread audit-sec"`,
    note: 'Press Alt+P at any moment in the main or mini panes to trigger global Pause All across every device.',
  },
];
