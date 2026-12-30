"use client"

import type { HourView, Lock } from "@ktrader/core"
import { CONTRACT } from "@ktrader/core/units"
import { contractUrl } from "@ktrader/kalshi/links"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { LadderTable } from "@ktrader/ui/kit/ladder-table"
import { LandingChart } from "@ktrader/ui/kit/landing-chart"
import { Panel } from "@ktrader/ui/kit/panel"
import { PickTable } from "@ktrader/ui/kit/pick-table"
import { Segmented } from "@ktrader/ui/kit/segmented"
import {
  cents,
  contracts,
  hourOfDay,
  signedCents,
} from "@ktrader/ui/lib/format"
import { contractName, sideWord } from "@ktrader/ui/lib/words"
import { ArrowUpRightIcon, LayersIcon } from "lucide-react"
import * as React from "react"

import { TimeLeft } from "@/components/live-provider"
import { PageHeader } from "@/components/page-header"
import { RowsSkeleton } from "@/components/views/now"
import { openCalls } from "@/lib/calls"
import { useDesk, useLiveState, useProblem } from "@/lib/live"
import { bitcoinPrice, hourAt, hourCloses, windowSpecs } from "@/lib/live/parts"
import { offTitle } from "@/lib/live/problem-words"

const COLUMNS =
  "grid gap-x-10 gap-y-10 xl:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]"

type Family = "above" | "ranges"
/** What to do with each contract, or the odds and the edges behind it. */
type Show = "picks" | "odds"

/** Every hourly contract near the price, with room for both families and the hours after this one. */
export function LevelsView({ setup }: { setup?: React.ReactNode }) {
  const state = useLiveState()
  const problem = useProblem()
  const [closeTs, setCloseTs] = React.useState<number | null>(null)
  const [family, setFamily] = React.useState<Family>("above")
  const [show, setShow] = React.useState<Show>("picks")
  const closes = useDesk(hourCloses) ?? []
  // The chosen hour ends while the page is open. Then the next one takes its place.
  const hour = useDesk((desk) => hourAt(desk, closeTs))
  if (state === "connecting") return <LevelsSkeleton />
  if (!hour)
    return (
      <>
        <LevelsHeader />
        <div className={COLUMNS}>
          <EmptyState
            size="page"
            icon={<LayersIcon />}
            title={
              state === "off"
                ? offTitle(problem)
                : "No hourly contracts are open"
            }
            description="Each level Kalshi lists for the hour, from high to low: its price, ktrader's odds and the edge after fees on both sides."
          />
          {setup}
        </div>
      </>
    )

  return (
    <>
      <LevelsHeader
        action={
          <div className="flex flex-wrap gap-3">
            {closes.length > 1 && (
              <Segmented
                label="Hour"
                value={String(hour.closeTs)}
                onChange={(value) => setCloseTs(Number(value))}
                segments={closes.map((close) => ({
                  value: String(close),
                  label: hourOfDay(close),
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
            <Segmented
              label="What to show"
              value={show}
              onChange={setShow}
              segments={[
                { value: "picks", label: "Picks" },
                { value: "odds", label: "Odds" },
              ]}
            />
          </div>
        }
      />
      <div className={COLUMNS}>
        <Ladder hour={hour} family={family} show={show} />
        <div className="grid min-w-0 content-start gap-10">
          <Landing hour={hour} />
          <Locks hour={hour} />
        </div>
      </div>
    </>
  )
}

function Ladder({
  hour,
  family,
  show,
}: {
  hour: HourView
  family: Family
  show: Show
}) {
  const price = useDesk(bitcoinPrice)
  const rows = hour[family]
  const calls = openCalls(rows).length
  const linkTo = (ticker: string) => contractUrl({ ticker })
  return (
    <Panel
      title={
        family === "above"
          ? `Bitcoin above a level at ${hourOfDay(hour.closeTs)}`
          : `Bitcoin between two prices at ${hourOfDay(hour.closeTs)}`
      }
      description={
        <>
          Closes in{" "}
          <TimeLeft
            until={hour.closeTs}
            className="font-medium text-foreground"
          />
          .{" "}
          {rows.length > 0 &&
            `${calls === 0 ? "None" : calls} of ${rows.length} worth buying`}
        </>
      }
    >
      {rows.length === 0 ? (
        <EmptyState
          title="None for this hour"
          description={`Kalshi lists no ${family === "above" ? "levels" : "ranges"} that end at ${hourOfDay(hour.closeTs)}.`}
        />
      ) : show === "picks" ? (
        <PickTable
          caption={`ktrader's picks for ${hourOfDay(hour.closeTs)}`}
          rows={rows}
          price={price}
          linkTo={linkTo}
        />
      ) : (
        <LadderTable rows={rows} price={price} linkTo={linkTo} />
      )}
    </Panel>
  )
}

function Landing({ hour: { closeTs, buckets } }: { hour: HourView }) {
  const price = useDesk(bitcoinPrice)
  return (
    <Panel
      title={`Where ${hourOfDay(closeTs)} lands`}
      description="The chance of each price range, read off the levels"
    >
      {buckets.length > 0 ? (
        <LandingChart buckets={buckets} price={price} />
      ) : (
        <EmptyState
          size="small"
          title="Not enough prices"
          description="This needs a bid and an ask on most levels."
        />
      )}
    </Panel>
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
function Locks({ hour: { locks, above, ranges } }: { hour: HourView }) {
  const windows = useDesk(windowSpecs) ?? []
  const more = locks.length - LOCKS_SHOWN
  const nameOf = (ticker: string) => {
    const spec =
      windows.find((window) => window.ticker === ticker) ??
      [...above, ...ranges].find((view) => view.spec.ticker === ticker)?.spec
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
          {contracts(lock.sets)} {lock.sets === CONTRACT ? "set" : "sets"} on
          offer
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
          <Skeleton className="h-72 rounded-xl" />
          <RowsSkeleton rows={3} />
        </div>
      </div>
    </>
  )
}
