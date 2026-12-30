"use client"

import { Skeleton } from "@ktrader/ui/components/skeleton"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { useSearchParams } from "next/navigation"

import { shownSide } from "@/app/bot/side"
import { MoreLink } from "@/components/more-link"

import { StrategyResults, TestLink } from "./results"
import { useStrategyResult } from "./use-result"

/** The strategy that the bot of this page trades, with its test beside what the bots made. */
export function BotStrategy() {
  const side = shownSide(useSearchParams().get("side"))
  const { value, problem } = useStrategyResult({ bot: side })
  const result = value?.result ?? null
  return (
    <Panel
      title={result === null ? "Strategy" : result.title}
      description={
        result === null
          ? "The strategy that this bot trades"
          : (result.row.note ?? "A rule of your own")
      }
      action={
        <div className="flex flex-wrap justify-end gap-x-4">
          {result !== null && <TestLink strategy={result.row.ref} />}
          <MoreLink href="/strategies">All strategies</MoreLink>
        </div>
      }
    >
      {result !== null ? (
        <StrategyResults row={result.row} title={result.title} side={side} />
      ) : problem !== null ? (
        <EmptyState
          size="small"
          title="The results could not be read"
          description={problem}
        />
      ) : value !== null ? (
        <EmptyState
          size="small"
          title="Nothing is known about this strategy yet"
          description="Test its rule on the Backtest page, or let the bot trade it. The results are then shown here."
        />
      ) : (
        <div role="status" aria-label="Loading the results of the strategy">
          <Skeleton className="h-56 rounded-xl" />
        </div>
      )}
    </Panel>
  )
}
