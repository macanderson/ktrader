/**
 * What the market and the coin say right now about the contracts that a bot holds:
 * the answer of `GET /api/bot/marks`, which `bot_positions` tells a program. The server
 * reads it (`app/api/bot/marks.ts`), the Bot page shows it (`position-rows.ts`).
 */
import type {
  BookDepth,
  EntrySeen,
  SideBook,
  StrikeEdges,
  StrikeGap,
} from "@ktrader/core/records/position-marks"
import type { HeldWorth } from "@ktrader/core/risk/worth"
import type { Side } from "@ktrader/core"
import type { Qty } from "@ktrader/core/units"

export type { BookDepth, SideBook, StrikeEdges, StrikeGap }

/** What the bot saw when it bought what it holds. */
export interface MarkEntry extends EntrySeen {
  /** How far the coin was from the strike then. Null without a strike. */
  gap: StrikeGap | null
}

export interface PositionMark {
  ticker: string
  /** Signed contracts that this was read for: YES above zero. The page uses the mark only while the bot holds as many. */
  qty: Qty
  /** Both sides of Kalshi's order book, each in its own prices. Null when the book could not be read. */
  sides: Record<Side, SideBook> | null
  /** What the position comes to by that book. Without a book only what it wins and loses. */
  worth: HeldWorth
  /** The coin that the market is about: "Bitcoin". Null for any other market. */
  coin: string | null
  /** What the coin costs now, in dollars: Kraken's last trade. Null when it could not be read. */
  spot: number | null
  /** Null when Kalshi names no price of the coin, or could not be asked. */
  strike: StrikeEdges | null
  /** How far `spot` is from the strike. Null without one of the two. */
  gap: StrikeGap | null
  /** Null when the signal log has no buy of this side with a price of the coin. */
  entry: MarkEntry | null
  /** Null when neither Kalshi nor the ticker says when it closes. */
  closeTs: number | null
  /** How many decimals of a dollar the coin's price has here: `MarketSpec.decimals`. Left out it is 2. */
  decimals?: number
}

export interface PositionMarks {
  /** The server's clock when this was read. */
  now: number
  /** One for each market that the bot holds, in the order of its status. */
  marks: PositionMark[]
  /** What could not be read just now, each a whole sentence. */
  problems: string[]
}

/** How often the page asks while something is open. The server shares one answer of Kalshi for a little less. */
export const MARKS_EVERY_MS = 3_000
