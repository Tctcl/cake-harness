import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  KnowledgeFileRecord,
  KnowledgeScopeKind,
  LessonMetrics,
  LessonRecord,
  LessonStatus,
  SkillRecord,
  SkillSummary,
} from '@cake/shared';
import { StoreConflictError, StoreNotFoundError } from '../db/store.js';

export const USER_PREFERENCES_TOKEN_LIMIT = 300;
export const LESSON_CONTEXT_TOKEN_LIMIT = 500;
export const MIN_TRIAL_RUNS_FOR_PROMOTION = 5;

const BRAND_TASK_TYPES = new Set(['ui-design', 'design', 'frontend']);

export class KnowledgePathError extends Error {
  readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = 'KnowledgePathError';
  }
}

/**
 * Deterministic token estimator (`Math.ceil(text.trim().length / 4)`).
 */
export function estimateTokens(text: string): number {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return 0;
  }
  return Math.ceil(trimmed.length / 4);
}

/**
 * Deterministically caps text to at most `maxTokens` using the 4-char/token estimator.
 */
function capTextToTokenBudget(text: string, maxTokens: number): string {
  const trimmed = text.trim();
  if (estimateTokens(trimmed) <= maxTokens) {
    return trimmed;
  }
  const maxChars = Math.max(0, maxTokens * 4);
  return trimmed.slice(0, maxChars).trimEnd();
}

function validateUserIdSegment(userId: string): void {
  if (
    !userId ||
    userId.includes('\0') ||
    userId.includes('/') ||
    userId.includes('\\') ||
    userId === '.' ||
    userId === '..' ||
    userId.includes('..')
  ) {
    throw new KnowledgePathError('Invalid userId for knowledge path.');
  }
}

/**
 * Resolves a relative path inside `<dataDir>/knowledge/<userId>/`.
 * Rejects `..`, absolute paths, Windows drive letters, null bytes, or anything escaping the user's root.
 */
export function resolveUserKnowledgePath(
  dataDir: string,
  userId: string,
  relativePath: string,
): { readonly userRoot: string; readonly resolvedPath: string; readonly normalizedRelative: string } {
  validateUserIdSegment(userId);
  if (!relativePath || relativePath.includes('\0')) {
    throw new KnowledgePathError('Knowledge path must be non-empty and free of null bytes.');
  }

  const normalizedInput = relativePath.replace(/\\/g, '/').trim();
  if (
    normalizedInput.startsWith('/') ||
    /^[A-Za-z]:/.test(normalizedInput) ||
    path.isAbsolute(relativePath) ||
    path.isAbsolute(normalizedInput)
  ) {
    throw new KnowledgePathError('Absolute knowledge paths are not allowed.');
  }

  const segments = normalizedInput.split('/').filter((seg) => seg.length > 0);
  if (segments.length === 0) {
    throw new KnowledgePathError('Knowledge path cannot be empty.');
  }
  for (const seg of segments) {
    if (seg === '.' || seg === '..') {
      throw new KnowledgePathError('Path traversal segments are not allowed.');
    }
  }

  const userRoot = path.resolve(dataDir, 'knowledge', userId);
  const normalizedRelative = segments.join('/');
  const resolvedPath = path.resolve(userRoot, ...segments);
  const relFromRoot = path.relative(userRoot, resolvedPath);

  if (
    !relFromRoot ||
    relFromRoot === '.' ||
    relFromRoot.startsWith('..') ||
    path.isAbsolute(relFromRoot)
  ) {
    throw new KnowledgePathError('Knowledge path escapes user knowledge root.');
  }

  return { userRoot, resolvedPath, normalizedRelative };
}

function slugifySegment(raw: string, fallback = 'item'): string {
  const cleaned = raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || fallback;
}

function validateSkillNameInput(raw: string): string {
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.includes('\0') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed.includes('..')
  ) {
    throw new KnowledgePathError('Invalid skill name.');
  }
  return trimmed;
}

function slugifySkillName(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!cleaned) {
    throw new KnowledgePathError('Skill name must contain at least one alphanumeric character.');
  }
  return cleaned;
}

function parseSkillMarkdown(
  raw: string,
  slug: string,
): { readonly name: string; readonly description: string; readonly body: string } {
  const normalized = raw.replace(/\r\n/g, '\n');
  let name = slug;
  let description = '';
  let body = normalized;

  if (normalized.startsWith('---\n')) {
    const endMarkerIdx = normalized.indexOf('\n---\n', 4);
    const eofMarkerIdx =
      endMarkerIdx === -1 && normalized.endsWith('\n---') ? normalized.length - 4 : -1;
    const markerIdx = endMarkerIdx !== -1 ? endMarkerIdx : eofMarkerIdx;
    if (markerIdx !== -1) {
      const yamlBlock = normalized.slice(4, markerIdx);
      body = endMarkerIdx !== -1 ? normalized.slice(endMarkerIdx + 5) : '';
      for (const line of yamlBlock.split('\n')) {
        const colonIdx = line.indexOf(':');
        if (colonIdx <= 0) {
          continue;
        }
        const key = line.slice(0, colonIdx).trim();
        const val = parseYamlScalar(line.slice(colonIdx + 1));
        if (key === 'name' && typeof val === 'string' && val.trim()) {
          name = val.trim();
        } else if (key === 'description' && typeof val === 'string') {
          description = val.trim();
        }
      }
    }
  }

  return { name, description, body };
}

/**
 * Pure deterministic (zero-timestamp) skill menu for system instructions.
 * Lists ONLY `- <name>: <description>` so full SKILL.md bodies are loaded on demand via `cake_read_skill`.
 */
export function composeSkillMenu(skills: readonly SkillSummary[]): string {
  if (skills.length === 0) {
    return '';
  }
  const sorted = [...skills].sort(
    (a, b) => a.name.localeCompare(b.name) || a.relativePath.localeCompare(b.relativePath),
  );
  const lines = sorted.map((s) =>
    s.description ? `- ${s.name}: ${s.description}` : `- ${s.name}`,
  );
  return `## Available Skills\nCall \`cake_read_skill\` with \`{ "name": "<skill-name>" }\` to load full instructions when relevant.\n${lines.join('\n')}`;
}

interface ParsedScope {
  readonly scope: string;
  readonly scopeKind: KnowledgeScopeKind;
  readonly scopeLabel: string;
  readonly lessonDirSegments: readonly string[];
}

function parseScope(rawScope: string): ParsedScope {
  const trimmed = rawScope.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (trimmed === 'me') {
    return {
      scope: 'me',
      scopeKind: 'me',
      scopeLabel: 'Personal',
      lessonDirSegments: ['me', 'lessons'],
    };
  }
  if (trimmed === 'global') {
    return {
      scope: 'global',
      scopeKind: 'global',
      scopeLabel: 'Global',
      lessonDirSegments: ['global'],
    };
  }
  const slashIdx = trimmed.indexOf('/');
  if (slashIdx <= 0) {
    throw new KnowledgePathError(
      `Invalid scope '${rawScope}'. Expected 'me', 'global', 'domain/<name>', 'project/<slug>', or 'app/<name>'.`,
    );
  }
  const kind = trimmed.slice(0, slashIdx);
  const name = slugifySegment(trimmed.slice(slashIdx + 1), '');
  if (!name) {
    throw new KnowledgePathError(`Scope '${rawScope}' is missing a valid target name.`);
  }
  if (kind === 'domain') {
    return {
      scope: `domain/${name}`,
      scopeKind: 'domain',
      scopeLabel: `Domain: ${name}`,
      lessonDirSegments: ['domain', name],
    };
  }
  if (kind === 'project') {
    return {
      scope: `project/${name}`,
      scopeKind: 'project',
      scopeLabel: `Project: ${name}`,
      lessonDirSegments: ['project', name, 'lessons'],
    };
  }
  if (kind === 'app') {
    return {
      scope: `app/${name}`,
      scopeKind: 'app',
      scopeLabel: `App: ${name}`,
      lessonDirSegments: ['app', name],
    };
  }
  throw new KnowledgePathError(`Unsupported lesson scope '${rawScope}'.`);
}

function defaultMetrics(): LessonMetrics {
  return {
    baselineRuns: 0,
    baselinePassRate: null,
    withLessonRuns: 0,
    withLessonPassRate: null,
    medianDurationDeltaPct: null,
    medianCostDeltaPct: null,
  };
}

function parseYamlScalar(raw: string): string | number | null {
  const trimmed = raw.trim();
  if (trimmed === 'null' || trimmed === '~' || trimmed === '') {
    return null;
  }
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    if (trimmed.startsWith('"')) {
      try {
        return JSON.parse(trimmed) as string;
      } catch {
        return trimmed.slice(1, -1);
      }
    }
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return Number(trimmed);
  }
  return trimmed;
}

function formatYamlScalar(value: string | number | null): string {
  if (value === null) {
    return 'null';
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : 'null';
  }
  return JSON.stringify(value);
}

function serializeLessonMarkdown(lesson: Omit<LessonRecord, 'scopeKind' | 'scopeLabel' | 'relativePath'>): string {
  const lines = [
    '---',
    `id: ${formatYamlScalar(lesson.id)}`,
    `scope: ${formatYamlScalar(lesson.scope)}`,
    `slug: ${formatYamlScalar(lesson.slug)}`,
    `title: ${formatYamlScalar(lesson.title)}`,
    `status: ${formatYamlScalar(lesson.status)}`,
    `createdFromRun: ${formatYamlScalar(lesson.createdFromRun)}`,
    `updatedAt: ${formatYamlScalar(lesson.updatedAt)}`,
    `tokenCost: ${lesson.tokenCost}`,
    'metrics:',
    `  baselineRuns: ${lesson.metrics.baselineRuns}`,
    `  baselinePassRate: ${formatYamlScalar(lesson.metrics.baselinePassRate)}`,
    `  withLessonRuns: ${lesson.metrics.withLessonRuns}`,
    `  withLessonPassRate: ${formatYamlScalar(lesson.metrics.withLessonPassRate)}`,
    `  medianDurationDeltaPct: ${formatYamlScalar(lesson.metrics.medianDurationDeltaPct)}`,
    `  medianCostDeltaPct: ${formatYamlScalar(lesson.metrics.medianCostDeltaPct)}`,
    '---',
    '',
    `# ${lesson.title}`,
    '',
    lesson.rule.trim(),
    '',
  ];
  return lines.join('\n');
}

function parseLessonMarkdown(raw: string, relativePath: string): LessonRecord | undefined {
  const normalized = raw.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return undefined;
  }
  const endMarkerIdx = normalized.indexOf('\n---\n', 4);
  if (endMarkerIdx === -1) {
    return undefined;
  }
  const yamlBlock = normalized.slice(4, endMarkerIdx);
  const body = normalized.slice(endMarkerIdx + 5).trim();

  const top: Record<string, string | number | null> = {};
  const metricsRaw: Record<string, string | number | null> = {};
  let inMetrics = false;

  for (const line of yamlBlock.split('\n')) {
    if (!line.trim()) {
      continue;
    }
    if (line.startsWith('  ') && inMetrics) {
      const colonIdx = line.indexOf(':');
      if (colonIdx > 0) {
        const key = line.slice(0, colonIdx).trim();
        const val = parseYamlScalar(line.slice(colonIdx + 1));
        metricsRaw[key] = val;
      }
      continue;
    }
    inMetrics = false;
    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) {
      continue;
    }
    const key = line.slice(0, colonIdx).trim();
    const rest = line.slice(colonIdx + 1).trim();
    if (key === 'metrics' && rest === '') {
      inMetrics = true;
      continue;
    }
    top[key] = parseYamlScalar(rest);
  }

  const id = typeof top.id === 'string' ? top.id : undefined;
  const scope = typeof top.scope === 'string' ? top.scope : undefined;
  const title = typeof top.title === 'string' ? top.title : undefined;
  const statusRaw = typeof top.status === 'string' ? top.status : undefined;
  if (
    !id ||
    !scope ||
    !title ||
    (statusRaw !== 'proposed' &&
      statusRaw !== 'testing' &&
      statusRaw !== 'proven' &&
      statusRaw !== 'reverted')
  ) {
    return undefined;
  }

  const parsedScope = parseScope(scope);
  const slug =
    typeof top.slug === 'string' && top.slug.trim() !== ''
      ? top.slug
      : path.posix.basename(relativePath, '.md');

  let rule = body;
  const headingPrefix = `# ${title}`;
  if (rule.startsWith(headingPrefix)) {
    rule = rule.slice(headingPrefix.length).trim();
  }

  const tokenCost =
    typeof top.tokenCost === 'number'
      ? top.tokenCost
      : estimateTokens(`- ${title}: ${rule}`);

  const toNum = (v: string | number | null | undefined, fallback: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  const toOptNum = (v: string | number | null | undefined): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? v : null;

  return {
    id,
    scope: parsedScope.scope,
    scopeKind: parsedScope.scopeKind,
    scopeLabel: parsedScope.scopeLabel,
    slug,
    title,
    rule,
    status: statusRaw,
    createdFromRun: typeof top.createdFromRun === 'string' ? top.createdFromRun : null,
    updatedAt: typeof top.updatedAt === 'string' ? top.updatedAt : new Date().toISOString(),
    tokenCost,
    metrics: {
      baselineRuns: toNum(metricsRaw.baselineRuns, 0),
      baselinePassRate: toOptNum(metricsRaw.baselinePassRate),
      withLessonRuns: toNum(metricsRaw.withLessonRuns, 0),
      withLessonPassRate: toOptNum(metricsRaw.withLessonPassRate),
      medianDurationDeltaPct: toOptNum(metricsRaw.medianDurationDeltaPct),
      medianCostDeltaPct: toOptNum(metricsRaw.medianCostDeltaPct),
    },
    relativePath,
  };
}

export interface PairedLessonTrialInput {
  readonly baselinePassed: boolean;
  readonly withLessonPassed: boolean;
  readonly baselineDurationMs?: number | undefined;
  readonly withLessonDurationMs?: number | undefined;
  readonly baselineCostUsd?: number | undefined;
  readonly withLessonCostUsd?: number | undefined;
}

export interface SingleArmLessonTrialInput {
  readonly arm: 'baseline' | 'with_lesson';
  readonly passed: boolean;
  readonly durationMs?: number | undefined;
  readonly costUsd?: number | undefined;
}

export type LessonTrialInput = PairedLessonTrialInput | SingleArmLessonTrialInput;

export interface MutateLessonInput {
  readonly action: 'test' | 'stop' | 'revert' | 'retry' | 'promote' | 'promote_scope';
  readonly targetScope?: string | undefined;
  readonly force?: boolean | undefined;
  readonly trial?: LessonTrialInput | undefined;
}

export interface ComposeKnowledgeContextInput {
  readonly projectSlug?: string | undefined;
  readonly taskType: string;
  readonly domain?: string | undefined;
  readonly appSlug?: string | undefined;
}

export interface ComposedKnowledgeContext {
  readonly promptBlock: string;
  readonly lessonsApplied: string[];
  readonly lessonTokensUsed: number;
}

function updatePassRate(
  prevRuns: number,
  prevRate: number | null,
  passed: boolean,
): { readonly runs: number; readonly rate: number } {
  const safePrevRate = prevRate ?? 0;
  const nextRuns = prevRuns + 1;
  const nextRate = (safePrevRate * prevRuns + (passed ? 1 : 0)) / nextRuns;
  return { runs: nextRuns, rate: Number(nextRate.toFixed(6)) };
}

function updateRunningDeltaPct(
  prevCount: number,
  prevDeltaPct: number | null,
  baselineVal: number | undefined,
  withLessonVal: number | undefined,
): number | null {
  if (
    baselineVal === undefined ||
    withLessonVal === undefined ||
    baselineVal <= 0
  ) {
    return prevDeltaPct;
  }
  const deltaPct = ((withLessonVal - baselineVal) / baselineVal) * 100;
  if (prevDeltaPct === null || prevCount <= 0) {
    return Number(deltaPct.toFixed(2));
  }
  const blended = (prevDeltaPct * prevCount + deltaPct) / (prevCount + 1);
  return Number(blended.toFixed(2));
}

function describeKnowledgeFile(relativePath: string): {
  readonly scopeKind: KnowledgeScopeKind;
  readonly scopeLabel: string;
  readonly displayName: string;
  readonly description: string;
  readonly tokenLimit: number | null;
} {
  if (relativePath === 'me/preferences.md') {
    return {
      scopeKind: 'me',
      scopeLabel: 'Personal',
      displayName: 'Personal Preferences',
      description: 'Personal coding & communication preferences injected into every run (300-token cap).',
      tokenLimit: USER_PREFERENCES_TOKEN_LIMIT,
    };
  }
  const parts = relativePath.split('/');
  const top = parts[0];
  if (top === 'project' && parts[1]) {
    const projectSlug = parts[1];
    const fileName = parts.slice(2).join('/');
    if (fileName === 'scope.md') {
      return {
        scopeKind: 'project',
        scopeLabel: `Project: ${projectSlug}`,
        displayName: `${projectSlug} / Scope`,
        description: 'Three-line project boundary (Goal, In scope now, Not now).',
        tokenLimit: null,
      };
    }
    if (fileName === 'brand.md') {
      return {
        scopeKind: 'project',
        scopeLabel: `Project: ${projectSlug}`,
        displayName: `${projectSlug} / Brand`,
        description: 'Visual/brand guidelines injected only for design/UI tasks.',
        tokenLimit: null,
      };
    }
    if (fileName === 'spec.md') {
      return {
        scopeKind: 'project',
        scopeLabel: `Project: ${projectSlug}`,
        displayName: `${projectSlug} / Spec`,
        description: 'Project technical specification.',
        tokenLimit: null,
      };
    }
    return {
      scopeKind: 'project',
      scopeLabel: `Project: ${projectSlug}`,
      displayName: `${projectSlug} / ${fileName}`,
      description: 'Project knowledge note.',
      tokenLimit: null,
    };
  }
  if (top === 'domain' && parts[1]) {
    return {
      scopeKind: 'domain',
      scopeLabel: `Domain: ${parts[1]}`,
      displayName: `${parts[1]} / ${parts.slice(2).join('/')}`,
      description: 'Domain-scoped knowledge file.',
      tokenLimit: null,
    };
  }
  if (top === 'app' && parts[1]) {
    return {
      scopeKind: 'app',
      scopeLabel: `App: ${parts[1]}`,
      displayName: `${parts[1]} / ${parts.slice(2).join('/')}`,
      description: 'App-specific knowledge file.',
      tokenLimit: null,
    };
  }
  if (top === 'skills' && parts[1]) {
    return {
      scopeKind: 'global',
      scopeLabel: 'Skill',
      displayName: `Skill: ${parts[1]}`,
      description: 'On-demand progressive-disclosure skill (SKILL.md).',
      tokenLimit: null,
    };
  }
  return {
    scopeKind: 'global',
    scopeLabel: 'Global',
    displayName: relativePath,
    description: 'Global portable knowledge file.',
    tokenLimit: null,
  };
}

/**
 * Sacred Zone #1: Portable plain Markdown knowledge tree stored under `<dataDir>/knowledge/<userId>/`.
 */
export class KnowledgeTree {
  readonly #dataDir: string;

  constructor(dataDir: string) {
    this.#dataDir = path.resolve(dataDir);
  }

  get dataDir(): string {
    return this.#dataDir;
  }

  resolvePath(userId: string, relativePath: string): {
    readonly userRoot: string;
    readonly resolvedPath: string;
    readonly normalizedRelative: string;
  } {
    return resolveUserKnowledgePath(this.#dataDir, userId, relativePath);
  }

  async readFile(userId: string, relativePath: string): Promise<string | undefined> {
    const { resolvedPath } = this.resolvePath(userId, relativePath);
    try {
      return await fs.readFile(resolvedPath, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return undefined;
      }
      throw err;
    }
  }

  async writeFile(
    userId: string,
    relativePath: string,
    content: string,
  ): Promise<KnowledgeFileRecord> {
    const { resolvedPath, normalizedRelative } = this.resolvePath(userId, relativePath);
    if (!normalizedRelative.endsWith('.md')) {
      throw new KnowledgePathError('Knowledge files must have a .md extension.');
    }
    await fs.mkdir(path.dirname(resolvedPath), { recursive: true });
    await fs.writeFile(resolvedPath, content, { encoding: 'utf8', mode: 0o600 });
    const stat = await fs.stat(resolvedPath);
    const meta = describeKnowledgeFile(normalizedRelative);
    return {
      relativePath: normalizedRelative,
      scopeKind: meta.scopeKind,
      scopeLabel: meta.scopeLabel,
      displayName: meta.displayName,
      description: meta.description,
      content,
      tokenCount: estimateTokens(content),
      tokenLimit: meta.tokenLimit,
      updatedAt: stat.mtime.toISOString(),
    };
  }

  async deleteFile(userId: string, relativePath: string): Promise<boolean> {
    const { resolvedPath, normalizedRelative } = this.resolvePath(userId, relativePath);
    if (!normalizedRelative.endsWith('.md')) {
      throw new KnowledgePathError('Knowledge files must have a .md extension.');
    }
    try {
      const lstat = await fs.lstat(resolvedPath);
      if (lstat.isSymbolicLink() || !lstat.isFile()) {
        throw new KnowledgePathError('Target is not a regular knowledge file.');
      }
      await fs.unlink(resolvedPath);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return false;
      }
      throw err;
    }
  }

  async listFiles(userId: string): Promise<KnowledgeFileRecord[]> {
    validateUserIdSegment(userId);
    const userRoot = path.resolve(this.#dataDir, 'knowledge', userId);
    const mdFiles = await this.#walkMarkdownFiles(userRoot);
    const records: KnowledgeFileRecord[] = [];
    for (const entry of mdFiles) {
      const lesson = parseLessonMarkdown(entry.content, entry.relativePath);
      if (lesson) {
        continue;
      }
      const meta = describeKnowledgeFile(entry.relativePath);
      records.push({
        relativePath: entry.relativePath,
        scopeKind: meta.scopeKind,
        scopeLabel: meta.scopeLabel,
        displayName: meta.displayName,
        description: meta.description,
        content: entry.content,
        tokenCount: estimateTokens(entry.content),
        tokenLimit: meta.tokenLimit,
        updatedAt: entry.updatedAt,
      });
    }
    return records.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  }

  async listSkills(userId: string): Promise<SkillSummary[]> {
    const records = await this.#readAllHubSkills(userId);
    return records
      .map(({ name, description, source, relativePath, tokenCount }) => ({
        name,
        description,
        source,
        relativePath,
        tokenCount,
      }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.relativePath.localeCompare(b.relativePath));
  }

  async getSkill(userId: string, name: string): Promise<SkillRecord | undefined> {
    validateUserIdSegment(userId);
    const cleanName = validateSkillNameInput(name);
    const records = await this.#readAllHubSkills(userId);
    return records.find(
      (record) => record.slug === cleanName || record.name === cleanName,
    );
  }

  async saveSkill(
    userId: string,
    input: { readonly name: string; readonly description: string; readonly content: string },
  ): Promise<SkillRecord> {
    validateUserIdSegment(userId);
    const cleanName = validateSkillNameInput(input.name);
    const slug = slugifySkillName(cleanName);
    const description = input.description.trim();
    const relativePath = `skills/${slug}/SKILL.md`;
    const { resolvedPath } = this.resolvePath(userId, relativePath);

    const fileContent = [
      '---',
      `name: ${formatYamlScalar(cleanName)}`,
      `description: ${formatYamlScalar(description)}`,
      '---',
      input.content,
    ].join('\n');

    await fs.mkdir(path.dirname(resolvedPath), { recursive: true });
    await fs.writeFile(resolvedPath, fileContent, { encoding: 'utf8', mode: 0o600 });
    const stat = await fs.stat(resolvedPath);
    const parsed = parseSkillMarkdown(fileContent, slug);

    return {
      name: parsed.name,
      description: parsed.description,
      source: 'hub',
      relativePath,
      tokenCount: estimateTokens(parsed.body),
      content: fileContent,
      updatedAt: stat.mtime.toISOString(),
    };
  }

  async deleteSkill(userId: string, slugOrName: string): Promise<boolean> {
    validateUserIdSegment(userId);
    const cleanInput = validateSkillNameInput(slugOrName);
    const records = await this.#readAllHubSkills(userId);
    const matched = records.find(
      (record) => record.slug === cleanInput || record.name === cleanInput,
    );
    if (!matched) {
      return false;
    }
    const { resolvedPath } = this.resolvePath(userId, `skills/${matched.slug}/SKILL.md`);
    const skillDir = path.dirname(resolvedPath);
    try {
      const lstat = await fs.lstat(skillDir);
      if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
        throw new KnowledgePathError('Target is not a regular skill directory.');
      }
      await fs.rm(skillDir, { recursive: true, force: true });
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return false;
      }
      throw err;
    }
  }

  async #readAllHubSkills(
    userId: string,
  ): Promise<Array<SkillRecord & { readonly slug: string }>> {
    validateUserIdSegment(userId);
    const skillsDir = path.resolve(this.#dataDir, 'knowledge', userId, 'skills');
    let entries;
    try {
      entries = await fs.readdir(skillsDir, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return [];
      }
      throw err;
    }

    const results: Array<SkillRecord & { readonly slug: string }> = [];
    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) {
        continue;
      }
      const slug = entry.name;
      const relativePath = `skills/${slug}/SKILL.md`;
      const { resolvedPath } = this.resolvePath(userId, relativePath);
      try {
        const lstat = await fs.lstat(resolvedPath);
        if (lstat.isSymbolicLink() || !lstat.isFile()) {
          continue;
        }
        const raw = await fs.readFile(resolvedPath, 'utf8');
        const parsed = parseSkillMarkdown(raw, slug);
        results.push({
          slug,
          name: parsed.name,
          description: parsed.description,
          source: 'hub',
          relativePath,
          tokenCount: estimateTokens(parsed.body),
          content: raw,
          updatedAt: lstat.mtime.toISOString(),
        });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          continue;
        }
        throw err;
      }
    }

    return results;
  }

  async listLessons(
    userId: string,
    filters: { readonly scope?: string | undefined; readonly status?: LessonStatus | undefined } = {},
  ): Promise<LessonRecord[]> {
    validateUserIdSegment(userId);
    const userRoot = path.resolve(this.#dataDir, 'knowledge', userId);
    const mdFiles = await this.#walkMarkdownFiles(userRoot);
    const lessons: LessonRecord[] = [];
    for (const entry of mdFiles) {
      const parsed = parseLessonMarkdown(entry.content, entry.relativePath);
      if (!parsed) {
        continue;
      }
      if (filters.scope && parsed.scope !== filters.scope) {
        continue;
      }
      if (filters.status && parsed.status !== filters.status) {
        continue;
      }
      lessons.push(parsed);
    }
    return lessons.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getLesson(userId: string, id: string): Promise<LessonRecord | undefined> {
    const lessons = await this.listLessons(userId);
    return lessons.find((l) => l.id === id || l.relativePath === id);
  }

  async proposeLesson(
    userId: string,
    input: {
      readonly scope: string;
      readonly slug?: string | undefined;
      readonly title: string;
      readonly rule: string;
      readonly createdFromRun?: string | null | undefined;
    },
  ): Promise<LessonRecord> {
    const parsedScope = parseScope(input.scope);
    const title = input.title.trim();
    const rule = input.rule.trim();
    if (!title || !rule) {
      throw new KnowledgePathError('Lesson title and rule are required.');
    }

    const baseSlug = slugifySegment(input.slug ?? title, 'lesson');
    const existing = await this.listLessons(userId, { scope: parsedScope.scope });
    const normTitle = title.toLowerCase();
    const normRule = rule.toLowerCase();

    for (const item of existing) {
      const sameIdentity =
        item.slug === baseSlug ||
        item.title.trim().toLowerCase() === normTitle ||
        item.rule.trim().toLowerCase() === normRule;
      if (!sameIdentity) {
        continue;
      }
      if (item.status === 'reverted') {
        throw new StoreConflictError(
          `Refusing to silently re-propose reverted lesson '${item.title}'. Use retry to re-test it.`,
          409,
        );
      }
      throw new StoreConflictError(
        `Lesson '${item.title}' already exists in scope '${parsedScope.scope}'.`,
        409,
      );
    }

    const relativePath = [...parsedScope.lessonDirSegments, `${baseSlug}.md`].join('/');
    const { resolvedPath } = this.resolvePath(userId, relativePath);
    const now = new Date().toISOString();
    const tokenCost = estimateTokens(`- ${title}: ${rule}`);
    const record: LessonRecord = {
      id: `lsn_${crypto.randomUUID()}`,
      scope: parsedScope.scope,
      scopeKind: parsedScope.scopeKind,
      scopeLabel: parsedScope.scopeLabel,
      slug: baseSlug,
      title,
      rule,
      status: 'proposed',
      createdFromRun: input.createdFromRun ?? null,
      updatedAt: now,
      tokenCost,
      metrics: defaultMetrics(),
      relativePath,
    };

    await fs.mkdir(path.dirname(resolvedPath), { recursive: true });
    await fs.writeFile(resolvedPath, serializeLessonMarkdown(record), {
      encoding: 'utf8',
      mode: 0o600,
    });
    return record;
  }

  async mutateLesson(
    userId: string,
    id: string,
    input: MutateLessonInput,
  ): Promise<LessonRecord> {
    const existing = await this.getLesson(userId, id);
    if (!existing) {
      throw new StoreNotFoundError('Lesson not found.');
    }

    let next: LessonRecord = {
      ...existing,
      metrics: { ...existing.metrics },
      updatedAt: new Date().toISOString(),
    };

    if (input.action === 'test') {
      next = { ...next, status: 'testing' };
    } else if (input.action === 'stop') {
      next = { ...next, status: 'proposed' };
    } else if (input.action === 'revert') {
      next = { ...next, status: 'reverted' };
    } else if (input.action === 'retry') {
      next = {
        ...next,
        status: 'testing',
        metrics: defaultMetrics(),
      };
    }

    if (input.trial) {
      const m = { ...next.metrics };
      if ('arm' in input.trial) {
        if (input.trial.arm === 'baseline') {
          const updated = updatePassRate(m.baselineRuns, m.baselinePassRate, input.trial.passed);
          m.baselineRuns = updated.runs;
          m.baselinePassRate = updated.rate;
        } else {
          const updated = updatePassRate(
            m.withLessonRuns,
            m.withLessonPassRate,
            input.trial.passed,
          );
          m.withLessonRuns = updated.runs;
          m.withLessonPassRate = updated.rate;
        }
      } else {
        const prevPairedCount = Math.min(m.baselineRuns, m.withLessonRuns);
        const base = updatePassRate(m.baselineRuns, m.baselinePassRate, input.trial.baselinePassed);
        const withL = updatePassRate(
          m.withLessonRuns,
          m.withLessonPassRate,
          input.trial.withLessonPassed,
        );
        m.baselineRuns = base.runs;
        m.baselinePassRate = base.rate;
        m.withLessonRuns = withL.runs;
        m.withLessonPassRate = withL.rate;
        m.medianDurationDeltaPct = updateRunningDeltaPct(
          prevPairedCount,
          m.medianDurationDeltaPct,
          input.trial.baselineDurationMs,
          input.trial.withLessonDurationMs,
        );
        m.medianCostDeltaPct = updateRunningDeltaPct(
          prevPairedCount,
          m.medianCostDeltaPct,
          input.trial.baselineCostUsd,
          input.trial.withLessonCostUsd,
        );
      }
      next = { ...next, metrics: m };

      // Auto-evaluate evidence once >= 5 paired baseline and with-lesson trials have run.
      if (
        next.status === 'testing' &&
        next.metrics.withLessonRuns >= MIN_TRIAL_RUNS_FOR_PROMOTION &&
        next.metrics.baselineRuns >= MIN_TRIAL_RUNS_FOR_PROMOTION
      ) {
        const withRate = next.metrics.withLessonPassRate ?? 0;
        const baseRate = next.metrics.baselinePassRate ?? 0;
        const speedOrCostImproved =
          (next.metrics.medianDurationDeltaPct !== null &&
            next.metrics.medianDurationDeltaPct < 0) ||
          (next.metrics.medianCostDeltaPct !== null && next.metrics.medianCostDeltaPct < 0);

        if (withRate < baseRate) {
          next = { ...next, status: 'reverted' };
        } else if (withRate > baseRate || speedOrCostImproved) {
          next = { ...next, status: 'proven' };
        }
      }
    }

    if (input.action === 'promote') {
      if (!input.force) {
        if (
          next.metrics.withLessonRuns < MIN_TRIAL_RUNS_FOR_PROMOTION ||
          next.metrics.baselineRuns < MIN_TRIAL_RUNS_FOR_PROMOTION
        ) {
          throw new StoreConflictError(
            `Cannot promote lesson without >= ${MIN_TRIAL_RUNS_FOR_PROMOTION} baseline and >= ${MIN_TRIAL_RUNS_FOR_PROMOTION} with-lesson runs (pass force=true to override).`,
            409,
          );
        }
        const withRate = next.metrics.withLessonPassRate ?? 0;
        const baseRate = next.metrics.baselinePassRate ?? 0;
        if (withRate < baseRate) {
          throw new StoreConflictError(
            'Cannot promote lesson because with-lesson pass rate regressed below baseline.',
            409,
          );
        }
      }
      next = { ...next, status: 'proven' };
    }

    if (input.action === 'promote_scope') {
      if (next.status !== 'proven' && !input.force) {
        throw new StoreConflictError(
          'Only proven lessons can be promoted to a wider scope.',
          409,
        );
      }
      if (!input.targetScope) {
        throw new KnowledgePathError('targetScope is required for promote_scope.');
      }
      const target = parseScope(input.targetScope);
      if (target.scopeKind !== 'global' && target.scopeKind !== 'domain') {
        throw new KnowledgePathError(
          'Lessons can only be promoted to global or domain/<name> scope.',
        );
      }
      const nextRelativePath = [...target.lessonDirSegments, `${next.slug}.md`].join('/');
      const { resolvedPath: oldPath } = this.resolvePath(userId, existing.relativePath);
      const { resolvedPath: newPath } = this.resolvePath(userId, nextRelativePath);

      next = {
        ...next,
        scope: target.scope,
        scopeKind: target.scopeKind,
        scopeLabel: target.scopeLabel,
        relativePath: nextRelativePath,
      };

      await fs.mkdir(path.dirname(newPath), { recursive: true });
      await fs.writeFile(newPath, serializeLessonMarkdown(next), {
        encoding: 'utf8',
        mode: 0o600,
      });
      if (oldPath !== newPath) {
        await fs.unlink(oldPath).catch(() => undefined);
      }
      return next;
    }

    const { resolvedPath } = this.resolvePath(userId, next.relativePath);
    await fs.mkdir(path.dirname(resolvedPath), { recursive: true });
    await fs.writeFile(resolvedPath, serializeLessonMarkdown(next), {
      encoding: 'utf8',
      mode: 0o600,
    });
    return next;
  }

  /**
   * Composes a deterministic, timestamp-free prompt block for KV cache preservation.
   * Narrowest scope wins (`app > project > domain > global`) under a strict 500-token lesson cap.
   */
  async composeKnowledgeContext(
    userId: string,
    input: ComposeKnowledgeContextInput,
  ): Promise<ComposedKnowledgeContext> {
    const sections: string[] = [];

    const prefsRaw = await this.readFile(userId, 'me/preferences.md');
    if (prefsRaw && prefsRaw.trim().length > 0) {
      const cappedPrefs = capTextToTokenBudget(prefsRaw, USER_PREFERENCES_TOKEN_LIMIT);
      if (cappedPrefs) {
        sections.push(`## User Preferences\n${cappedPrefs}`);
      }
    }

    const projectSlug = input.projectSlug ? slugifySegment(input.projectSlug, '') : '';
    if (projectSlug) {
      const scopeRaw = await this.readFile(userId, `project/${projectSlug}/scope.md`);
      if (scopeRaw && scopeRaw.trim().length > 0) {
        sections.push(`## Project Scope\n${scopeRaw.trim()}`);
      }

      if (BRAND_TASK_TYPES.has(input.taskType.trim().toLowerCase())) {
        const brandRaw = await this.readFile(userId, `project/${projectSlug}/brand.md`);
        if (brandRaw && brandRaw.trim().length > 0) {
          sections.push(`## Brand Guidelines\n${brandRaw.trim()}`);
        }
      }
    }

    const appScope = input.appSlug ? `app/${slugifySegment(input.appSlug, '')}` : undefined;
    const projectScope = projectSlug ? `project/${projectSlug}` : undefined;
    const domainScope = input.domain ? `domain/${slugifySegment(input.domain, '')}` : undefined;

    const allLessons = await this.listLessons(userId);
    const eligible = allLessons.filter((lesson) => {
      if (lesson.status !== 'proven' && lesson.status !== 'testing') {
        return false;
      }
      if (lesson.scopeKind === 'app') {
        return appScope !== undefined && lesson.scope === appScope;
      }
      if (lesson.scopeKind === 'project') {
        return projectScope !== undefined && lesson.scope === projectScope;
      }
      if (lesson.scopeKind === 'domain') {
        return domainScope !== undefined && lesson.scope === domainScope;
      }
      return lesson.scopeKind === 'global' || lesson.scopeKind === 'me';
    });

    const scopePriority = (kind: KnowledgeScopeKind): number => {
      switch (kind) {
        case 'app':
          return 0;
        case 'project':
          return 1;
        case 'domain':
          return 2;
        case 'global':
          return 3;
        case 'me':
          return 4;
      }
    };

    // Deterministic sort: narrowest scope first, proven before testing, then slug/id.
    eligible.sort((a, b) => {
      const scopeDiff = scopePriority(a.scopeKind) - scopePriority(b.scopeKind);
      if (scopeDiff !== 0) {
        return scopeDiff;
      }
      if (a.status !== b.status) {
        return a.status === 'proven' ? -1 : 1;
      }
      const slugDiff = a.slug.localeCompare(b.slug);
      if (slugDiff !== 0) {
        return slugDiff;
      }
      return a.id.localeCompare(b.id);
    });

    const lessonsApplied: string[] = [];
    const lessonLines: string[] = [];
    let lessonTokensUsed = 0;

    for (const lesson of eligible) {
      const line = `- [${lesson.scope}] ${lesson.title}: ${lesson.rule.trim()}`;
      const cost = lesson.tokenCost > 0 ? lesson.tokenCost : estimateTokens(line);
      if (lessonTokensUsed + cost > LESSON_CONTEXT_TOKEN_LIMIT) {
        continue;
      }
      lessonTokensUsed += cost;
      lessonsApplied.push(lesson.id);
      lessonLines.push(line);
    }

    if (lessonLines.length > 0) {
      sections.push(`## Applied Lessons\n${lessonLines.join('\n')}`);
    }

    return {
      promptBlock: sections.join('\n\n'),
      lessonsApplied,
      lessonTokensUsed,
    };
  }

  async #walkMarkdownFiles(
    userRoot: string,
  ): Promise<Array<{ readonly relativePath: string; readonly content: string; readonly updatedAt: string }>> {
    const results: Array<{
      readonly relativePath: string;
      readonly content: string;
      readonly updatedAt: string;
    }> = [];

    const walk = async (dir: string): Promise<void> => {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          return;
        }
        throw err;
      }
      for (const entry of entries) {
        if (entry.isSymbolicLink()) {
          continue;
        }
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(fullPath);
        } else if (entry.isFile() && entry.name.endsWith('.md')) {
          const [content, stat] = await Promise.all([
            fs.readFile(fullPath, 'utf8'),
            fs.stat(fullPath),
          ]);
          const relativePath = path.relative(userRoot, fullPath).replace(/\\/g, '/');
          results.push({
            relativePath,
            content,
            updatedAt: stat.mtime.toISOString(),
          });
        }
      }
    };

    await walk(userRoot);
    return results;
  }
}
