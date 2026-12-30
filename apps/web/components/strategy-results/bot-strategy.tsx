"use client"

import { Skeleton } from "@ktrader/ui/components/skeleton"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { useSearchParams } from "next/navigation"

import { type BotSide, shownSide } from "@/app/bot/side"
import type { StrategyResult } from "@/app/strategies/load"
import { MoreLink } from "@/components/more-link"

import { StrategyResults, TestLink } from "./results"
import { useStrategyResults } from "./use-result"

const EVERY = <MoreLink href="/strategies">All strategies</MoreLink>

/**
 * Every strategy that the bot of this page trades, one under the other, each with its
 * test beside what the bots made with it.
 */
export function BotStrategy() {
  const side = shownSide(useSearchParams().get("side"))
  const { value, problem } = useStrategyResults({ bot: side })
  if (value === null)
    return (
      <Panel title="Strategy" description="What this bot trades" action={EVERY}>
        {problem !== null ? (
          <EmptyState
            size="small"
            title="The results could not be read"
            description={problem}
          />
        ) : (
          <div role="status" aria-label="Loading the results of the strategy">
            <Skeleton className="h-56 rounded-xl" />
          </div>
        )}
      </Panel>
    )
  return value.results.map((result, place) => (
    <OneStrategy
      key={result?.row.ref ?? place}
      result={result}
      // The way to the list stands beside the first one only.
      action={place === 0 ? EVERY : null}
      side={side}
    />
  ))
}

function OneStrategy({
  result,
  action,
  side,
}: {
  /** Null when nothing is known about the strategy. */
  result: StrategyResult | null
  action: React.ReactNode
  side: BotSide
}) {
  if (result === null)
    return (
      <Panel
        title="Strategy"
        description="What this bot trades"
        action={action}
      >
        <EmptyState
          size="small"
          title="Nothing is known about this strategy yet"
          description="Test its rule on the Backtest page, or let the bot trade it. The results are then shown here."
        />
      </Panel>
    )
  return (
    <Panel
      title={result.title}
      description={result.row.note ?? "A rule of your own"}
      action={
        // On a phone the links stand under each other, so that the name has room.
        <div className="flex flex-col items-end gap-x-4 sm:flex-row">
          <TestLink strategy={result.row.ref} />
          {action}
        </div>
      }
    >
      <StrategyResults row={result.row} title={result.title} side={side} />
    </Panel>
  )
}
