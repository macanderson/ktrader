"use client"

import { DEFAULT_ACCOUNT } from "@ktrader/core/account"
import { Badge } from "@ktrader/ui/components/badge"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@ktrader/ui/components/collapsible"
import { dayOfYear, plainDollars } from "@ktrader/ui/lib/format"
import { ChevronDownIcon } from "lucide-react"

import type { BotSide } from "@/app/bot/side"
import type { StrategyRow } from "@/app/strategies/load"
import { KScoreCell } from "@/components/strategy-results/k-scores"
import { K_PROFIT, K_SAFETY } from "@/components/strategy-results/words"

import { type Assigning, StrategyDetails } from "./details"
import type { Shelf, ShelfLine, ShelfRow } from "./shelf"

/** What the nights test and since when, below the list. */
const nightWords = (testedTs: number | null): string =>
  `Both scores run from 1 to 100, higher is better. The ${K_PROFIT} says how much its test made of the money, the ${K_SAFETY} how surely. Each night tests every strategy again with ${plainDollars(DEFAULT_ACCOUNT.start)} and the newest days. ${testedTs === null ? "No night has tested them yet." : `The newest test ran on ${dayOfYear(testedTs)}.`} A strategy that is more than a tenth behind the best one of its contract is not offered.`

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
              {rows.length} {rows.length === 1 ? "strategy" : "strategies"},
              best first
            </p>
          </div>
          <ol className="divide-y border-y">
            {rows.map((each) => (
              <Row key={each.row.ref} each={each} assigning={assigning} />
            ))}
          </ol>
        </section>
      ))}
      <p className="max-w-[80ch] text-ui text-muted-foreground">
        {nightWords(testedTs)}
      </p>
    </div>
  )
}

function Row({
  each: { row, lines },
  assigning,
}: {
  each: ShelfRow
  assigning: Assigning
}) {
  const [best] = lines
  const scores = best?.scores ?? null
  return (
    <li>
      <Collapsible>
        <CollapsibleTrigger className="group grid w-full grid-cols-[minmax(0,1fr)_auto_auto] items-start gap-x-4 gap-y-2 py-3.5 text-left hover:bg-muted/40 md:grid-cols-[minmax(0,1fr)_auto_7rem_auto]">
          <span className="grid min-w-0 gap-1">
            <span className="font-semibold text-pretty">{row.title}</span>
            <Contracts lines={lines} />
            <Duty row={row} />
          </span>
          {scores === null ? (
            <span className="max-w-36 text-right text-ui text-muted-foreground md:col-span-2">
              {best?.unscored}
            </span>
          ) : (
            <>
              <KScoreCell of="profit" value={scores.profit} />
              <span className="hidden md:block">
                <KScoreCell of="safety" value={scores.safety} />
              </span>
            </>
          )}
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

/** Every contract type that it is offered on, each with its own score where there are several. */
const Contracts = ({ lines }: { lines: readonly ShelfLine[] }) => (
  <span className="flex flex-wrap gap-x-3 gap-y-0.5 text-ui text-soft">
    {lines.map(({ facts: { series, asset, kind }, scores }) => (
      <span key={series} className="whitespace-nowrap">
        {asset.name}
        {lines.length === 1 ? (
          <span className="text-muted-foreground"> {kind.name}</span>
        ) : (
          scores !== null && (
            <span className="font-medium text-foreground tabular-nums">
              {" "}
              {scores.profit}
            </span>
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
function Duty({ row: { assigned, trading, isOffered } }: { row: StrategyRow }) {
  if (assigned.length === 0 && trading.length === 0 && isOffered) return null
  return (
    <span className="flex flex-wrap gap-1.5">
      {(["real", "paper"] as const).flatMap((side) =>
        trading.includes(side) || assigned.includes(side)
          ? [
              <Badge key={side} variant="outline">
                {SIDES_SHORT[side]}{" "}
                {trading.includes(side) ? "trades it" : "has it, not running"}
              </Badge>,
            ]
          : []
      )}
      {!isOffered && (
        <Badge variant="secondary">No longer offered to a bot</Badge>
      )}
    </span>
  )
}
