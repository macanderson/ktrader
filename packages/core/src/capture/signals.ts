/**
 * Every signal that a rule gave in finished markets, whether or not a bot heard it. The
 * engine of the backtest says so (`startMarket`): each order that it sends to open a
 * position is a signal, at one contract.
 *
 * A turn that bids first sends two orders and is one signal.
 */
import type { MarketBars, TestMarket } from "../backtest"
import { tradeFee } from "../fees"
import type { Trust } from "../learning/trust"
import { paidFor } from "../market"
import type { Ending, Side } from "../market"
import type { OrderRequest } from "../orders"
import type { Numbers } from "../pricing/nightly"
import { STANDARD_FEES } from "../risk/account"
import { BOT_REACTION } from "../rule"
import type { Rule } from "../rule"
import { isLadder } from "../rules/ladder"
import { onYesScale } from "../rules/side"
import { marketsFor } from "../sim/backtest"
import { startMarket } from "../sim/replay"
import type { Replay, ReplayFill } from "../sim/replay"
import { sinceTurn } from "../sim/rule-engine"
import { FINE_TAILS, WHOLE_CENTS } from "../ticks"
import { CONTRACT } from "../units"
import type { Micros, Price } from "../units"
import { CANDIDATE_SIZE, needsOf } from "../watch/candidate-day"
import { eventOf } from "./growth"

/** A strategy, as the catalog has it. */
export interface CapturedVersion {
  /** `bodyHash` of the rule. */
  hash: string
  rule: Rule
}

export interface PossibleSignal {
  /** `CapturedVersion.hash`. */
  version: string
  series: string
  ticker: string
  closeTs: number
  /** When the rule wanted to buy. */
  ts: number
  /** Names the look: the same signal of a bot has the same (`lookOf`). */
  look: number
  side: Side
  /**
   * The most that the order pays for one contract of its side. Null where a price of the
   * recorder cannot stand in for that of the bars: the rule waits in the book, or it sells.
   */
  limit: Price | null
  /** What one contract made after fees. Null when the order found nobody to sell at its price. */
  profit: Micros | null
}

/** What a rule counts as one market: `marketKey`, read off the ticker. */
export const capturedMarket = (
  rule: Pick<Rule, "market">,
  ticker: string
): string => (isLadder(rule) ? eventOf(ticker) : ticker)

/** What one contract of `side` made that was bought at `price` of that side by an order that trades at once, and held to the result. */
export const profitOf = (side: Side, price: Price, result: Ending): Micros =>
  (paidFor(side, result) - price) * CONTRACT -
  tradeFee(onYesScale(side, price), CONTRACT, STANDARD_FEES, "taker")

/**
 * Names one look of a rule at one market, so that what the replay and the bot did can be
 * held against each other. For a rule that buys in turns it is the moment of the turn. One
 * without turns looks all the time, and a bar a minute shows its signals up to a minute
 * later. So there it is `nth`: the how many-th signal on that side of that market.
 */
export const lookOf = (
  { every }: Pick<Rule, "every">,
  closeTs: number,
  ts: number,
  nth: number
): number =>
  every === undefined ? nth : ts - sinceTurn(every * 1_000, closeTs, ts)

interface Sent {
  order: Pick<
    OrderRequest,
    "clientId" | "ticker" | "book" | "price" | "postOnly"
  >
  ts: number
}

/** What each order that opened a position made for one contract, by the order's name. */
function profitsOf(
  rule: Rule,
  fills: readonly ReplayFill[],
  { trades }: Replay,
  results: ReadonlyMap<string, Ending>
): Map<string, Micros> {
  const profits = new Map<string, Micros>()
  if (rule.every !== undefined) {
    // It only buys, and each contract is held to the result: buying the other side comes to the same.
    for (const { clientId, ticker, book, price, qty, fee } of fills) {
      const result = results.get(ticker)
      if (result === undefined) continue
      const side: Side = book === "bid" ? "yes" : "no"
      const paid = onYesScale(side, price)
      const all = (paidFor(side, result) - paid) * qty - fee
      profits.set(clientId, Math.round((all * CONTRACT) / qty))
    }
    return profits
  }
  // One trade follows the other here, and the fill that leaves zero begins the next one.
  const left = [...trades]
  let held = 0
  for (const { clientId, book, qty } of fills) {
    if (held === 0) {
      const trade = left.shift()
      if (trade)
        profits.set(clientId, Math.round((trade.pnl * CONTRACT) / trade.qty))
    }
    held += book === "bid" ? qty : -qty
  }
  return profits
}

function signalsIn(
  market: TestMarket,
  { hash, rule: own }: CapturedVersion,
  series: string,
  trust: Trust,
  isQuiet: (ts: number) => boolean
): PossibleSignal[] {
  const rule: Rule = { ...own, size: CANDIDATE_SIZE }
  const sent: Sent[] = []
  const steps = startMarket(market, {
    rule,
    delayMs: BOT_REACTION.delayMs,
    fees: STANDARD_FEES,
    bands: market.kind === "updown" ? FINE_TAILS : WHOLE_CENTS,
    trust,
    isQuiet,
    fit(order, ts, held) {
      // An order of a rule without turns that holds something ends that trade.
      if (rule.every !== undefined || held.qty === 0) sent.push({ order, ts })
      return order.qty
    },
  })
  while (steps.nextTs() !== null) steps.step()

  const contracts = market.kind === "ladder" ? market.strikes : [market]
  const results = new Map(contracts.map((one) => [one.ticker, one.result]))
  const profits = profitsOf(rule, steps.fills(), steps.result(), results)
  const { closeTs } = market
  const signals = new Map<string, PossibleSignal>()
  const times = { yes: 0, no: 0 }
  for (const { order, ts } of sent) {
    const { clientId, ticker, book, price, postOnly } = order
    const side: Side = book === "bid" ? "yes" : "no"
    const look = lookOf(rule, closeTs, ts, times[side]++)
    const profit = profits.get(clientId) ?? null
    const key = `${look} ${side}`
    const known = signals.get(key)
    const limit =
      rule.every === undefined || postOnly ? null : onYesScale(side, price)
    if (!known) {
      signals.set(key, {
        ...{ version: hash, series, ticker, closeTs, ts, look, side },
        ...{ limit, profit },
      })
      continue
    }
    // The order that buys what the bid of the turn left.
    known.limit = known.profit === null ? limit : null
    known.profit ??= profit
  }
  return [...signals.values()]
}

/** What the replay of one series on one day needs. */
export interface CapturedDay {
  series: string
  /** The finished contracts of the day. */
  markets: readonly MarketBars[]
  /** Asked for a rule that goes by the trust in our odds. Others get none. */
  trustIn: (numbers: Numbers, openTs: number) => Trust
  /** Asked for a rule that stays out around news. */
  isQuiet: (ts: number) => boolean
}

/** Every signal of a strategy on one series on one day, in the order of the closes. */
export function possibleSignals(
  version: CapturedVersion,
  { series, markets, trustIn, isQuiet }: CapturedDay
): PossibleSignal[] {
  const { rule } = version
  const { numbers, trust, news } = needsOf(rule)
  return marketsFor(rule, markets)
    .toSorted((a, b) => a.closeTs - b.closeTs)
    .flatMap((market) =>
      signalsIn(
        market,
        version,
        series,
        trust ? trustIn(numbers, market.openTs) : [],
        news ? isQuiet : () => false
      )
    )
}

/**
 * The same signal at the price that the recorder has written down for the moment its order
 * arrived.
 *
 * @param offer The best offer for the side then, null when there was none, and undefined where nobody recorded it.
 */
export function atRecordedPrice(
  signal: PossibleSignal,
  result: Ending,
  offer: Price | null | undefined
): PossibleSignal {
  const { limit, side } = signal
  if (limit === null || offer === undefined) return signal
  const isThere = offer !== null && offer <= limit
  return {
    ...signal,
    profit: isThere ? profitOf(side, offer, result) : null,
  }
}
