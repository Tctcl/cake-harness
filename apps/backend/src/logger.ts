import type { Config } from './config.js'

/** What the backend writes outside a request. Fastify keeps the HTTP log; this carries everything that outlives one. */
export interface Logger {
  warn(fields: Record<string, unknown>, message: string): void
  error(fields: Record<string, unknown>, message: string): void
}

// The levels pino accepts, in its order, so a collector reads these lines and Fastify's the same way.
const THRESHOLDS = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
  silent: Number.POSITIVE_INFINITY,
} as const

type Level = keyof typeof THRESHOLDS

const thresholdOf = (level: string): number => (level in THRESHOLDS ? THRESHOLDS[level as Level] : THRESHOLDS.info)

/**
 * One JSON object per line on stderr, which is where a container's log stream already carries the server's output. The
 * agent is a long-running process and its failures happen between requests, so they need somewhere to go that is not a
 * response: this is that place.
 */
export const createLogger = (level: string): Logger => {
  const floor = thresholdOf(level)

  const write = (name: 'warn' | 'error', fields: Record<string, unknown>, message: string): void => {
    if (THRESHOLDS[name] < floor) return

    console.error(JSON.stringify({ level: name, time: new Date().toISOString(), ...fields, msg: message }))
  }

  return {
    warn: (fields, message) => write('warn', fields, message),
    error: (fields, message) => write('error', fields, message),
  }
}

/** No output at all, which is what a test run wants. */
export const silentLogger: Logger = {
  warn: () => undefined,
  error: () => undefined,
}

/** The process logger a config asks for, silent under test so a suite's output stays its own. */
export const loggerFor = (config: Config): Logger =>
  config.nodeEnv === 'test' ? silentLogger : createLogger(config.logLevel)
