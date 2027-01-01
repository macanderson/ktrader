"use client"

import type { RunMode } from "@ktrader/core"
import { contractsText } from "@ktrader/core/orders"
import {
  type ContractChoice,
  choiceWords,
  EVERY_CONTRACT,
} from "@ktrader/kalshi/contract-choice"
import type {
  BotTrade,
  PriceRange,
  TradeGroup,
  TradeStats,
} from "@ktrader/core/records/bot-trades"
import type { OwnTrade } from "@ktrader/core/records/own-trades"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { DirectionMark, directionOf } from "@ktrader/ui/kit/direction"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { Segmented } from "@ktrader/ui/kit/segmented"
import { StatRow, StatTile } from "@ktrader/ui/kit/stat-tile"
import {
  cents,
  dayOfYear,
  decimal,
  percent,
  timeOfDay,
} from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { payoutWords } from "@ktrader/ui/lib/words"
import * as React from "react"

import type { OwnTradeList, RecordView, TradeRecord } from "@/app/bot/api"
import { comparedWords } from "@/app/bot/live-words"
import { paidDollars, signedPaidDollars } from "@/app/bot/small-money"
import { resultWords } from "@/app/bot/turn-words"
import { ChoiceSums } from "@/components/choice-sums"
import { StrategyContracts } from "@/components/strategy-contracts"
import { DataTable } from "@/components/data-table"
import { Money } from "@/components/money"
import { sideOn, tickerName } from "@/lib/records"

type Scope = "all" | "run"

export const count = (n: number): string => n.toLocaleString("en-US")
const counted = (n: number, one: string, many: string): string =>
  `${count(n)} ${n === 1 ? one : many}`
/** A number that is not known shows as a dash. */
export const known = <T,>(
  value: T | null,
  words: (value: T) => string
): string | null => (value === null ? null : words(value))

export const MODE_NOTE: Record<RunMode, string> = {
  paper: "on paper money",
  demo: "on Kalshi's demo exchange",
  live: "with real money",
}

/** Wins and losses as two parts of one bar. The words above it say the same. */
export function WinBar({ trades }: { trades: TradeStats }) {
  const { settled, wins, losses, even, winRate, lossRate } = trades
  if (winRate === null || lossRate === null) return null
  return (
    <div className="grid gap-2">
      <p className="flex flex-wrap justify-between gap-x-6 gap-y-1 text-ui font-medium tabular-nums">
        <span className="inline-flex items-baseline gap-1.5">
          <DirectionMark direction="up" className="size-2 text-up" />
          {counted(wins, "win", "wins")}, {percent(winRate, 1)}
        </span>
        {even > 0 && (
          <span className="text-muted-foreground">{count(even)} even</span>
        )}
        <span className="inline-flex items-baseline gap-1.5">
          <DirectionMark direction="down" className="size-2 text-down" />
          {counted(losses, "loss", "losses")}, {percent(lossRate, 1)}
        </span>
      </p>
      <div aria-hidden="true" className="flex h-3 gap-0.5">
        {[
          { key: "wins", n: wins, look: "bg-up-mark" },
          { key: "even", n: even, look: "bg-border-strong" },
          { key: "losses", n: losses, look: "bg-down-mark" },
        ].map(
          ({ key, n, look }) =>
            n > 0 && (
              <span
                key={key}
                className={cn("block min-w-1 rounded-sm", look)}
                style={{ flexGrow: n / settled }}
              />
            )
        )}
      </div>
    </div>
  )
}

function Group({
  title,
  children,
}: {
  title: string
  children: React.ReactNode
}) {
  return (
    <div className="grid gap-4 border-t pt-5">
      <h3 className="font-medium">{title}</h3>
      {children}
    </div>
  )
}

export const SIDE_ROWS = [
  { key: "yes", name: "Bought YES" },
  { key: "no", name: "Bought NO" },
  { key: "both", name: "Bought both sides" },
] as const
const PRICE_ROWS: readonly { key: PriceRange; name: string }[] = [
  { key: "low", name: "Under 40¢" },
  { key: "middle", name: "40¢ to 60¢" },
  { key: "high", name: "Over 60¢" },
]

export function Groups({
  caption,
  head,
  rows,
}: {
  caption: string
  head: string
  rows: { key: string; name: string; group: TradeGroup }[]
}) {
  return (
    <DataTable
      caption={caption}
      rows={rows.filter(({ group }) => group.settled > 0)}
      keyOf={({ key }) => key}
      columns={[
        {
          head,
          cell: ({ name }) => <span className="font-medium">{name}</span>,
        },
        {
          head: "Trades",
          numeric: true,
          cell: ({ group }) => count(group.settled),
        },
        {
          head: "Win rate",
          numeric: true,
          cell: ({ group }) => known(group.winRate, (rate) => percent(rate, 1)),
        },
        {
          head: "Profit",
          numeric: true,
          cell: ({ group }) => <Money amount={group.net} />,
        },
      ]}
    />
  )
}

const sideOf = ({ ticker, side }: BotTrade): string =>
  side === "both"
    ? `${sideOn(ticker, "yes")} and ${sideOn(ticker, "no")}`
    : sideOn(ticker, side)

/** What the owner paid for the same contract, beside what the bot paid. */
function OwnPaid({
  trade,
  own,
}: {
  trade: BotTrade
  own: readonly OwnTrade[]
}) {
  const mine = own.filter(({ ticker }) => ticker === trade.ticker)
  if (mine.length === 0)
    return <span className="text-muted-foreground">Not noted</span>
  return mine.map((each) => (
    <span key={each.side} className="block whitespace-nowrap">
      {sideOn(each.ticker, each.side)} at {cents(each.price)}
      <span className="block text-xs text-muted-foreground">
        {comparedWords(each, trade)}
      </span>
    </span>
  ))
}

function Recent({
  trades,
  own,
}: {
  trades: readonly BotTrade[]
  own: readonly OwnTrade[]
}) {
  return (
    <div className="max-h-96 overflow-y-auto">
      <DataTable
        caption="Newest trades"
        rows={trades}
        keyOf={({ ticker }) => ticker}
        columns={[
          {
            head: "Contract",
            cell: ({ ticker, ts }) => (
              <span className="whitespace-nowrap">
                <span className="block font-medium">{tickerName(ticker)}</span>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {dayOfYear(ts)}, {timeOfDay(ts)}
                </span>
              </span>
            ),
          },
          {
            head: "Bought",
            wideOnly: true,
            cell: (trade) => (
              <span className="whitespace-nowrap">
                {contractsText(trade.qty)} {sideOf(trade)} at{" "}
                {cents(trade.price)}
              </span>
            ),
          },
          {
            head: "Paid",
            numeric: true,
            cell: ({ paid }) => paidDollars(paid),
          },
          // No column for somebody who has never bought by hand.
          ...(own.length === 0
            ? []
            : [
                {
                  head: "You paid",
                  numeric: true,
                  cell: (trade: BotTrade) => (
                    <OwnPaid trade={trade} own={own} />
                  ),
                },
              ]),
          {
            head: "Profit",
            numeric: true,
            cell: ({ ticker, pnl, result }) =>
              pnl === null ? (
                <span className="text-muted-foreground">No result yet</span>
              ) : (
                <>
                  <Money amount={pnl} />
                  {typeof result === "number" && (
                    <span className="block text-xs text-muted-foreground">
                      Settled at {payoutWords(result, sideOn(ticker, "yes"))}
                    </span>
                  )}
                </>
              ),
          },
        ]}
      />
    </div>
  )
}

function Stats({ view, own }: { view: RecordView; own: readonly OwnTrade[] }) {
  const { trades, orders, recent } = view
  const { streak, best, worst } = trades
  return (
    <div className="grid gap-7">
      <StatRow>
        <StatTile
          size="large"
          label="Win rate"
          value={known(trades.winRate, (rate) => percent(rate, 1))}
          note={
            trades.neededWinRate === null
              ? null
              : `Breaks even at ${percent(trades.neededWinRate, 1)}`
          }
        />
        <StatTile
          size="large"
          label="Profit"
          value={signedPaidDollars(trades.net)}
          direction={directionOf(trades.net)}
          note="After fees"
        />
        <StatTile
          size="large"
          label="Trades"
          value={count(trades.settled)}
          note={resultWords(trades.waiting)}
        />
        <StatTile
          size="large"
          label="Current streak"
          value={known(streak, ({ kind, count: n }) =>
            kind === "win"
              ? counted(n, "win", "wins")
              : counted(n, "loss", "losses")
          )}
        />
      </StatRow>
      <WinBar trades={trades} />
      <Group title="Wins and losses">
        <StatRow>
          <StatTile
            label="Average win"
            value={known(trades.averageWin, (won) => signedPaidDollars(won))}
          />
          <StatTile
            label="Average loss"
            value={known(trades.averageLoss, (lost) =>
              signedPaidDollars(-lost)
            )}
          />
          <StatTile
            label="Profit factor"
            value={known(trades.profitFactor, (factor) =>
              factor === "endless" ? "∞" : decimal(factor, 2)
            )}
            note={
              trades.profitFactor === "endless" &&
              `${paidDollars(trades.won)} won, nothing lost yet`
            }
            explain="Dollars won for each dollar lost. Above 1 the trades made money."
          />
          <StatTile
            label="Best trade"
            value={known(best?.pnl ?? null, (pnl) => signedPaidDollars(pnl))}
            note={best && tickerName(best.ticker)}
          />
          <StatTile
            label="Worst trade"
            value={known(worst?.pnl ?? null, (pnl) => signedPaidDollars(pnl))}
            note={worst && tickerName(worst.ticker)}
          />
          <StatTile
            label="Most wins in a row"
            value={count(trades.longestWins)}
          />
          <StatTile
            label="Most losses in a row"
            value={count(trades.longestLosses)}
          />
        </StatRow>
      </Group>
      <Group title="Money traded">
        <StatRow>
          <StatTile label="Total paid" value={paidDollars(trades.paid)} />
          <StatTile
            label="Average trade"
            value={known(trades.averagePaid, (paid) => paidDollars(paid))}
          />
          <StatTile
            label="Largest trade"
            value={known(trades.largestPaid, (paid) => paidDollars(paid))}
          />
          <StatTile label="Fees" value={paidDollars(trades.fees)} />
          <StatTile
            label="Return"
            value={known(trades.returnOnPaid, (share) => percent(share, 1))}
            explain="Profit as a share of the money paid."
          />
        </StatRow>
      </Group>
      <Group title="Orders">
        <StatRow>
          <StatTile label="Orders sent" value={count(orders.sent)} />
          <StatTile
            label="Orders filled in full"
            value={count(orders.filled)}
          />
          <StatTile
            label="Orders filled in part"
            value={count(orders.partly)}
          />
          <StatTile label="Orders not filled" value={count(orders.unfilled)} />
          <StatTile
            label="Contracts filled"
            value={known(orders.fillRate, (rate) => percent(rate, 1))}
            note={`${contractsText(orders.filledQty)} of ${contractsText(orders.qty)} contracts`}
          />
        </StatRow>
      </Group>
      {trades.settled > 0 && (
        <Group title="Where it wins">
          <div className="grid gap-x-10 gap-y-6 lg:grid-cols-2">
            <Groups
              caption="Results by side"
              head="Side"
              rows={SIDE_ROWS.map(({ key, name }) => ({
                key,
                name,
                group: trades.bySide[key],
              }))}
            />
            <Groups
              caption="Results by the price paid"
              head="Price paid"
              rows={PRICE_ROWS.map(({ key, name }) => ({
                key,
                name,
                group: trades.byPrice[key],
              }))}
            />
          </div>
        </Group>
      )}
      <Group title="Newest trades">
        <Recent trades={recent} own={own} />
      </Group>
    </div>
  )
}

/** Win rate, wins and losses, money and orders, for every run or for the newest one. */
export function BotRecord({
  record,
  own,
  failed,
  choice = EVERY_CONTRACT,
}: {
  /** Null until it has been read. */
  record: TradeRecord | null
  /** What the owner paid when they bought by hand. Null until it has been read. */
  own: OwnTradeList | null
  /** Why it could not be read. */
  failed: string | null
  /** The contracts that the record is about. */
  choice?: ContractChoice
}) {
  const [scope, setScope] = React.useState<Scope>("all")
  const ready = record?.state === "ready" ? record : null
  const view = ready && (scope === "run" ? (ready.run ?? ready.all) : ready.all)
  const every =
    ready &&
    (scope === "run" ? (ready.every.run ?? ready.every.all) : ready.every.all)
  const chosen = choiceWords(choice)
  return (
    <Panel
      title="Trade record"
      explain={
        <>
          <p>
            One trade is one market, however many orders it took.
            {ready && ` All of these are ${MODE_NOTE[ready.mode]}.`}
          </p>
          <p>
            The bot saves its trades about every 15 minutes, so the newest ones
            can be missing.
          </p>
        </>
      }
      action={
        ready?.run && (
          <Segmented
            label="Trades to count"
            value={scope}
            onChange={setScope}
            segments={[
              { value: "all", label: "All runs" },
              { value: "run", label: "Newest run" },
            ]}
          />
        )
      }
    >
      {view ? (
        <div className="grid gap-4">
          {chosen !== null && every && (
            <ChoiceSums
              words={chosen}
              chosen={{ ...view.trades, trades: view.trades.settled }}
              every={{ ...every.trades, trades: every.trades.settled }}
            />
          )}
          {view.orders.sent === 0 && view.recent.length === 0 ? (
            <EmptyState
              size="small"
              title={chosen === null ? "No trade yet" : "No trade of these"}
              description={
                chosen === null
                  ? "The record starts with the first order."
                  : "The bot sent no order for these contracts. Choose others, or show all."
              }
            />
          ) : (
            <div className="grid gap-4 rounded-xl border bg-card p-5 md:p-7">
              <Stats
                view={view}
                own={own?.state === "ready" ? own.trades : []}
              />
            </div>
          )}
          <StrategyContracts parts={view.parts} />
        </div>
      ) : record?.state === "no_database" ? (
        <EmptyState
          size="small"
          title="The database is not connected"
          description="The record is counted from the trades in the database. Connect a Neon database to the project on Vercel, give the bot the same one, and deploy again."
        />
      ) : record?.state === "unreachable" || failed !== null ? (
        <EmptyState
          size="small"
          title="The trade record could not be read"
          description={failed ?? "Load the page again in a moment."}
        />
      ) : (
        <div role="status" aria-label="Loading the trade record">
          <Skeleton className="h-96 rounded-xl" />
        </div>
      )}
    </Panel>
  )
}
