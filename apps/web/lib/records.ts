import {
  type BookSide,
  opposite,
  type Prediction,
  type Price,
  type ScoreLine,
  type SizeTier,
  type TradeWords,
} from "@ktrader/core"
import type { Micros } from "@ktrader/core/units"
import { parseMarket } from "@ktrader/kalshi/tickers"
import { hourOfDay, strike, timeRange } from "@ktrader/ui/lib/format"
import { contractName } from "@ktrader/ui/lib/words"

const QUARTER_HOUR = 15 * 60_000

/** One size class over many finished markets. */
export interface TierRecord {
  tier: SizeTier
  orders: number
  /** Dollars spent on each side. */
  yes: Micros
  no: Micros
  /** What the class made after fees if everything was held to the result. */
  profit: Micros
  /** Price move in their favour after 60 seconds, in price units. */
  after60s: number | null
}

/** The line the others are measured against. */
export const isKalshi = ({ source }: Pick<ScoreLine, "source">): boolean =>
  source === "kalshi"

/**
 * A lower error is better, and a difference smaller than its margin proves
 * nothing. Results of one day share its luck, so one day has no margin at all.
 */
export function versusKalshi({
  versusMarket,
  margin,
  days,
}: Pick<ScoreLine, "versusMarket" | "margin" | "days">):
  "better" | "worse" | "unclear" | "early" {
  if (days < 2) return "early"
  if (versusMarket + margin < 0) return "better"
  return versusMarket - margin > 0 ? "worse" : "unclear"
}

/** A saved prediction knows its strikes and when the contract ended. */
export const predictedContract = (
  prediction: Pick<
    Prediction,
    "ticker" | "kind" | "closeTs" | "floorStrike" | "capStrike"
  >
): string =>
  contractName({
    ...prediction,
    title: "",
    label: prediction.ticker,
    openTs: prediction.closeTs - QUARTER_HOUR,
  })

/** A contract's name when only its ticker is known, as in the bot's records. */
export function tickerName(ticker: string): string {
  const market = parseMarket(ticker)
  if (!market) return ticker
  const { closeTs, strike: named } = market
  switch (named.kind) {
    case "updown":
      return timeRange(closeTs - QUARTER_HOUR, closeTs)
    case "above":
      return `${hourOfDay(closeTs)} above ${strike(named.floor)}`
    case "range":
      return `${hourOfDay(closeTs)} around ${strike(named.middle)}`
    case "tail":
      return `${hourOfDay(closeTs)} ${named.end === "lower" ? "below" : "above"} ${strike(named.edge)}`
  }
}

/**
 * An order is a bid for YES or an offer of YES. What that means to its owner
 * depends on whether it closes a position they hold.
 */
export function tradeWords(
  book: BookSide,
  price: Price,
  closes: boolean
): TradeWords {
  const yes = (book === "bid") !== closes
  return {
    verb: closes ? "Sell" : "Buy",
    side: yes ? "yes" : "no",
    price: yes ? price : opposite(price),
  }
}
