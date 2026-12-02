/**
 * How the Insights tab prints a number. The panel is 360px wide at its narrowest, so a token count is abbreviated once it
 * gains a digit nobody reads, and a cost keeps its cents only where they mean something.
 */

export const count = (value: number): string => Math.round(value).toLocaleString('en-US')

/** `26,000` below ten thousand, `26.0k` above it, `1.4M` past a million: the widths a 360px column can afford. */
export const formatTokens = (value: number): string => {
  const tokens = Math.round(value)
  if (tokens < 10_000) return count(tokens)
  if (tokens < 1_000_000) return `${(tokens / 1_000).toFixed(tokens < 100_000 ? 1 : 0)}k`

  return `${(tokens / 1_000_000).toFixed(1)}M`
}

/** Below a cent the cents are all there is to see, so four decimals show the difference between two nearly free runs. */
export const formatMoney = (value: number): string => {
  if (value === 0) return '$0'
  if (Math.abs(value) < 0.01) return `$${value.toFixed(4)}`

  return `$${value.toFixed(2)}`
}

/** A share as a whole percentage; `null` means the figure has no denominator, not that it is zero. */
export const formatShare = (share: number | null): string => (share === null ? '—' : `${Math.round(share * 100)}%`)

/** Tool time: milliseconds under a second, then seconds, then minutes and seconds. */
export const formatDuration = (milliseconds: number): string => {
  const ms = Math.max(0, milliseconds)
  if (ms < 1_000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1_000).toFixed(ms < 10_000 ? 1 : 0)}s`

  const minutes = Math.floor(ms / 60_000)
  const seconds = Math.round((ms % 60_000) / 1_000)

  return `${minutes}m ${String(seconds).padStart(2, '0')}s`
}

/** Wall-clock time of a call or segment, in the reader's own zone, without a date a conversation rarely spans. */
export const formatClock = (at: number): string =>
  new Date(at).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })

/** A fraction between two numbers, guarded: an empty series has no share rather than a division by zero. */
export const fraction = (part: number, whole: number): number => (whole <= 0 ? 0 : Math.min(Math.max(part / whole, 0), 1))
