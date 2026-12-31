"use client"

import type { Decision } from "@ktrader/core/records/decisions"
import type { OwnTrade } from "@ktrader/core/records/own-trades"
import { betterSide } from "@ktrader/core/sim/turn-reading"
import type { TurnReading } from "@ktrader/core/sim/turn-reading"
import { priceFromCents, priceToCents } from "@ktrader/core/units"
import { contractUrl, eventUrl } from "@ktrader/kalshi/links"
import { Button } from "@ktrader/ui/components/button"
import {
  DIRECTION_TEXT,
  directionOf,
  HeavyArrow,
} from "@ktrader/ui/kit/direction"
import { Explain } from "@ktrader/ui/kit/explain"
import { NumberField } from "@ktrader/ui/kit/field"
import { StatRow, StatTile } from "@ktrader/ui/kit/stat-tile"
import { ContractButton } from "@ktrader/ui/kit/trade-button"
import { cents, odds, signedCents, timeOfDay } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { callWord } from "@ktrader/ui/lib/words"
import * as React from "react"
import type { OwnPrice } from "@/app/bot/api"
import { type Cell, type LiveView } from "@/app/bot/live"
import {
  botWords,
  cellWord,
  comparedWords,
  contractWords,
  liveWords,
  minuteWords,
  nextWords,
  noCallWords,
  sideRuleWords,
} from "@/app/bot/live-words"
import type { Sent } from "@/app/bot/store"
import { updateCommand } from "@/app/bot/words"
import { DataTable } from "@/components/data-table"
import { kindOf, levelOf, sideOn } from "@/lib/records"
import { directionFor, type Side, SideMark, useLiveView } from "./live-view"

/** Writes down what the owner paid, and says how it went. Never rejects. */
export type SaveOwnPrice = (price: OwnPrice) => Promise<Sent>

function BigWords({ view }: { view: LiveView }) {
  const { call, kind } = view
  const big =
    "flex flex-wrap items-center gap-x-3 gap-y-1 text-2xl headline leading-none md:text-3xl"
  if (call.kind === "none")
    return <p className={big}>{noCallWords(view).title}</p>
  const direction = directionFor(call.side)
  const word = callWord(kind, call.side)
  return (
    <p className={cn(big, DIRECTION_TEXT[direction])}>
      <HeavyArrow direction={direction} className="h-[0.8em]" />
      <span>
        {call.kind === "buy" ? (
          <>
            Buy {word} at {cents(call.price)}
          </>
        ) : (
          <>
            {word} called at {timeOfDay(call.decision.turn)}
          </>
        )}
      </span>
    </p>
  )
}

/** The contract on Kalshi. For an hour before the bot has looked at one of its levels, the page with all of them. */
function linkOf({ window, contract }: LiveView): string | null {
  if (contract !== null) return contractUrl({ ticker: contract })
  return (
    window && eventUrl({ ticker: window.market, eventTicker: window.market })
  )
}

/** The side that all numbers of the card are about: the one that is called, else the better one. */
const sideOfInterest = (
  { call }: LiveView,
  seen: TurnReading | null
): Side | null =>
  call.kind === "none" ? seen && (betterSide(seen)?.side ?? null) : call.side

/**
 * Everything about one strategy on the contract that trades right now: its call, the
 * numbers behind it, and each of its decisions. It stands in the open row of `Traded`.
 */
export function Decisions({
  now,
  commit,
  onOwnPrice,
}: {
  now: number
  /** The version that runs on the web, for the command that updates an older bot. */
  commit: string | null
  onOwnPrice: SaveOwnPrice
}) {
  const view = useLiveView()
  const { live, told, isOld, bought, own, kind, contract, isOtherRule } = view
  // Without prices of its own the page shows what the bot saw at its last turn, and says when that was.
  const numbers = live ?? told
  const side = sideOfInterest(view, numbers)
  const seen = numbers?.sides.find((each) => each.side === side) ?? null
  const word = side === null ? null : callWord(kind, side)
  const costs =
    live === null && told !== null
      ? `cost at ${timeOfDay(told.turn)}`
      : "costs now"
  const explained = liveWords(view)
  const link = linkOf(view)
  return (
    <div className="@container/call grid gap-6">
      <div className="grid gap-3">
        <BigWords view={view} />
        <p className="max-w-[62ch] font-medium">{botWords(view)}</p>
        <p className="text-ui text-muted-foreground tabular-nums">
          {contractWords(view)}
        </p>
        {explained !== null && (
          <p className="max-w-[62ch] text-soft">{explained}</p>
        )}
        {isOtherRule && (
          <p className="max-w-[62ch] text-soft">
            The run under way trades another rule than the one chosen for the
            next start, so its decisions can differ from the live prices here.
          </p>
        )}
      </div>
      <div className="grid gap-6">
        <StatRow className="border-t pt-6">
          <StatTile
            label={
              word === null
                ? `${costs[0]?.toUpperCase()}${costs.slice(1)}`
                : `${word} ${costs}`
            }
            value={seen?.price == null ? null : cents(seen.price)}
            note={live && isOld ? "An old price" : null}
          />
          <StatTile
            label="Buy up to"
            value={numbers?.highest == null ? null : cents(numbers.highest)}
            note="The most the rule pays"
          />
          <StatTile
            label={word === null ? "Odds" : `Odds of ${word}`}
            value={seen?.odds == null ? null : odds(seen.odds)}
          />
          <StatTile
            label="Edge after fee"
            value={seen?.edge == null ? null : signedCents(seen.edge)}
            direction={seen?.edge == null ? undefined : directionOf(seen.edge)}
            note={
              numbers?.needed == null
                ? null
                : `The rule needs ${cents(numbers.needed)}${numbers.neededBelow === undefined ? "" : ` or more, and less than ${cents(numbers.neededBelow)}`}`
            }
          />
        </StatRow>
        {numbers !== null && numbers.sides.length > 0 && (
          <BothSides
            kind={kind}
            sides={numbers.sides}
            needed={numbers.needed}
            neededBelow={numbers.neededBelow}
            caption={
              live === null
                ? `Both sides at ${timeOfDay(numbers.turn)}`
                : "Both sides at this moment"
            }
          />
        )}
      </div>
      {bought !== null && bought.side !== null && (
        <OwnPriceForm
          key={`${bought.ticker} ${bought.side}`}
          decision={bought}
          side={bought.side}
          own={own}
          onSave={onOwnPrice}
        />
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t pt-5">
        <p className="text-ui text-muted-foreground tabular-nums">
          {nextWords(view, now)}
        </p>
        {link !== null && (
          <ContractButton href={link}>
            {contract === null
              ? "Open the levels on Kalshi"
              : "Open the contract on Kalshi"}
          </ContractButton>
        )}
      </div>
      <Minutes commit={commit} />
    </div>
  )
}

function BothSides({
  kind,
  sides,
  needed,
  neededBelow,
  caption,
}: Pick<TurnReading, "sides" | "needed" | "neededBelow"> &
  Pick<LiveView, "kind"> & { caption: string }) {
  return (
    <DataTable
      caption={caption}
      rows={sides}
      keyOf={({ side }) => side}
      columns={[
        {
          head: "Side",
          cell: ({ side }) => <SideMark kind={kind} side={side} />,
        },
        {
          head: "Odds",
          numeric: true,
          cell: (each) => (each.odds === null ? "–" : odds(each.odds)),
        },
        {
          head: "Costs",
          numeric: true,
          cell: ({ price }) => (price === null ? "–" : cents(price)),
        },
        {
          head: "Edge",
          numeric: true,
          cell: ({ edge }) => (edge === null ? "–" : signedCents(edge)),
        },
        {
          head: "Rule",
          numeric: true,
          cell: (each) => sideRuleWords(each, { needed, neededBelow }),
        },
      ]}
    />
  )
}

/** The one place where the owner says what they paid themselves. It is a note, not an order. */
function OwnPriceForm({
  decision,
  side,
  own,
  onSave,
}: {
  decision: Decision
  side: Side
  own: OwnTrade | null
  onSave: SaveOwnPrice
}) {
  const [typed, setTyped] = React.useState<number | null>(null)
  const [isSaving, setSaving] = React.useState(false)
  const [problem, setProblem] = React.useState<string | null>(null)
  const word = sideOn(decision.ticker, side)
  async function save(price: number | null): Promise<void> {
    setSaving(true)
    setProblem(null)
    const sent = await onSave({ ticker: decision.ticker, side, price })
    setSaving(false)
    if (sent.ok) setTyped(null)
    else setProblem(sent.text)
  }
  const compared =
    own &&
    decision.paid !== null &&
    comparedWords(own, { side, price: decision.paid })
  if (own !== null)
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-5 text-ui">
        <p className="font-medium">
          You paid {cents(own.price)} for {word}
          {compared ? `, ${compared}.` : "."}
        </p>
        <Button
          variant="outline"
          disabled={isSaving}
          onClick={() => void save(null)}
          className="touch-target"
        >
          Remove my price
        </Button>
        {problem !== null && (
          <p role="alert" className="font-medium text-destructive">
            {problem}
          </p>
        )}
      </div>
    )
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        if (typed === null || Number.isNaN(typed))
          setProblem("Enter the price of one contract.")
        else void save(priceFromCents(typed))
      }}
      className="flex flex-wrap items-start gap-3 border-t pt-5"
    >
      <NumberField
        label={`Your own price for ${word}`}
        hint="If you bought by hand: what one contract cost you."
        error={problem}
        unit="¢"
        value={typed}
        placeholder={
          decision.limit === null
            ? undefined
            : String(priceToCents(decision.limit))
        }
        disabled={isSaving}
        onChange={setTyped}
        className="w-60"
      />
      <Button
        type="submit"
        variant="outline"
        disabled={isSaving}
        className="mt-6 touch-target"
      >
        {isSaving ? "Saving" : "Save my price"}
      </Button>
    </form>
  )
}

/* The minutes of the contract */

const CELL_LOOK: Record<Cell["state"], string> = {
  bought: "border-transparent",
  held_back: "border-warn bg-warn-wash",
  passed: "bg-card",
  deciding: "border-border-strong bg-card",
  unknown: "border-dashed",
  ahead: "border-dashed text-muted-foreground",
}

function MinuteCell({ cell }: { cell: Cell }) {
  const { state, turn, minutesLeft, decision } = cell
  const side = decision?.side ?? null
  const level = decision === null ? null : levelOf(decision.ticker)
  return (
    <li
      className={cn(
        "grid min-w-0 content-start gap-1 rounded-lg border p-2 text-xs",
        CELL_LOOK[state],
        state === "bought" && (side === "yes" ? "bg-up-wash" : "bg-down-wash")
      )}
    >
      <span className="tabular-nums">
        <time dateTime={new Date(turn).toISOString()}>{timeOfDay(turn)}</time>
        <span className="sr-only">, {minutesLeft} minutes left. </span>
      </span>
      <span className="font-medium">{cellWord(cell)}</span>
      {decision !== null && side !== null && (
        <>
          {level !== null && <span className="tabular-nums">{level}</span>}
          <span className="flex flex-wrap items-baseline gap-x-1.5">
            <SideMark kind={kindOf(decision.ticker)} side={side} />
            {decision.odds !== null && (
              <span className="tabular-nums">{odds(decision.odds)}</span>
            )}
          </span>
          <span className="flex flex-wrap gap-x-1.5 text-soft tabular-nums">
            {decision.price !== null && <span>{cents(decision.price)}</span>}
            {decision.edge !== null && (
              <span>
                <span className="sr-only">edge </span>
                {signedCents(decision.edge)}
              </span>
            )}
          </span>
        </>
      )}
    </li>
  )
}

function Minutes({ commit }: { commit: string | null }) {
  const view = useLiveView()
  const { cells, tellsTurns } = view
  if (cells.length === 0) return null
  const { title, description } = minuteWords(view)
  return (
    <section aria-label={title} className="border-t pt-5">
      <div className="mb-3 flex items-center gap-1">
        <h4 className="font-medium">{title}</h4>
        <Explain about={title}>{description}</Explain>
      </div>
      <ol className="grid grid-cols-[repeat(auto-fill,minmax(5.25rem,1fr))] gap-2">
        {cells.map((cell) => (
          <MinuteCell key={cell.turn} cell={cell} />
        ))}
      </ol>
      {!tellsTurns && (
        <p className="mt-4 max-w-[80ch] text-ui text-muted-foreground">
          This bot is an older version that tells only what it buys. To see
          every decision here, update its server:{" "}
          <code className="font-mono wrap-anywhere select-all">
            {updateCommand(commit)}
          </code>
        </p>
      )}
    </section>
  )
}
