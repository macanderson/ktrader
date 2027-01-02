"use client"

import { PULSE_KEYS } from "@ktrader/core/records/pulse"
import type { Statement } from "@ktrader/core/records/statement"
import { directionOf } from "@ktrader/ui/kit/direction"
import { MetricRow, MetricTile } from "@ktrader/ui/kit/metric-tile"
import { Panel } from "@ktrader/ui/kit/panel"
import { StatRow, StatTile } from "@ktrader/ui/kit/stat-tile"
import { dollars, signedDollars } from "@ktrader/ui/lib/format"

import { beforeWords } from "@/app/reports/periods"
import {
  PULSE_EXPLAINED,
  PULSE_LABELS,
  pulseChange,
  pulseValue,
} from "@/app/reports/words"
import { tickerName } from "@/lib/records"

/** The numbers to watch, each with its line over the period and how it stands against the period before. */
export function Pulse({ pulse }: Pick<Statement, "pulse">) {
  const against = pulse.before === null ? null : beforeWords(pulse.period)
  return (
    // Eight cells for seven numbers: the profit is the headline and takes two.
    <MetricRow className="grid-cols-2 lg:grid-cols-4">
      {PULSE_KEYS.map((key) => {
        const { value, change, verdict, line } = pulse.metrics[key]
        return (
          <MetricTile
            key={key}
            label={PULSE_LABELS[key]}
            explain={PULSE_EXPLAINED[key]}
            value={pulseValue(key, value)}
            verdict={against === null ? null : verdict}
            change={pulseChange(key, change)}
            against={against ?? ""}
            line={line}
            className={key === "profit" ? "col-span-2" : undefined}
          />
        )
      })}
    </MetricRow>
  )
}

const money = (amount: number | null): string | null =>
  amount === null ? null : dollars(amount)

/** What the tiles above do not say: how the wins and the losses are made up. */
export function MoreNumbers({
  stats,
  fall,
}: Pick<Statement, "stats" | "fall">) {
  const factor = stats.profitFactor
  const { best, worst } = stats
  return (
    <Panel
      title="Wins and losses"
      explain="One trade is one market, with all of its orders together. It counts once its result is known, and on the day of its last fill."
    >
      <StatRow>
        <StatTile
          label="Won and lost"
          value={`${stats.wins} / ${stats.losses}`}
          note={
            stats.waiting > 0
              ? `${stats.waiting} still open`
              : stats.even > 0
                ? `${stats.even} even`
                : undefined
          }
          size="compact"
        />
        <StatTile
          label="Average win"
          value={money(stats.averageWin)}
          size="compact"
        />
        <StatTile
          label="Average loss"
          value={money(stats.averageLoss)}
          size="compact"
        />
        <StatTile
          label="Won per $1 lost"
          value={
            factor === null
              ? null
              : factor === "endless"
                ? "Nothing lost"
                : `$${factor.toFixed(2)}`
          }
          explain="Everything the wins brought, divided by everything the losses cost. Above $1.00 the trades made money."
          size="compact"
        />
        <StatTile
          label="Best trade"
          value={best?.pnl == null ? null : signedDollars(best.pnl)}
          direction={best?.pnl == null ? undefined : directionOf(best.pnl)}
          note={best ? tickerName(best.ticker) : undefined}
          size="compact"
        />
        <StatTile
          label="Worst trade"
          value={worst?.pnl == null ? null : signedDollars(worst.pnl)}
          direction={worst?.pnl == null ? undefined : directionOf(worst.pnl)}
          note={worst ? tickerName(worst.ticker) : undefined}
          size="compact"
        />
        <StatTile
          label="Paid for contracts"
          value={dollars(stats.paid)}
          size="compact"
        />
        <StatTile
          label="Largest fall by trade"
          value={fall === null ? "Never fell" : dollars(fall.amount)}
          explain="The most that the profit fell from a high of its own, counted after every single trade."
          size="compact"
        />
        <StatTile
          label="Longest run of wins"
          value={String(stats.longestWins)}
          note={`Longest run of losses: ${stats.longestLosses}`}
          size="compact"
        />
      </StatRow>
    </Panel>
  )
}

/** The cash of the period. Only there when the statement shows balances. */
export function Cash({ cash }: { cash: NonNullable<Statement["cash"]> }) {
  const unexplained = cash.unexplained ?? 0
  return (
    <Panel
      title="Cash"
      explain="The cash of all your accounts at Kalshi together. Kalshi tells what the account holds now, so earlier balances are worked out backwards from today, line by line."
      fact={
        Math.abs(unexplained) >= 10_000 &&
        `Kalshi's lists do not explain ${dollars(Math.abs(unexplained))} of today's cash. It is in every balance from the first day on.`
      }
    >
      <StatRow>
        <StatTile label="Balance at the start" value={money(cash.opening)} />
        <StatTile label="Deposits" value={dollars(cash.deposits)} />
        <StatTile label="Withdrawals" value={dollars(cash.withdrawals)} />
        <StatTile label="Credits" value={dollars(cash.credits)} />
        <StatTile
          label="Trades and markets that paid"
          value={signedDollars(cash.trading)}
          direction={directionOf(cash.trading)}
          note={`${dollars(cash.fees)} of it fees`}
          explain="What all fills and all markets that paid did to the cash in these days, with the fees taken off. It is not the profit: a contract bought in these days can pay after them."
        />
        <StatTile label="Balance at the end" value={money(cash.closing)} />
      </StatRow>
    </Panel>
  )
}
