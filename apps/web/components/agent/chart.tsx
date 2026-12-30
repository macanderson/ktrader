"use client"

import type { Chart, Hue } from "@ktrader/capabilities/chart"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { ChartTable, Legend } from "@ktrader/ui/kit/plot"
import { cn } from "@ktrader/ui/lib/utils"
import { useTheme } from "next-themes"
import * as React from "react"

import { momentWords, readAt, tableOf } from "@/lib/agent/chart-words"

const MARKS: Record<Exclude<Hue, "sign">, string> = {
  main: "bg-foreground",
  kalshi: "bg-market",
  "line-1": "bg-line-1",
  "line-2": "bg-line-2",
  "line-3": "bg-line-3",
  "line-4": "bg-line-4",
}

const Mark = ({ hue }: { hue: Hue }) =>
  hue === "sign" ? (
    <span className="flex gap-0.5">
      <span className="h-2.5 w-1.5 border border-up-mark" />
      <span className="h-2.5 w-1.5 bg-down-mark" />
    </span>
  ) : (
    <span className={cn("h-0.5 w-3.5", MARKS[hue])} />
  )

/** A chart that the agent was asked for, with the values under the pointer above it and its numbers below. */
export function AgentChart({ chart }: { chart: Chart }) {
  const { resolvedTheme } = useTheme()
  const container = React.useRef<HTMLDivElement>(null)
  const [ready, setReady] = React.useState(false)
  const [readTs, setReadTs] = React.useState<number | null>(null)
  const { title, note, panes, sources, ts } = chart

  // Drawn again for another theme: a canvas has no idea of the page's colours.
  React.useEffect(() => {
    const element = container.current
    if (!element) return
    let left = false
    let remove: (() => void) | null = null
    void import("@/lib/agent/chart").then(({ drawChart }) => {
      if (left) return
      remove = drawChart(element, chart, setReadTs)
      setReady(true)
    })
    return () => {
      left = true
      remove?.()
      setReadTs(null)
    }
  }, [chart, resolvedTheme])

  const table = React.useMemo(() => tableOf(chart), [chart])
  return (
    <figure className="min-w-0 rounded-xl border bg-card p-3 sm:p-4">
      <figcaption>
        <div className="flex flex-wrap items-baseline justify-between gap-x-4">
          <span className="font-medium">{title}</span>
          <span className="figure text-xs text-muted-foreground">
            {readTs === null ? `Read ${momentWords(ts)}` : momentWords(readTs)}
          </span>
        </div>
        {note !== null && (
          <span className="mt-0.5 block text-ui text-muted-foreground">
            {note}
          </span>
        )}
      </figcaption>
      {panes.map(({ unit, series }, index) => (
        <Legend
          // The panes of a chart never change places.
          key={index}
          className="mt-2 tabular-nums"
          items={series.map((one) => ({
            label: `${one.label} ${readAt(one, unit, readTs)}`,
            mark: <Mark hue={one.hue} />,
          }))}
        />
      ))}
      <div
        className={cn(
          "relative mt-2",
          ["h-64", "h-64", "h-80", "h-96"][panes.length] ?? "h-96"
        )}
      >
        <div
          ref={container}
          aria-hidden="true"
          className="h-full touch-pan-y figure"
        />
        {!ready && <Skeleton className="absolute inset-0 rounded-lg" />}
      </div>
      <p className="mt-2 text-2xs text-muted-foreground">
        {sources.join(" ")}{" "}
        <a
          href="https://www.tradingview.com/"
          target="_blank"
          rel="noopener noreferrer"
          className="relative rounded-sm whitespace-nowrap underline after:absolute after:-inset-x-2 after:-inset-y-1.5 hover:text-foreground"
        >
          Chart by TradingView
        </a>
      </p>
      <ChartTable caption={title} head={table.head} rows={table.rows} />
    </figure>
  )
}
