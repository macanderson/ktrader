"use client"

import type { Desk, IndexView, WindowView } from "@ktrader/core"
import { contractUrl, seriesUrl } from "@ktrader/kalshi/links"
import { currentWindow, nextWindow } from "@ktrader/kalshi/tickers"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { CallCard } from "@ktrader/ui/kit/call-card"
import { Countdown } from "@ktrader/ui/kit/countdown"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { LadderTable } from "@ktrader/ui/kit/ladder-table"
import { LampCard } from "@ktrader/ui/kit/lamp-card"
import { LandingChart } from "@ktrader/ui/kit/landing-chart"
import { OddsCompare } from "@ktrader/ui/kit/odds-compare"
import { Panel } from "@ktrader/ui/kit/panel"
import { SettlingStrip } from "@ktrader/ui/kit/settling-strip"
import { SizeSplit } from "@ktrader/ui/kit/size-split"
import { ContractButton } from "@ktrader/ui/kit/trade-button"
import {
  bitcoin,
  centsValue,
  hourOfDay,
  timeOfDay,
  timeRange,
} from "@ktrader/ui/lib/format"
import { KIND_WORDS } from "@ktrader/ui/lib/words"
import { ArrowUpRightIcon } from "lucide-react"

import { AlertFeed } from "@/components/alert-feed"
import { EventStrip } from "@/components/event-strip"
import { useClock, useLive } from "@/components/live-provider"
import { MoreLink } from "@/components/more-link"
import { PriceChart } from "@/components/price-chart"
import { flowNotice } from "@/lib/flow-notice"

const LATEST_ALERTS = 8

/**
 * Room for `LATEST_ALERTS` signals of two lines each: 4.25rem a signal in a narrow
 * column, 5.125rem in a wide one, as `AlertFeed` draws them.
 */
const SIGNALS_ROOM = "lg:min-h-[34rem] lg:@min-[22rem]/panel:min-h-[41rem]"
/** The levels in play. The rest is one click away. */
const LEVELS_SHOWN = 13

/**
 * The page to keep open. The call comes first in the document and on a phone; on
 * a wide screen it stands in the middle, between the hour's levels and the feed.
 */
export function NowView({ setup }: { setup?: React.ReactNode }) {
  const live = useLive()
  const now = useClock()
  if (live.state === "connecting") return <NowSkeleton />
  const desk = live.state === "ready" ? live.desk : null
  const hour = desk?.hours[0]
  const flow = desk?.current?.flow
  const flowFrom = desk?.current?.flowFrom ?? null
  const notice = flowNotice(desk?.current ?? null, {
    isConnected: desk !== null,
    isWindowOpen: now !== null && currentWindow(now) !== null,
  })
  return (
    <>
      <h1 className="sr-only">Now</h1>
      {desk && <EventStrip event={desk.nextEvent} now={now} />}
      <Columns
        main={
          <>
            {desk?.current ? (
              <CurrentWindow
                window={desk.current}
                index={desk.index}
                now={now}
              />
            ) : (
              <NoWindow connected={desk !== null} now={now} />
            )}
            {desk?.next && <NextWindow window={desk.next} now={now} />}
            {setup}
          </>
        }
        signals={
          <Panel title="Signals" description="Newest first">
            {/* Beside the call, the list has room for all its lines from the start: a new signal moves nothing under it. */}
            <div className={SIGNALS_ROOM}>
              {live.state === "ready" && live.alerts.length > 0 ? (
                <AlertFeed alerts={live.alerts.slice(0, LATEST_ALERTS)} />
              ) : (
                <EmptyState
                  size="small"
                  title="Nothing yet"
                  description="New calls, big orders and results show up here."
                />
              )}
            </div>
          </Panel>
        }
        levels={
          <>
            <Panel
              title={
                hour ? `${hourOfDay(hour.closeTs)} levels` : "Hourly levels"
              }
              description={
                hour && (
                  <>
                    Closes in{" "}
                    <Countdown
                      until={hour.closeTs}
                      now={now}
                      className="font-medium text-foreground"
                    />
                  </>
                )
              }
              action={hour && <MoreLink href="/levels">All levels</MoreLink>}
            >
              {hour && hour.above.length > 0 ? (
                <LadderTable
                  rows={hour.above}
                  most={LEVELS_SHOWN}
                  price={desk?.index?.value ?? null}
                  linkTo={(ticker) => contractUrl({ ticker })}
                />
              ) : (
                <EmptyState
                  title="No levels yet"
                  description="Kalshi's hourly contracts, each with ktrader's odds and the edge after fees."
                />
              )}
            </Panel>
            {hour && hour.buckets.length > 0 && (
              <Panel title={`Where ${hourOfDay(hour.closeTs)} lands`}>
                <LandingChart
                  buckets={hour.buckets}
                  price={desk?.index?.value ?? null}
                />
              </Panel>
            )}
          </>
        }
        flow={
          <>
            <Panel
              title="Flow this window"
              description={
                flow && flowFrom !== null
                  ? `Net dollars by order size since ${timeOfDay(flowFrom)}`
                  : "Net dollars by order size"
              }
              action={flow && <MoreLink href="/flow">Flow</MoreLink>}
            >
              {notice ? (
                <EmptyState
                  size="small"
                  title={notice.title}
                  description={notice.description}
                />
              ) : (
                flow && <SizeSplit flow={flow.all} />
              )}
            </Panel>
            {desk?.current?.quote && (
              <Panel title="Two opinions">
                <OddsCompare
                  score={desk.current.score}
                  quote={desk.current.quote}
                  question={
                    desk.current.spec.floorStrike === null
                      ? "Bitcoin ends at or above the opening price"
                      : `Bitcoin ends at or above ${bitcoin(desk.current.spec.floorStrike)}`
                  }
                />
              </Panel>
            )}
          </>
        }
      />
    </>
  )
}

/** Rows that share the leftover height let each column flow on its own, without gaps. */
function Columns({
  main,
  signals,
  levels,
  flow,
}: Record<"main" | "signals" | "levels" | "flow", React.ReactNode>) {
  return (
    <div className="mt-4 grid gap-x-6 gap-y-10 *:grid *:min-w-0 *:content-start lg:grid-cols-[minmax(0,1fr)_19rem] lg:grid-rows-[auto_1fr_auto] desk:grid-cols-[27rem_minmax(0,1fr)_19rem] desk:grid-rows-[auto_1fr] 2xl:grid-cols-[32rem_minmax(0,1fr)_22rem]">
      <div className="gap-7 lg:row-span-2 desk:col-start-2 desk:row-start-1 desk:border-x desk:px-6">
        {main}
      </div>
      <div className="lg:col-start-2 lg:row-start-1 desk:col-start-3">
        {signals}
      </div>
      <div className="gap-9 lg:col-start-1 lg:row-start-3 desk:row-span-2 desk:row-start-1">
        {levels}
      </div>
      <div className="gap-9 lg:col-start-2 lg:row-span-2 lg:row-start-2 desk:col-start-3 desk:row-span-1">
        {flow}
      </div>
    </div>
  )
}

function CurrentWindow({
  window,
  index,
  now,
}: {
  window: WindowView
  index: IndexView | null
  now: number | null
}) {
  const { spec, quote, score, fair, path, settling } = window
  return (
    <>
      <CallCard
        market={spec}
        quote={quote}
        score={score}
        now={now}
        href={contractUrl(spec)}
      />
      {settling && spec.floorStrike !== null && (
        <SettlingStrip settling={settling} target={spec.floorStrike} />
      )}
      {path.length > 0 ? (
        <PriceChart
          path={path}
          strike={spec.floorStrike}
          openTs={spec.openTs}
          closeTs={spec.closeTs}
          source={index?.source ?? "estimate"}
          landing={fair}
        />
      ) : (
        <EmptyState
          title="The chart starts with the first price"
          description="Bitcoin against the target, with both sets of odds underneath."
        />
      )}
    </>
  )
}

/** The timetable is known without a feed, so the clock and the link are real. Everything else waits. */
function NoWindow({
  connected,
  now,
}: {
  connected: boolean
  now: number | null
}) {
  const open = now === null ? null : currentWindow(now)
  const window = open ?? (now === null ? null : nextWindow(now))
  const [title, detail] = !connected
    ? [
        "Live prices are not connected",
        "ktrader shows no odds and makes no call until real prices arrive.",
      ]
    : open
      ? [
          "Waiting for this contract",
          "Kalshi lists a new one every 15 minutes. Its prices show up here as soon as they arrive.",
        ]
      : [
          "Kalshi has no open window",
          "There is nothing to call until the next one opens.",
        ]
  return (
    <>
      <section aria-label="Current call" className="@container/call">
        <LampCard
          tone="wait"
          kind={KIND_WORDS.updown}
          name={
            window
              ? `${timeRange(window.openTs, window.closeTs)} ET`
              : "This quarter hour"
          }
          from={window?.openTs ?? 0}
          until={window?.closeTs ?? 0}
          countTo={open ? undefined : window?.openTs}
          countLabel={window && !open ? "to open" : "to close"}
          now={now}
          answer="NO CALL"
          reason={
            <div className="max-w-[46ch] text-sm">
              <p className="text-lg font-semibold tracking-tight">{title}</p>
              <p className="mt-1 text-muted-foreground">{detail}</p>
            </div>
          }
        >
          <ContractButton
            href={open ? contractUrl(open) : seriesUrl("KXBTC15M")}
            className="justify-self-start"
          >
            {open
              ? "Open this contract on Kalshi"
              : "Open the market on Kalshi"}
          </ContractButton>
        </LampCard>
      </section>
      <EmptyState
        title="No chart yet"
        description="Bitcoin against the target, with both sets of odds underneath."
      />
    </>
  )
}

/** Kalshi lists the next window early, sometimes with prices. */
function NextWindow({
  window: { spec, quote },
  now,
}: {
  window: NonNullable<Desk["next"]>
  now: number | null
}) {
  const price = (value: number | null | undefined) =>
    value == null ? "–" : centsValue(value)
  return (
    <a
      href={contractUrl(spec)}
      target="_blank"
      rel="noopener noreferrer"
      className="flex min-h-12 flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border bg-card px-4 py-2.5 text-ui hover:border-border-strong"
    >
      <span className="eyebrow text-muted-foreground">Next</span>
      <span className="font-semibold tabular-nums">
        {timeRange(spec.openTs, spec.closeTs)}
      </span>
      <span className="text-muted-foreground">
        {now === null
          ? `opens at ${timeOfDay(spec.openTs)}`
          : now < spec.openTs && (
              <>
                opens in <Countdown until={spec.openTs} now={now} />
              </>
            )}
      </span>
      <span className="ml-auto flex items-center gap-2 font-medium">
        <span className="font-normal text-muted-foreground">Bid / ask</span>
        <span className="figure">
          {price(quote?.bid)} / {price(quote?.ask)}
        </span>
        <ArrowUpRightIcon
          aria-hidden="true"
          className="size-4 text-muted-foreground"
        />
      </span>
      <span className="sr-only">(opens Kalshi in a new tab)</span>
    </a>
  )
}

function NowSkeleton() {
  return (
    <div role="status" aria-label="Loading prices">
      <Columns
        main={
          <>
            <Skeleton className="h-[30rem] rounded-3xl" />
            <Skeleton className="h-80 rounded-2xl" />
          </>
        }
        signals={<RowsSkeleton rows={6} />}
        levels={<RowsSkeleton rows={14} />}
        flow={<RowsSkeleton rows={4} />}
      />
    </div>
  )
}

/** A heading and some rows, the shape most panels have. */
export function RowsSkeleton({ rows }: { rows: number }) {
  return (
    <div className="grid gap-3">
      <Skeleton className="h-5 w-32" />
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-8" />
      ))}
    </div>
  )
}
