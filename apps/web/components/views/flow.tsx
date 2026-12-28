"use client"

import type { FlowStats } from "@ktrader/core"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { Segmented } from "@ktrader/ui/kit/segmented"
import { SizeSplit } from "@ktrader/ui/kit/size-split"
import { isBig } from "@ktrader/ui/kit/size-tier"
import { StatRow, StatTile } from "@ktrader/ui/kit/stat-tile"
import { TradeTape } from "@ktrader/ui/kit/trade-tape"
import {
  compactDollars,
  decimal,
  percent,
  timeOfDay,
  timeRange,
} from "@ktrader/ui/lib/format"
import { WavesIcon } from "lucide-react"
import * as React from "react"

import { MoreLink } from "@/components/more-link"
import { PageHeader } from "@/components/page-header"
import { RowsSkeleton } from "@/components/views/now"
import { useDesk, useLiveState, useOrders } from "@/lib/live"
import { flowWindow } from "@/lib/live/parts"

const COLUMNS =
  "grid gap-x-10 gap-y-10 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"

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

/** Who is buying what in the current window, and how big their orders are. */
export function FlowView({ setup }: { setup?: React.ReactNode }) {
  const state = useLiveState()
  const [span, setSpan] = React.useState<Span>("five")
  const current = useDesk(flowWindow)
  if (state === "connecting") return <FlowSkeleton />
  if (!current)
    return (
      <>
        <FlowHeader />
        <div className={COLUMNS}>
          <EmptyState
            size="page"
            icon={<WavesIcon />}
            title={
              state === "off"
                ? "Live prices are not connected"
                : "Waiting for trades"
            }
            description="Big orders against small ones: who buys YES, who buys NO, and how much money is behind each side."
          />
          {setup}
        </div>
      </>
    )

  const { ticker, openTs, closeTs, flow, flowFrom } = current
  return (
    <>
      <FlowHeader
        action={
          <Segmented
            label="How far back"
            value={span}
            onChange={setSpan}
            segments={[...SPANS]}
          />
        }
      />
      <div className={COLUMNS}>
        <Panel
          title={`${timeRange(openTs, closeTs)} window`}
          description={
            flowFrom !== null && span === "all"
              ? `Counted since ${timeOfDay(flowFrom)}. Trades from before are missing`
              : "Dollars on YES minus dollars on NO, by order size"
          }
          action={<MoreLink href="/journal">Who was right?</MoreLink>}
        >
          <SizeSplit flow={flow[span]} />
          <FlowNumbers flow={flow[span]} />
        </Panel>
        <Orders ticker={ticker} />
      </div>
    </>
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
function Orders({ ticker }: { ticker: string }) {
  const orders = useOrders()
  const [size, setSize] = React.useState<Size>("big")
  const shown = orders
    .filter((order) => order.ticker === ticker)
    .filter(({ tier }) => size === "all" || isBig(tier))
    .slice(0, ORDERS_SHOWN)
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
          title="None so far"
          description={
            size === "big"
              ? "Whale and mega orders are listed here as they trade."
              : "Orders are listed here as they trade."
          }
        />
      )}
    </Panel>
  )
}

function FlowHeader({ action }: { action?: React.ReactNode }) {
  return (
    <PageHeader
      title="Flow"
      description="Where the money goes in the window that is trading now."
      action={action}
    />
  )
}

function FlowSkeleton() {
  return (
    <>
      <FlowHeader />
      <div role="status" aria-label="Loading trades" className={COLUMNS}>
        <div className="grid content-start gap-8">
          <RowsSkeleton rows={4} />
          <Skeleton className="h-24" />
        </div>
        <RowsSkeleton rows={8} />
      </div>
    </>
  )
}
