"use client"

import type { FeedState, NoTradeReason, StopReason } from "@ktrader/core"
import { contractUrl } from "@ktrader/kalshi/links"
import { Button, buttonVariants } from "@ktrader/ui/components/button"
import { CalibrationChart } from "@ktrader/ui/kit/calibration-chart"
import { CallCard } from "@ktrader/ui/kit/call-card"
import { DayBars } from "@ktrader/ui/kit/day-bars"
import { Countdown, WindowBar } from "@ktrader/ui/kit/countdown"
import { EdgeChip } from "@ktrader/ui/kit/edge-chip"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { EdgeChart } from "@ktrader/ui/kit/edge-chart"
import { EquityChart } from "@ktrader/ui/kit/equity-chart"
import { FeedBadge } from "@ktrader/ui/kit/feed-badge"
import { LadderTable } from "@ktrader/ui/kit/ladder-table"
import { LandingChart } from "@ktrader/ui/kit/landing-chart"
import { MetricRow, MetricTile } from "@ktrader/ui/kit/metric-tile"
import { OddsCompare } from "@ktrader/ui/kit/odds-compare"
import { Panel } from "@ktrader/ui/kit/panel"
import { PickTable } from "@ktrader/ui/kit/pick-table"
import { ReasonText } from "@ktrader/ui/kit/reason-text"
import { Segmented } from "@ktrader/ui/kit/segmented"
import { SettlingStrip } from "@ktrader/ui/kit/settling-strip"
import { SetupNotice } from "@ktrader/ui/kit/setup-notice"
import { SizeSplit } from "@ktrader/ui/kit/size-split"
import { StatRow, StatTile } from "@ktrader/ui/kit/stat-tile"
import { TradeButton } from "@ktrader/ui/kit/trade-button"
import { TradeTape } from "@ktrader/ui/kit/trade-tape"
import {
  BACKTEST_WORDS,
  NO_TRADE_WORDS,
  STOP_WORDS,
} from "@ktrader/ui/lib/words"
import { signedDollars } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { InboxIcon } from "lucide-react"
import Link from "next/link"
import * as React from "react"

import { SAMPLE_NAMES } from "@/app/kit/sample-names"
import {
  brokenEdge,
  decidedQuote,
  decidedScore,
  downQuote,
  downScore,
  emptyQuote,
  equityOf,
  fadingEdge,
  fewBuckets,
  sampleBins,
  sampleDesk,
  sampleFeeds,
  sampleFlow,
  sampleHour,
  sampleOrders,
  samplePath,
  samplePlan,
  SAMPLE_NOW,
  SIX_DIGIT_PRICE,
  sixDigitRanges,
  smallStakes,
  upScore,
  waitScore,
  windowQuote,
  windowSpec,
} from "@/app/kit/samples"
import { PriceChart } from "@/components/price-chart"
import { SettingsFieldView } from "@/components/settings/fields"
import { SETTING_FIELDS } from "@/lib/settings/registry"
import { missingSettings } from "@/lib/setup"

const HREF = contractUrl(windowSpec)
const linkTo = (ticker: string) => contractUrl({ ticker })
const keysOf = <T extends string>(words: Record<T, unknown>) =>
  Object.keys(words) as T[]

/** A profit that adds up over a week, and what each of its days made, in micro-dollars. */
const SAMPLE_LINE = [-2, 58, 78, 98, 124, 176.6, 172.6]
const SAMPLE_DAYS = SAMPLE_LINE.map((sum, at) => ({
  day: `2026-12-${22 + at}`,
  value: Math.round((sum - (SAMPLE_LINE[at - 1] ?? 0)) * 1_000_000),
}))

const PRICE = sampleDesk.index?.value ?? null
const { openTs, closeTs, floorStrike } = windowSpec
const HOURLY_ROW = sampleHour.above.find(
  ({ score }) => score.verdict.kind === "trade"
)

/** Every component in every state. All values are samples. */
export function Gallery() {
  const [family, setFamily] = React.useState<"above" | "ranges">("above")
  return (
    <div className="grid gap-14">
      <header className="grid gap-4">
        <h1 className="text-3xl headline md:text-4xl">Component gallery</h1>
        <nav aria-label="Whole pages with sample data">
          <ul className="flex flex-wrap gap-2">
            {SAMPLE_NAMES.map((name) => (
              <li key={name}>
                <Link
                  href={`/kit/${name}`}
                  className={cn(
                    buttonVariants({ variant: "outline" }),
                    "touch-target"
                  )}
                >
                  {name}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </header>

      <Group title="Call card" wide>
        <State name="Trade: up">
          <CallCard
            market={windowSpec}
            quote={windowQuote}
            score={upScore}
            plan={samplePlan(windowSpec, windowQuote, upScore)}
            now={SAMPLE_NOW}
            href={HREF}
          />
        </State>
        <State name="Trade: down">
          <CallCard
            market={windowSpec}
            quote={downQuote}
            score={downScore}
            plan={samplePlan(windowSpec, downQuote, downScore)}
            now={SAMPLE_NOW}
            href={HREF}
          />
        </State>
        {keysOf<NoTradeReason>(NO_TRADE_WORDS).map((reason) => (
          <State key={reason} name={`Wait: ${reason}`}>
            <CallCard
              market={windowSpec}
              quote={reason === "no_quote" ? emptyQuote : windowQuote}
              score={waitScore(reason)}
              plan={samplePlan(
                windowSpec,
                reason === "no_quote" ? emptyQuote : windowQuote,
                waitScore(reason)
              )}
              now={SAMPLE_NOW}
              href={HREF}
            />
          </State>
        ))}
        {HOURLY_ROW?.quote && (
          <State name="Trade on an hourly level">
            <CallCard
              market={HOURLY_ROW.spec}
              quote={HOURLY_ROW.quote}
              score={HOURLY_ROW.score}
              plan={HOURLY_ROW.plan}
              now={SAMPLE_NOW}
              href={linkTo(HOURLY_ROW.spec.ticker)}
            />
          </State>
        )}
        <State name="Nearly decided, in tenths of a cent">
          <CallCard
            market={windowSpec}
            quote={decidedQuote}
            score={decidedScore}
            plan={samplePlan(windowSpec, decidedQuote, decidedScore)}
            now={closeTs - 100_000}
            href={HREF}
          />
        </State>
        <State name="Final minute">
          <CallCard
            market={windowSpec}
            quote={windowQuote}
            score={upScore}
            plan={samplePlan(windowSpec, windowQuote, upScore)}
            now={closeTs - 32_000}
            href={HREF}
          />
        </State>
        <State name="Closed">
          <CallCard
            market={windowSpec}
            quote={null}
            score={upScore}
            plan={samplePlan(windowSpec, windowQuote, upScore)}
            now={closeTs + 4000}
            href={HREF}
          />
        </State>
        <State name="Before the browser knows the time">
          <CallCard
            market={windowSpec}
            quote={windowQuote}
            score={upScore}
            plan={samplePlan(windowSpec, windowQuote, upScore)}
            now={null}
            href={HREF}
          />
        </State>
      </Group>

      <Group title="Price chart" wide>
        <State name="Half way">
          <PriceChart
            path={samplePath}
            strike={floorStrike}
            openTs={openTs}
            closeTs={closeTs}
            source="official"
            landing={{ expected: 50_114, sd: 96 }}
          />
        </State>
        <State name="Strike not known yet, estimated price">
          <PriceChart
            path={samplePath.slice(0, 90)}
            strike={null}
            openTs={openTs}
            closeTs={closeTs}
            source="estimate"
          />
        </State>
        <State name="Ten updates a second">
          <BusyChart />
        </State>
        <State name="Final minute, still to come">
          <SettlingStrip
            settling={null}
            target={floorStrike}
            closeTs={closeTs}
            now={SAMPLE_NOW}
          />
        </State>
        <State name="Final minute, average so far">
          <div className="grid gap-4">
            <SettlingStrip
              settling={{ readings: 28, average: 50_104.31, needed: 50_049.77 }}
              target={50_075.22}
              closeTs={closeTs}
              now={closeTs - 32_000}
            />
            <SettlingStrip
              settling={{ readings: 51, average: 50_061.4, needed: 50_153.54 }}
              target={50_075.22}
              closeTs={closeTs}
              now={closeTs - 9_000}
            />
            <SettlingStrip
              settling={{ readings: 60, average: 50_104.31, needed: null }}
              target={50_075.22}
              closeTs={closeTs}
              now={closeTs}
            />
          </div>
        </State>
      </Group>

      <Group title="Odds side by side">
        <State name="ktrader sees more">
          <OddsCompare
            score={upScore}
            quote={windowQuote}
            question="Bitcoin ends at or above $50,075.22"
          />
        </State>
        <State name="ktrader sees less">
          <OddsCompare
            score={downScore}
            quote={downQuote}
            question="Bitcoin ends at or above $50,075.22"
          />
        </State>
        <State name="Nearly decided, in tenths of a cent">
          <OddsCompare
            score={decidedScore}
            quote={decidedQuote}
            question="Bitcoin ends at or above $50,075.22"
          />
        </State>
        <State name="Model does not count yet">
          <OddsCompare
            score={waitScore("unproven")}
            quote={windowQuote}
            question="Bitcoin ends at or above $50,075.22"
          />
        </State>
        <State name="Only an offer to sell">
          <OddsCompare
            score={{ model: 0.031, blended: null, modelWeight: 0 }}
            quote={{ bid: null, ask: 200 }}
            question="Bitcoin ends above $50,800"
          />
        </State>
        <State name="Nothing known">
          <OddsCompare
            score={{ model: null, blended: null, modelWeight: 0 }}
            quote={{ bid: null, ask: null }}
            question="Bitcoin ends at or above the opening price"
          />
        </State>
      </Group>

      <Group title="Hourly levels" wide>
        <State name="With the price between two levels">
          <Segmented
            className="mb-4 w-fit"
            label="Contract family"
            value={family}
            onChange={setFamily}
            segments={[
              { value: "above", label: "Above" },
              { value: "ranges", label: "Range" },
            ]}
          />
          <LadderTable
            rows={sampleHour[family]}
            price={PRICE}
            linkTo={linkTo}
          />
        </State>
        <State name="The picks, with the prices to buy and sell at">
          <PickTable
            caption="Sample picks"
            rows={sampleHour[family]}
            price={PRICE}
            linkTo={linkTo}
          />
        </State>
        <State name="Ranges with six-digit prices">
          <PickTable
            caption="Sample picks above $100,000"
            rows={sixDigitRanges}
            price={SIX_DIGIT_PRICE}
            linkTo={linkTo}
          />
        </State>
        <State name="Only the rows around the price">
          <LadderTable
            rows={sampleHour.above}
            most={9}
            price={PRICE}
            linkTo={linkTo}
          />
        </State>
        <State name="Where the hour lands">
          <LandingChart buckets={sampleHour.buckets} price={PRICE} />
        </State>
        <State name="A few ranges, before ktrader has odds">
          <LandingChart buckets={fewBuckets} price={PRICE} />
        </State>
      </Group>

      <Group title="Flow" wide>
        <State name="By order size">
          <SizeSplit flow={sampleFlow.all} />
        </State>
        <State name="A quiet minute">
          <SizeSplit
            flow={{
              tiers: {
                mega: { yes: 0, no: 0, orders: 0 },
                whale: { yes: 0, no: 0, orders: 0 },
                mid: { yes: 0, no: 0, orders: 0 },
                retail: { yes: 12_000_000, no: 21_500_000, orders: 4 },
              },
            }}
          />
        </State>
        <State name="Recent orders">
          <TradeTape orders={sampleOrders.slice(0, 16)} />
        </State>
      </Group>

      <Group title="Track record" wide>
        <State name="Calibration">
          <CalibrationChart bins={sampleBins} />
        </State>
        <State name="Profit over time">
          <EquityChart points={equityOf(3, 79.6)} />
        </State>
        <State name="Losing, one day">
          <EquityChart
            points={equityOf(8, -18.2, 40, 600_000)}
            label="Profit today"
          />
        </State>
        <State name="A few cents">
          <EquityChart points={smallStakes} label="Profit today" />
        </State>
        <State name="The first trade">
          <EquityChart points={smallStakes.slice(1, 2)} label="Profit today" />
        </State>
        <State name="Profit each day">
          <DayBars
            days={SAMPLE_DAYS}
            label="Profit after fees of each day"
            flat={1_000_000}
            say={signedDollars}
          />
        </State>
        <State name="An edge that fades">
          <EdgeChart points={fadingEdge} days={30} />
        </State>
        <State name="An edge with weeks without a trade">
          <EdgeChart points={brokenEdge} days={30} />
        </State>
      </Group>

      <Group title="Numbers">
        <State name="Stat tiles">
          <StatRow>
            <StatTile label="Edge" value="+6.2" unit="¢" direction="up" />
            <StatTile
              label="Worst day"
              value={"\u2212$41.20"}
              direction="down"
              note="Nov 18"
            />
            <StatTile label="Calls" value="3,599" note="21 days" />
            <StatTile label="Not known" value={null} note="Needs a day" />
          </StatRow>
        </State>
        <State name="Metric tiles">
          <MetricRow>
            <MetricTile
              label="Profit"
              value="+$172.60"
              explain="What the trades of these days made after fees."
              verdict="better"
              change="+$7.60"
              against="the 7 days before"
              line={SAMPLE_LINE}
            />
            <MetricTile
              label="Largest fall"
              value="$4.00"
              verdict="worse"
              change="+$4.00"
              against="the 7 days before"
              line={[0, 0, 0, 0, 0, 0, 4]}
            />
            <MetricTile
              label="Trades"
              value="117"
              verdict="more"
              change="+42"
              against="the 7 days before"
              line={[15, 15, 15, 15, 15, 21, 21]}
            />
            <MetricTile
              label="Win rate"
              value={null}
              verdict={null}
              change={null}
              against="the 7 days before"
              alone="No trades in these 7 days"
              line={[null, null, null]}
            />
          </MetricRow>
        </State>
        <State name="Countdowns">
          <div className="grid gap-4 text-3xl display">
            <Countdown until={closeTs} now={SAMPLE_NOW} />
            <Countdown until={closeTs + 3_600_000} now={SAMPLE_NOW} />
            <Countdown until={closeTs} now={null} />
            <WindowBar from={openTs} until={closeTs} now={SAMPLE_NOW} />
          </div>
        </State>
        <State name="Edges">
          <div className="flex flex-wrap items-center gap-2 figure text-ui">
            <EdgeChip edge={620} side="yes" call />
            <EdgeChip edge={510} side="no" call />
            <EdgeChip edge={120} side="yes" />
            <EdgeChip edge={-340} side="yes" />
            <EdgeChip edge={null} side="no" />
          </div>
        </State>
        <State name="Trade buttons">
          <div className="grid grid-cols-2 gap-2.5">
            <TradeButton side="yes" price={5500} href={HREF} emphasis="solid" />
            <TradeButton side="no" price={4700} href={HREF} />
            <TradeButton side="yes" price={null} href={HREF} />
            <TradeButton side="no" price={4730} href={HREF} emphasis="solid" />
          </div>
        </State>
      </Group>

      <Group title="Feeds and setup">
        <State name="Feed badges">
          <ul className="grid gap-3">
            {[
              ...sampleFeeds,
              {
                id: "c",
                label: "Kalshi",
                state: "connecting" satisfies FeedState as FeedState,
                delayMs: null,
                note: null,
              },
            ].map((feed) => (
              <li key={feed.id}>
                <FeedBadge feed={feed} />
              </li>
            ))}
          </ul>
        </State>
        <State name="Everything missing">
          <SetupNotice missing={missingSettings({})} />
        </State>
        <State name="One thing missing">
          <SetupNotice
            missing={missingSettings({
              KALSHI_API_KEY_ID: "set",
              KALSHI_PRIVATE_KEY: "set",
              BLOB_STORE_ID: "set",
              CRON_SECRET: "set",
            })}
          />
        </State>
        <State name="Empty state">
          <EmptyState
            icon={<InboxIcon />}
            title="No orders yet"
            description="They appear here as soon as somebody trades."
            action={
              <Button variant="outline" className="touch-target">
                Try again
              </Button>
            }
          />
        </State>
        <State name="Small empty state">
          <EmptyState
            size="small"
            title="No orders yet"
            description="They appear here as soon as somebody trades."
          />
        </State>
      </Group>

      <Group title="Reasons in plain words">
        {keysOf(NO_TRADE_WORDS).map((reason) => (
          <State key={reason} name={`Wait: ${reason}`}>
            <ReasonText about="wait" reason={reason} />
          </State>
        ))}
        {keysOf<StopReason>(STOP_WORDS).map((reason) => (
          <State key={reason} name={`Bot stopped: ${reason}`}>
            <ReasonText about="stop" reason={reason} />
          </State>
        ))}
        {keysOf(BACKTEST_WORDS).map((reason) => (
          <State key={reason} name={`Backtest: ${reason}`}>
            <ReasonText about="backtest" reason={reason} />
          </State>
        ))}
      </Group>

      <Group title="Settings that a plan does not include">
        {SETTING_FIELDS.map((field) => (
          <State key={field.key} name={field.label}>
            <SettingsFieldView
              field={field}
              isLocked
              profile={{ name: "Sample Person" }}
            />
          </State>
        ))}
      </Group>
    </div>
  )
}

function Group({
  title,
  wide = false,
  children,
}: {
  title: string
  wide?: boolean
  children: React.ReactNode
}) {
  return (
    <Panel title={title} className="border-t pt-6">
      <div
        className={
          wide
            ? "grid gap-x-8 gap-y-10 lg:grid-cols-2"
            : "grid gap-x-8 gap-y-10 sm:grid-cols-2 xl:grid-cols-3"
        }
      >
        {children}
      </div>
    </Panel>
  )
}

function State({
  name,
  children,
}: {
  name: string
  children: React.ReactNode
}) {
  return (
    <div className="min-w-0">
      <h3 className="mb-3 text-xs text-muted-foreground">
        Sample. <span className="text-soft">{name}</span>
      </h3>
      {children}
    </div>
  )
}

/** Adds a point ten times a second, to see that the chart keeps up. */
function BusyChart() {
  const [extra, setExtra] = React.useState(0)
  const [running, setRunning] = React.useState(false)
  React.useEffect(() => {
    if (!running) return
    const timer = window.setInterval(
      () => setExtra((n) => (n >= 3900 ? 0 : n + 1)),
      100
    )
    return () => window.clearInterval(timer)
  }, [running])
  const last = samplePath.at(-1)
  const more = Array.from({ length: extra }, (_, i) => ({
    ts: SAMPLE_NOW + (i + 1) * 100,
    index: (last?.index ?? 0) + Math.sin(i / 40) * 34,
    model: 0.6 + Math.sin(i / 40) * 0.2,
    market: 0.55 + Math.sin(i / 40) * 0.12,
  }))
  return (
    <div className="grid gap-3">
      <PriceChart
        path={[...samplePath, ...more]}
        strike={floorStrike}
        openTs={openTs}
        closeTs={closeTs}
        source="official"
        landing={{ expected: 50_114, sd: 96 }}
      />
      <Button
        variant="outline"
        className="w-fit touch-target"
        onClick={() => setRunning(!running)}
      >
        {running ? "Stop" : "Start"} sample updates
      </Button>
    </div>
  )
}
