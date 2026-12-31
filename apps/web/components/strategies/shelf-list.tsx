"use client"

import { Badge } from "@ktrader/ui/components/badge"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@ktrader/ui/components/collapsible"
import { dayOfYear } from "@ktrader/ui/lib/format"
import { ChevronDownIcon } from "lucide-react"

import type { BotSide } from "@/app/bot/side"
import type { StrategyRow } from "@/app/strategies/load"
import {
  KScorePair,
  KScoresInline,
} from "@/components/strategy-results/k-scores"

import { type Assigning, StrategyDetails } from "./details"
import type { Shelf, ShelfLine, ShelfRow } from "./shelf"

/** The strategies on offer, asset class by asset class, the best one first. A row opens to all that is known about it. */
export function ShelfList({
  shelves,
  testedTs,
  assigning,
}: {
  shelves: readonly Shelf[]
  testedTs: number | null
  assigning: Assigning
}) {
  return (
    <div className="grid gap-8">
      {shelves.map(({ of, rows }) => (
        <section key={of.id} aria-labelledby={`shelf-${of.id}`}>
          <div className="flex items-baseline justify-between gap-4 pb-2.5">
            <h2 id={`shelf-${of.id}`} className="text-xl headline">
              {of.name}
            </h2>
            <p className="text-ui text-muted-foreground">
              {rows.length} {rows.length === 1 ? "strategy" : "strategies"},{" "}
              {testedTs === null
                ? "not tested yet"
                : `tested ${dayOfYear(testedTs)}`}
            </p>
          </div>
          <ol className="divide-y border-y">
            {rows.map((each) => (
              <Row key={each.row.ref} each={each} assigning={assigning} />
            ))}
          </ol>
        </section>
      ))}
    </div>
  )
}

function Row({
  each: { row, lines, bots },
  assigning,
}: {
  each: ShelfRow
  assigning: Assigning
}) {
  const [best] = lines
  return (
    <li>
      <Collapsible>
        <CollapsibleTrigger className="group grid w-full grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-2 py-3.5 text-left hover:bg-muted/40 md:grid-cols-[minmax(0,1fr)_auto_auto]">
          <span className="grid min-w-0 gap-1">
            <span className="font-semibold text-pretty">{row.title}</span>
            <Contracts lines={lines} />
            <Duty bots={bots} isOffered={row.isOffered} />
          </span>
          <KScorePair
            scores={best?.scores ?? null}
            unscored={best?.unscored ?? "No scores yet"}
          />
          <ChevronDownIcon
            aria-hidden="true"
            className="mt-1 size-4 text-muted-foreground transition-transform group-data-panel-open:rotate-180"
          />
        </CollapsibleTrigger>
        <CollapsibleContent className="pb-4">
          <StrategyDetails row={row} assigning={assigning} />
        </CollapsibleContent>
      </Collapsible>
    </li>
  )
}

/** Every contract type that it is offered on, each with its own scores where there are several. */
const Contracts = ({ lines }: { lines: readonly ShelfLine[] }) => (
  <span className="flex flex-wrap gap-x-3 gap-y-0.5 text-ui text-soft">
    {lines.map(({ facts: { series, asset, kind }, scores }) => (
      <span key={series} className="whitespace-nowrap">
        {asset.name}
        {lines.length === 1 ? (
          <span className="text-muted-foreground"> {kind.name}</span>
        ) : (
          scores !== null && (
            <>
              {" "}
              <KScoresInline scores={scores} />
            </>
          )
        )}
      </span>
    ))}
  </span>
)

const SIDES_SHORT: Record<BotSide, string> = {
  real: "Real money",
  paper: "Paper",
}

/** Which bots trade it, and which ones will. Nothing for a strategy that no bot has. */
function Duty({
  bots,
  isOffered,
}: Pick<ShelfRow, "bots"> & Pick<StrategyRow, "isOffered">) {
  if (bots.length === 0 && isOffered) return null
  return (
    <span className="flex flex-wrap gap-1.5">
      {bots.map(({ side, isRunning }) => (
        <Badge key={side} variant="outline">
          {SIDES_SHORT[side]} {isRunning ? "trades it" : "has it, not running"}
        </Badge>
      ))}
      {!isOffered && (
        <Badge variant="secondary">No longer offered to a bot</Badge>
      )}
    </span>
  )
}
