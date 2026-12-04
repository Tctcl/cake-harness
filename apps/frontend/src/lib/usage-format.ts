/**
 * How a spend is printed. The transcript line has to fit under an answer in a 360px panel, so a token count is
 * abbreviated as soon as it gains a digit nobody reads, and the dollars keep four decimals below a cent because that is
 * where a nearly free run and a free one differ.
 */

/** The spend a chat message carries about its own answer. */
export interface TurnSpend {
  readonly input: number
  readonly output: number
  readonly billedTokens: number
  readonly costUsd: number | null
}

/** `940`, `1.2k`, `26k`, `1.4M`: wide enough for a column, short enough for a line. */
export const formatTokens = (value: number): string => {
  const tokens = Math.round(value)
  if (tokens < 1_000) return String(tokens)
  if (tokens < 1_000_000) return `${(tokens / 1_000).toFixed(tokens < 10_000 ? 1 : 0)}k`

  return `${(tokens / 1_000_000).toFixed(1)}M`
}

/**
 * `$0.004`, `$1.25`, `$0`: below a cent four decimals are shown, with a trailing zero dropped so a tenth of a cent does
 * not read as one too. Above a cent the cents are enough to tell two months apart.
 */
export const formatCost = (value: number): string => {
  if (value === 0) return '$0'
  if (Math.abs(value) < 0.01) return `$${value.toFixed(4).replace(/0$/, '')}`

  return `$${value.toFixed(2)}`
}

/**
 * `1.2k in · 340 out · $0.004`, the line under an assistant turn. A model nothing can price says so instead of showing
 * `$0`, because the two are different facts about the month.
 */
export const formatTurnSpend = (spend: TurnSpend): string => {
  const cost = spend.costUsd === null ? 'unpriced' : formatCost(spend.costUsd)

  return `${formatTokens(spend.input)} in · ${formatTokens(spend.output)} out · ${cost}`
}

/** The window names a subscription plan meters, as a reader thinks of them. */
const METER_LABELS: Readonly<Record<string, string>> = {
  rolling: '5-hour',
  weekly: 'Weekly',
  monthly: 'Monthly',
}

/** `5-hour 30%`: one window of a plan. Never a dollar figure — the meter is a percentage of an allowance. */
export const formatMeter = (meter: string, percent: number): string =>
  `${METER_LABELS[meter] ?? meter} ${Math.round(percent)}%`

/**
 * `resets 2026-11-21 15:00 UTC`, from the endpoint's ISO string. UTC is written out rather than converted: a window
 * resets at one instant everywhere, and a panel that showed it in the reader's zone would look like a different reset.
 */
export const formatReset = (resetsAt: string | null): string | null =>
  resetsAt === null ? null : `resets ${resetsAt.slice(0, 16).replace('T', ' ')} UTC`

/** `$12.40 of $20.00`, or `1.2M of 2M tokens`: how a cap is written in a sentence. */
export const formatCap = (kind: 'usd' | 'tokens', used: number, limit: number): string =>
  kind === 'usd'
    ? `${formatCost(used)} of ${formatCost(limit)}`
    : `${formatTokens(used)} of ${formatTokens(limit)} tokens`
