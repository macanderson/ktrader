/**
 * How good were the picks on the card?
 *
 * Every pick was written down before its result was known. Two questions are
 * asked of it afterwards. Was the likely finish the result? And what would buying
 * at the price it named have made?
 *
 * Nobody bought anything. The second answer is worked out from the prices that
 * were saved each minute, so it is careful wherever they leave room:
 *
 * - Something is bought only when a later minute shows the side on offer at that
 *   price or less. The minute of the pick itself does not count.
 * - It costs the whole price the pick named, also when the offer was lower, plus
 *   the fee of an order that trades at once.
 * - How many contracts were on offer was not saved. One contract is bought.
 *
 * The minutes of one contract all end the same way, so only one pick of each
 * counts. Contracts of one day hang together too: see `margins.ts`.
 */
import type { Confidence } from "../desk"
import { feePerContract } from "../fees"
import type {
  PickBuying,
  PickLine,
  PickRecord,
  Prediction,
  SavedPick,
} from "../journal"
import type { Side } from "../market"
import { STANDARD_FEES } from "../risk/account"
import { MIN_DAYS, MIN_TRADES } from "../sim/stats"
import { PRICE_ONE } from "../units"
import { averageByDay, errorsFor95, shareInterval, tradingDay } from "./margins"

/** Kalshi's prices for YES at one moment. */
export type SavedQuote = Pick<Prediction, "ts" | "bid" | "ask">

/** A pick with its result, and the prices that were saved for its contract. */
export interface SettledPick extends Pick<
  Prediction,
  "ticker" | "ts" | "closeTs"
> {
  model: number
  blended: number
  pick: SavedPick
  result: Side
  settledTs: number
  quotes: readonly SavedQuote[]
}

/** The strongest first. */
const CONFIDENCES = Object.keys({
  backed: true,
  margin: true,
  unproven: true,
  against: true,
  unknown: true,
} satisfies Record<Confidence, true>) as Confidence[]

/** The odds the card gave the likely finish. Without results behind them they were ktrader's own, and otherwise the combined ones. */
export function finishOdds({
  pick: { finish, confidence },
  model,
  blended,
}: Pick<SettledPick, "pick" | "model" | "blended">): number {
  const isProven = confidence !== "unproven" && confidence !== "against"
  const yes = isProven ? blended : model
  return finish === "yes" ? yes : 1 - yes
}

/** What one contract of the pick's side made after the fee, in price units. Null when it was never on offer at the price. */
function madeBy({
  ts,
  closeTs,
  pick: { side, buyUpTo },
  result,
  quotes,
}: SettledPick): number | null {
  if (buyUpTo === null) return null
  const isOffered = quotes.some((quote) => {
    if (quote.ts <= ts || quote.ts >= closeTs) return false
    // Whoever buys NO takes the bid for YES.
    const price =
      side === "yes"
        ? quote.ask
        : quote.bid === null
          ? null
          : PRICE_ONE - quote.bid
    return price !== null && price <= buyUpTo
  })
  if (!isOffered) return null
  const paid = buyUpTo + feePerContract(buyUpTo, STANDARD_FEES, "taker")
  return (side === result ? PRICE_ONE : 0) - paid
}

const isEnough = (rows: number, days: number): boolean =>
  rows >= MIN_TRADES && days >= MIN_DAYS

function buyingOf(picks: readonly SettledPick[]): PickBuying {
  const priced = picks.filter(({ pick }) => pick.buyUpTo !== null).length
  const rows = picks.flatMap((settled) => {
    const value = madeBy(settled)
    return value === null ? [] : [{ day: tradingDay(settled.closeTs), value }]
  })
  const bought = rows.length
  if (bought === 0)
    return {
      priced,
      bought,
      days: 0,
      made: null,
      margin: null,
      hasEnough: false,
    }
  const { average, days, error } = averageByDay(rows)
  return {
    priced,
    bought,
    days,
    made: average,
    margin: days < 2 ? null : errorsFor95(days) * error,
    hasEnough: isEnough(bought, days),
  }
}

function lineOf(
  confidence: Confidence | null,
  picks: readonly SettledPick[]
): PickLine {
  const rows = picks.map(({ closeTs, pick, result }) => ({
    day: tradingDay(closeTs),
    value: pick.finish === result ? 1 : 0,
  }))
  const { average, days } = averageByDay(rows)
  const given = picks.reduce((sum, settled) => sum + finishOdds(settled), 0)
  return {
    confidence,
    contracts: picks.length,
    days,
    right: average,
    ...shareInterval(rows),
    expected: given / picks.length,
    hasEnough: isEnough(picks.length, days),
    buying: buyingOf(picks),
  }
}

/**
 * Scores one pick of every contract: the earliest one passed. Picks made after
 * the close and results dated before it are left out, as in `joinOutcomes`. Null
 * when nothing is left.
 */
export function scorePicks(picks: readonly SettledPick[]): PickRecord | null {
  const first = new Map<string, SettledPick>()
  for (const settled of picks) {
    if (settled.ts >= settled.closeTs || settled.settledTs < settled.closeTs)
      continue
    const known = first.get(settled.ticker)
    if (!known || settled.ts < known.ts) first.set(settled.ticker, settled)
  }
  const counted = Array.from(first.values())
  if (counted.length === 0) return null
  return {
    all: lineOf(null, counted),
    lines: CONFIDENCES.flatMap((confidence) => {
      const some = counted.filter(({ pick }) => pick.confidence === confidence)
      return some.length > 0 ? [lineOf(confidence, some)] : []
    }),
  }
}
