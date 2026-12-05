import { AppError } from '../errors.js'
import type { UsageApi } from './api.js'
import { admitsTurn, describeBudget } from './budget.js'

/**
 * Whether a turn may start, in the one place that decides it.
 *
 * The check is a read of the month's spend and nothing else: a run already in flight is never aborted by a cap reached
 * while it works, because stopping it would still pay for what it used and lose what that bought. `override` is the
 * chat's "continue anyway": it admits this one turn and is not remembered, so the next message asks again.
 */
export const admitTurn = async (
  usage: UsageApi,
  /** The project the conversation is filed under; `null` spends against no cap at all. */
  projectId: string | null,
  override: boolean,
): Promise<void> => {
  const month = await usage.month(projectId)
  if (override || admitsTurn(month.assessment)) return

  throw new AppError(
    `this project has used its monthly budget (${describeBudget(month.assessment)}). Raise the cap in its Usage`
      + ' settings, or send this one message anyway.',
    { statusCode: 409, code: 'BUDGET_EXCEEDED' },
  )
}
