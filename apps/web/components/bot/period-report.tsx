"use client"

import { newYorkDay, newYorkDayStart } from "@ktrader/core/time"
import { choiceKey, isEveryContract } from "@ktrader/kalshi/contract-choice"
import { factsOf } from "@ktrader/kalshi/contract-kinds"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { directionOf } from "@ktrader/ui/kit/direction"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { EquityChart } from "@ktrader/ui/kit/equity-chart"
import { TextField } from "@ktrader/ui/kit/field"
import { Panel } from "@ktrader/ui/kit/panel"
import { Segmented } from "@ktrader/ui/kit/segmented"
import { StatRow, StatTile } from "@ktrader/ui/kit/stat-tile"
import { dayWithin, percent } from "@ktrader/ui/lib/format"
import { usePathname, useSearchParams } from "next/navigation"
import * as React from "react"

import { PATHS, type PeriodAnswer, type PeriodReport } from "@/app/bot/api"
import { legName } from "@/app/bot/plan-words"
import {
  askedDays,
  dayBefore,
  daysAddress,
  REPORT_DAYS,
  type ReportDays,
  type ReportPeriod,
  reportPeriod,
} from "@/app/bot/report-days"
import { withBot } from "@/app/bot/side"
import { paidDollars, signedPaidDollars } from "@/app/bot/small-money"
import { resultWords } from "@/app/bot/turn-words"
import { contractName } from "@/app/trading/contracts"
import {
  ContractChoiceBar,
  useContractChoice,
} from "@/components/contract-choice"
import { DataTable } from "@/components/data-table"
import { Problems } from "@/components/held-back"
import { Money } from "@/components/money"
import {
  count,
  Groups,
  known,
  MODE_NOTE,
  SIDE_ROWS,
  WinBar,
} from "@/components/views/bot-record"
import { useLater } from "@/lib/fresh"

/** Late in a day, and never on the next one: in spring one day has 23 hours. */
const LATE = 22 * 3_600_000

/** Midnight in New York at the start of a day like "2026-12-30". Noon in UTC is on the same day there. */
const startOf = (day: string): number =>
  newYorkDayStart(Date.parse(`${day}T12:00:00Z`))

/**
 * What the trades of a bot made between two days that somebody chooses. The days and the
 * contracts stand in the address. Every number is the server's: `readPeriodReport`.
 */
export function PeriodReportPanel({ bot, now }: { bot: string; now: number }) {
  const path = usePathname()
  const search = useSearchParams()
  const [choice, setChoice] = useContractChoice()
  const [series, setSeries] = React.useState<readonly string[]>([])
  const period = reportPeriod(search.get("days"), now)
  const { from, to } = period
  // What the two fields begin with: the days that are shown.
  const shown = { from: from ?? dayBefore(now, 29), to: to ?? newYorkDay(now) }
  const setDays = (days: ReportDays, own: { from: string; to: string }): void =>
    window.history.replaceState(
      null,
      "",
      daysAddress(path, window.location.search, askedDays(days, own))
    )
  const asked = new URLSearchParams(choiceKey(choice))
  if (from !== null) asked.set("from", from)
  if (to !== null) asked.set("to", to)
  const query = asked.toString()
  const address = withBot(
    query === "" ? PATHS.report : `${PATHS.report}?${query}`,
    bot
  )
  return (
    <Panel
      title="Report"
      explain={
        <>
          <p>What the trades of all runs made between two days, after fees.</p>
          <p>
            A trade counts on the day in New York when the bot last bought or
            sold there, once its market has a result.
          </p>
        </>
      }
    >
      <div className="grid gap-4">
        <Segmented
          label="Days of the report"
          className="w-full sm:w-fit"
          value={period.days}
          onChange={(days) => {
            setDays(days, shown)
          }}
          segments={[...REPORT_DAYS]}
        />
        {period.days === "own" && (
          <OwnDays
            shown={shown}
            last={newYorkDay(now)}
            onDays={(own) => {
              setDays("own", own)
            }}
          />
        )}
        <ContractChoiceBar
          tickers={series}
          choice={choice}
          onChange={setChoice}
        />
        {!isBackwards(shown) && (
          <Report
            // It asks one address for as long as it lives.
            key={address}
            address={address}
            period={period}
            isPart={!isEveryContract(choice)}
            onSeries={setSeries}
          />
        )}
      </div>
    </Panel>
  )
}

const isBackwards = ({ from, to }: { from: string; to: string }): boolean =>
  from > to

/** The two days, both of them in the report. What is half typed stays here. */
function OwnDays({
  shown,
  last,
  onDays,
}: {
  shown: { from: string; to: string }
  /** Today. */
  last: string
  onDays: (days: { from: string; to: string }) => void
}) {
  const [typed, setTyped] = React.useState(shown)
  const type = (next: { from: string; to: string }): void => {
    setTyped(next)
    if (next.from !== "" && next.to !== "") onDays(next)
  }
  return (
    <div className="grid max-w-md grid-cols-2 gap-4">
      <TextField
        label="First day"
        type="date"
        value={typed.from}
        max={last}
        onChange={(from) => {
          type({ ...typed, from })
        }}
      />
      <TextField
        label="Last day"
        type="date"
        value={typed.to}
        max={last}
        error={
          isBackwards(shown)
            ? "It is before the first day. Pick a later one."
            : undefined
        }
        onChange={(to) => {
          type({ ...typed, to })
        }}
      />
    </div>
  )
}

function Report({
  address,
  period,
  isPart,
  onSeries,
}: {
  address: string
  period: ReportPeriod
  /** Whether only some contracts are chosen. */
  isPart: boolean
  onSeries: (series: readonly string[]) => void
}) {
  const { value: answer, problem } = useLater<PeriodAnswer>(address)
  const report = answer?.state === "ready" ? answer : null
  const series = report?.series
  React.useEffect(() => {
    if (series) onSeries(series)
  }, [series, onSeries])
  if (answer?.state === "no_database")
    return (
      <EmptyState
        size="small"
        title="The database is not connected"
        description="The report is counted from the trades in the database. Connect a Neon database to the project on Vercel, give the bot the same one, and deploy again."
      />
    )
  if (report === null)
    return answer === null && problem === null ? (
      <div role="status" aria-label="Loading the report">
        <Skeleton className="h-96 rounded-xl" />
      </div>
    ) : (
      <EmptyState
        size="small"
        title="The report could not be read"
        description={problem ?? "Load the page again in a moment."}
      />
    )
  const { trades } = report
  return (
    <>
      <Problems problems={problem === null ? [] : [problem]} />
      {trades.settled + trades.waiting === 0 ? (
        <EmptyState
          size="small"
          title="No trade in this time"
          description={
            isPart
              ? "The bot did not trade these contracts then. Choose other days or other contracts."
              : period.days === "all"
                ? "The report starts with the first trade."
                : "The bot did not trade on these days. Choose other days."
          }
        />
      ) : (
        <div className="grid gap-7 rounded-xl border bg-card p-5 md:p-7">
          <Numbers report={report} />
        </div>
      )}
    </>
  )
}

function Numbers({ report }: { report: PeriodReport }) {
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
