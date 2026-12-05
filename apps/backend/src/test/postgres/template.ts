import { randomUUID } from 'node:crypto'

/**
 * The naming scheme behind the Postgres test databases.
 *
 * A run makes one template database, migrates it once, and every case copies it, which is milliseconds instead of a
 * migration replay. All of them carry the prefix below so that a run which never reached its teardown can be recognised
 * and dropped by the next one; the timestamp in the name is the age that decision is made on.
 *
 * These are database names, not the table prefixes `createSchema` still takes: a suite that builds its own shape keeps
 * building it that way, in its own copy.
 */
const PREFIX = 'cake_t'

/** Names that would be a database of this scheme at all. */
const SCHEME = new RegExp(`^${PREFIX}_(\\d+)_(\\d+)_`)

/**
 * Identifies one run: its process and the millisecond it started. Both are in every database name it creates, so a
 * later run can tell an abandoned database from one a worker beside it is using.
 */
export const runIdOf = (startedAt: number = Date.now(), pid: number = process.pid): string => `${pid}_${startedAt}`

/** The key a run hands its workers through `provide`: `vitest`'s `inject` reads it back in `database.ts`. */
export const RUN_PROVIDE_KEY = 'cakeTestDatabaseRun' as const

/**
 * How many templates a run migrates once and then copies from, one per worker on average.
 *
 * A copy of a template holds it while it runs, so copies of one template queue behind each other: sixteen at once took a
 * second each against eighty milliseconds for one alone. A worker spreads the copies of its files over these, which is
 * why a run makes more than one.
 */
export const TEMPLATE_COUNT = 8

/** The database a run migrates once and then only copies from. Template 0 is the one the others are copied from. */
export const templateNameOf = (runId: string, index = 0): string => `${PREFIX}_${runId}_tpl${index}`

/** The template a worker copies from: its own process decides, so the workers of a run spread out. */
export const workerTemplateOf = (runId: string, pid: number = process.pid): string =>
  templateNameOf(runId, pid % TEMPLATE_COUNT)

/** One case's database: unique across the workers of a run, and recognisable as belonging to it. */
export const caseNameOf = (runId: string): string =>
  `${PREFIX}_${runId}_${randomUUID().replaceAll('-', '').slice(0, 8)}`

/** The connection string for one of this scheme's databases: the same server and credentials, another database. */
export const databaseUrlOf = (connectionString: string, name: string): string => {
  const target = new URL(connectionString)
  target.pathname = `/${name}`

  return target.toString()
}

/** Whether `name` is one of the databases the run `runId` created. */
export const belongsToRun = (name: string, runId: string): boolean => name.startsWith(`${PREFIX}_${runId}_`)

/**
 * The databases of runs that started more than `maxAgeMs` ago: leftovers of a run that died before its teardown, as
 * opposed to the databases of a run still in flight, whose names are younger than that.
 */
export const abandonedOf = (names: readonly string[], now: number, maxAgeMs: number): readonly string[] =>
  names.filter((name) => {
    const match = SCHEME.exec(name)
    if (match === null) return false
    const startedAt = Number(match[2])

    return Number.isFinite(startedAt) && now - startedAt > maxAgeMs
  })
