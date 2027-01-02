"use client"

import type { Return } from "@ktrader/core/records/returns"
import { DOLLAR } from "@ktrader/core/units"
import { DayBars } from "@ktrader/ui/kit/day-bars"
import { DIRECTION_TEXT, directionOf } from "@ktrader/ui/kit/direction"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { EquityChart } from "@ktrader/ui/kit/equity-chart"
import { FeedDot } from "@ktrader/ui/kit/feed-badge"
import {
  dollars,
  percent,
  signedCompactDollars,
  signedDollars,
  timeOfDay,
} from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { ChevronRightIcon } from "lucide-react"
import Link from "next/link"
import * as React from "react"

import { type BotSide, botPath } from "@/app/bot/side"
import type { BotTrading } from "@/app/trading/model"
import { noonOf, type PulseSpan, type SpanPulse } from "@/app/trading/pulses"
import { PulseTiles } from "@/components/pulse-tiles"

/** The periods of the dashboard as the switch and the sentences name them. */
export const SPAN_WORDS: Record<PulseSpan, { label: string; these: string }> = {
  week: { label: "7 days", these: "the last 7 days" },
  month: { label: "30 days", these: "the last 30 days" },
  all: { label: "All time", these: "all this time" },
}

/** `pulse` is left out by a backend that is some minutes older than the page: `docs/web-on-aws.md`, "New versions". */
type Told = Omit<BotTrading, "pulse"> & Partial<Pick<BotTrading, "pulse">>

/**
 * One account of the dashboard: what it is worth and what its bots do, the numbers to
 * watch for the chosen period with their lines, and the profit of that period as it added
 * up and day by day. Real money and paper each get one, and nothing adds the two.
 */
export function AccountPulse({
  side,
  label,
  bot,
  span,
}: {
  side: BotSide
  label: string
  bot: Told
  span: PulseSpan
}) {
  const id = React.useId()
  const { pulse } = bot
  return (
    <section aria-labelledby={id} className="grid min-w-0 gap-4">
      <header className="flex flex-wrap items-end justify-between gap-x-10 gap-y-3">
        <div>
          <h2 id={id} className="text-xl headline">
            <Link
              href={botPath(side)}
              className="group inline-flex items-center touch-target hover:underline"
            >
              {label}
              <ChevronRightIcon
                aria-hidden="true"
                className="size-5 text-muted-foreground"
              />
            </Link>
          </h2>
          <p className="mt-0.5 flex items-center gap-1.5 text-ui text-muted-foreground">
            <FeedDot state={bot.dot} />
            {wordOf(bot)}
          </p>
        </div>
        <dl className="flex flex-wrap gap-x-8 gap-y-2 [&_dt]:eyebrow [&_dt]:text-muted-foreground">
          <div>
            <dt>Account</dt>
            <dd>
              <Worth bot={bot} />
            </dd>
          </div>
          <div>
            <dt>Today</dt>
            <dd>
              <Made of={bot.returns.today} />
            </dd>
          </div>
          <div>
            <dt>Open trades</dt>
            <dd className="text-xl display">{bot.open}</dd>
          </div>
        </dl>
      </header>
      {pulse === undefined ? (
        <EmptyState
          size="small"
          title="The charts are on their way"
          description="This page is newer than the server that it reads from. The server updates by itself, so load the page again in some minutes."
        />
      ) : (pulse.all.metrics.trades.value ?? 0) > 0 ? (
        <>
          <PulseTiles pulse={pulse[span]} />
          <Charts label={label} pulse={pulse[span]} span={span} />
        </>
      ) : (
        <EmptyState
          size="small"
          title="No trades yet"
          description="Once a trade has its result, its numbers and charts show up here."
        />
      )}
    </section>
  )
}

/** What one bot does, or how many of several trade. */
const wordOf = ({ word, bots = 1, trading = 0 }: Told): string =>
  bots === 1 ? word : `${trading} of ${bots} bots trade`

/** What the account is worth, as one number. An old one says from when it is. */
function Worth({ bot: { account } }: { bot: Pick<BotTrading, "account"> }) {
  const { total, ts, isOld } = account
  if (total === null)
    return (
      <span className="text-xl display text-faint">
        <span aria-hidden="true">–</span>
        <span className="sr-only">not known yet</span>
      </span>
    )
  return (
    <>
      <span
        className={cn(
          "block text-xl display",
          isOld && "text-muted-foreground"
        )}
      >
        {dollars(total)}
      </span>
      {isOld && ts !== null && (
        <span className="block text-2xs text-muted-foreground">
          at {timeOfDay(ts)}
        </span>
      )}
    </>
  )
}

/** Dollars, and beside them the share of what the contracts cost. */
function Made({ of: { trades, pnl, share } }: { of: Return }) {
  if (trades === 0)
    return (
      <span className="block pt-1 text-ui text-muted-foreground">
        No trades
      </span>
    )
  return (
    <span className="flex items-baseline gap-2">
      <span className={cn("text-xl display", DIRECTION_TEXT[directionOf(pnl)])}>
        {signedDollars(pnl)}
      </span>
      {share !== null && (
        <span className="text-xs text-muted-foreground tabular-nums">
          {share > 0 && "+"}
          {percent(share, 1)}
        </span>
      )}
    </span>
  )
}

/** The amounts beside the bars: whole dollars without cents, and thousands in short. */
const beside = (amount: number): string =>
  Math.abs(amount) >= 1_000 * DOLLAR
    ? signedCompactDollars(amount)
    : signedDollars(amount, amount % DOLLAR === 0 ? 0 : 2)

/** The profit of the period as it added up, and what each of its days made. Each chart has a scale of its own. */
function Charts({
  label,
  pulse: { made, metrics },
  span,
}: {
  label: string
  pulse: SpanPulse
  span: PulseSpan
}) {
  if (metrics.trades.value === 0)
    return (
      <p className="rounded-xl border border-dashed p-4 text-ui text-muted-foreground">
        No trade got its result in {SPAN_WORDS[span].these}.
      </p>
    )
  const { line } = metrics.profit
  // The line begins at zero on the day before the first trade of the period: days of nothing before it say nothing.
  const from = Math.max(0, line.findIndex((value) => value !== null) - 1)
  return (
    <div className="grid gap-x-10 gap-y-8 pt-2 md:grid-cols-2">
      <div className="min-w-0">
        <h3 className="mb-1 text-ui text-muted-foreground">Profit over time</h3>
        <EquityChart
          points={made.slice(from).map(({ day }, at) => ({
            ts: noonOf(day),
            pnl: line[from + at] ?? 0,
          }))}
          label={`${label}, profit after fees in ${SPAN_WORDS[span].these}`}
          isDaily
        />
      </div>
      <div className="min-w-0">
        <h3 className="mb-1 text-ui text-muted-foreground">Profit each day</h3>
        <DayBars
          days={made}
          label={`${label}, profit after fees of each day in ${SPAN_WORDS[span].these}`}
          flat={DOLLAR}
          say={signedDollars}
          tick={beside}
        />
      </div>
    </div>
  )
}
