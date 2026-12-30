import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"

import type { BotWatch, WatchedSign } from "@/app/bot/api"
import { readWords, signWords, watchPromise } from "@/app/bot/watch-words"
import { DataTable } from "@/components/data-table"
import { MoreLink } from "@/components/more-link"
import { settingsPath } from "@/lib/settings/registry"

function Sign({ sign, unit }: { sign: WatchedSign; unit: "round" | "day" }) {
  const { state, detail } = signWords(sign, unit)
  return (
    <>
      {state}
      {detail && (
        <span className="block text-soft tabular-nums">{detail}</span>
      )}
    </>
  )
}

/** The signs of the watch: has an edge of this bot faded? They tell, and stop nothing. */
export function WatchPanel({ watch }: { watch: BotWatch | null }) {
  return (
    <Panel
      title="Signs of a fading edge"
      description="What the watch reads from this bot's rounds and from Kalshi's prices"
      action={<MoreLink href={settingsPath("alerts")}>False alarms</MoreLink>}
    >
      {watch === null ? (
        <EmptyState
          size="small"
          title="The signs could not be read"
          description="Load this page again in a minute. The bot does not need them to trade."
        />
      ) : (
        <div className="grid gap-6 rounded-xl border bg-card p-5 md:p-7">
          <p className="max-w-[80ch] text-ui">{watchPromise(watch)}</p>
          {watch.problems.map((problem) => (
            <p key={problem} className="max-w-[80ch] text-ui">
              {problem}
            </p>
          ))}
          {watch.strategies.length === 0 ? (
            <EmptyState
              size="small"
              title="No round of this bot read yet"
              description="The watch reads each round once it has closed and its orders are settled."
            />
          ) : (
            <Strategies watch={watch} />
          )}
          {watch.waits.length > 0 && (
            <p className="max-w-[80ch] text-ui text-muted-foreground">
              The watch does not read {watch.waits.join(" and ")} yet.
            </p>
          )}
          <DataTable
            caption="The gap between our odds and Kalshi's price"
            rows={watch.gaps}
            keyOf={({ series }) => series}
            columns={[
              { head: "Contracts", cell: ({ contracts }) => contracts },
              {
                head: "Gap to the price",
                cell: ({ sign }) => <Sign sign={sign} unit="day" />,
              },
              {
                head: "Days read",
                numeric: true,
                wideOnly: true,
                cell: ({ sign }) => readWords(sign),
              },
            ]}
          />
          <p className="max-w-[80ch] text-ui text-muted-foreground">
            Results: whether the orders lose money. Odds: whether our odds still
            tell the result better than Kalshi's price. Gap to the price: whether
            the price has moved close to our odds, so that little is left to
            earn.
          </p>
        </div>
      )}
    </Panel>
  )
}

function Strategies({ watch }: { watch: BotWatch }) {
  return (
    <DataTable
      caption="The signs of each strategy"
      rows={watch.strategies}
      keyOf={({ key }) => key}
      columns={[
        {
          head: "Strategy",
          cell: ({ strategy, contracts }) => (
            <>
              {strategy}
              <span className="block text-soft">{contracts}</span>
            </>
          ),
        },
        {
          head: "Results",
          cell: ({ results }) => <Sign sign={results} unit="round" />,
        },
        {
          head: "Odds",
          cell: ({ odds }) => <Sign sign={odds} unit="round" />,
        },
        {
          head: "Rounds read",
          numeric: true,
          wideOnly: true,
          cell: ({ results, odds }) =>
            readWords(results.stage === "watching" ? results : odds),
        },
        {
          head: "Noticed after",
          numeric: true,
          wideOnly: true,
          cell: ({ roundsToSee }) =>
            roundsToSee === null
              ? "Not known yet"
              : `about ${roundsToSee.toLocaleString("en-US")} rounds`,
        },
      ]}
    />
  )
}
