"use client"

import type { FlowStats, ParentOrder, SizeTier } from "@ktrader/core"
import { currentWindow } from "@ktrader/kalshi/tickers"
import { Button } from "@ktrader/ui/components/button"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import {
  DIRECTION_TEXT,
  DirectionMark,
  directionOf,
} from "@ktrader/ui/kit/direction"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { Segmented } from "@ktrader/ui/kit/segmented"
import { SizeSplit } from "@ktrader/ui/kit/size-split"
import { isBig, SizeTierLabel, TIERS_BY_SIZE } from "@ktrader/ui/kit/size-tier"
import { StatRow, StatTile } from "@ktrader/ui/kit/stat-tile"
import { TradeTape } from "@ktrader/ui/kit/trade-tape"
import {
  compactDollars,
  dayOfYear,
  decimal,
  percent,
  signedCents,
  signedCompactDollars,
  timeOfDay,
  timeRange,
} from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { sideWord, TIER_WORDS } from "@ktrader/ui/lib/words"
import { HistoryIcon, WavesIcon } from "lucide-react"
import * as React from "react"

import type { FlowHistoryData, FlowHistoryReading } from "@/app/flow/history"
import { sealedWords } from "@/app/flow/sealed-words"
import { type Column, DataTable } from "@/components/data-table"
import { useClock } from "@/components/live-provider"
import { MoreLink } from "@/components/more-link"
import { PageHeader } from "@/components/page-header"
import { RowsSkeleton } from "@/components/views/now"
import { emptyOrdersNotice, flowNotice } from "@/lib/flow-notice"
import { useDesk, useLiveState, useOrders } from "@/lib/live"
import { type FlowWindow, flowWindow } from "@/lib/live/parts"
import { tickerName } from "@/lib/records"

/**
 * Two columns on a wide screen: the window with the history under it, and the
 * live list of orders next to both. On a narrow one they follow each other,
 * the history last, so that a growing list pushes nothing a reader is reading.
 */
const COLUMNS =
  "grid gap-x-10 gap-y-10 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] xl:grid-rows-[auto_1fr]"
const STACK = "grid min-w-0 content-start gap-10"

const SPANS = [
  { value: "minute", label: "1 min" },
  { value: "five", label: "5 min" },
  { value: "all", label: "Since open" },
] as const
type Span = (typeof SPANS)[number]["value"]

const SIZES = [
  { value: "big", label: "Big only" },
  { value: "all", label: "All" },
] as const
type Size = (typeof SIZES)[number]["value"]

/** Several orders a second can come in, and nobody reads further down than this. */
const ORDERS_SHOWN = 40

/** The page never reads the clock for a window that is on the desk: the desk knows. */
const ON_THE_DESK = { isConnected: true, isWindowOpen: true }

/**
 * Who is buying what in the current window, how big their orders are, and what
 * the same order sizes did in the markets that are finished.
 */
export function FlowView({
  setup,
  history,
  historySetup,
}: {
  /** Everything this page lacks a setting for. Shown in place of the window while there is none. */
  setup?: React.ReactNode
  /** What finished markets say, read on the server. It does not wait for live prices. */
  history?: React.ReactNode
  /** What the history lacks a setting for. Shown under it while `setup` is not on the page. */
  historySetup?: React.ReactNode
}) {
  const state = useLiveState()
  const [span, setSpan] = React.useState<Span>("five")
  const current = useDesk(flowWindow)
  const isLoading = state === "connecting"
  const isCounted = !isLoading && current?.flow != null
  return (
    <>
      <FlowHeader
        action={
          isCounted && (
            <Segmented
              label="How far back"
              value={span}
              onChange={setSpan}
              segments={[...SPANS]}
            />
          )
        }
      />
      <div className={COLUMNS}>
        {isLoading ? (
          <div
            role="status"
            aria-label="Loading trades"
            className="grid content-start gap-8"
          >
            <RowsSkeleton rows={4} />
            <Skeleton className="h-24" />
          </div>
        ) : current ? (
          <WindowFlow window={current} span={span} />
        ) : (
          <div className={STACK}>
            <NoWindow isConnected={state === "ready"} />
            {setup}
          </div>
        )}
        {isLoading ? (
          <div aria-hidden="true" className={LIVE_LIST}>
            <RowsSkeleton rows={8} />
          </div>
        ) : (
          current && (
            <div className={LIVE_LIST}>
              <Orders window={current} />
            </div>
          )
        )}
        {history && (
          <div
            className={cn(
              STACK,
              // Without a live list its place is free.
              isLoading || current
                ? "xl:col-start-1 xl:row-start-2"
                : "xl:col-start-2 xl:row-start-1"
            )}
          >
            {history}
            {(isLoading || current) && historySetup}
          </div>
        )}
      </div>
    </>
  )
}

const LIVE_LIST = "min-w-0 xl:col-start-2 xl:row-span-2 xl:row-start-1"

/** The page's own words while nothing can arrive: they say what the page is for. */
const NOT_CONNECTED = {
  title: "Live prices are not connected",
  description:
    "Big orders against small ones: who buys YES, who buys NO, and how much money is behind each side.",
}

/** In place of the window while the desk has none. Only this asks the clock whether one should be open. */
function NoWindow({ isConnected }: { isConnected: boolean }) {
  const now = useClock()
  const notice = isConnected
    ? flowNotice(null, {
        isConnected,
        isWindowOpen: now !== null && currentWindow(now) !== null,
      })
    : null
  const { title, description } = notice ?? NOT_CONNECTED
  return (
    <EmptyState
      size="page"
      icon={<WavesIcon />}
      title={title}
      description={description}
    />
  )
}

/** The money in the running window by order size, or why nobody can tell. */
function WindowFlow({ window, span }: { window: FlowWindow; span: Span }) {
  const { openTs, closeTs, flow, flowFrom } = window
  const notice = flowNotice(window, ON_THE_DESK)
  return (
    <Panel
      title={`${timeRange(openTs, closeTs)} window`}
      description={
        flow && !notice && flowFrom !== null && span === "all"
          ? `Counted since ${timeOfDay(flowFrom)}. Trades from before are missing`
          : "Dollars on YES minus dollars on NO, by order size"
      }
      action={<MoreLink href="/journal">Who was right?</MoreLink>}
    >
      {notice || !flow ? (
        <EmptyState
          icon={<WavesIcon />}
          title={notice?.title ?? "Trades are not known right now"}
          description={
            notice?.description ??
            "ktrader has heard nothing about this window's trades for a while."
          }
        />
      ) : (
        <>
          <SizeSplit flow={flow[span]} />
          <FlowNumbers flow={flow[span]} />
        </>
      )}
    </Panel>
  )
}

function FlowNumbers({ flow }: { flow: FlowStats }) {
  const lean = Math.round(flow.imbalance * 100)
  return (
    <StatRow className="mt-8 border-t pt-6">
      <StatTile
        label="Lean"
        value={
          lean === 0
            ? "Even"
            : `${percent(Math.abs(flow.imbalance))} ${lean > 0 ? "YES" : "NO"}`
        }
        direction={lean === 0 ? undefined : lean > 0 ? "up" : "down"}
        note="0% is even, 100% is all one way"
      />
      <StatTile
        label="Sweeps"
        value={String(flow.sweeps)}
        note="Orders that took 3 or more price levels"
      />
      <StatTile
        label="Pace"
        value={decimal(flow.ordersPerSecond, 1)}
        note="Orders a second"
      />
      <StatTile
        label="Near-certain"
        value={compactDollars(flow.tailCost)}
        note="Spent at 90¢ and up, or 10¢ and down"
      />
    </StatRow>
  )
}

/** The orders of one window, newest first. Drawn again when an order comes in, not with every price. */
function Orders({ window }: { window: FlowWindow }) {
  const orders = useOrders()
  const [size, setSize] = React.useState<Size>("big")
  const shown = orders
    .filter((order) => order.ticker === window.ticker)
    .filter(({ tier }) => size === "all" || isBig(tier))
    .slice(0, ORDERS_SHOWN)
  // An empty list says "nobody" by itself. It may only say so when the trades are known.
  const empty = emptyOrdersNotice(window, ON_THE_DESK, size)
  return (
    <Panel
      title="Orders"
      description="Sizes are about the order. The tape never says who."
      action={
        <Segmented
          label="Which orders"
          value={size}
          onChange={setSize}
          segments={[...SIZES]}
        />
      }
    >
      {shown.length > 0 ? (
        <TradeTape orders={shown} />
      ) : (
        <EmptyState
          size="small"
          title={empty.title}
          description={empty.description}
        />
      )}
    </Panel>
  )
}

function FlowHeader({ action }: { action?: React.ReactNode }) {
  return (
    <PageHeader
      title="Flow"
      description="Where the money goes in the window that is trading now, and where it went before."
      action={action}
    />
  )
}

const CLASSES = TIERS_BY_SIZE.map((tier) => ({
  value: tier,
  label: TIER_WORDS[tier],
}))

const BIG = [
  { value: "both", label: "Both" },
  { value: "mega", label: TIER_WORDS.mega },
  { value: "whale", label: TIER_WORDS.whale },
] as const
type Big = (typeof BIG)[number]["value"]

/** Rows of a long table that show before "Show all" is pressed. */
const DAYS_SHOWN = 7
const PAST_ORDERS_SHOWN = 12

/** What finished markets say about each order size, or why that cannot be shown. */
export function FlowHistoryView({ reading }: { reading: FlowHistoryReading }) {
  if (reading.state !== "ready")
    return (
      <Panel
        title="By order size"
        description="What each order size did in finished markets"
      >
        <EmptyState
          icon={<HistoryIcon />}
          title={
            reading.state === "missing"
              ? "History is switched off"
              : "History could not be read"
          }
          description={
            reading.state === "missing"
              ? "Finished markets are kept in the permanent journal, and this deployment has no database. Connect a Postgres database, then deploy again."
              : "The database did not answer. Reload this page in a moment. Live trades do not depend on it."
          }
        />
      </Panel>
    )
  const { history } = reading
  const { from, totals, days, whales, sealed } = history
  const isEmpty = totals.length === 0 && whales.length === 0
  return (
    <>
      <Panel
        title="By order size"
        description={`Markets that finished since ${dayOfYear(from)}. Up to a quarter of an hour behind`}
      >
        {totals.length > 0 ? (
          <Totals totals={totals} />
        ) : (
          <EmptyState
            icon={<HistoryIcon />}
            title="No finished markets to show"
            description={
              sealed
                ? `${sealedWords(sealed)} Nothing else has finished since ${dayOfYear(from)}.`
                : "ktrader writes down what each order size did when a market finishes. It shows here within a quarter of an hour."
            }
          />
        )}
      </Panel>
      {days.length > 0 && <Days days={days} />}
      {whales.length > 0 && <PastOrders orders={whales} />}
      {sealed && !isEmpty && (
        <p className="text-ui text-muted-foreground">{sealedWords(sealed)}</p>
      )}
    </>
  )
}

type Sums = FlowHistoryData["totals"][number] | FlowHistoryData["days"][number]

/** The columns every table of sums shares. All of them are as Postgres added them up. */
const SUMS: Column<Sums>[] = [
  {
    head: "Orders",
    numeric: true,
    cell: ({ orders }) => orders.toLocaleString("en-US"),
  },
  {
    head: "On YES",
    numeric: true,
    cell: ({ yes }) => compactDollars(yes),
  },
  {
    head: "On NO",
    numeric: true,
    cell: ({ no }) => compactDollars(no),
  },
  {
    head: "1 min later",
    numeric: true,
    wideOnly: true,
    cell: ({ after60s }) => (after60s === null ? "–" : signedCents(after60s)),
  },
  {
    head: "Made",
    numeric: true,
    cell: ({ profit }) => (
      <span
        className={cn(
          "inline-flex items-baseline gap-1.5 font-medium",
          DIRECTION_TEXT[directionOf(profit)]
        )}
      >
        <DirectionMark direction={directionOf(profit)} />
        {signedCompactDollars(profit)}
      </span>
    ),
  },
]

function Totals({ totals }: { totals: FlowHistoryData["totals"] }) {
  return (
    <DataTable<Sums>
      caption="What each order size spent and made in finished markets"
      rows={totals}
      keyOf={({ tier }) => tier}
      columns={[
        { head: "Size", cell: ({ tier }) => <SizeTierLabel tier={tier} /> },
        ...SUMS,
      ]}
    />
  )
}

/** One order size, day by day. */
function Days({ days }: { days: FlowHistoryData["days"] }) {
  const [tier, setTier] = React.useState<SizeTier>("mega")
  const [isOpen, setOpen] = React.useState(false)
  const rows = days.filter((day) => day.tier === tier)
  const shown = isOpen ? rows : rows.slice(0, DAYS_SHOWN)
  return (
    <Panel
      title="Day by day"
      description="Trading days in New York, newest first"
      action={
        <Segmented
          label="Which order size"
          value={tier}
          onChange={setTier}
          segments={CLASSES}
        />
      }
    >
      {rows.length > 0 ? (
        <>
          <DataTable<Sums>
            caption={`What ${TIER_WORDS[tier].toLowerCase()} orders spent and made, day by day`}
            rows={shown}
            keyOf={(row) => ("day" in row ? row.day : row.tier)}
            columns={[
              {
                head: "Day",
                cell: (row) =>
                  "day" in row ? (
                    <time dateTime={row.day}>{dayName(row.day)}</time>
                  ) : null,
              },
              ...SUMS,
            ]}
          />
          <ShowAll
            total={rows.length}
            shown={shown.length}
            unit="days"
            onClick={() => setOpen(true)}
          />
        </>
      ) : (
        <EmptyState
          size="small"
          title={`No ${TIER_WORDS[tier].toLowerCase()} orders`}
          description="No order of this size traded in a market that finished in these days."
        />
      )}
    </Panel>
  )
}

/** "Dec 28" for the New York date "2026-12-28". Noon is the same day everywhere in America. */
const dayName = (day: string): string =>
  dayOfYear(Date.parse(`${day}T17:00:00Z`))

/** The biggest orders of markets that are finished, newest first. */
function PastOrders({ orders }: { orders: readonly ParentOrder[] }) {
  const [size, setSize] = React.useState<Big>("both")
  const [isOpen, setOpen] = React.useState(false)
  const rows = orders.filter(({ tier }) => size === "both" || tier === size)
  const shown = isOpen ? rows : rows.slice(0, PAST_ORDERS_SHOWN)
  return (
    <Panel
      title="Past big orders"
      description="Whale and mega orders in finished markets, newest first"
      action={
        <Segmented
          label="Which order size"
          value={size}
          onChange={setSize}
          segments={[...BIG]}
        />
      }
    >
      {rows.length > 0 ? (
        <>
          <DataTable
            caption="Past big orders, with the contract, the side they bought and what they paid"
            rows={shown}
            keyOf={({ id }) => id}
            columns={[
              {
                head: "When",
                cell: ({ ts }) => (
                  <time
                    dateTime={new Date(ts).toISOString()}
                    className="whitespace-nowrap"
                  >
                    {dayOfYear(ts)}, {timeOfDay(ts)}
                  </time>
                ),
              },
              {
                head: "Contract",
                wideOnly: true,
                cell: ({ ticker }) => tickerName(ticker),
              },
              {
                head: "Size",
                cell: ({ tier }) => <SizeTierLabel tier={tier} />,
              },
              {
                head: "Bought",
                cell: ({ taker }) => (
                  <span
                    className={cn(
                      "inline-flex items-baseline gap-1.5 font-medium",
                      taker === "yes" ? "text-up" : "text-down"
                    )}
                  >
                    <DirectionMark
                      direction={taker === "yes" ? "up" : "down"}
                    />
                    {sideWord(taker)}
                  </span>
                ),
              },
              {
                head: "Paid",
                numeric: true,
                cell: ({ cost }) => compactDollars(cost),
              },
            ]}
          />
          <ShowAll
            total={rows.length}
            shown={shown.length}
            unit="orders"
            onClick={() => setOpen(true)}
          />
        </>
      ) : (
        <EmptyState
          size="small"
          title={`No ${TIER_WORDS[size === "whale" ? "whale" : "mega"].toLowerCase()} orders`}
          description="None of the newest big orders was of this size."
        />
      )}
    </Panel>
  )
}

/** Opens the rest of a long table. Gone once everything shows. */
function ShowAll({
  total,
  shown,
  unit,
  onClick,
}: {
  total: number
  shown: number
  unit: string
  onClick: () => void
}) {
  if (shown >= total) return null
  return (
    <Button variant="outline" className="mt-3 h-11 px-4" onClick={onClick}>
      Show all {total} {unit}
    </Button>
  )
}

/** While the history is on its way from the server. */
export function FlowHistorySkeleton() {
  return (
    <div role="status" aria-label="Loading history">
      <RowsSkeleton rows={5} />
    </div>
  )
}
