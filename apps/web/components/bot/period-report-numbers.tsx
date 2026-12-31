"use client"

import { newYorkDayStart } from "@ktrader/core/time"
import { factsOf } from "@ktrader/kalshi/contract-kinds"
import { directionOf } from "@ktrader/ui/kit/direction"
import { EquityChart } from "@ktrader/ui/kit/equity-chart"
import { StatRow, StatTile } from "@ktrader/ui/kit/stat-tile"
import { dayWithin, percent } from "@ktrader/ui/lib/format"
import * as React from "react"

import type { PeriodReport } from "@/app/bot/api"
import { legName } from "@/app/bot/plan-words"
import { paidDollars, signedPaidDollars } from "@/app/bot/small-money"
import { resultWords } from "@/app/bot/turn-words"
import { contractName } from "@/app/trading/contracts"
import { DataTable } from "@/components/data-table"
import { Money } from "@/components/money"
import {
  count,
  Groups,
  known,
  MODE_NOTE,
  SIDE_ROWS,
  WinBar,
} from "@/components/views/bot-record"

/** Late in a day, and never on the next one: in spring one day has 23 hours. */
const LATE = 22 * 3_600_000

/** Midnight in New York at the start of a day like "2026-12-30". Noon in UTC is on the same day there. */
const startOf = (day: string): number =>
  newYorkDayStart(Date.parse(`${day}T12:00:00Z`))

/** The sums, the days and the parts of a report with at least one trade. */
export function ReportNumbers({ report }: { report: PeriodReport }) {
  const { mode, trades, days, parts, fall } = report
  const [first] = days
  const last = days.at(-1)
  if (!first || !last) return null
  const dayOf = dayWithin(startOf(last.day) - startOf(first.day))
  return (
    <>
      <StatRow>
        <StatTile
          size="large"
          label="Profit"
          value={signedPaidDollars(trades.net)}
          direction={directionOf(trades.net)}
          note={`After fees, ${MODE_NOTE[mode]}`}
        />
        <StatTile
          size="large"
          label="Win rate"
          value={known(trades.winRate, (rate) => percent(rate, 1))}
          note={known(
            trades.neededWinRate,
            (rate) => `Breaks even at ${percent(rate, 1)}`
          )}
        />
        <StatTile
          size="large"
          label="Trades"
          value={count(trades.settled)}
          note={resultWords(trades.waiting)}
        />
        <StatTile
          size="large"
          label="Largest fall"
          value={fall === null ? "None" : paidDollars(fall.amount)}
          note={
            fall &&
            (fall.fromTs === null
              ? `From the start to ${dayOf(fall.toTs)}`
              : dayOf(fall.fromTs) === dayOf(fall.toTs)
                ? `On ${dayOf(fall.toTs)}`
                : `${dayOf(fall.fromTs)} to ${dayOf(fall.toTs)}`)
          }
          explain="The most that the profit fell from a high before it reached a new one."
        />
        <StatTile size="large" label="Fees" value={paidDollars(trades.fees)} />
      </StatRow>
      <WinBar trades={trades} />
      {/* Over fewer days the chart would name hours, and the table says it all. */}
      {days.length > 2 && (
        <EquityChart
          points={[
            { ts: startOf(first.day), pnl: 0 },
            // What the profit was at the end of each day.
            ...days.map(({ day, soFar }) => ({
              ts: startOf(day) + LATE,
              pnl: soFar,
            })),
          ]}
          label="Profit up to the end of each day"
          table={false}
        />
      )}
      <div className="grid gap-x-10 gap-y-7 lg:grid-cols-2">
        <Section title="Each day">
          <div className="max-h-96 overflow-y-auto">
            <DataTable
              caption="Results by day"
              rows={days.toReversed()}
              keyOf={({ day }) => day}
              columns={[
                {
                  head: "Day",
                  cell: ({ day }) => (
                    <span className="whitespace-nowrap">
                      {dayOf(startOf(day))}
                    </span>
                  ),
                },
                {
                  head: "Trades",
                  numeric: true,
                  cell: (one) => count(one.trades),
                },
                {
                  head: "Won",
                  numeric: true,
                  wideOnly: true,
                  cell: ({ wins }) => count(wins),
                },
                {
                  head: "Lost",
                  numeric: true,
                  wideOnly: true,
                  cell: ({ losses }) => count(losses),
                },
                {
                  head: "Profit",
                  numeric: true,
                  cell: ({ net }) => <Money amount={net} />,
                },
                {
                  head: "So far",
                  numeric: true,
                  cell: ({ soFar }) => <Money amount={soFar} />,
                },
              ]}
            />
          </div>
        </Section>
        <Section title="Each strategy">
          <DataTable
            caption="Results by strategy"
            rows={parts}
            keyOf={({ strategy, series }) => `${strategy ?? ""} ${series}`}
            columns={[
              {
                head: "Strategy",
                cell: ({ rule, series }) => (
                  <>
                    <span className="block font-medium">
                      {rule ? legName(rule) : "Not known"}
                    </span>
                    <span className="block text-xs font-normal text-muted-foreground">
                      {contractName(factsOf(series))}
                    </span>
                  </>
                ),
              },
              {
                head: "Trades",
                numeric: true,
                cell: (part) => count(part.trades),
              },
              {
                head: "Win rate",
                numeric: true,
                cell: ({ winRate }) =>
                  known(winRate, (rate) => percent(rate, 1)),
              },
              {
                head: "Profit",
                numeric: true,
                cell: ({ net }) => <Money amount={net} />,
              },
            ]}
          />
        </Section>
        {trades.settled > 0 && (
          <Section title="YES against NO">
            <Groups
              caption="Results of the report by side"
              head="Side"
              rows={SIDE_ROWS.map(({ key, name }) => ({
                key,
                name,
                group: trades.bySide[key],
              }))}
            />
          </Section>
        )}
      </div>
    </>
  )
}

function Section({
  title,
  children,
}: {
  title: string
  children: React.ReactNode
}) {
  return (
    <section className="grid min-w-0 content-start gap-3 border-t pt-5">
      <h3 className="font-medium">{title}</h3>
      {children}
    </section>
  )
}
