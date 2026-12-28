import type { ScoreLine } from "@ktrader/core"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { decimal, signedDecimal } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"

import { DataTable } from "@/components/data-table"
import { MoreLink } from "@/components/more-link"
import { PageHeader } from "@/components/page-header"
import { RowsSkeleton } from "@/components/views/now"
import { isKalshi, versusKalshi } from "@/lib/records"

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

/** How ktrader makes up its mind, and how good that has been. */
export function LabView({
  scores,
  setup,
}: {
  /** One line for every source of odds. Null until results are in. */
  scores: ScoreLine[] | null
  setup?: React.ReactNode
}) {
  return (
    <div className="grid gap-x-10 gap-y-10 xl:grid-cols-[minmax(0,1fr)_minmax(0,30rem)]">
      <div className="grid min-w-0 content-start gap-10">
        <HowItDecides />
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
  )
}

function HowItDecides() {
  return (
    <Panel title="From a price to a call">
      <ol className="grid gap-px overflow-hidden rounded-3xl border bg-border @2xl/panel:grid-cols-2">
        {STEPS.map(({ title, text }, i) => (
          <li key={title} className="flex gap-4 bg-card p-5 md:p-6">
            <span
              aria-hidden="true"
              className="text-2xl leading-none display text-faint"
            >
              {i + 1}
            </span>
            <div>
              <h3 className="font-semibold tracking-tight">{title}</h3>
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
                {signedDecimal(score.versusMarket, 4)}{" "}
                {versusKalshi(score) !== "early" && (
                  <span className="text-muted-foreground">
                    ± {decimal(score.margin, 4)}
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
      <Skeleton className="h-96 rounded-3xl" />
      <RowsSkeleton rows={6} />
    </div>
  )
}
