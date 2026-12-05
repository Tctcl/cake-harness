import { Client } from 'pg'
import type { TestProject } from 'vitest/node'

import { openCakeDatabase } from '../../storage/postgres/index.js'
import {
  abandonedOf,
  belongsToRun,
  databaseUrlOf,
  runIdOf,
  RUN_PROVIDE_KEY,
  TEMPLATE_COUNT,
  templateNameOf,
} from './template.js'

/**
 * The Postgres test harness's global setup, wired from `vitest.config.ts`.
 *
 * Migrating a schema takes seconds and copying a migrated one takes milliseconds, so a run migrates once: this creates
 * a template database, applies every migration to it, closes the pool, and hands its name to the workers. Each case
 * then copies it — see `database.ts`.
 *
 * `DATABASE_URL` must name a database whose user may create databases. Without it every Postgres suite skips itself and
 * this does nothing.
 */
const run = runIdOf()

/** How long a database of a run that died may linger before the next run drops it. A run in flight is younger. */
const ABANDONED_AFTER_MS = 60 * 60 * 1000

const connect = async (connectionString: string): Promise<Client> => {
  const client = new Client({ connectionString })
  await client.connect()

  return client
}

/** Every database on the server this harness may touch: the template databases a fresh cluster starts with are not. */
const databaseNames = async (admin: Client): Promise<readonly string[]> => {
  const { rows } = await admin.query<{ datname: string }>(
    'SELECT datname FROM pg_database WHERE datistemplate IS FALSE',
  )

  return rows.map((row) => row.datname)
}

/**
 * Drops a database even when a case left a pool open on it. The name always comes from the scheme in `template.ts` or
 * from `pg_database`, never from a caller, so it needs no quoting of its own.
 */
const dropDatabase = async (admin: Client, name: string): Promise<void> => {
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
}

/**
 * Migrates one template and makes the rest copies of it, so the workers do not all copy from the same database: a copy
 * holds its template while it runs, and copies of one database queue behind each other. The migration is the expensive
 * part and happens once; the copies are milliseconds each.
 */
const createTemplates = async (admin: Client, base: string, migration: string): Promise<void> => {
  await admin.query(`CREATE DATABASE "${migration}"`)
  const database = await openCakeDatabase(databaseUrlOf(base, migration))
  await database.close()
  // Every `DROP DATABASE` forces a checkpoint, so flushing the migration's WAL here keeps the cost off whichever case
  // drops first. A role without `pg_checkpoint` cannot do it, and pays that case's way instead.
  await admin.query('CHECKPOINT').catch(() => undefined)
  for (let index = 1; index < TEMPLATE_COUNT; index++) {
    await admin.query(`CREATE DATABASE "${templateNameOf(run, index)}" TEMPLATE "${migration}"`)
  }
  // `CREATE DATABASE … TEMPLATE` refuses a template that other sessions are connected to.
  const templates = Array.from({ length: TEMPLATE_COUNT }, (_, index) => templateNameOf(run, index))
  await admin.query(
    'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = ANY($1) AND pid <> pg_backend_pid()',
    [templates],
  )
}

export const setup = async (project: TestProject): Promise<void> => {
  const base = process.env['DATABASE_URL']
  if (base === undefined) return

  const admin = await connect(base)
  try {
    await createTemplates(admin, base, templateNameOf(run))
  } finally {
    await admin.end()
  }
  project.provide(RUN_PROVIDE_KEY, run)
}

/**
 * Drops the template, and any case database this run left behind — a case that failed mid-way, or a worker that exited
 * before its own drops finished — then sweeps up the databases of runs that died before they got this far.
 */
export const teardown = async (): Promise<void> => {
  const base = process.env['DATABASE_URL']
  if (base === undefined) return

  const admin = await connect(base)
  const names = await databaseNames(admin)
  await admin.end()
  const doomed = new Set([
    ...names.filter((name) => belongsToRun(name, run)),
    ...abandonedOf(names, Date.now(), ABANDONED_AFTER_MS),
  ])
  await dropAll(base, [...doomed])
}

/**
 * Drops several databases at once. Each drop forces a server checkpoint, which is seconds on a machine whose disk is
 * busy, so the two hundred databases a run can hand to teardown would otherwise take minutes to drop one after another.
 */
const DROP_CONCURRENCY = 24

const dropAll = async (base: string, names: readonly string[]): Promise<void> => {
  if (names.length === 0) return
  const share = Math.ceil(names.length / DROP_CONCURRENCY)
  const chunks = Array.from({ length: DROP_CONCURRENCY }, (_, index) =>
    names.slice(index * share, (index + 1) * share),
  ).filter((chunk) => chunk.length > 0)

  await Promise.all(
    chunks.map(async (chunk) => {
      const admin = await connect(base)
      try {
        for (const name of chunk) await dropDatabase(admin, name)
      } finally {
        await admin.end()
      }
    }),
  )
}
