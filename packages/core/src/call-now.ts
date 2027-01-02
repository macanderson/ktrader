/**
 * What the bar at the top of every page says about a contract: the result that
 * is more likely, and whether a rule would buy it at this moment.
 */
import { THRESHOLDS } from "./decide"
import type { ContractView, Desk } from "./desk"
import type { MarketView } from "./engine"
import { confirmedTs, quoteAge } from "./market"
import type { Side } from "./market"
import { numbersOf } from "./pricing/nightly"
import { flatPosition } from "./risk/account"
import type { Entry, Rule } from "./rule"
import { edgeAt, entryPrice, isEdgeTooLarge } from "./rules/signal"
import { judgeTurn } from "./sim/rule-engine"
import type { KeptOut } from "./sim/rule-engine"
import { CONTRACT } from "./units"
import type { Price } from "./units"

/** The more likely result and its chance, at least one half. */
export interface CallNow {
  side: Side
  odds: number
  /** Whose odds they are. Kalshi's price stands in while ktrader has none of its own. */
  by: "ktrader" | "kalshi"
}

/** Null while nobody has odds: no price at Kalshi and no Bitcoin price either. */
export function callNow({
  plan,
  score,
}: Pick<ContractView, "plan" | "score">): CallNow | null {
  if (plan) return { side: plan.finish, odds: plan.finishOdds, by: "ktrader" }
  const { market } = score
  if (market === null) return null
  return market >= 0.5
    ? { side: "yes", odds: market, by: "kalshi" }
    : { side: "no", odds: 1 - market, by: "kalshi" }
}

/** Why a rule buys nothing now. `price`: the price is outside what the rule takes. */
export type WaitNow =
  | KeptOut
  | "not open"
  | "no price"
  | "no odds"
  | "no signal"
  | "large edge"
  | "price"

export type RuleNow =
  | {
      kind: "buy"
      side: Side
      /** What the side costs now, or what a rule that waits would bid. */
      price: Price
      /** Expected profit per contract after the fee, in price units. Null for a rule that does not go by odds. */
      edge: number | null
    }
  | { kind: "wait"; why: WaitNow }

/** What these look at is all on the desk. The others look back in time. */
const KNOWN_TO_THE_DESK: readonly Entry["kind"][] = ["edge", "leader", "always"]

/**
 * What a rule makes of a contract now. It asks `judgeTurn`, which the bot buys
 * by, so nothing is called a buy here that the bot would leave. The bot asks once
 * in every turn of the rule, and this may be asked at any time.
 *
 * How much to buy is up to whoever follows it, so the size never stands in the
 * way. Null for a rule that trades another market, or that looks at something
 * the desk does not know, such as the odds of the nightly numbers
 * or of a package.
 */
export function ruleNow(
  rule: Rule,
  { ts, quiet }: Pick<Desk, "ts" | "quiet">,
  { spec, quote, fair, score, plan }: ContractView
): RuleNow | null {
  const { entry } = rule
  if (rule.market !== spec.kind || !KNOWN_TO_THE_DESK.includes(entry.kind))
    return null
  if (numbersOf(rule) !== undefined) return null
  const wait = (why: WaitNow): RuleNow => ({ kind: "wait", why })
  if (spec.status !== "open" || ts < spec.openTs || ts >= spec.closeTs)
    return wait("not open")
  if (!quote || Math.abs(quoteAge(quote, ts)) > THRESHOLDS.maxQuoteAgeMs)
    return wait("no price")

  // The engine keeps odds from the bot that rest on an old Bitcoin price, or on that of one exchange alone.
  const isSound =
    fair !== null &&
    ts - confirmedTs(fair) <= THRESHOLDS.maxIndexAgeMs &&
    plan?.basis.confidence !== "unknown"
  const view: MarketView = {
    ts,
    spec,
    bid: quote.bid,
    ask: quote.ask,
    bidQty: quote.bidQty,
    askQty: quote.askQty,
    quoteAgeMs: quoteAge(quote, ts),
    model: isSound ? score.model : null,
    blended: isSound ? score.blended : null,
    lastWindowSd: null,
    newsWindow: quiet,
    past: { mid: () => null, index: () => null, bigNet: () => null },
    position: flatPosition(spec.ticker),
    orders: [],
  }
  const { side, why } = judgeTurn(rule, view, ts, () => CONTRACT)
  if (side === null) {
    if (why !== "no signal" || entry.kind !== "edge") return wait(why)
    if (view[entry.odds] === null) return wait("no odds")
    return wait(isEdgeTooLarge(rule, view) ? "large edge" : why)
  }
  const price = why === null ? entryPrice(rule, side, view) : null
  if (price === null) return wait("price")
  return {
    kind: "buy",
    side,
    price,
    edge:
      entry.kind === "edge"
        ? edgeAt(rule, side, price, view, entry.odds)
        : null,
  }
}
