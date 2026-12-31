"use client"

import { NEW_WEEKS, TREND_WEEKS } from "@ktrader/core/strategy/trend"
import { Badge } from "@ktrader/ui/components/badge"
import { Checkbox } from "@ktrader/ui/components/checkbox"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@ktrader/ui/components/collapsible"
import { DIRECTION_TEXT, directionOf } from "@ktrader/ui/kit/direction"
import { TrendBars, TrendWord } from "@ktrader/ui/kit/trend"
import { dayOfYear, signedCents } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { ChevronDownIcon } from "lucide-react"

import type { BotSide } from "@/app/bot/side"
import { KScoreCell } from "@/components/strategy-results/k-scores"

import type { Deleting } from "./deleting"
import { type Assigning, StrategyDetails } from "./details"
import type { Order, Shelf, ShelfLine, ShelfRow } from "./shelf"

interface Shared {
  order: Order
  assigning: Assigning
  deleting: Deleting
}

/**
 * Every strategy, asset class by asset class, in the order that was chosen. A row opens to
 * all that is known about it. While strategies are chosen to delete, a press ticks it instead.
 */
export function ShelfList({
  shelves,
  testedTs,
  ...shared
}: {
  shelves: readonly Shelf[]
  testedTs: number | null
} & Shared) {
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
              <Row key={each.row.ref} each={each} {...shared} />
            ))}
          </ol>
        </section>
      ))}
    </div>
  )
}

const ROW = "flex w-full items-start gap-3 py-3.5 text-left hover:bg-muted/40"

function Row({
  each,
  order,
  assigning,
  deleting,
}: {
  each: ShelfRow
} & Shared) {
  const { row, lines } = each
  const { selected, toggle } = deleting
  if (selected !== null)
    return (
      <li>
        <label className={cn(ROW, "cursor-pointer")}>
          <Checkbox
            checked={selected.includes(row.ref)}
            onCheckedChange={() => toggle(row.ref)}
            className="mt-1 size-5"
          />
          <Line each={each} order={order} />
        </label>
      </li>
    )
  return (
    <li>
      <Collapsible>
        <CollapsibleTrigger className={cn("group", ROW)}>
          <Line each={each} order={order} />
          <ChevronDownIcon
            aria-hidden="true"
            className="mt-1 size-4 shrink-0 text-muted-foreground transition-transform group-data-panel-open:rotate-180"
          />
        </CollapsibleTrigger>
        <CollapsibleContent className="pb-4">
          <StrategyDetails
            row={row}
            first={lines[0]?.facts.series}
            assigning={assigning}
            deleting={deleting}
          />
        </CollapsibleContent>
      </Collapsible>
    </li>
  )
}

/**
 * What a row says without being opened. A phone has room for one number: the one that the
 * list is sorted by, or the K Profit Score.
 */
function Line({
  each: { row, lines, bots },
  order,
}: {
  each: ShelfRow
  order: Order
}) {
  const [best] = lines
  const scores = best?.scores ?? null
  const each = best?.each ?? null
  const isByEach = order === "each" && each !== null
  return (
    <span className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-2.5 md:grid-cols-[minmax(0,1fr)_13.5rem_4rem_5rem] lg:grid-cols-[minmax(0,1fr)_13.5rem_4rem_4rem_5rem]">
      <span className="grid min-w-0 gap-1">
        <span className="font-semibold text-pretty">{row.title}</span>
        <Contracts lines={lines} />
        <Duty bots={bots} />
      </span>
      {best && <LineTrend line={best} />}
      <span
        className={cn(
          "col-start-2 row-start-1 md:col-start-3 md:block",
          isByEach && "hidden",
          scores === null &&
            "max-w-36 text-right text-ui text-muted-foreground md:max-w-none md:text-left md:text-xs lg:col-span-2"
        )}
      >
        {scores === null ? (
          best?.unscored
        ) : (
          <KScoreCell of="profit" value={scores.profit} />
        )}
      </span>
      {scores !== null && (
        <span className="hidden lg:block">
          <KScoreCell of="safety" value={scores.safety} />
        </span>
      )}
      {each !== null && (
        <span
          className={cn(
            "col-start-2 row-start-1 justify-items-start md:col-start-4 md:grid lg:col-start-5",
            isByEach ? "grid" : "hidden"
          )}
        >
          <span className="text-xs text-muted-foreground">Per contract</span>
          <span
            className={cn(
              "text-xl font-semibold tabular-nums",
              DIRECTION_TEXT[directionOf(each.net)]
            )}
          >
            {signedCents(each.net)}
          </span>
        </span>
      )}
    </span>
  )
}

/** The last weeks as small bars, and in a word whether they got better. */
function LineTrend({ line: { trend, facts } }: { line: ShelfLine }) {
  if (trend === null) return null
  return (
    <span className="col-span-2 flex items-center gap-3 md:col-span-1 md:col-start-2 md:row-start-1">
      <TrendBars weeks={trend.weeks} newest={NEW_WEEKS} />
      <span className="grid text-ui">
        <TrendWord kind={trend.trend.kind} />
        <span className="text-xs text-muted-foreground">
          {facts.asset.name}, {TREND_WEEKS} weeks
          <span className="sr-only">
            , the last {NEW_WEEKS} against those before
          </span>
        </span>
      </span>
    </span>
  )
}

/** So many contract types stand in a row. The others are in its details. */
const MOST_NAMED = 4

/** The contract types that it is tested on, each with its own score where there are several. */
const Contracts = ({ lines }: { lines: readonly ShelfLine[] }) => (
  <span className="flex flex-wrap gap-x-3 gap-y-0.5 text-ui text-soft">
    {lines
      .slice(0, MOST_NAMED)
      .map(({ facts: { series, asset, kind }, scores }) => (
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
    {lines.length > MOST_NAMED && (
      <span className="whitespace-nowrap text-muted-foreground">
        {lines.length - MOST_NAMED} more
      </span>
    )}
  </span>
)

const SIDES_SHORT: Record<BotSide, string> = {
  real: "Real money",
  paper: "Paper",
}

/** Which bots trade it, and which ones will. Nothing for a strategy that no bot has. */
const Duty = ({ bots }: Pick<ShelfRow, "bots">) =>
  bots.length > 0 && (
    <span className="flex flex-wrap gap-1.5">
      {bots.map(({ side, isRunning }) => (
        <Badge key={side} variant="outline">
          {SIDES_SHORT[side]} {isRunning ? "trades it" : "has it, not running"}
        </Badge>
      ))}
    </span>
  )
