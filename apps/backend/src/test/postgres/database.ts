import { Client } from 'pg'
import { inject } from 'vitest'

import type { CakeDatabase } from '../../storage/postgres/index.js'
import { openCakeDatabase } from '../../storage/postgres/index.js'
import { caseNameOf, databaseUrlOf, RUN_PROVIDE_KEY, workerTemplateOf } from './template.js'

declare module 'vitest' {
  export interface ProvidedContext {
    /** The run whose template the cases copy; `./setup.ts` provides it. */
    readonly [RUN_PROVIDE_KEY]: string
  }
}

/** One case's Postgres: a database of its own, copied from the run's migrated template. */
export interface TestDatabase {
  /** Cake's tables, migrated and empty. Nothing is shared with another case. */
  readonly database: CakeDatabase
  /** The same database as a connection string, for code a case boots from a URL instead of from a pool. */
  readonly url: string
  /** Closes the pool and schedules the database's drop; see `scheduleDrop`. */
  readonly dispose: () => Promise<void>
}

/** A case that reached for the helper without the variable would fail in a way that says nothing about the cause. */
const connectionStringOf = (): string => {
  const url = process.env['DATABASE_URL']
  if (url === undefined) {
    throw new Error('DATABASE_URL is not set: the Postgres suites report nothing without it and must not reach this')
  }

  return url
}

/**
 * Runs `work` on a connection of its own to the database in `DATABASE_URL`. An admin connection per call rather than per
 * case keeps nothing idle in a worker, where a client left open outlives the case that forgot it.
 */
const withAdmin = async <T>(work: (admin: Client) => Promise<T>): Promise<T> => {
  const admin = new Client({ connectionString: connectionStringOf() })
  await admin.connect()
  try {
    return await work(admin)
  } finally {
    await admin.end()
  }
}

/**
 * How many drops this worker runs at once.
 *
 * `DROP DATABASE` forces a checkpoint of the whole server, so it costs whatever else is being written: 25 ms on an idle
 * server and ten seconds beside a worker that is copying databases and running cases. A case must not pay that, so a
 * dispose closes its pool, schedules the drop and returns; the drops then run behind the worker's tests, two at a time.
 * A worker that exits with drops still queued leaves those databases to `./setup.ts`, which sweeps the run by name.
 */
const DROPS_IN_FLIGHT = 4

const queued: string[] = []
const running: Promise<void>[] = []

/**
 * Drops the database, giving up after a few tries. A busy server refuses a connection or a statement with errors that
 * say nothing about this database, and the run's teardown sweeps whatever is left, so the last failure is not reported.
 */
const dropDatabase = async (name: string): Promise<void> => {
  for (let attempt = 1; ; attempt++) {
    try {
      await withAdmin(async (admin) => {
        await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
      })
      return
    } catch (error) {
      if (attempt === 3) throw error
      await new Promise((resolve) => setTimeout(resolve, 250 * attempt))
    }
  }
}

const startDrop = (name: string): void => {
  const done: Promise<void> = dropDatabase(name)
    // A drop that fails is not the case's problem: `./setup.ts` sweeps the run's leftovers by name at teardown.
    .catch(() => undefined)
  running.push(done)
  void done.finally(() => {
    const index = running.indexOf(done)
    if (index >= 0) running.splice(index, 1)
    drain()
  })
}

const drain = (): void => {
  while (running.length < DROPS_IN_FLIGHT && queued.length > 0) {
    const name = queued.shift()
    if (name !== undefined) startDrop(name)
  }
}

/** Schedules a drop and returns at once: a case never waits for the checkpoint a drop has to force. */
const scheduleDrop = (name: string): void => {
  queued.push(name)
  drain()
}

/**
 * A fresh database for one case: a copy of the run's migrated template, which is milliseconds, opened without replaying
 * the migrations it already carries.
 */
export const openTestDatabase = async (options: { readonly max?: number } = {}): Promise<TestDatabase> => {
  const base = connectionStringOf()
  const run = inject(RUN_PROVIDE_KEY)
  const name = caseNameOf(run)
  await withAdmin(async (admin) => {
    await admin.query(`CREATE DATABASE "${name}" TEMPLATE "${workerTemplateOf(run)}"`)
  })

  const url = databaseUrlOf(base, name)
  const database = await openCakeDatabase(url, {
    ...(options.max === undefined ? {} : { max: options.max }),
    // The template is already migrated: this copy needs nothing applied to it.
    migrate: false,
  })

  return {
    database,
    url,
    dispose: async () => {
      await database.close()
      scheduleDrop(name)
    },
  }
}

/** Opens a case's database, hands it to `use`, and disposes of it whatever the case does. */
export const withTestDatabase = async <T>(
  use: (opened: TestDatabase) => Promise<T>,
  options: { readonly max?: number } = {},
): Promise<T> => {
  const opened = await openTestDatabase(options)
  try {
    return await use(opened)
  } finally {
    await opened.dispose()
  }
}
