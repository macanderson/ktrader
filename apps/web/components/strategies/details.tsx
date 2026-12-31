"use client"

import { Button } from "@ktrader/ui/components/button"
import { Explain } from "@ktrader/ui/kit/explain"
import { Folded } from "@ktrader/ui/kit/folded"

import { AssignButtons, DeleteSaved } from "@/app/strategies/actions"
import type { StrategiesRead, StrategyRow } from "@/app/strategies/load"
import { RecentEdges } from "@/components/strategy-results/recent-edges"
import {
  StrategyResults,
  TestLink,
} from "@/components/strategy-results/results"
import { RuleSummary } from "@/components/views/backtest"

import type { Deleting } from "./deleting"
import { StrategyTrend } from "./trend"

/** What an assignment has to know about the two bots. */
export type Assigning = Pick<
  StrategiesRead,
  "paperRunEnds" | "strategiesOn" | "canAdd"
>

/** Everything about one strategy: whether it improves, its tests, what the bots made with it, its rule, and who trades it. */
export function StrategyDetails({
  row,
  first,
  assigning,
  deleting,
}: {
  row: StrategyRow
  /** The series that its chart opens with. */
  first?: string
  assigning: Assigning
  deleting: Deleting
}) {
  const { note, ref, rule, assigned, title } = row
  const savedId = ref.startsWith("saved:") ? ref.slice("saved:".length) : null
  return (
    <div className="grid min-w-0 gap-5 rounded-xl border bg-card p-4 [--results-surface:var(--card)] md:p-6">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        {note !== null && (
          <div className="flex max-w-[75ch] items-start gap-1 text-ui">
            <p>{note}</p>
            {rule.order.kind === "wait" && (
              <Explain about="orders that wait">
                Its orders wait, and a test cannot know whether they would have
                been filled. Here one counts as filled only when a trade went
                through its price.
              </Explain>
            )}
          </div>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {savedId === null ? (
            <Button
              variant="ghost"
              disabled={deleting.isBusy}
              aria-label={`Delete ${title}`}
              onClick={() => void deleting.remove([row])}
              className="touch-target"
            >
              Delete
            </Button>
          ) : (
            <DeleteSaved id={savedId} name={title} />
          )}
          <TestLink strategy={ref} />
        </div>
      </div>
      <AssignButtons
        strategy={ref}
        label={title}
        assigned={assigned}
        {...assigning}
      />
      <StrategyTrend row={row} first={first} />
      <StrategyResults row={row} title={title} />
      <RecentEdges row={row} />
      <Folded title="The rule">
        <RuleSummary rule={rule} />
      </Folded>
    </div>
  )
}
