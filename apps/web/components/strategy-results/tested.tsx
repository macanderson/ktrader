"use client"

import type { Rule } from "@ktrader/core"
import { bodyHash } from "@ktrader/core/strategy/catalog"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"

import { AssignButtons } from "@/app/strategies/actions"
import { MoreLink } from "@/components/more-link"

import { StrategyResults } from "./results"
import { useStrategyResults } from "./use-result"

/**
 * Below the result of a run: what is known about the tested strategy, the bots' trades
 * included, and the buttons that put it on duty.
 */
export function TestedStrategy({
  rule,
  saved,
}: {
  rule: Rule
  /** Whether the server has the result of this run. The strategy is asked for again when it does. */
  saved: boolean
}) {
  const { value, problem, again } = useStrategyResults(
    { hash: bodyHash(rule) },
    saved
  )
  const result = value?.results[0] ?? null
  return (
    <Panel
      title={result === null ? "Trade this strategy" : result.title}
      description="What the bots made with it, and who trades it"
      action={<MoreLink href="/strategies">All strategies</MoreLink>}
    >
      {result !== null ? (
        <div className="grid gap-5">
          <StrategyResults row={result.row} title={result.title} />
          <AssignButtons
            strategy={result.row.ref}
            label={result.title}
            assigned={result.row.assigned}
            paperRunEnds={result.paperRunEnds}
            strategiesOn={result.strategiesOn}
            canAdd={result.canAdd}
            onAssigned={again}
          />
        </div>
      ) : problem !== null ? (
        <EmptyState
          size="small"
          title="The strategy could not be read"
          description={problem}
        />
      ) : value !== null ? (
        <EmptyState
          size="small"
          title="The server does not have this rule yet"
          description="A bot gets a rule from the server, by the name of its run. Save the result of this run, or commit the rule, and the buttons appear here."
        />
      ) : (
        <div
          role="status"
          aria-label="Loading what is known about the strategy"
        >
          <Skeleton className="h-56 rounded-xl" />
        </div>
      )}
    </Panel>
  )
}
