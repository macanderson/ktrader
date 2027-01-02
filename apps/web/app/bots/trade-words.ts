/** One trade of a run in words: what was bought, and how it ended. The numbers come from `@ktrader/core/records/run-ledger`. */
import type { LedgerSide, LedgerTrade } from "@ktrader/core/records/run-ledger"
import { contractsText } from "@ktrader/core/orders"
import { bitcoin, cents, strike as levelWords } from "@ktrader/ui/lib/format"

import { kindOf, sideOn } from "../../lib/records"
import { gapWords, strikeLevel } from "../bot/position-rows"

/** "10 at 54¢". */
export const sideWords = ({ qty, price }: LedgerSide): string =>
  `${contractsText(qty)} at ${cents(price)}`

/** What became of what was not sold: "Held to the close, won". */
function heldWords({
  ticker,
  side,
  result,
  payout,
  held,
}: LedgerTrade): string {
  if (payout === null || result === null)
    return "Held to the close, no result yet"
  if (result === side) return "Held to the close, won"
  return result === "yes" || result === "no"
    ? `Held to the close, lost: it ended ${sideOn(ticker, result)}`
    : `Held to the close, which paid ${cents(payout / held)} each`
}

export interface TradeEnd {
  /** The sale, when there was one: "10 at 71¢". */
  sale: string | null
  /** What was not sold: held to the close, or still open. */
  rest: string | null
  /** When it was over: the last sale, or the close. Null while it is open. */
  ts: number | null
}

/** How a trade ended: sold, held to the close, one part each, or not yet. */
export function endOf(trade: LedgerTrade, now: number): TradeEnd {
  const { sold, held, end, closeTs } = trade
  const sale = sold && sideWords(sold)
  if (end === "sold") return { sale, rest: null, ts: sold?.toTs ?? null }
  // The close comes from the signal log. When that did not answer, a trade with its result is over all the same.
  const isClosed = end !== "open" || (closeTs !== null && closeTs <= now)
  const rest = isClosed ? heldWords(trade) : "Still open"
  const part = `${contractsText(held)} ${rest.charAt(0).toLowerCase()}${rest.slice(1)}`
  return {
    sale,
    rest: sale === null ? rest : part,
    ts: isClosed ? closeTs : null,
  }
}

export interface BuySpot {
  /** What the coin cost when the bot bought: "$94,470.00". */
  spot: string
  /** How far that was from the strike: "+$470.00, +0.50% from $94,000.00". Null where nobody knows the strike. */
  gap: string | null
}

/** A coin that costs less than this is priced to four decimals, as Kalshi settles it. */
const CHEAP_COIN = 10

/** The three are left out by a backend that is some minutes older than the page: `docs/web-on-aws.md`, "New versions". */
type Bought = Pick<LedgerTrade, "ticker"> &
  Partial<Pick<LedgerTrade, "spot" | "strike" | "gap">>

/** Where the coin stood when the bot bought. Null where the signal log or the backend does not tell. */
export function buySpot({
  ticker,
  spot = null,
  strike = null,
  gap = null,
}: Bought): BuySpot | null {
  if (spot === null) return null
  const decimals = spot < CHEAP_COIN ? 4 : 2
  const level = strike && strikeLevel(strike)
  // A price to beat was read as it is. A level of a ladder is stored a step below the round price.
  const words = kindOf(ticker) === "updown" ? bitcoin : levelWords
  return {
    spot: bitcoin(spot, decimals),
    gap:
      gap === null
        ? null
        : `${gapWords(gap, decimals)} from ${words(level ?? gap.level, decimals)}`,
  }
}
