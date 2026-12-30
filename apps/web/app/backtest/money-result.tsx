import type { AccountMonth, AccountResult } from "@ktrader/core"
import {
  DIRECTION_TEXT,
  directionOf,
  DirectionMark,
} from "@ktrader/ui/kit/direction"
import { EquityChart } from "@ktrader/ui/kit/equity-chart"
import { Panel } from "@ktrader/ui/kit/panel"
import { StatRow, StatTile } from "@ktrader/ui/kit/stat-tile"
import {
  dayOfYear,
  dollars,
  percent,
  plainDollars,
  signedPlainDollars,
} from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"

import { type Column, DataTable } from "@/components/data-table"
import type { StrategyName } from "@/lib/backtest/results"
import {
  limitsWords,
  monthlyProfit,
  profitOf,
  rangeWords,
  sizingWords,
  tradesADay,
} from "@/lib/backtest/results"

/** "2026-10" as "Oct 2026", without a time zone moving it into another month. */
export const monthName = (month: string): string => {
  const [year = 0, number = 1] = month.split("-").map(Number)
  return `${dayOfYear(Date.UTC(year, number - 1, 15)).slice(0, 3)} ${year}`
}

/** Which strategy the numbers below belong to, and what can be done with it. */
export function StrategyHeading({
  strategy: { title, note },
  links,
}: {
  strategy: StrategyName
  /** Buttons and links about this strategy: assign it to a bot, see its other results. */
  links?: React.ReactNode
}) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 lg:col-span-full">
      <div className="min-w-0">
        <p className="eyebrow text-sm text-muted-foreground">Results of</p>
        <h2 className="mt-1 text-2xl headline">{title}</h2>
        <p className="mt-0.5 text-ui text-muted-foreground">{note}</p>
      </div>
      {links && <div className="flex flex-wrap gap-3">{links}</div>}
    </header>
  )
}

/** What the starting money became, as large as it can be. */
export function MoneyHero({
  account,
  isSure,
}: {
  account: AccountResult
  /** Whether the sum may carry its colour. Green would promise more than a lucky run can keep. */
  isSure: boolean
}) {
  const { settings, end, days } = account
  const profit = profitOf(account)
  const direction = isSure ? directionOf(profit) : null
  return (
    <div>
      <p className="eyebrow text-sm">{plainDollars(settings.start)} became</p>
      <p
        className={cn(
          "mt-4 flex items-baseline gap-2.5 text-[clamp(2.75rem,13cqi,4.5rem)] leading-none display",
          direction && DIRECTION_TEXT[direction]
        )}
      >
        {direction && (
          <DirectionMark direction={direction} className="size-[0.4em]" />
        )}
        <span>{plainDollars(end)}</span>
      </p>
      <p className="mt-3 text-muted-foreground">
        {signedPlainDollars(profit)} after fees in{" "}
        {days.toLocaleString("en-US")} {days === 1 ? "day" : "days"}, with{" "}
        {sizingWords(settings)} in each trade
      </p>
    </div>
  )
}

export function MoneyTiles({ account }: { account: AccountResult }) {
  const { monthlyGrowth, worstFall, worstFallShare, trades, days, fees } =
    account
  const profit = profitOf(account)
  const monthly = monthlyProfit(account)
  return (
    <StatRow>
      <StatTile
        label="Profit"
        value={signedPlainDollars(profit)}
        direction={directionOf(profit)}
        note={`After ${plainDollars(fees)} in fees`}
      />
      <StatTile
        label="Average month"
        value={monthly === null ? null : signedPlainDollars(monthly)}
        direction={directionOf(monthly ?? 0)}
        note={
          monthlyGrowth === null
            ? "One day is too short for a month"
            : `${monthlyGrowth < 0 ? "Shrinking" : "Growing"} ${percent(Math.abs(monthlyGrowth), Math.abs(monthlyGrowth) < 0.1 ? 1 : 0)} a month`
        }
      />
      <StatTile
        label="Deepest fall"
        value={signedPlainDollars(-worstFall)}
        note={`${percent(worstFallShare)} below its highest point until then`}
      />
      <StatTile
        label="Trades"
        value={trades.toLocaleString("en-US")}
        note={tradesADay(trades, days) ?? undefined}
      />
    </StatRow>
  )
}

/** How sure the end is, and what the account could not buy. */
export function MoneyNotes({ account }: { account: AccountResult }) {
  const limits = limitsWords(account)
  return (
    <div className="grid max-w-[70ch] gap-2 text-ui">
      <p>
        {account.trades === 0
          ? "The rule traded, but with these sizes the account never did. Pick another size of each trade to see what the rule makes of this money."
          : rangeWords(account.range, account.tradingDays)}
      </p>
      {limits.map((text) => (
        <p key={text} className="text-muted-foreground">
          {text}
        </p>
      ))}
    </div>
  )
}

const signedShare = (share: number): string => {
  const text = percent(share, Math.abs(share) < 0.1 ? 1 : 0)
  return share > 0 && /[1-9]/.test(text) ? `+${text}` : text
}

const MONTH_COLUMNS: Column<AccountMonth>[] = [
  { head: "Month", cell: ({ month }) => monthName(month) },
  {
    head: "Began with",
    numeric: true,
    cell: ({ start }) => dollars(start),
    wideOnly: true,
  },
  {
    head: "Made",
    numeric: true,
    cell: ({ start, end }) => (
      <>
        <span
          className={cn(
            "font-medium",
            DIRECTION_TEXT[directionOf(end - start)]
          )}
        >
          {signedPlainDollars(end - start)}
        </span>
        {start > 0 && (
          <span className="block text-xs text-muted-foreground">
            {signedShare((end - start) / start)}
          </span>
        )}
      </>
    ),
  },
  { head: "Ended with", numeric: true, cell: ({ end }) => dollars(end) },
  {
    head: "Trades",
    numeric: true,
    cell: ({ trades }) => trades.toLocaleString("en-US"),
  },
]

/** The worth of the account over time, and month by month. */
export function MoneyOverTime({
  account: { settings, curve, byMonth },
  period,
}: {
  account: AccountResult
  /** The data and its days, in words. */
  period: string
}) {
  const label = "What the account was worth"
  return (
    <>
      <Panel
        title={label}
        description={`${period}. The dashed line is the ${plainDollars(settings.start)} it started with.`}
      >
        <EquityChart
          label={label}
          start={settings.start}
          points={curve.map(({ ts, worth }) => ({
            ts,
            pnl: worth - settings.start,
          }))}
        />
      </Panel>
      {byMonth.length > 0 && (
        <Panel title="Month by month" description="After fees">
          <DataTable
            caption="The account month by month"
            columns={MONTH_COLUMNS}
            rows={byMonth}
            keyOf={({ month }) => month}
          />
        </Panel>
      )}
    </>
  )
}
