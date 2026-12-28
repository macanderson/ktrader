"use client"

import type { ContractView, Lock } from "@ktrader/core"
import { contractUrl } from "@ktrader/kalshi/links"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { Countdown } from "@ktrader/ui/kit/countdown"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { LadderTable } from "@ktrader/ui/kit/ladder-table"
import { LandingChart } from "@ktrader/ui/kit/landing-chart"
import { Panel } from "@ktrader/ui/kit/panel"
import { Segmented } from "@ktrader/ui/kit/segmented"
import { cents, hourOfDay, signedCents } from "@ktrader/ui/lib/format"
import { contractName, sideWord } from "@ktrader/ui/lib/words"
import { ArrowUpRightIcon, LayersIcon } from "lucide-react"
import * as React from "react"

import { useClock, useLive } from "@/components/live-provider"
import { PageHeader } from "@/components/page-header"
import { RowsSkeleton } from "@/components/views/now"
import { openCalls } from "@/lib/calls"

const COLUMNS =
  "grid gap-x-10 gap-y-10 xl:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]"

/** Every hourly contract near the price, with room for both families and the hours after this one. */
export function LevelsView({ setup }: { setup?: React.ReactNode }) {
  const live = useLive()
  const now = useClock()
  const [closeTs, setCloseTs] = React.useState<number | null>(null)
  const [family, setFamily] = React.useState<"above" | "ranges">("above")
  if (live.state === "connecting") return <LevelsSkeleton />

  const desk = live.state === "ready" ? live.desk : null
  const hours = desk?.hours ?? []
  // The chosen hour ends while the page is open. Then the next one takes its place.
  const hour = hours.find((view) => view.closeTs === closeTs) ?? hours[0]
  if (!hour)
    return (
      <>
        <LevelsHeader />
        <div className={COLUMNS}>
          <EmptyState
            size="page"
            icon={<LayersIcon />}
            title={desk ? "No hourly contracts are open" : "No prices yet"}
            description="Each level Kalshi lists for the hour, from high to low: its price, ktrader's odds and the edge after fees on both sides."
          />
          {setup}
        </div>
      </>
    )

  const price = desk?.index?.value ?? null
  const rows = hour[family]
  const calls = openCalls(rows).length
  return (
    <>
      <LevelsHeader
        action={
          <div className="flex flex-wrap gap-3">
            {hours.length > 1 && (
              <Segmented
                label="Hour"
                value={String(hour.closeTs)}
                onChange={(value) => setCloseTs(Number(value))}
                segments={hours.map((view) => ({
                  value: String(view.closeTs),
                  label: hourOfDay(view.closeTs),
                }))}
              />
            )}
            <Segmented
              label="Kind of contract"
              value={family}
              onChange={setFamily}
              segments={[
                { value: "above", label: "Above" },
                { value: "ranges", label: "Range" },
              ]}
            />
          </div>
        }
      />
      <div className={COLUMNS}>
        <Panel
          title={
            family === "above"
              ? `Bitcoin above a level at ${hourOfDay(hour.closeTs)}`
              : `Bitcoin between two prices at ${hourOfDay(hour.closeTs)}`
          }
          description={
            <>
              Closes in{" "}
              <Countdown
                until={hour.closeTs}
                now={now}
                className="font-medium text-foreground"
              />
              .{" "}
              {rows.length > 0 &&
                `${calls === 0 ? "None" : calls} of ${rows.length} worth buying`}
            </>
          }
        >
          {rows.length > 0 ? (
            <LadderTable
              rows={rows}
              price={price}
              linkTo={(ticker) => contractUrl({ ticker })}
            />
          ) : (
            <EmptyState
              title="None for this hour"
              description={`Kalshi lists no ${family === "above" ? "levels" : "ranges"} that end at ${hourOfDay(hour.closeTs)}.`}
            />
          )}
        </Panel>
        <div className="grid min-w-0 content-start gap-10">
          <Panel
            title={`Where ${hourOfDay(hour.closeTs)} lands`}
            description="The chance of each price range, read off the levels"
          >
            {hour.buckets.length > 0 ? (
              <LandingChart buckets={hour.buckets} price={price} />
            ) : (
              <EmptyState
                size="small"
                title="Not enough prices"
                description="This needs a bid and an ask on most levels."
              />
            )}
          </Panel>
          <Locks
            locks={hour.locks}
            contracts={[
              ...[desk?.current, desk?.next].filter((window) => window != null),
              ...hour.above,
              ...hour.ranges,
            ]}
          />
        </div>
      </div>
    </>
  )
}

function LevelsHeader({ action }: { action?: React.ReactNode }) {
  return (
    <PageHeader
      title="Levels"
      description="Where Bitcoin ends the hour. Each row is one contract on Kalshi."
      action={action}
    />
  )
}

const LOCKS_SHOWN = 3

/** Prices that contradict each other pay whatever happens. Rare, small, and gone in seconds. */
function Locks({
  locks,
  contracts,
}: {
  /** The one with the most to gain first. */
  locks: readonly Lock[]
  /** Everything that ends with this hour. A 15-minute window can be part of a set too. */
  contracts: readonly ContractView[]
}) {
  const more = locks.length - LOCKS_SHOWN
  const nameOf = (ticker: string) => {
    const spec = contracts.find((view) => view.spec.ticker === ticker)?.spec
    return spec ? contractName(spec) : ticker
  }
  return (
    <Panel
      title="Contradicting prices"
      description="Buy every contract of a set and it pays whatever Bitcoin does"
    >
      {locks.length === 0 ? (
        <EmptyState
          size="small"
          title="None right now"
          description="They are rare, small, and gone within seconds."
        />
      ) : (
        <ul className="grid gap-3">
          {locks.slice(0, LOCKS_SHOWN).map((lock) => (
            <LockSet
              key={lock.legs.map((leg) => leg.ticker + leg.side).join()}
              lock={lock}
              nameOf={nameOf}
            />
          ))}
          {more > 0 && (
            <li className="text-ui text-muted-foreground">
              And {more} more with less to gain
            </li>
          )}
        </ul>
      )}
    </Panel>
  )
}

function LockSet({
  lock,
  nameOf,
}: {
  lock: Lock
  nameOf: (ticker: string) => string
}) {
  return (
    <li className="min-w-0 rounded-xl border bg-card p-4">
      <p className="flex flex-wrap items-baseline justify-between gap-x-4">
        <span className="font-semibold text-up">
          {signedCents(lock.profit)} a set after fees
        </span>
        <span className="text-ui text-muted-foreground">
          {lock.sets} {lock.sets === 1 ? "set" : "sets"} on offer
        </span>
      </p>
      <ul className="mt-2 divide-y text-ui">
        {lock.legs.map((leg) => (
          <li key={leg.ticker + leg.side}>
            <a
              href={contractUrl({ ticker: leg.ticker })}
              target="_blank"
              rel="noopener noreferrer"
              className="flex min-h-9 items-center gap-2 rounded-md hover:text-foreground pointer-coarse:min-h-11"
            >
              <span className="shrink-0 font-semibold">
                Buy {sideWord(leg.side)}
              </span>
              <span className="min-w-0 truncate text-soft">
                {nameOf(leg.ticker)}
              </span>
              <span className="ml-auto figure">{cents(leg.price)}</span>
              <ArrowUpRightIcon
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground"
              />
              <span className="sr-only">(opens Kalshi in a new tab)</span>
            </a>
          </li>
        ))}
      </ul>
    </li>
  )
}

function LevelsSkeleton() {
  return (
    <>
      <LevelsHeader />
      <div role="status" aria-label="Loading prices" className={COLUMNS}>
        <RowsSkeleton rows={15} />
        <div className="grid content-start gap-10">
          <Skeleton className="h-72 rounded-2xl" />
          <RowsSkeleton rows={3} />
        </div>
      </div>
    </>
  )
}
