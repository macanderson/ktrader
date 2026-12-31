/**
 * Is the gap between ktrader's odds and Kalshi's price worth paying for?
 *
 * "Wait" is the normal answer, and it comes with the reason. A trade has to
 * leave a profit after the fee, at the price really on offer, that is larger than
 * the doubt about the odds behind it.
 */
import { cashChange, feePerContract, tradeFee } from "./fees"
import { confirmedTs, impliedOdds } from "./market"
import type { MarketSpec, Quote, Side } from "./market"
import { coinOf, modelProblem } from "./pricing/volatility-coins"
import type { FairValue, NoTradeReason, Score, Verdict } from "./score"
import { mirrorBands, snapDown, tickDown } from "./ticks"
import { CONTRACT, opposite, PRICE_ONE, qtyFromContracts } from "./units"
import type { Micros, Price, Qty } from "./units"

export const THRESHOLDS = {
  /** A trade must be expected to earn this much per contract after the fee: 1¢. */
  minEdge: 100,
  /** It must also be expected to earn this many standard errors of the odds. */
  minErrors: 2,
  /** Widest gap between the best prices: 2¢. In a wider market the middle says little. */
  maxSpread: 200,
  /** An older price may be gone. The bot goes by its owner's limit, which starts looser (`PAPER_LIMITS` in money.ts). */
  maxQuoteAgeMs: 2_000,
  /** Bitcoin is read once a second, so this forgives one late reading. */
  maxIndexAgeMs: 2_000,
  /** Fee and spread cost most right after the open: 2.1¢ a contract in the study, against 0.6¢ at the end. */
  secondsAfterOpen: 90,
  /** Too late for an order to arrive, be checked and fill. The bot goes by its owner's limit, which starts looser. */
  secondsBeforeClose: 20,
} as const

export interface ScoreInputs {
  /** Epoch milliseconds, by the clock that dated the quote and the Bitcoin reading (see `confirmedTs`). */
  now: number
  spec: MarketSpec
  /** Dated when these prices were last known to be right, not when they last changed. */
  quote: Quote | null
  /** ktrader's own odds. */
  fair: FairValue | null
  /** Kalshi's odds, moved towards ktrader's by `combine` as far as those have earned it. */
  blended: number | null
  /** How much of the gap between the two counts. At 0 and below nothing can be a trade. */
  modelWeight: number
  /** Standard error of `blended`, as a probability. While it is null nothing can be a trade. */
  oddsError: number | null
  /** Inside the quiet time around a scheduled event. */
  newsWindow: boolean
  bankroll: Micros
  /** The part of the bankroll that already goes into contracts that close at the same time. */
  atRisk: Micros
  /** Share of the Kelly stake: 1 is all of it, and more bets more. That stake grows money fastest when the odds are right. All of it when left out. */
  kellyShare?: number | undefined
  /** A larger trade is cut to this. Null or left out for no cap. */
  maxTrade?: Micros | null | undefined
}

export function score(inputs: ScoreInputs): Score {
  const { now, spec, quote, fair, blended, modelWeight } = inputs
  const edge = (side: Side): number | null =>
    offer(side, blended, quote, spec)?.edge ?? null
  return {
    ticker: spec.ticker,
    ts: now,
    model: fair?.yes ?? null,
    market: quote && impliedOdds(quote),
    blended,
    modelWeight,
    edgeYes: edge("yes"),
    edgeNo: edge("no"),
    verdict: decide(inputs),
  }
}

function decide(inputs: ScoreInputs): Verdict {
  const { spec, quote, fair, blended, modelWeight, oddsError } = inputs
  const reason = obstacle(inputs)
  if (reason) return { kind: "wait", reason }

  const best = betterSide(blended, quote, spec)
  const needed = neededEdge(oddsError)
  if (best && modelWeight > 0 && best.edge >= needed) {
    const { side, price, worth, edge } = best
    const maxPrice = highestPrice(side, worth, needed, spec) ?? price
    const contracts = contractsFor(best, inputs)
    return contracts > 0
      ? { kind: "trade", side, price, maxPrice, edge, contracts }
      : { kind: "wait", reason: "no_room" }
  }
  const own = betterSide(fair?.yes ?? null, quote, spec)
  const claimed = Math.max(best?.edge ?? 0, own?.edge ?? 0)
  return {
    kind: "wait",
    reason: claimed >= THRESHOLDS.minEdge ? "unproven" : "fair_price",
  }
}

/** What a trade must be expected to earn per contract after the fee, given the doubt about the odds. */
export function neededEdge(oddsError: number | null): number {
  const doubt = oddsError !== null && oddsError >= 0 ? oddsError : Infinity
  return Math.max(THRESHOLDS.minEdge, THRESHOLDS.minErrors * doubt * PRICE_ONE)
}

export const isChance = (odds: number | null): odds is number =>
  odds !== null && odds >= 0 && odds <= 1

/** What stands in the way of any trade, whatever the odds. Comparisons are written so that a broken number blocks too. */
function obstacle(inputs: ScoreInputs): NoTradeReason | null {
  const { now, spec, quote, fair, blended, newsWindow } = inputs
  const within = (ts: number, ms: number): boolean => Math.abs(now - ts) <= ms
  // Said before anything that passes: no other reason goes away for a coin without numbers.
  const coin = coinOf(spec)
  if (coin === null || (!fair && modelProblem(coin) !== null)) return "no_model"
  if (spec.status !== "open") return "no_quote"
  if (!(spec.closeTs - now >= THRESHOLDS.secondsBeforeClose * 1_000))
    return "closing"
  if (!(now - spec.openTs >= THRESHOLDS.secondsAfterOpen * 1_000))
    return "just_opened"
  if (!quote || quote.bid === null || quote.ask === null) return "no_quote"
  // Kalshi takes orders down to a hundredth of a contract. A price with nothing behind it is no offer.
  if (!(Math.min(quote.bidQty, quote.askQty) >= 1)) return "no_quote"
  if (!within(confirmedTs(quote), THRESHOLDS.maxQuoteAgeMs)) return "stale_data"
  if (!fair || !within(confirmedTs(fair), THRESHOLDS.maxIndexAgeMs))
    return "stale_data"
  // Odds outside 0 to 1, or a bid at or above the ask: something is broken or still being put together.
  if (!isChance(fair.yes) || !isChance(blended)) return "stale_data"
  if (!(quote.bid < quote.ask)) return "stale_data"
  if (newsWindow) return "news_window"
  if (quote.ask - quote.bid > THRESHOLDS.maxSpread) return "wide_spread"
  return null
}

export interface Offer {
  side: Side
  /** What the side costs now. */
  price: Price
  /** What it is worth: the chance that it wins, in price units. */
  worth: number
  /** Expected profit per contract after the fee. */
  edge: number
}

export function offer(
  side: Side,
  yes: number | null,
  quote: Quote | null,
  { fees }: MarketSpec
): Offer | null {
  const best = side === "yes" ? quote?.ask : quote?.bid
  if (yes === null || best === null || best === undefined) return null
  const price = side === "yes" ? best : opposite(best)
  const worth = (side === "yes" ? yes : 1 - yes) * PRICE_ONE
  const edge = worth - price - feePerContract(price, fees, "taker")
  return { side, price, worth, edge }
}

export function betterSide(
  yes: number | null,
  quote: Quote | null,
  spec: MarketSpec
): Offer | null {
  const [a, b] = [offer("yes", yes, quote, spec), offer("no", yes, quote, spec)]
  return a && b && b.edge > a.edge ? b : a
}

/** The highest price the market accepts that still leaves `needed` after the fee. Null when none does. */
export function highestPrice(
  side: Side,
  worth: number,
  needed: number,
  { bands, fees }: MarketSpec
): Price | null {
  const valid = side === "yes" ? bands : mirrorBands(bands)
  let highest = snapDown(worth - needed, valid)
  while (
    highest !== null &&
    worth - highest - feePerContract(highest, fees, "taker") < needed
  )
    highest = tickDown(highest, valid)
  return highest
}

/** Money that leaves the account when this much is bought at once, fee included. */
const costOf = (price: Price, qty: Qty, { fees }: MarketSpec): Micros =>
  -cashChange(price, qty, tradeFee(price, qty, fees, "taker"), -1)

/** What following a verdict puts at risk. */
export const stakeOf = (verdict: Verdict, spec: MarketSpec): Micros =>
  verdict.kind === "trade"
    ? costOf(verdict.price, qtyFromContracts(verdict.contracts), spec)
    : 0

/**
 * Contracts for the share of the Kelly stake, to the hundredth: for no more money than
 * is left, and no more than are on offer. 0 when there is no room for a hundredth.
 */
function contractsFor(
  { side, price, edge }: Offer,
  { spec, quote, bankroll, atRisk, kellyShare = 1, maxTrade }: ScoreInputs
): number {
  // What a contract costs in price units is what a hundredth of it costs in millionths of a dollar.
  const each = price + feePerContract(price, spec.fees, "taker")
  const kelly = edge / (PRICE_ONE - each)
  const money = Math.min(
    kellyShare * kelly * bankroll,
    maxTrade ?? Infinity,
    bankroll - atRisk
  )
  const available = (side === "yes" ? quote?.askQty : quote?.bidQty) ?? 0
  // A hair above, so that money for exactly ten contracts does not buy 9.99.
  let qty = Math.floor(Math.min((money / each) * (1 + 1e-12), available))
  // What an order costs is rounded up, so the last hundredth can cost more than is left.
  while (qty > 0 && costOf(price, qty, spec) > money) qty -= 1
  return qty > 0 ? qty / CONTRACT : 0
}
