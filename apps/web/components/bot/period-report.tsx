"use client"

import { newYorkDay } from "@ktrader/core/time"
import { choiceKey, isEveryContract } from "@ktrader/kalshi/contract-choice"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { TextField } from "@ktrader/ui/kit/field"
import { Panel } from "@ktrader/ui/kit/panel"
import { Segmented } from "@ktrader/ui/kit/segmented"
import { usePathname, useSearchParams } from "next/navigation"
import * as React from "react"

import { PATHS, type PeriodAnswer } from "@/app/bot/api"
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
import {
  ContractChoiceBar,
  useContractChoice,
} from "@/components/contract-choice"
import { Problems } from "@/components/held-back"
import { useLater } from "@/lib/fresh"
import { ReportNumbers } from "@/components/bot/period-report-numbers"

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
          <ReportNumbers report={report} />
        </div>
      )}
    </>
  )
}
