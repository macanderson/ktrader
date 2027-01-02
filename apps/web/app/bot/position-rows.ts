/**
 * The rows of the table of open trades: what the bot holds (`Holding` of `live.ts`) beside
 * what the server read of its markets (`PositionMarks` of `marks.ts`).
 *
 * Two sources know prices. This browser reads Bitcoin's current 15-minute contract by
 * itself, many times a second, so where it does, its prices and the worth that was worked
 * out from them stand. The server reads every contract every few seconds, with the book.
 */
import type { Side } from "@ktrader/core"
import type { HeldWorth } from "@ktrader/core/risk/worth"
import { opposite, type Price } from "@ktrader/core/units"
import {
  roughContracts,
  signedBitcoin,
  signedDecimal,
} from "@ktrader/ui/lib/format"

import type { Holding } from "./live"
import type {
  BookDepth,
  MarkEntry,
  PositionMarks,
  StrikeEdges,
  StrikeGap,
} from "./marks"

/** One side of a market right now, in its own prices. */
export interface SideNow {
  /** What a seller of the side gets. Null when nobody buys. */
  bid: Price | null
  /** What a buyer of the side pays. Null when nobody sells. */
  ask: Price | null
  /** The orders that buy the side. Null until the server has read the book. */
  bids: BookDepth | null
  /** The orders that sell it. */
  asks: BookDepth | null
}

export interface PositionRow {
  holding: Holding
  /** What the position comes to: by this browser's prices where it reads them, or else by the server's book. */
  worth: HeldWorth
  /** Null while neither this browser nor the server has a price of the contract. */
  sides: Record<Side, SideNow> | null
  /** "Bitcoin". Null until the server has said, and for a market about anything else. */
  coin: string | null
  /** What the coin costs now, in dollars. */
  spot: number | null
  strike: StrikeEdges | null
  /** How far the coin is from the strike now. */
  gap: StrikeGap | null
  /** What the coin cost when the bot bought, and how far that was from the strike. */
  entry: MarkEntry | null
  decimals?: number
}

/** One row for each holding, in their order. */
export function positionRows(
  holdings: readonly Holding[],
  marks: PositionMarks | null
): PositionRow[] {
  const read = new Map(marks?.marks.map((mark) => [mark.ticker, mark]))
  return holdings.map((holding) => {
    const { ticker, position, quote, target } = holding
    const mark = read.get(ticker) ?? null
    const book = mark?.sides ?? null
    // After a fill the mark is about fewer or more contracts for a few seconds: its prices hold, its sums do not.
    const isSame = mark?.qty === position.qty
    const sides = ((): PositionRow["sides"] => {
      if (quote === null)
        return book && !holding.isOver ? { yes: book.yes, no: book.no } : null
      const { bid, ask } = quote
      const depth = (side: Side) => ({
        bids: book?.[side].bids ?? null,
        asks: book?.[side].asks ?? null,
      })
      return {
        yes: { bid, ask, ...depth("yes") },
        no: {
          bid: ask === null ? null : opposite(ask),
          ask: bid === null ? null : opposite(bid),
          ...depth("no"),
        },
      }
    })()
    const decimals = mark?.decimals ?? holding.decimals
    return {
      holding,
      worth:
        quote === null && mark !== null && isSame && !holding.isOver
          ? mark.worth
          : holding.worth,
      sides,
      coin: mark?.coin ?? null,
      spot: mark?.spot ?? null,
      strike:
        mark?.strike ?? (target === null ? null : { floor: target, cap: null }),
      gap: mark?.gap ?? null,
      entry: mark?.entry ?? null,
      ...(decimals !== undefined && { decimals }),
    }
  })
}

/** "+$470.12, +0.50%": how far the coin is from the strike. Above zero when it is over it. */
export const gapWords = (
  { dollars, share }: Pick<StrikeGap, "dollars" | "share">,
  decimals?: number
): string =>
  `${signedBitcoin(dollars, decimals)}, ${signedDecimal(share * 100, 2)}%`

/** "800 at 2 prices": what waits on one side of a book. */
export const depthWords = ({ levels, qty }: BookDepth): string =>
  levels === 0
    ? "none"
    : `${roughContracts(qty)} at ${levels} ${levels === 1 ? "price" : "prices"}`

/** The one price of the coin that the strike names, for a column. Null for a range, which has two. */
export const strikeLevel = ({ floor, cap }: StrikeEdges): number | null =>
  floor !== null && cap !== null ? null : (floor ?? cap)
