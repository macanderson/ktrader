"use client"

import type { FlowStats, ParentOrder } from "@ktrader/core"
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

import { useLive } from "@/components/live-provider"
import { MoreLink } from "@/components/more-link"
import { PageHeader } from "@/components/page-header"
import { RowsSkeleton } from "@/components/views/now"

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
  const live = useLive()
  const [span, setSpan] = React.useState<Span>("five")
  if (live.state === "connecting") return <FlowSkeleton />

  const window = live.state === "ready" ? live.desk.current : null
  if (live.state === "off" || !window?.flow)
    return (
      <>
        <FlowHeader />
        <div className={COLUMNS}>
          <EmptyState
            size="page"
            icon={<WavesIcon />}
            title={
              live.state === "off" ? "No trades yet" : "Waiting for trades"
            }
            description="Big orders against small ones: who buys YES, who buys NO, and how much money is behind each side."
          />
          {setup}
        </div>
      </>
    )

  const { spec, flow, flowFrom } = window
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
          title={`${timeRange(spec.openTs, spec.closeTs)} window`}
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
        <Orders
          orders={live.orders.filter(({ ticker }) => ticker === spec.ticker)}
        />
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

/** The orders of one window, newest first. */
function Orders({ orders }: { orders: readonly ParentOrder[] }) {
  const [size, setSize] = React.useState<Size>("big")
  const shown = orders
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
