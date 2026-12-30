import type { ScoreLine } from "@ktrader/core"
import type { Night } from "@ktrader/core/learning/trust"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { ChartTable } from "@ktrader/ui/kit/plot"
import { linePath, pad, scale } from "@ktrader/ui/lib/chart"
import { decimal, percent, signedDecimal } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import * as React from "react"

import { DataTable } from "@/components/data-table"
import { HeldBackNote, Problems } from "@/components/held-back"
import { MoreLink } from "@/components/more-link"
import { PageHeader } from "@/components/page-header"
import { RowsSkeleton } from "@/components/rows-skeleton"
import {
  type HeldBack,
  isKalshi,
  utcDate,
  versusKalshi,
  WEIGHT_SERIES,
  type WeightLine,
  weightLines,
} from "@/lib/records"

const STEPS = [
  {
    title: "How far can Bitcoin still move?",
    text: "From the price now, the target, the time left and how much Bitcoin has been moving, ktrader works out its own odds. Kalshi's price is left out on purpose.",
  },
  {
    title: "Who has been right so far?",
    text: "Those odds are combined with Kalshi's, and each counts for as much as it has earned. Until ktrader has proved better, its own odds count for almost nothing.",
  },
  {
    title: "What is left after costs?",
    text: "Kalshi's fee and the gap between buying and selling come off. What remains is the edge.",
  },
  {
    title: "Is it more than noise?",
    text: "A call needs an edge larger than the doubt in the odds. If it is not, the answer is wait, with the reason. That is the normal answer.",
  },
]

const VERDICT_WORDS = {
  better: "Better",
  worse: "Worse",
  unclear: "Unclear",
  early: "Too early",
}

/** What the nightly learner trusted on one series, night by night. */
export interface LabWeights {
  /** "KXBTC15M". */
  series: string
  /** Oldest first. Each begins at midnight UTC and says what was learned from the days before. */
  nights: readonly Night[]
  /** Nights that are left out because they are held back. */
  held: number
}

/** How ktrader makes up its mind, and how good that has been. */
export function LabView({
  scores,
  setup,
  weights,
  held,
  problems = [],
  noWeights = "Every night ktrader works out anew how far its own odds can be trusted, from the contracts that finished before. The first night comes a day after the scheduled jobs start.",
}: {
  /** One line for every source of odds. Null until results are in. */
  scores: ScoreLine[] | null
  setup?: React.ReactNode
  /** One entry for every series that something was learned about. Left out, the page says nothing about weights. */
  weights?: readonly LabWeights[]
  /** Set while some days are held back: the page then says which, and until when. */
  held?: HeldBack | null
  /** What could not be read, and what to do about it. */
  problems?: readonly string[]
  /** What to expect, while nothing has been learned. */
  noWeights?: string
}) {
  return (
    <>
      {(problems.length > 0 || held) && (
        <div className="mb-8 grid gap-3">
          <Problems problems={problems} />
          {held && (
            <HeldBackNote
              held={held}
              what="Until then they are in no score on this page, and the nights that learned from them are not shown."
            />
          )}
        </div>
      )}
      <div className="grid gap-x-10 gap-y-10 xl:grid-cols-[minmax(0,1fr)_minmax(0,30rem)]">
        <div className="grid min-w-0 content-start gap-10">
          <HowItDecides />
          {weights && <Weights weights={weights} empty={noWeights} />}
          <Credits />
        </div>
        <div className="grid min-w-0 content-start gap-10">
          <Panel
            title="Whose odds are best?"
            description="Scored on contracts that have ended. A lower error is better."
            action={<MoreLink href="/journal">Journal</MoreLink>}
          >
            {scores && scores.length > 0 ? (
              <Scores scores={scores} />
            ) : (
              <EmptyState
                title="No results yet"
                description="ktrader, Kalshi and simple rules of thumb are scored on the same contracts, so luck and skill can be told apart."
              />
            )}
          </Panel>
          {setup}
        </div>
      </div>
    </>
  )
}

function Weights({
  weights,
  empty,
}: {
  weights: readonly LabWeights[]
  empty: string
}) {
  return (
    <Panel
      title="How much ktrader's own odds count"
      description="Learned anew every night. At 0% Kalshi's price stands as it is, at 100% ktrader's odds take its place."
    >
      {weights.length > 0 ? (
        <div className="grid gap-9">
          {weights.map((one) => (
            <SeriesWeights key={one.series} weights={one} />
          ))}
        </div>
      ) : (
        <EmptyState title="Nothing learned yet" description={empty} />
      )}
    </Panel>
  )
}

const nightsWord = (count: number): string =>
  `${count.toLocaleString("en-US")} ${count === 1 ? "night" : "nights"}`

function SeriesWeights({
  weights: { series, nights, held },
}: {
  weights: LabWeights
}) {
  const id = React.useId()
  const { title, minutes } = WEIGHT_SERIES[series] ?? {
    title: series,
    minutes: null,
  }
  const lines = weightLines(nights, minutes)
  const newest = nights.at(-1)
  const shares = lines.flatMap(({ history }) =>
    history.map(({ share }) => share)
  )
  // One scale for all five lines, so that they can be compared. Zero is always on it.
  const [low, high] = pad(Math.min(0, ...shares), Math.max(0.05, ...shares))
  const counted = nights.filter(({ trust }) => trust.length > 0)
  return (
    <section aria-labelledby={id} className="grid gap-3">
      <div>
        <h3 id={id} className="text-lg headline">
          {title}
        </h3>
        <p className="text-ui text-muted-foreground">
          {newest
            ? `As it stood on ${utcDate(newest.ts)}, after ${nightsWord(nights.length)}.`
            : "No night to show yet."}
          {held > 0 && ` ${nightsWord(held)} after that are held back.`}
        </p>
      </div>
      {newest && (
        <>
          <DataTable
            caption={`${title}: how much ktrader's odds count, by part of a contract's life`}
            rows={lines}
            keyOf={({ part }) => part}
            columns={[
              {
                head: "Part of its life",
                cell: ({ part, when }) => (
                  <>
                    {part}
                    <span className="block text-xs font-normal text-muted-foreground">
                      {when}
                    </span>
                  </>
                ),
              },
              {
                head: "Counts for",
                numeric: true,
                cell: ({ now }) => (now ? percent(now.share) : "–"),
              },
              {
                head: "Give or take",
                numeric: true,
                wideOnly: true,
                cell: ({ now }) => (now ? percent(now.error) : "–"),
              },
              {
                head: "Night by night",
                numeric: true,
                cell: (line) => <Sparkline line={line} low={low} high={high} />,
              },
            ]}
          />
          {counted.length === 0 ? (
            <p className="text-ui text-muted-foreground">
              ktrader&rsquo;s odds do not count yet. That takes 14 days of
              results.
            </p>
          ) : (
            <ChartTable
              caption={`${title}: how much ktrader's odds counted, night by night`}
              head={["Night", ...lines.map(({ part }) => part)]}
              rows={counted.map(({ ts, trust }) => [
                utcDate(ts),
                ...trust.map(({ share }) => percent(share)),
              ])}
            />
          )}
        </>
      )}
    </section>
  )
}

/** One line over the nights, against the dashed line where our odds count for nothing. */
function Sparkline({
  line: { history },
  low,
  high,
}: {
  line: WeightLine
  low: number
  high: number
}) {
  const first = history[0]
  const last = history.at(-1)
  if (!first || !last || first === last)
    return <span className="text-faint">–</span>
  const x = scale(first.ts, last.ts)
  const y = scale(high, low)
  return (
    <svg
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      aria-hidden="true"
      className="ml-auto block h-7 w-20 overflow-visible @min-[34rem]/table:w-28"
    >
      <path
        d={`M0 ${y(0)}H100`}
        vectorEffect="non-scaling-stroke"
        className="fill-none stroke-faint [stroke-dasharray:3_3]"
      />
      <path
        d={linePath(history.map(({ ts, share }) => [x(ts), y(share)]))}
        vectorEffect="non-scaling-stroke"
        strokeWidth={1.5}
        strokeLinejoin="round"
        className="fill-none stroke-foreground"
      />
    </svg>
  )
}

function HowItDecides() {
  return (
    <Panel title="From a price to a call">
      <ol className="grid gap-px overflow-hidden rounded-xl border bg-border @2xl/panel:grid-cols-2">
        {STEPS.map(({ title, text }, i) => (
          <li key={title} className="flex gap-4 bg-card p-5 md:p-6">
            <span
              aria-hidden="true"
              className="text-3xl leading-none display text-faint"
            >
              {i + 1}
            </span>
            <div>
              <h3 className="text-lg headline">{title}</h3>
              <p className="mt-1.5 text-muted-foreground">{text}</p>
            </div>
          </li>
        ))}
      </ol>
    </Panel>
  )
}

function Scores({ scores }: { scores: readonly ScoreLine[] }) {
  return (
    <DataTable
      caption="Error of each source of odds"
      rows={[...scores].sort((a, b) => a.versusMarket - b.versusMarket)}
      keyOf={({ source }) => source}
      columns={[
        { head: "Odds from", cell: ({ label }) => label },
        {
          head: "Error",
          numeric: true,
          wideOnly: true,
          cell: ({ logLoss }) => decimal(logLoss, 4),
        },
        {
          head: "Against Kalshi",
          numeric: true,
          cell: (score) =>
            isKalshi(score) ? (
              "–"
            ) : (
              <span className="whitespace-nowrap">
                {signedDecimal(score.versusMarket, 4)}
                {versusKalshi(score) !== "early" && (
                  <span className="block text-xs text-muted-foreground">
                    {signedDecimal(score.versusMarket - score.margin, 4)} to{" "}
                    {signedDecimal(score.versusMarket + score.margin, 4)}
                  </span>
                )}
              </span>
            ),
        },
        {
          head: "So far",
          cell: (score) => {
            if (isKalshi(score)) return "To beat"
            const verdict = versusKalshi(score)
            return (
              <span
                className={cn(
                  verdict === "better" && "font-medium text-up",
                  verdict === "worse" && "font-medium text-down"
                )}
              >
                {VERDICT_WORDS[verdict]}
              </span>
            )
          },
        },
      ]}
    />
  )
}

function Credits() {
  return (
    <Panel title="Good to know">
      <ul className="grid max-w-[70ch] gap-2.5 text-ui text-muted-foreground">
        <li>
          ktrader is not part of Kalshi. Its links open the contract; you decide
          and place the order there.
        </li>
        <li>
          These contracts end on the average of an official Bitcoin index over
          the last 60 seconds, not on the last price.
        </li>
        <li>
          The price chart uses{" "}
          <a
            href="https://www.tradingview.com/"
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-soft underline underline-offset-4 hover:text-foreground"
          >
            TradingView
          </a>
          &rsquo;s Lightweight Charts™. Copyright © TradingView, Inc.
        </li>
      </ul>
    </Panel>
  )
}

export function LabHeader() {
  return (
    <PageHeader
      title="Lab"
      description="How ktrader makes up its mind, and how good that has been."
    />
  )
}

export function LabSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading"
      className="grid gap-10 xl:grid-cols-[minmax(0,1fr)_minmax(0,30rem)]"
    >
      <Skeleton className="h-96 rounded-xl" />
      <RowsSkeleton rows={6} />
    </div>
  )
}
