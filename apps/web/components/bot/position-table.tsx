"use client"

import type { MarketKind, Side } from "@ktrader/core"
import { contractsText } from "@ktrader/core/orders"
import { Explain } from "@ktrader/ui/kit/explain"
import {
  bitcoin,
  cents,
  countdown,
  strike as levelWords,
  timeOfDay,
} from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"

import { goalWords } from "@/app/bot/live-words"
import type { StrikeEdges, StrikeGap } from "@/app/bot/marks"
import {
  depthWords,
  gapWords,
  type PositionRow,
  type SideNow,
  strikeLevel,
} from "@/app/bot/position-rows"
import { paidDollars } from "@/app/bot/small-money"
import { tickerName } from "@/lib/records"

import { Amount, SideMark } from "./live-view"

/** From this width of the panel on, the rows stand in columns under one heading row. */
const WIDE_COLUMNS =
  "@min-[75rem]/positions:grid-cols-[minmax(10.5rem,1.2fr)_repeat(7,auto)]"
const WIDE_ROW =
  "@min-[75rem]/positions:col-span-full @min-[75rem]/positions:grid-cols-subgrid @min-[75rem]/positions:gap-x-5 @min-[75rem]/positions:gap-y-0"
/** Between a phone and a table: four cells beside each other. */
const MIDDLE_ROW = "@min-[44rem]/positions:grid-cols-4"

/** A 15-minute contract calls its sides UP and DOWN, every other one YES and NO. Each row says its own word. */
const SIDE_HEADS = { yes: "Up or yes", no: "Down or no" } as const
const HEADS = [
  "Position",
  "Paid",
  "If sold now",
  SIDE_HEADS.yes,
  SIDE_HEADS.no,
  "At the close",
  "Coin",
  "Strike and distance",
] as const
type Head = (typeof HEADS)[number]

/**
 * What the bot holds, one row for each contract, as a trading desk lists positions: what was
 * paid, both sides of the market with their order book, the coin beside the strike, and what
 * the position comes to.
 *
 * One set of elements serves every width. With room it is a table with one heading row.
 * Without, the heading row is for screen readers only and each row is a block whose cells
 * carry their own label. The roles are written out because a grid takes a table's own away.
 */
export function PositionTable({
  rows,
  now,
}: {
  rows: readonly PositionRow[]
  now: number
}) {
  return (
    <div className="@container/positions">
      <div
        role="table"
        aria-label="What the bot holds"
        className={cn(
          "grid divide-y rounded-xl border bg-card text-ui",
          WIDE_COLUMNS
        )}
      >
        <div
          role="row"
          className={cn(
            // `not-sr-only` takes the padding away with the rest, so it is set again after it.
            "sr-only text-muted-foreground @min-[75rem]/positions:not-sr-only @min-[75rem]/positions:grid @min-[75rem]/positions:px-4! @min-[75rem]/positions:pt-3! @min-[75rem]/positions:pb-2!",
            WIDE_ROW
          )}
        >
          {HEADS.map((head) => (
            <span key={head} role="columnheader" className="eyebrow">
              {head}
            </span>
          ))}
        </div>
        {rows.map((row) => (
          <Row key={row.holding.ticker} row={row} now={now} />
        ))}
      </div>
    </div>
  )
}

function Row({ row, now }: { row: PositionRow; now: number }) {
  const { holding, worth, sides, coin, spot, strike, gap, entry, decimals } =
    row
  const { ticker, kind, position, closeTs, isOver } = holding
  const { side, qty, entry: paid, exit, ifSold, ifWon, ifLost } = worth
  const other = side === "yes" ? "no" : "yes"
  return (
    <div
      role="row"
      className={cn(
        "grid grid-cols-2 gap-x-4 gap-y-3 px-4 py-3",
        MIDDLE_ROW,
        WIDE_ROW
      )}
    >
      <Cell head="Position" isRowHead className="col-span-2">
        <span className="flex items-center gap-1 text-base font-semibold">
          <span>
            {contractsText(qty)} <SideMark kind={kind} side={side} />
          </span>
          {!isOver && (
            <Explain about="this trade">{goalWords(holding)}</Explain>
          )}
        </span>
        <Line className="text-soft">{tickerName(ticker)}</Line>
        <Line className="text-muted-foreground">
          {isOver
            ? "Closed, waiting for the result"
            : closeTs === null
              ? "Open"
              : `Closes ${timeOfDay(closeTs)}, in ${countdown(closeTs - now)}`}
        </Line>
      </Cell>
      <Cell head="Paid">
        <Line className="font-medium">{cents(paid)} each</Line>
        <Line className="text-soft">{paidDollars(position.cost)} in all</Line>
      </Cell>
      <Cell head="If sold now">
        {ifSold === null || isOver ? (
          <None>{isOver ? "Closed" : "No price right now"}</None>
        ) : (
          <>
            <Line className="font-semibold">
              <Amount amount={ifSold} />
            </Line>
            {exit !== null && (
              <Line className="text-soft">Sells for {cents(exit)}</Line>
            )}
          </>
        )}
      </Cell>
      {(["yes", "no"] as const).map((each) => (
        <Cell key={each} head={SIDE_HEADS[each]}>
          <SideNowLines
            kind={kind}
            side={each}
            isHeld={each === side}
            now={sides?.[each] ?? null}
            isOver={isOver}
          />
        </Cell>
      ))}
      <Cell head="At the close">
        <Line>
          <SideMark kind={kind} side={side} />{" "}
          <span className="text-muted-foreground">wins</span>{" "}
          <Amount amount={ifWon} />
        </Line>
        <Line>
          <SideMark kind={kind} side={other} />{" "}
          <span className="text-muted-foreground">wins</span>{" "}
          <Amount amount={ifLost} />
        </Line>
      </Cell>
      <Cell head="Coin">
        {coin === null ? (
          <None>None</None>
        ) : (
          <>
            <Line className="font-medium">{coin}</Line>
            <Fact label="Now" missing="no price">
              {spot === null ? null : bitcoin(spot, decimals)}
            </Fact>
            <Fact label="At the buy" missing="not known">
              {entry === null ? null : bitcoin(entry.spot, decimals)}
            </Fact>
          </>
        )}
      </Cell>
      <Cell
        head="Strike and distance"
        className="col-span-2 @min-[44rem]/positions:col-span-4"
      >
        {strike === null ? (
          <None>Not known</None>
        ) : (
          <>
            <Line className="font-medium">
              {strikeWords(strike, kind, decimals)}
            </Line>
            <Distance label="Now" gap={gap} kind={kind} decimals={decimals} />
            <Distance
              label="At the buy"
              gap={entry?.gap ?? null}
              kind={kind}
              decimals={decimals}
            />
          </>
        )}
      </Cell>
    </div>
  )
}

/** The strike as a price alone: "$94,000.00". Which side wins on which side of it stands behind "About this trade". */
function strikeWords(
  edges: StrikeEdges,
  kind: MarketKind,
  decimals?: number
): string {
  // A price to beat was read as it is. A level of a ladder is stored a step below the round price.
  const words = (level: number) =>
    kind === "updown" ? bitcoin(level, decimals) : levelWords(level, decimals)
  const level = strikeLevel(edges)
  if (level !== null) return words(level)
  return `${words(edges.floor ?? 0)} to ${words(edges.cap ?? 0)}`
}

function Cell({
  head,
  isRowHead = false,
  className,
  children,
}: {
  head: Head
  isRowHead?: boolean
  className?: string
  children: React.ReactNode
}) {
  return (
    <div
      role={isRowHead ? "rowheader" : "cell"}
      className={cn(
        // With too little room for every column a line breaks, and nothing is pushed out of the table.
        "min-w-0 font-normal tabular-nums @min-[75rem]/positions:col-span-1",
        className
      )}
    >
      {/* The heading row says it to a screen reader, and to the eye where there is room for one. */}
      {!isRowHead && (
        <span
          aria-hidden="true"
          className="mb-0.5 block eyebrow text-muted-foreground @min-[75rem]/positions:hidden"
        >
          {head}
        </span>
      )}
      {children}
    </div>
  )
}

const Line = ({
  className,
  children,
}: {
  className?: string
  children: React.ReactNode
}) => <span className={cn("block", className)}>{children}</span>

const None = ({ children }: { children: React.ReactNode }) => (
  <Line className="text-muted-foreground">{children}</Line>
)

const Fact = ({
  label,
  missing,
  children,
}: {
  label: string
  /** What to say in place of a number that nobody has. */
  missing: string
  children: string | null
}) => (
  <Line>
    <span className="text-muted-foreground">
      {label}
      {children === null && ` ${missing}`}
    </span>
    {children !== null && <span className="font-medium"> {children}</span>}
  </Line>
)

/** One side of the market: what it is bid and offered at, and what waits behind each. */
function SideNowLines({
  kind,
  side,
  isHeld,
  now,
  isOver,
}: {
  kind: MarketKind
  side: Side
  isHeld: boolean
  now: SideNow | null
  isOver: boolean
}) {
  return (
    <>
      <Line>
        <SideMark kind={kind} side={side} />
        {isHeld && <span className="text-muted-foreground">, held</span>}
      </Line>
      {now === null ? (
        <None>{isOver ? "Closed" : "No price right now"}</None>
      ) : (
        <>
          <Quote label="Bid" price={now.bid} depth={now.bids} />
          <Quote label="Ask" price={now.ask} depth={now.asks} />
        </>
      )}
    </>
  )
}

function Quote({
  label,
  price,
  depth,
}: {
  label: "Bid" | "Ask"
  price: SideNow["bid"]
  depth: SideNow["bids"]
}) {
  return (
    <Line>
      <span className="text-muted-foreground">{label}</span>{" "}
      <span className="font-medium">
        {price === null ? "none" : cents(price)}
      </span>
      {depth !== null && depth.levels > 0 && (
        <span className="text-xs text-muted-foreground">
          {" "}
          · {depthWords(depth)}
        </span>
      )}
    </Line>
  )
}

/** How far the coin is from the strike, and the side that wins if it stays there. */
function Distance({
  label,
  gap,
  kind,
  decimals,
}: {
  label: string
  gap: StrikeGap | null
  kind: MarketKind
  decimals?: number
}) {
  return (
    <Line>
      <span className="text-muted-foreground">{label}</span>{" "}
      {gap === null ? (
        <span className="text-muted-foreground">not known</span>
      ) : (
        <>
          <span className="font-medium">{gapWords(gap, decimals)}</span>{" "}
          <SideMark kind={kind} side={gap.side} className="text-xs" />
        </>
      )}
    </Line>
  )
}
