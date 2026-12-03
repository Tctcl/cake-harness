import type { Context } from '@earendil-works/chord/context'
import type { ConversationId } from '@earendil-works/pi-durable'

import type { EnvironmentTarget } from './execution-env.js'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'

/**
 * What the workspace container can do, as one probe answers it. An agent otherwise discovers all of this by failing:
 * whether there is a network, whether `sudo` needs a password, which toolchain is installed. Each of those costs a turn
 * and, worse, invites a wrong diagnosis from a silent success.
 */
export interface EnvironmentCapabilities {
  /** `/etc/os-release` PRETTY_NAME, or null when the file is unreadable or says something that is not an OS name. */
  readonly os: string | null
  /** The login shell's own name, e.g. `bash`. */
  readonly shell: string
  /** Whether an outbound TCP connection succeeded; null when the probe could not tell. */
  readonly network: boolean | null
  readonly sudo: 'without password' | 'needs a password' | 'unavailable'
  /**
   * Epoch ms at which the container booted, from its own `/proc/uptime` and the clock at the probe; null when the probe
   * could not read one. Absolute rather than a duration, so a cached manifest still dates the boot correctly, and it
   * drives both "up 3h" in the reminder and the "restored since your last message" comparison.
   */
  readonly bootedAt: number | null
  /** The tools of `CAPABILITY_TOOLS` that are on PATH. */
  readonly present: readonly string[]
  readonly absent: readonly string[]
}

/**
 * The tools Cake looks for. Not everything an agent might want — a container cannot enumerate its own usefulness — but the
 * ones a first attempt reaches for, so the reminder settles the common "is it installed" question before it is asked.
 */
export const CAPABILITY_TOOLS = [
  'git',
  'node',
  'pnpm',
  'python3',
  'pip3',
  'rg',
  'jq',
  'curl',
  'make',
  'gcc',
  'sudo',
  'apt-get',
] as const

/** Membership is what makes a `have=` line a tool Cake asked about, rather than a name the container chose. */
const CAPABILITY_TOOL_NAMES: ReadonlySet<string> = new Set(CAPABILITY_TOOLS)

/** How much of an os-release name reaches the reminder: a distro and a release, not a paragraph. */
const OS_LIMIT = 80

/** What a PRETTY_NAME is made of. Anything else is not an OS name, and the reminder says nothing rather than print it. */
const OS_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._~()/+-]*$/

/** A shell as `basename` printed it: short, no path, no sentence. */
const SHELL_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,19}$/

/** A whole number of seconds, and never `0`: an unreadable `/proc/uptime` must not read as "booted just now". */
const UPTIME_SECONDS = /^[1-9]\d*$/

/**
 * One command, one round trip, no dependency: the whole manifest is printed as `key=value` lines and parsed here. The
 * network check is a bash `/dev/tcp` connect with a short timeout, so it needs nothing installed either.
 */
const PROBE = [
  '. /etc/os-release 2>/dev/null; printf "os=%s\\n" "${PRETTY_NAME:-}"',
  'printf "shell=%s\\n" "$(basename "${SHELL:-sh}")"',
  'printf "uptime=%s\\n" "$(cut -d. -f1 /proc/uptime 2>/dev/null)"',
  'if command -v sudo >/dev/null 2>&1; then',
  '  if sudo -n true 2>/dev/null; then printf "sudo=nopasswd\\n"; else printf "sudo=password\\n"; fi',
  'else printf "sudo=absent\\n"; fi',
  'if command -v timeout >/dev/null 2>&1; then guard="timeout 3"; else guard=""; fi',
  'if $guard bash -c \'</dev/tcp/1.1.1.1/443\' 2>/dev/null; then printf "network=yes\\n"; else printf "network=no\\n"; fi',
  `for tool in ${CAPABILITY_TOOLS.join(' ')}; do`,
  '  if command -v "$tool" >/dev/null 2>&1; then printf "have=%s\\n" "$tool"; else printf "missing=%s\\n" "$tool"; fi',
  'done',
].join('\n')

/** The keys the probe is written to print. A line with any other key is not the container's answer and is ignored. */
const PROBE_KEYS: ReadonlySet<string> = new Set(['os', 'shell', 'uptime', 'sudo', 'network', 'have', 'missing'])

/**
 * A value the container printed, reduced to printable characters and bounded. The container is the thing being described
 * and, with `sudo`, can write its own `/etc/os-release`, so its output is untrusted text on its way into the model's
 * reminder: control bytes (escape sequences, a rewritten terminal) never survive this, and neither does length.
 */
const printable = (text: string, limit: number): string => {
  const kept = [...text]
    .filter((character) => {
      const code = character.codePointAt(0) ?? 0

      return code >= 0x20 && code !== 0x7f
    })
    .join('')
    .trim()

  return kept.length <= limit ? kept : kept.slice(0, limit).trimEnd()
}

const osOf = (value: string | undefined): string | null => {
  const name = printable(value ?? '', OS_LIMIT)

  return OS_NAME.test(name) ? name : null
}

const shellOf = (value: string | undefined): string =>
  value !== undefined && SHELL_NAME.test(value) ? value : 'sh'

const networkOf = (value: string | undefined): boolean | null =>
  value === 'yes' ? true : value === 'no' ? false : null

const sudoOf = (value: string | undefined): EnvironmentCapabilities['sudo'] =>
  value === 'nopasswd' ? 'without password' : value === 'password' ? 'needs a password' : 'unavailable'

/** The boot instant a duration implies, or null when the container could not say how long it has been up. */
const bootedAtOf = (value: string | undefined, now: number): number | null =>
  value !== undefined && UPTIME_SECONDS.test(value) ? now - Number(value) * 1000 : null

/**
 * Parse the probe's output. Exported for the test that pins the script's contract.
 *
 * Only the keys the probe prints are read, `have=`/`missing=` names must be tools Cake asked about, and every value is
 * bounded before it can reach the model: the container speaks here, and nothing it says is trusted further than that.
 *
 * `now` is the clock the probe ran on, and is required: it turns the uptime into an absolute boot instant, which is what
 * keeps a cached manifest honest, so it must not be filled in from a different clock than the one that read the answer.
 */
export const parseCapabilities = (output: string, now: number): EnvironmentCapabilities => {
  const values = new Map<string, string>()
  const tools = new Map<string, boolean>()

  for (const line of output.split('\n')) {
    const separator = line.indexOf('=')
    if (separator === -1) continue
    const key = line.slice(0, separator).trim()
    if (!PROBE_KEYS.has(key)) continue
    const value = line.slice(separator + 1).trim()

    if (key === 'have' || key === 'missing') {
      // The first answer wins, so a repeated name cannot flip a tool that is already known.
      if (CAPABILITY_TOOL_NAMES.has(value) && !tools.has(value)) tools.set(value, key === 'have')
      continue
    }
    if (!values.has(key)) values.set(key, value)
  }

  return {
    os: osOf(values.get('os')),
    shell: shellOf(values.get('shell')),
    network: networkOf(values.get('network')),
    sudo: sudoOf(values.get('sudo')),
    bootedAt: bootedAtOf(values.get('uptime'), now),
    present: CAPABILITY_TOOLS.filter((tool) => tools.get(tool) === true),
    absent: CAPABILITY_TOOLS.filter((tool) => tools.get(tool) === false),
  }
}

/**
 * What running the probe needs of an environment: where it works, and how to run one command there. Narrower than
 * `ExecutionEnv` on purpose, so a test can answer the probe without implementing filesystem and shell.
 */
export type ProbeEnvironment = Pick<ExecutionEnv, 'id' | 'cwd' | 'exec'>

/** Run the probe. A container that cannot answer is not an error: the manifest is then simply empty. */
export const readCapabilities = async (
  env: ProbeEnvironment,
  context: Context,
  now: number = Date.now(),
): Promise<EnvironmentCapabilities> => {
  const printed: string[] = []
  const result = await env.exec(['sh', '-c', PROBE], {
    cwd: env.cwd,
    timeout: 10,
    onOutput(text) {
      printed.push(text)
    },
  }, context)
  if (!result.ok) return parseCapabilities('', now)

  return parseCapabilities(printed.join(''), now)
}

/** How long one environment's answer is trusted before the next turn asks again; a package install shows up within this. */
const CACHE_TTL_MS = 60_000

export interface CapabilityManifests {
  /** The manifest for one conversation's environment, or undefined when it has none (General, or no thread yet). */
  of(conversationId: ConversationId, context: Context): Promise<EnvironmentCapabilities | undefined>
}

export interface CapabilityManifestOptions {
  /** Resolves a conversation's environment, as `HarnessOptions.env` does; undefined means the conversation has none. */
  readonly open: (target: EnvironmentTarget, context: Context) => Promise<ProbeEnvironment | undefined>
  readonly ttlMs?: number
  readonly now?: () => number
}

/**
 * How many environments' answers the process keeps. Nothing tells a cache that a workspace was deleted, so the map is
 * bounded rather than trusted to hold exactly the environments in use: the entry probed longest ago goes first.
 */
export const MAX_CACHED_MANIFESTS = 64

/**
 * Manifests for the life of the process, one per environment and refreshed on a short interval rather than per turn: a
 * probe is one exec, and a turn should not pay for it when nothing has changed.
 *
 * The freshness rule, shared with the restore line in the reminder: a manifest is a snapshot taken at the probe, and the
 * boot instant it carries is absolute, so an old entry still dates the boot correctly — a turn never claims a recreate
 * that did not happen, however stale the snapshot is. What the snapshot does not promise is being up to date: the tool
 * lists and the boot instant are at most one TTL old, so a recreate is noticed at the first probe after it, not before.
 */
export const createCapabilityManifests = (options: CapabilityManifestOptions): CapabilityManifests => {
  const now = options.now ?? Date.now
  const ttlMs = options.ttlMs ?? CACHE_TTL_MS
  const cached = new Map<string, { readonly at: number; readonly manifest: EnvironmentCapabilities }>()

  return {
    async of(conversationId, context) {
      const env = await options.open({ conversationId }, context)
      if (env === undefined) return undefined
      const remembered = cached.get(env.id)
      if (remembered !== undefined) {
        if (now() - remembered.at < ttlMs) return remembered.manifest
        // A stale entry is dropped before the probe, so an environment that never answers again does not keep it alive.
        cached.delete(env.id)
      }

      const probedAt = now()
      const manifest = await readCapabilities(env, context, probedAt)
      // Re-inserting makes this the newest entry, so the cap below drops the environment probed longest ago.
      cached.set(env.id, { at: probedAt, manifest })
      while (cached.size > MAX_CACHED_MANIFESTS) {
        const oldest = cached.keys().next()
        if (oldest.done === true) break
        cached.delete(oldest.value)
      }

      return manifest
    },
  }
}
