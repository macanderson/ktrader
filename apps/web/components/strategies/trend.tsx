"use client"

import { NEW_WEEKS } from "@ktrader/core/strategy/trend"
import { Toggle } from "@ktrader/ui/components/toggle"
import { Explain } from "@ktrader/ui/kit/explain"
import { TrendWord } from "@ktrader/ui/kit/trend"
import { TrendChart } from "@ktrader/ui/kit/trend-chart"
import * as React from "react"

import type { StrategyRow } from "@/app/strategies/load"

import { trendsOf, trendWords } from "./trend-words"

const TITLE = "Is it improving?"

/** The weeks of one strategy as a chart, contract type by contract type: its test, and what each bot made. */
export function StrategyTrend({
  row: { coins, title },
  first,
}: {
  row: Pick<StrategyRow, "coins" | "title">
  /** The series that it opens with: the one that its line in the list is about. */
  first?: string
}) {
  const [picked, setPicked] = React.useState(first)
  const all = trendsOf(coins)
  const on = all.find(({ series }) => series === picked) ?? all[0]
  if (!on) return null
  return (
    <section aria-label={`${TITLE} ${title}`} className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <div className="flex items-center gap-1">
          <h3 className="font-medium">{TITLE}</h3>
          <Explain about={TITLE}>
            Each bar is what the test made on one contract that week, after
            fees. A strategy counts as improving when its last {NEW_WEEKS} weeks
            beat the weeks before by more than chance can explain.
          </Explain>
        </div>
        {on.trend && <TrendWord kind={on.trend.kind} />}
      </div>
      {all.length > 1 && (
        <div
          role="group"
          aria-label="Contract"
          className="-mx-4 flex gap-1.5 overflow-x-auto px-4 py-1 [scrollbar-width:none] md:mx-0 md:flex-wrap md:px-0"
        >
          {all.map(({ series, name }) => (
            <Toggle
              key={series}
              variant="outline"
              size="sm"
              pressed={series === on.series}
              onPressedChange={() => setPicked(series)}
              className="shrink-0 rounded-full px-3 touch-target aria-pressed:border-foreground aria-pressed:bg-foreground aria-pressed:text-background"
            >
              {name}
            </Toggle>
          ))}
        </div>
      )}
      {on.trend && (
        <p className="text-ui text-soft tabular-nums">{trendWords(on.trend)}</p>
      )}
      <TrendChart
        key={on.series}
        weeks={on.weeks}
        trend={on.trend}
        newest={NEW_WEEKS}
        bots={on.bots}
        label={`${title} on ${on.name}`}
      />
    </section>
  )
}
