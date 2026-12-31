"use client"

import { upDownOfTicker } from "@ktrader/kalshi/coins"
import type { SeriesFacts } from "@ktrader/kalshi/contract-kinds"
import { Badge } from "@ktrader/ui/components/badge"
import { Button } from "@ktrader/ui/components/button"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { DIRECTION_TEXT, directionOf } from "@ktrader/ui/kit/direction"
import { EdgeVerdict } from "@ktrader/ui/kit/edge-verdict"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { FeedDot } from "@ktrader/ui/kit/feed-badge"
import { Panel } from "@ktrader/ui/kit/panel"
import {
  cents,
  contracts as contractsOf,
  dayOfYear,
  signedCents,
  signedDollars,
  timeOfDay,
} from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { ChevronRightIcon } from "lucide-react"
import Link from "next/link"
import * as React from "react"

import { type BotSide, SIDES, sidePath } from "@/app/bot/side"
import { contractId } from "@/app/trading/contracts"
import type { OneContract } from "@/app/trading/load"
import {
  type ContractSide,
  type ContractTrade,
  isOnDuty,
  type StrategyHere,
  type TradedLine,
} from "@/app/trading/model"
import { Problems } from "@/components/held-back"
import { MoreLink } from "@/components/more-link"
import { useFresh } from "@/lib/fresh"
import { tickerMoment } from "@/lib/records"

/**
 * One contract type from every side: what both bots do there, what it does right now
 * (`live`), every strategy on it against its test, and the newest trades.
 */
export function ContractView({
  first,
  facts,
  live,
}: {
  first: OneContract
  facts: SeriesFacts
  live: React.ReactNode
}) {
  const { value, problem } = useFresh(
    `/api/trading?contract=${contractId(facts)}`,
    first
  )
  const { contract, bots, strategies, trades, problems } = value
  return (
    <div className="grid gap-8">
      <Problems
        problems={problem === null ? problems : [problem, ...problems]}
      />
      <BotsHere sides={contract.sides} bots={bots} />
      {live}
      <div className="grid items-start gap-x-12 gap-y-10 xl:grid-cols-[minmax(0,1fr)_minmax(0,28rem)]">
        <Strategies rows={strategies} />
        <Trades trades={trades} />
      </div>
    </div>
  )
}

/** Both bots on one line each half: small, because what the contract does right now has to stay in sight. */
function BotsHere({
  sides,
  bots,
}: {
  sides: Record<BotSide, ContractSide>
  bots: OneContract["bots"]
}) {
  return (
    <ul
      aria-label="Your bots here"
      className="grid grid-cols-2 divide-x rounded-xl border bg-card"
    >
      {SIDES.map(({ value: side, label }) => (
        <li key={side} className="relative min-w-0 px-4 py-2.5">
          <Link
            href={sidePath(side)}
            className="flex items-center gap-1.5 text-ui font-medium after:absolute after:inset-0 hover:underline"
          >
            {isOnDuty(sides[side]) && <FeedDot state={bots[side].dot} />}
            {label}
            <ChevronRightIcon
              aria-hidden="true"
              className="ml-auto size-4 text-muted-foreground"
            />
          </Link>
          <Here at={sides[side]} isTrading={bots[side].isTrading} />
        </li>
      ))}
    </ul>
  )
}

function Here({
  at: { duty, returns, open, verdict },
  isTrading,
}: {
  at: ContractSide
  isTrading: boolean
}) {
  const { trades, wins, pnl } = returns.all
  return (
    <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
      {duty !== null && (
        <span
          className={cn(
            "text-lg font-semibold tabular-nums",
            DIRECTION_TEXT[directionOf(pnl)]
          )}
        >
          {trades === 0 ? "$0.00" : signedDollars(pnl)}
        </span>
      )}
      {duty === "running" && verdict !== null && (
        <EdgeVerdict kind={verdict} words="short" />
      )}
      <span className="basis-full text-xs text-muted-foreground">
        {duty === null
          ? "Does not trade this"
          : [
              duty === "past" && "Stopped trading this",
              duty === "assigned" &&
                (isTrading ? "Trades this from its next start" : "Bot is off"),
              open > 0 && `${open} open`,
              trades > 0 && `${wins} of ${trades} won`,
            ]
              .filter(Boolean)
              .join(" · ") || "No trades yet"}
      </span>
    </div>
  )
}

/** An average for one contract with the trades behind it. */
function Average({
  label,
  of,
}: {
  label: string
  of: { net: number; trades: number } | null | undefined
}) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="tabular-nums">
        {!of || of.trades === 0 ? (
          <span className="text-muted-foreground">
            <span aria-hidden="true">–</span>
            <span className="sr-only">no trades</span>
          </span>
        ) : (
          <>
            <span
              className={cn(
                "font-semibold",
                DIRECTION_TEXT[directionOf(of.net)]
              )}
            >
              {signedCents(of.net)}
            </span>
            <span className="block text-2xs text-muted-foreground">
              {of.trades} {of.trades === 1 ? "trade" : "trades"}
            </span>
          </>
        )}
      </dd>
    </div>
  )
}

const DUTY_WORDS: Record<TradedLine["duty"], string> = {
  running: "trades it",
  assigned: "assigned",
  past: "stopped",
}

/** So many strategies stand there until somebody asks for all of them. */
const FIRST = 5

/** The strategies of one contract type under each other: the test, then what each bot really got. */
function Strategies({ rows }: { rows: StrategyHere[] }) {
  const [isAll, setAll] = React.useState(false)
  return (
    <Panel
      title="Strategies here"
      explain="What one contract made on average, after fees: in the test, and in the trades of each bot."
      action={<MoreLink href="/strategies">All strategies</MoreLink>}
    >
      {rows.length === 0 ? (
        <EmptyState
          size="small"
          title="No strategy yet"
          description="The nights test every strategy on the contracts that they have saved days of. They show up here then."
        />
      ) : (
        <ul className="divide-y border-y">
          {rows
            .slice(0, isAll ? undefined : FIRST)
            .map(({ hash, title, test, scores, sides }) => (
              <li
                key={hash}
                className="grid gap-x-8 gap-y-2 py-3 md:grid-cols-[minmax(0,1fr)_18rem] md:items-center"
              >
                <div className="min-w-0">
                  <h3 className="font-medium text-pretty">{title}</h3>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                    {scores && (
                      <Badge variant="outline">
                        K Profit Score {scores.profit}
                      </Badge>
                    )}
                    {SIDES.flatMap(({ value, label }) => {
                      const line = sides[value]
                      return line ? [`${label}: ${DUTY_WORDS[line.duty]}`] : []
                    }).join(" · ")}
                  </p>
                </div>
                <dl className="grid grid-cols-3 gap-3">
                  <Average label="Test" of={test?.stats} />
                  {SIDES.map(({ value }) => (
                    <Average
                      key={value}
                      label={SIDE_LABEL[value]}
                      of={sides[value]?.live}
                    />
                  ))}
                </dl>
              </li>
            ))}
        </ul>
      )}
      {!isAll && rows.length > FIRST && (
        <Button
          variant="ghost"
          onClick={() => setAll(true)}
          className="mt-2 touch-target"
        >
          Show all {rows.length}
        </Button>
      )}
    </Panel>
  )
}

const BOUGHT = { yes: "YES", no: "NO", both: "YES and NO" } as const
const SIDE_LABEL: Record<BotSide, string> = { real: "Real", paper: "Paper" }

/** The newest trades of both bots, the open ones among them. */
function Trades({ trades }: { trades: readonly ContractTrade[] }) {
  return (
    <Panel title="Latest trades">
      {trades.length === 0 ? (
        <EmptyState
          size="small"
          title="No trades yet"
          description="What the bots buy of this contract type shows up here."
        />
      ) : (
        <ul className="divide-y border-y">
          {trades.map(({ key, side, ticker, ts, bought, qty, price, pnl }) => (
            <li key={key} className="flex items-center gap-4 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="text-ui font-medium">
                  {contractsOf(qty)} {BOUGHT[bought]} at {cents(price)}
                </p>
                <p className="truncate text-xs text-muted-foreground tabular-nums">
                  {SIDE_LABEL[side]} · {dayOfYear(ts)}, {timeOfDay(ts)}
                  {/* The time says which up-or-down contract it was, but not which level. */}
                  {upDownOfTicker(ticker) === null &&
                    ` · ${tickerMoment(ticker)}`}
                </p>
              </div>
              <p
                className={cn(
                  "text-ui font-semibold tabular-nums",
                  pnl === null
                    ? "font-normal text-muted-foreground"
                    : DIRECTION_TEXT[directionOf(pnl)]
                )}
              >
                {pnl === null ? "Open" : signedDollars(pnl)}
              </p>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}

export const ContractSkeleton = () => (
  <div role="status" aria-label="Loading this market" className="grid gap-8">
    <Skeleton className="h-22 rounded-xl" />
    <Skeleton className="h-96 rounded-xl" />
  </div>
)
