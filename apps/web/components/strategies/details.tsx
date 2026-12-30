"use client"

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@ktrader/ui/components/collapsible"
import { Explain } from "@ktrader/ui/kit/explain"
import { ChevronDownIcon } from "lucide-react"

import { AssignButtons, DeleteSaved } from "@/app/strategies/actions"
import type { StrategiesRead, StrategyRow } from "@/app/strategies/load"
import { RecentEdges } from "@/components/strategy-results/recent-edges"
import {
  StrategyResults,
  TestLink,
} from "@/components/strategy-results/results"
import { RuleSummary } from "@/components/views/backtest"

/** What an assignment has to know about the two bots. */
export type Assigning = Pick<
  StrategiesRead,
  "paperRunEnds" | "strategiesOn" | "canAdd"
>

/** Everything about one strategy: its tests, what the bots made with it, its rule, and who trades it. */
export function StrategyDetails({
  row,
  assigning,
}: {
  row: StrategyRow
  assigning: Assigning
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
          {savedId !== null && <DeleteSaved id={savedId} name={title} />}
          <TestLink strategy={ref} />
        </div>
      </div>
      <AssignButtons
        strategy={ref}
        label={title}
        assigned={assigned}
        {...assigning}
      />
      <StrategyResults row={row} title={title} />
      <RecentEdges row={row} />
      <Collapsible>
        <CollapsibleTrigger className="group inline-flex min-h-6 items-center gap-1 rounded-md text-ui font-medium text-soft touch-target hover:text-foreground">
          The rule
          <ChevronDownIcon
            aria-hidden="true"
            className="size-4 transition-transform group-data-panel-open:rotate-180"
          />
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-3">
          <RuleSummary rule={rule} />
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
