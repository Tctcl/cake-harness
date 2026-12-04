import { formatTurnSpend } from '../../lib/usage-format.ts'
import type { TurnSpend as TurnSpendValue } from '../../lib/usage-format.ts'

/**
 * What one answer cost, under the answer.
 *
 * The numbers come with the message itself rather than from a second request: every assistant entry already carries the
 * usage its provider reported, so a long transcript stays one read. It is deliberately quiet — a reader who wants the
 * month opens the Usage tab, and this line only answers "what did that turn just cost me".
 */
export function TurnSpend({ spend }: { spend: TurnSpendValue }) {
  return (
    <p className="text-xs text-muted-foreground tabular-nums" aria-label="Tokens and cost of this turn">
      {formatTurnSpend(spend)}
    </p>
  )
}
