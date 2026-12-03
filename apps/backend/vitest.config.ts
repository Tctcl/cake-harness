import { defineConfig, mergeConfig } from 'vitest/config'

import base from '@cake-harness/vitest-config/base'

// The Postgres-backed suites create a schema of their own and apply every migration before each case, which is fine on
// an idle server and several seconds on one that a worker beside them is also migrating against. The default 5 s limit
// then fails tests that pass, so the budget here is the same 15 s the React preset allows a slow first render.
export default mergeConfig(
  base,
  defineConfig({
    test: {
      testTimeout: 15_000,
    },
  }),
)
