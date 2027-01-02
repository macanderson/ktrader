"use client"

/** One strategy in the list of what users can trade: what is known of it, who trades it, and who may. */
import { TOLD_ON } from "@ktrader/core/strategy/shared"
import { Badge } from "@ktrader/ui/components/badge"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@ktrader/ui/components/collapsible"
import { plainDollars, signedPlainDollars } from "@ktrader/ui/lib/format"
import { ChevronDownIcon } from "lucide-react"

import { KScorePair } from "@/components/strategy-results/k-scores"
import type {
  SharingRow,
  SharingUser,
  ToldResult,
  ToldResults,
} from "@/lib/sharing/api"
import { isShared, sharedWords } from "@/lib/sharing/rows"
import { SURE_SHORT } from "@/lib/sharing/words"

import { SharingForm } from "./sharing-form"
import { Uses } from "./sharing-uses"

export function SharingStrategy({
  row,
  users,
  onChanged,
}: {
  row: SharingRow
  users: readonly SharingUser[]
  onChanged: () => Promise<void>
}) {
  const { title, strategy, scores, unscored, results, offer, usedBy } = row
  return (
    <li>
      <Collapsible>
        <CollapsibleTrigger className="group grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-3 p-4 text-left hover:bg-muted/50 md:grid-cols-[minmax(0,1fr)_auto_auto]">
          <span className="grid min-w-0 justify-items-start gap-1.5">
            <span className="font-medium break-words">{title}</span>
            <span className="flex flex-wrap gap-1.5">
              <Badge variant={isShared(row) ? "default" : "outline"}>
                {sharedWords(offer, users)}
              </Badge>
              {usedBy.length > 0 && (
                <Badge variant="secondary">
                  {usedBy.length === 1
                    ? "1 user trades it"
                    : `${usedBy.length} users trade it`}
                </Badge>
              )}
            </span>
          </span>
          <KScorePair scores={scores} unscored={unscored} />
          <ChevronDownIcon
            aria-hidden="true"
            className="size-4 transition-transform group-data-panel-open:rotate-180"
          />
        </CollapsibleTrigger>
        <CollapsibleContent className="grid gap-6 border-t bg-muted/30 p-4">
          <Results results={results} />
          {usedBy.length > 0 && <Uses usedBy={usedBy} />}
          <SharingForm
            // What is saved elsewhere since replaces what stands in the form.
            key={`${strategy}:${JSON.stringify(offer)}`}
            row={row}
            users={users}
            onChanged={onChanged}
          />
        </CollapsibleContent>
      </Collapsible>
    </li>
  )
}

const RESULTS = [
  { of: "test", title: "Tests" },
  { of: "paper", title: "Live on paper" },
  { of: "real", title: "Live with real money" },
] as const

const made = ({ onTen }: ToldResult): string =>
  onTen === null ? "No result" : signedPlainDollars(onTen.average)

const Results = ({ results }: { results: ToldResults }) => (
  <dl
    aria-label={`What ${plainDollars(TOLD_ON)} in trades made on average, after fees`}
    className="grid gap-4 sm:grid-cols-3"
  >
    {RESULTS.map(({ of, title }) => {
      const result = results[of]
      return (
        <div key={of} className="grid content-start gap-0.5">
          <dt className="text-xs text-muted-foreground">{title}</dt>
          <dd className="text-lg font-semibold tabular-nums">{made(result)}</dd>
          <dd className="text-xs text-soft tabular-nums">
            {result.onTen
              ? `on ${plainDollars(TOLD_ON)}. ${SURE_SHORT[result.sure]}. ${result.trades.toLocaleString("en-US")} trades, ${result.days} days`
              : SURE_SHORT[result.sure]}
          </dd>
        </div>
      )
    })}
  </dl>
)
