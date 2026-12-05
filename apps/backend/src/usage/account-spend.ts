import { monthStart } from './accounting.js'
import type { AccountSpend } from './accounting.js'
import type { UsageRepository } from './usage-repository.js'

/**
 * What each provider account has been charged this month, for the screen that lists them.
 *
 * The account is a column of the ledger rather than something derived from a model, so this is a query over the calls
 * that already happened: an account that was removed keeps its spend under no name, and one that never ran says nothing
 * at all — the callers fill in the accounts they know, and the ones the ledger has no row for stay at zero.
 */
export interface AccountSpendApi {
  /** The current month, counted from the first instant of it. */
  accounts(): Promise<readonly AccountSpend[]>
}

export interface AccountSpendApiOptions {
  readonly ownerId: string
  readonly usage: UsageRepository
  /** The clock the month is measured on, so a test is not at the mercy of the wall clock. */
  readonly now?: (() => Date) | undefined
}

export const createAccountSpendApi = (options: AccountSpendApiOptions): AccountSpendApi => {
  const now = options.now ?? ((): Date => new Date())

  return {
    async accounts() {
      return await options.usage.accountSpend(options.ownerId, monthStart(now()))
    },
  }
}
