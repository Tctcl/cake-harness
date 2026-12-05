import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type { ChatThread } from '../../lib/chat-api.ts'
import type { ThreadSnapshot } from '../../lib/chat-store.ts'
import { useThreadSnapshot } from '../../lib/use-thread-snapshot.ts'
import type {
  InsightsAgentSpend,
  InsightsModelSpend,
  InsightsToolTime,
  ThreadInsights,
} from '../../lib/insights-api.ts'
import { readInsights } from '../../lib/insights-api.ts'
import {
  count,
  fraction,
  formatDuration,
  formatMoney,
  formatShare,
  formatTokens,
} from '../../lib/insights-format.ts'
import { SEGMENT_CLASS, SEGMENT_LABEL } from '../../lib/insights-categories.ts'
import { cn } from '../../lib/utils.ts'
import { InfoSection, SectionRule } from './info-section.tsx'
import { ActivityLanes, ContextChart, CostCurve, Meter, TokenMixBar } from './insights-charts.tsx'

/**
 * The conversation's context and budget, as one tab.
 *
 * Everything is derived server-side from the durable transcript; this component only reads the answer, draws it, and
 * asks again when a run ends. That is the one moment the figures move, and the transcript stream already says when it
 * happens, so no polling enters the picture.
 */

/** Whether a run is in flight: a partial answer, a tool round, a compaction, or a sub agent still working. */
function isRunning(snapshot: ThreadSnapshot): boolean {
  const { live, delegations } = snapshot

  return (
    live.blocks.length > 0 ||
    live.tools.some((tool) => tool.status !== 'done') ||
    live.turns > 0 ||
    live.compacting > 0 ||
    delegations.some((delegation) => delegation.status === 'running')
  )
}

const failureMessage = (failure: unknown): string =>
  failure instanceof Error ? failure.message : 'the insights failed to load'

/** A labelled figure in the summary row. */
function Stat({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-[10px] tracking-wide text-muted-foreground uppercase">{label}</dt>
      <dd className="text-sm tabular-nums">
        {value}
        {detail === undefined ? null : <span className="ml-1 text-[10px] text-muted-foreground">{detail}</span>}
      </dd>
    </div>
  )
}

/** A name, its value, and a bar of its share: the shape every split in the budget section takes. */
function ShareRow({
  name,
  value,
  detail,
  share,
  className,
}: {
  name: string
  value: string
  detail: string
  share: number
  className: string
}) {
  return (
    <li className="flex flex-col gap-1">
      <div className="flex items-baseline justify-between gap-2 text-[11px]">
        <span className="min-w-0 truncate" title={name}>
          {name}
        </span>
        <span className="shrink-0 text-muted-foreground tabular-nums">
          {value} · {detail}
        </span>
      </div>
      <div className="h-1 w-full overflow-hidden rounded-full bg-secondary">
        <div className={cn('h-full rounded-full', className)} style={{ width: `${Math.max(share, 0) * 100}%` }} />
      </div>
    </li>
  )
}

function SpendList({ rows }: { rows: readonly (InsightsModelSpend | InsightsAgentSpend)[] }) {
  const total = rows.reduce((sum, row) => sum + row.cost, 0)
  // Cost is the point of the section, but a conversation on a free model still spent tokens, so the bar falls back.
  const whole =
    total > 0 ? total : rows.reduce((sum, row) => sum + row.input + row.output + row.cacheRead + row.cacheWrite, 0)

  return (
    <ul className="flex flex-col gap-1.5">
      {rows.map((row) => {
        const amount = total > 0 ? row.cost : row.input + row.output + row.cacheRead + row.cacheWrite

        return (
          <ShareRow
            key={'model' in row ? `${row.provider}/${row.model}` : row.id}
            name={'model' in row ? `${row.provider}/${row.model}` : row.name}
            value={total > 0 ? formatMoney(row.cost) : formatTokens(amount)}
            detail={`${count(row.calls)} ${row.calls === 1 ? 'call' : 'calls'}`}
            share={fraction(amount, whole)}
            className={'model' in row ? 'bg-chart-1' : row.kind === 'main' ? 'bg-chart-2' : 'bg-chart-4'}
          />
        )
      })}
    </ul>
  )
}

/** The tools grouped by what they do, for the "By type" view of the time list. */
function groupByCategory(tools: readonly InsightsToolTime[]): InsightsToolTime[] {
  const byCategory = new Map<InsightsToolTime['category'], { totalMs: number; calls: number }>()

  for (const tool of tools) {
    const known = byCategory.get(tool.category) ?? { totalMs: 0, calls: 0 }
    byCategory.set(tool.category, { totalMs: known.totalMs + tool.totalMs, calls: known.calls + tool.calls })
  }

  return [...byCategory.entries()]
    .map(([category, sums]) => ({
      name: SEGMENT_LABEL[category],
      category,
      totalMs: sums.totalMs,
      calls: sums.calls,
      averageMs: sums.calls === 0 ? 0 : Math.round(sums.totalMs / sums.calls),
    }))
    .sort((left, right) => right.totalMs - left.totalMs)
}

function ToolTimes({ tools }: { tools: readonly InsightsToolTime[] }) {
  const [byType, setByType] = useState(false)
  if (tools.length === 0) return <p className="text-xs text-muted-foreground">No tool has recorded its time yet.</p>

  const rows = byType ? groupByCategory(tools) : tools
  const slowest = Math.max(...rows.map((row) => row.totalMs), 1)

  return (
    <div className="flex flex-col gap-2" data-testid="tool-times">
      <fieldset className="m-0 flex items-center gap-1 border-0 p-0">
        <legend className="sr-only">Group tool time</legend>
        {[false, true].map((grouped) => (
          <button
            key={String(grouped)}
            type="button"
            aria-pressed={byType === grouped}
            className={cn(
              'rounded px-1.5 py-0.5 text-[11px]',
              byType === grouped
                ? 'bg-secondary text-secondary-foreground'
                : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground',
            )}
            onClick={() => setByType(grouped)}
          >
            {grouped ? 'By type' : 'All tools'}
          </button>
        ))}
      </fieldset>

      <ul className="flex flex-col gap-1.5">
        {rows.map((row) => (
          <li key={`${row.category}-${row.name}`} className="flex flex-col gap-1">
            <div className="flex items-baseline justify-between gap-2 text-[11px]">
              <span className="flex min-w-0 items-center gap-1">
                <span className={cn('size-1.5 shrink-0 rounded-full', SEGMENT_CLASS[row.category])} />
                <span className="truncate" title={row.name}>
                  {row.name}
                </span>
              </span>
              <span className="shrink-0 text-muted-foreground tabular-nums">{formatDuration(row.totalMs)}</span>
            </div>
            <div className="h-1 w-full overflow-hidden rounded-full bg-secondary">
              <div
                className={cn('h-full rounded-full', SEGMENT_CLASS[row.category])}
                style={{ width: `${fraction(row.totalMs, slowest) * 100}%` }}
              />
            </div>
            <p className="text-[10px] text-muted-foreground">
              {count(row.calls)} {row.calls === 1 ? 'call' : 'calls'} · {formatDuration(row.averageMs)} average
            </p>
          </li>
        ))}
      </ul>
    </div>
  )
}

function FillingContext({ context }: { context: Exclude<ThreadInsights['context'], null> }) {
  const { prompt } = context
  const promptRows = [
    { name: 'System prompt', tokens: prompt.system },
    { name: 'Tool definitions', tokens: prompt.tools },
    { name: 'Reminders', tokens: prompt.reminders },
  ]
  const biggest = Math.max(
    ...context.contributions.map((row) => row.tokens),
    ...promptRows.map((row) => row.tokens),
    1,
  )

  return (
    <div className="flex flex-col gap-2">
      {context.contributions.length === 0 ? (
        <p className="text-xs text-muted-foreground">No tool result is in the context right now.</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {context.contributions.map((row, index) => (
            <li key={`${row.name}-${index}`} className="flex flex-col gap-1">
              <div className="flex items-baseline justify-between gap-2 text-[11px]">
                <span className="min-w-0 truncate">
                  <span className="text-muted-foreground">{row.name}</span> {row.label}
                </span>
                <span className="shrink-0 text-muted-foreground tabular-nums">
                  ≈{formatTokens(row.tokens)} · {formatShare(row.share)}
                </span>
              </div>
              <div className="h-1 w-full overflow-hidden rounded-full bg-secondary">
                <div
                  className="h-full rounded-full bg-chart-4"
                  style={{ width: `${fraction(row.tokens, biggest) * 100}%` }}
                />
              </div>
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-col gap-1 border-t border-border pt-2">
        {promptRows.map((row) => (
          <div key={row.name} className="flex items-baseline justify-between gap-2 text-[11px]">
            <span className="text-muted-foreground">{row.name}</span>
            <span className="tabular-nums">
              ≈{formatTokens(row.tokens)}
              <span className="ml-1 text-muted-foreground">
                {formatShare(fraction(row.tokens, context.tokens))}
              </span>
            </span>
          </div>
        ))}
      </div>
      <p className="text-[10px] text-muted-foreground">
        Tool results are estimated from their characters at four per token; the figures above are shares of the context as
        it stands.
      </p>
    </div>
  )
}

/**
 * The payload drawn, and nothing else: it is memoised on the payload object, which only a landed read replaces, so a
 * transcript frame the tab is not waiting on re-renders the panel around the charts without touching them.
 */
const InsightsBody = memo(function InsightsBody({ insights }: { insights: ThreadInsights }) {
  const mainLaneId = insights.lanes.find((lane) => lane.kind === 'main')?.id ?? 'main'
  const calls = useMemo(
    () => insights.calls.filter((call) => call.laneId === mainLaneId),
    [insights.calls, mainLaneId],
  )
  const context = insights.context

  return (
    <div className="flex flex-col gap-3">
      <InfoSection title="Summary">
        <dl className="grid grid-cols-2 gap-x-3 gap-y-2" data-testid="insights-summary">
          <div className="col-span-2 flex flex-col gap-1">
            <dt className="text-[10px] tracking-wide text-muted-foreground uppercase">Context now</dt>
            <dd className="text-sm tabular-nums" data-testid="context-now">
              {context === null
                ? 'Not run yet'
                : context.window === null
                  ? `${formatTokens(context.tokens)} tokens`
                  : `${formatTokens(context.tokens)} / ${formatTokens(context.window)} (${formatShare(context.share)})`}
            </dd>
            {context === null || context.window === null ? null : (
              <Meter
                share={context.share}
                label={`Context is ${formatShare(context.share)} of the window, ${formatTokens(context.tokens)} of ${formatTokens(context.window)} tokens`}
              />
            )}
          </div>
          <Stat label="Total cost" value={formatMoney(insights.totals.cost)} />
          <Stat label="Model calls" value={count(insights.totals.calls)} />
          <Stat
            label="Cache hit rate"
            value={formatShare(insights.totals.cacheHitRate)}
            detail="of prompted"
          />
        </dl>
      </InfoSection>

      <SectionRule />

      <InfoSection title="Context">
        <ContextChart
          calls={calls}
          compactionShare={context?.compactionShare ?? null}
          compactions={insights.compactions}
        />
      </InfoSection>

      <SectionRule />

      <InfoSection title="Activity">
        <ActivityLanes lanes={insights.lanes} />
      </InfoSection>

      <SectionRule />

      <InfoSection title="Budget">
        <CostCurve calls={insights.calls} />
        <div className="flex flex-col gap-1">
          <p className="text-[10px] tracking-wide text-muted-foreground uppercase">By model</p>
          <SpendList rows={insights.models} />
        </div>
        <div className="flex flex-col gap-1">
          <p className="text-[10px] tracking-wide text-muted-foreground uppercase">By agent</p>
          <SpendList rows={insights.agents} />
        </div>
        <div className="flex flex-col gap-1">
          <p className="text-[10px] tracking-wide text-muted-foreground uppercase">Tokens</p>
          <TokenMixBar totals={insights.totals} />
        </div>
      </InfoSection>

      <SectionRule />

      <InfoSection title="Filling the context">
        {context === null ? (
          <p className="text-xs text-muted-foreground">Not run yet: there is no context to fill.</p>
        ) : (
          <FillingContext context={context} />
        )}
      </InfoSection>

      <SectionRule />

      <InfoSection title="Time by tool" startClosed>
        <ToolTimes tools={insights.tools} />
      </InfoSection>

      {insights.truncated ? (
        <p className="text-[10px] text-muted-foreground">
          This conversation is long: the oldest entries were left unread, so the figures above start part-way in.
        </p>
      ) : null}
    </div>
  )
})

/** The Insights tab: what the open conversation carries in its context, and what it has spent getting there. */
export function InsightsPanel({ thread }: { thread: ChatThread | null }) {
  const threadId = thread?.id ?? null
  const snapshot = useThreadSnapshot(threadId)
  // Both are stamped with the conversation they belong to: a new one must not read under the previous one's numbers.
  const [loaded, setLoaded] = useState<{ readonly threadId: string; readonly insights: ThreadInsights } | null>(null)
  const [failure, setFailure] = useState<{ readonly threadId: string; readonly message: string } | null>(null)
  const [nonce, setNonce] = useState(0)

  const running = isRunning(snapshot)
  const wasRunning = useRef(running)

  const read = useCallback((id: string, cancelled: () => boolean) => {
    void readInsights(id).then(
      (next) => {
        if (cancelled()) return
        setLoaded({ threadId: id, insights: next })
        setFailure(null)
      },
      (error: unknown) => {
        if (cancelled()) return
        setFailure({ threadId: id, message: failureMessage(error) })
      },
    )
  }, [])

  // On open, and again when the reader asks for a retry.
  useEffect(() => {
    if (threadId === null) return

    let cancelled = false
    read(threadId, () => cancelled)

    return () => {
      cancelled = true
    }
  }, [threadId, nonce, read])

  // A run that ends is the only moment these figures move, so the tab reads again right then and never polls.
  useEffect(() => {
    const finished = wasRunning.current && !running
    wasRunning.current = running
    if (!finished || threadId === null) return

    let cancelled = false
    read(threadId, () => cancelled)

    return () => {
      cancelled = true
    }
  }, [running, threadId, read])

  const insights = loaded !== null && loaded.threadId === threadId ? loaded.insights : null
  const error = failure !== null && failure.threadId === threadId ? failure.message : null

  if (thread === null) return <p className="px-2 text-xs text-muted-foreground">No conversation selected.</p>

  if (error !== null) {
    return (
      <div className="flex flex-col gap-2 px-2">
        <p
          role="alert"
          className="text-xs text-destructive"
        >
          {error}
        </p>
        <button
          type="button"
          className="self-start rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-accent-foreground"
          onClick={() => setNonce((value) => value + 1)}
        >
          Try again
        </button>
      </div>
    )
  }

  if (insights === null) {
    return (
      <output className="block px-2 text-xs text-muted-foreground">Reading the conversation…</output>
    )
  }

  if (insights.totals.calls === 0) {
    return (
      <output className="flex flex-col gap-2">
        <span className="text-sm">No model calls yet</span>
        <span className="text-xs text-muted-foreground">
          Send a message: this tab then shows how full the context is, what the tools put in it, and what the conversation
          has cost.
        </span>
      </output>
    )
  }

  return <InsightsBody insights={insights} />
}
