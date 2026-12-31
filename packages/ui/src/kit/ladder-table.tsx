import { cva } from "class-variance-authority"
import { ArrowUpRightIcon } from "lucide-react"
import * as React from "react"

import { EdgeChip, isGain } from "@ktrader/ui/kit/edge-chip"
import { OddsMark } from "@ktrader/ui/kit/odds-mark"
import { Legend } from "@ktrader/ui/kit/plot"
import type { ContractRow, Side } from "@ktrader/ui/lib/contract"
import { bitcoin, centsValue, hourOfDay, odds } from "@ktrader/ui/lib/format"
import { betterSide, priceOf } from "@ktrader/ui/lib/score"
import { cn } from "@ktrader/ui/lib/utils"
import { levelName, sideWord } from "@ktrader/ui/lib/words"

/** Narrow tables show one edge per row, the better side. Wide ones show both, and the picture. */
const NARROW_ONLY = "@min-[27rem]/ladder:hidden"
const WIDE_ONLY = "hidden @min-[27rem]/ladder:table-cell"
/** The smallest phones do without the prices, so that the link stays in sight. The name of a range takes twice the room. */
const bidAsk = (isRange: boolean) =>
  isRange
    ? "hidden @min-[22rem]/ladder:table-cell"
    : "hidden @min-[19rem]/ladder:table-cell"

/** As wide as the longer of the two words, YES. */
const SIDE_WORD =
  "inline-block min-w-6 font-sans text-2xs font-medium text-muted-foreground"

const rung = cva(
  "group/rung relative h-8 transition-colors duration-150 pointer-coarse:h-11",
  {
    variants: {
      call: {
        yes: "[--call-mark:var(--up-mark)]",
        no: "[--call-mark:var(--down-mark)]",
        none: "text-soft",
      },
      /** Nearly certain or without a price: there to complete the picture, not to act on. */
      settled: { true: "text-muted-foreground", false: "" },
    },
  }
)

/** The price as the market would settle on it, so that none falls between two ranges. */
const settledPrice = ({ spec }: ContractRow, price: number): number =>
  Number(price.toFixed(spec.decimals ?? 2))

/** Where in a list sorted from high to low the Bitcoin price belongs. */
function priceSlot(rows: readonly ContractRow[], price: number): number {
  const below = rows.findIndex((row) => {
    const floor = row.spec.floorStrike ?? -Infinity
    // A range pays on its floor. "$50,300 or above" is stored as above 50,299.99.
    return row.spec.kind === "range"
      ? floor <= settledPrice(row, price)
      : floor < price
  })
  return below === -1 ? rows.length : below
}

/** A shortened list never ends right next to the price. */
const ROOM = 3

const clamp = (value: number, low: number, high: number) =>
  Math.min(high, Math.max(low, value))

/**
 * Where a list of `size` rows starts in a longer one. It keeps to the middle, which
 * stays put, and follows the price only when that gets close to the end. Rows that
 * jump with every tick are easy to miss with a finger.
 */
function firstRow(count: number, size: number, slot: number | null): number {
  const middle = Math.floor((count - size) / 2)
  const start =
    slot === null ? middle : clamp(middle, slot + ROOM - size, slot - ROOM)
  return clamp(start, 0, Math.max(0, count - size))
}

/** The `most` rows around the price, and where among them the price belongs. The slot is -1 while it is unknown. */
export function rowsAround(
  all: readonly ContractRow[],
  most: number,
  price: number | null
): { rows: readonly ContractRow[]; slot: number } {
  const place = price === null ? null : priceSlot(all, price)
  const first = firstRow(all.length, most, place)
  const rows = all.slice(first, first + most)
  return { rows, slot: price === null ? -1 : priceSlot(rows, price) }
}

/** True for the range that Bitcoin is in now. Its cap pays too, as in `payingRange` of the core. */
export const holds = (row: ContractRow, price: number): boolean =>
  row.spec.kind === "range" &&
  (row.spec.floorStrike ?? -Infinity) <= settledPrice(row, price) &&
  settledPrice(row, price) <= (row.spec.capStrike ?? Infinity)

/**
 * The hourly levels, highest first, with the Bitcoin price marked between them.
 * A row worth a trade gets a coloured marker and a filled edge.
 */
export function LadderTable({
  rows: all,
  most = all.length,
  price,
  linkTo,
  className,
}: {
  rows: readonly ContractRow[]
  /** Show only this many, those around the price. */
  most?: number
  /** The Bitcoin index, or null while it is unknown. */
  price: number | null
  linkTo: (ticker: string) => string
  className?: string
}) {
  const { rows, slot } = rowsAround(all, most, price)
  const closeTs = rows[0]?.spec.closeTs
  const isRange = rows[0]?.spec.kind === "range"
  const caption = `${isRange ? "Price ranges" : "Price levels"}${closeTs ? ` for ${hourOfDay(closeTs)}` : ""}: Kalshi's price, ktrader's odds and the edge after fees`
  return (
    <div className={cn("@container/ladder", className)}>
      <div
        role="group"
        aria-label={caption}
        tabIndex={0}
        className="relative overflow-x-auto"
      >
        <table className="w-full border-separate border-spacing-0 figure text-ui">
          <caption className="sr-only">{caption}</caption>
          <thead className="font-sans text-muted-foreground">
            <tr className="[&>th]:border-b [&>th]:border-border-strong [&>th]:pb-2 [&>th]:text-right [&>th]:eyebrow">
              <th scope="col" className="pl-3 text-left!">
                {isRange ? "Between" : "Above"}
              </th>
              <th
                scope="col"
                className={cn(WIDE_ONLY, "w-[22%] pr-2 pl-3 text-left!")}
              >
                0 to 100%
              </th>
              <th scope="col" className="pl-2">
                Odds
              </th>
              <th
                scope="col"
                className={cn("pl-3 whitespace-nowrap", bidAsk(isRange))}
              >
                Bid / ask
              </th>
              <th scope="col" className={NARROW_ONLY}>
                Edge ¢
              </th>
              <th scope="col" className={WIDE_ONLY}>
                Yes ¢
              </th>
              <th scope="col" className={WIDE_ONLY}>
                No ¢
              </th>
              <th scope="col" className="w-10">
                <span className="sr-only">Open on Kalshi</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => {
              const here = price !== null && holds(row, price)
              return (
                <React.Fragment key={row.spec.ticker}>
                  {i === slot && price !== null && (
                    <PriceRow price={price} inside={here} />
                  )}
                  <Rung row={row} here={here} linkTo={linkTo} />
                </React.Fragment>
              )
            })}
            {slot === rows.length && price !== null && (
              <PriceRow price={price} />
            )}
          </tbody>
        </table>
      </div>
      <Legend
        className="mt-3 hidden @min-[27rem]/ladder:flex"
        items={[
          {
            label: "Kalshi, bid to ask",
            mark: <span className="h-1.5 w-3 bg-market" />,
          },
          {
            label: "ktrader's odds",
            mark: <span className="h-3 w-0.5 bg-model-mark" />,
          },
          {
            label: "Edge: odds minus price minus fee",
            mark: <span className="h-1 w-3 bg-up-mark" />,
          },
        ]}
      />
    </div>
  )
}

function Rung({
  row,
  here,
  linkTo,
}: {
  row: ContractRow
  /** Bitcoin is in this range now. */
  here: boolean
  linkTo: (ticker: string) => string
}) {
  const { spec, quote, score } = row
  const call = score.verdict.kind === "trade" ? score.verdict.side : null
  const side = betterSide(score) ?? "yes"
  const edge = side === "yes" ? score.edgeYes : score.edgeNo
  const settled =
    call === null &&
    (score.blended === null || score.blended < 0.03 || score.blended > 0.97)
  const name = levelName(spec)
  return (
    <tr
      className={cn(
        rung({ call: call ?? "none", settled }),
        "hover:bg-muted/60 [&>*]:border-b",
        here && "bg-muted"
      )}
    >
      <th
        scope="row"
        className={cn(
          "relative pl-3 text-left font-medium whitespace-nowrap",
          call !== null &&
            "before:absolute before:inset-y-1.5 before:left-0 before:w-[3px] before:bg-(--call-mark)"
        )}
      >
        {name}
      </th>
      <td className={cn(WIDE_ONLY, "pr-2 pl-3 align-middle")}>
        <OddsMark
          odds={score.blended}
          bid={quote?.bid ?? null}
          ask={quote?.ask ?? null}
        />
      </td>
      <td className="pl-2 text-right">
        {score.blended === null ? "–" : odds(score.blended)}
      </td>
      <td
        className={cn(
          "pl-3 text-right whitespace-nowrap",
          bidAsk(spec.kind === "range")
        )}
      >
        {quote?.bid == null ? "–" : centsValue(quote.bid)}
        <span className="px-0.5 text-faint">/</span>
        {quote?.ask == null ? "–" : centsValue(quote.ask)}
      </td>
      <td className={cn(NARROW_ONLY, "pl-2 text-right whitespace-nowrap")}>
        {/* The word keeps its room while it is not there. Columns that move with every price are hard to read. */}
        <span className={SIDE_WORD}>
          {edge !== null && isGain(edge) && sideWord(side)}
        </span>{" "}
        <EdgeChip edge={edge} side={side} call={call !== null} />
      </td>
      <td className={cn(WIDE_ONLY, "pl-3 text-right")}>
        <EdgeChip edge={score.edgeYes} side="yes" call={call === "yes"} />
      </td>
      <td className={cn(WIDE_ONLY, "pl-1 text-right")}>
        <EdgeChip edge={score.edgeNo} side="no" call={call === "no"} />
      </td>
      <td className="p-0 text-right">
        <a
          href={linkTo(spec.ticker)}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={buyLabel(row, side, name)}
          className="ml-auto grid size-8 place-items-center rounded-lg text-muted-foreground group-hover/rung:text-foreground hover:bg-raised pointer-coarse:size-11"
        >
          <ArrowUpRightIcon aria-hidden="true" className="size-4" />
        </a>
      </td>
    </tr>
  )
}

function buyLabel({ quote }: ContractRow, side: Side, name: string): string {
  const price = priceOf(side, quote)
  const at = price === null ? "" : ` at ${centsValue(price)} cents`
  return `${name}: ${sideWord(side)}${at}, opens Kalshi in a new tab`
}

export function PriceRow({
  price,
  inside = false,
}: {
  price: number
  /** The next row is the range it is in. */
  inside?: boolean
}) {
  return (
    <tr>
      <td colSpan={8} className="h-8 border-b p-0">
        <span className="flex items-center gap-3 font-sans before:h-px before:w-3 before:bg-border-strong after:h-px after:flex-1 after:bg-border-strong">
          <span className="text-muted-foreground">
            Bitcoin{" "}
            <span className="figure font-semibold text-foreground">
              {bitcoin(price)}
            </span>
            {inside && " is in the range below"}
          </span>
        </span>
      </td>
    </tr>
  )
}
