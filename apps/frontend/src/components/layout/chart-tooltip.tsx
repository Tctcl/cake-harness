import type { ReactNode } from 'react'

/**
 * A chart's readout, drawn over it rather than beside it.
 *
 * A tooltip that takes part in the layout changes the chart's height when it appears, which moves the point under the
 * cursor, which closes it again — the flicker this replaces. So the box is absolutely positioned inside the chart's own
 * `relative` container, never receives the pointer, and has a bounded width. It also never leaves the panel: its
 * horizontal anchor is a share of the plot and the shift is the same share of its own width, so at either edge it ends
 * up flush with that edge instead of hanging over it.
 */
export function ChartTooltip({ at, children }: { at: { readonly x: number; readonly y: number }; children: ReactNode }) {
  const x = Math.min(Math.max(at.x, 0), 1)
  const y = Math.min(Math.max(at.y, 0), 1)
  // Above the anchor unless there is no room: a point high on the plot gets its box underneath instead of outside.
  const above = y >= 0.4
  const vertical = above ? 'calc(-100% - 6px)' : '6px'

  return (
    <div
      data-testid="chart-tooltip"
      role="presentation"
      className="pointer-events-none absolute z-10 max-w-[min(100%,15rem)] rounded-md border border-border bg-popover px-1.5 py-1 text-popover-foreground shadow-sm"
      style={{ left: `${x * 100}%`, top: `${y * 100}%`, transform: `translate(${-x * 100}%, ${vertical})` }}
    >
      {children}
    </div>
  )
}
