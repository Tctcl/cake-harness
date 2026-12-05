import { defineConfig, mergeConfig } from 'vitest/config'

import base from '@cake-harness/vitest-config/base'

// The Postgres-backed suites take their database from `src/test/postgres/`: a global setup migrates one template per run
// and every case copies it, which is milliseconds instead of a replay of every migration. Without `DATABASE_URL` the
// setup does nothing and those suites skip themselves.
//
// The 15 s ceiling stays. The Postgres work now fits the default: no case waits for a migration replay or for the
// checkpoint a drop forces. What does not fit is everything else sharing a machine that is running several suites at
// once — the source-wide scans, for one, measured over 5 s beside a worker that was copying databases — and a ceiling
// costs a run that never reaches it nothing.
export default mergeConfig(
  base,
  defineConfig({
    test: {
      globalSetup: './src/test/postgres/setup.ts',
      testTimeout: 15_000,
    },
  }),
)
