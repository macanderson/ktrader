"use client"

import type { Statement } from "@ktrader/core/records/statement"
import { DOLLAR } from "@ktrader/core/units"
import { DayBars } from "@ktrader/ui/kit/day-bars"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { EquityChart } from "@ktrader/ui/kit/equity-chart"
import { Panel } from "@ktrader/ui/kit/panel"
import type { EquityPoint } from "@ktrader/ui/lib/contract"
import { signedDollars } from "@ktrader/ui/lib/format"

import { noonOf } from "@/app/reports/words"

const DAY_MS = 86_400_000
const MINUTE = 60_000
/** More trades than this draw one point a day: a line has no more pixels to show them. */
const MOST_POINTS = 600

/** The profit after each trade, from nothing. With very many trades, after each day. */
function curveOf({ trades, days }: Statement): EquityPoint[] {
  const settled = trades.filter(({ pnl }) => pnl !== null)
  const [first] = settled
  if (!first) return []
  if (settled.length > MOST_POINTS)
    return [
      { ts: first.ts - MINUTE, pnl: 0 },
      ...days.map(({ day, soFar }) => ({ ts: noonOf(day), pnl: soFar })),
    ]
  let made = 0
  return [
    { ts: first.ts - MINUTE, pnl: 0 },
    ...settled.map(({ ts, pnl }) => ({ ts, pnl: (made += pnl ?? 0) })),
  ]
}

/** Every day of the period, also those without a trade, so that a bar stands where its day is. */
function everyDay({ period, days }: Statement) {
  const made = new Map(days.map(({ day, net }) => [day, net]))
  const all: { day: string; value: number }[] = []
  const end = Date.parse(`${period.to}T00:00:00Z`)
  for (
    let ts = Date.parse(`${period.from}T00:00:00Z`);
    ts <= end;
    ts += DAY_MS
  ) {
    const day = new Date(ts).toISOString().slice(0, 10)
    all.push({ day, value: made.get(day) ?? 0 })
  }
  return all
}

const NOTHING = (
  <EmptyState
    size="small"
    title="No trade with a result"
    description="Pick a longer time frame, or come back once a market has closed."
  />
)

/** The profit of the period as a line from nothing, and what each day added or took. */
export function Charts({ statement }: { statement: Statement }) {
  const curve = curveOf(statement)
  return (
    <div className="grid gap-x-12 gap-y-8 xl:grid-cols-2">
      <Panel
        title="Profit so far"
        explain="The profit after fees, trade by trade, from the first day of the time frame. The dashed line is where nothing was won or lost."
      >
        {curve.length === 0 ? NOTHING : <EquityChart points={curve} />}
      </Panel>
      <Panel
        title="Profit by day"
        explain="What the trades of each day made after fees. A trade counts on the day of its last fill, in New York time."
      >
        {curve.length === 0 ? (
          NOTHING
        ) : (
          <DayBars
            days={everyDay(statement)}
            label="Profit after fees by day"
            flat={DOLLAR}
            say={signedDollars}
            tick={(value) => signedDollars(value, 0)}
          />
        )}
      </Panel>
    </div>
  )
}
