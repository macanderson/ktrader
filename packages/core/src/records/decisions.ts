/**
 * What the bot decided on one contract, turn by turn, in the words of the side it
 * looked at. A bot tells its newest turns in its status. What it bought also
 * stands in its signal log, with what came of the order: that is all there is
 * from a bot that is too old to tell its turns, or that has just started again.
 */
import type { BotTurn, SignalEntry, SignalLine } from "../bot"
import { isSaleSignal } from "../bot"
import type { Side } from "../market"
import { bestOffer, onYesScale } from "../rules/side"
import { sinceTurn } from "../sim/rule-engine"
import { betterSide, buys } from "../sim/turn-reading"
import { noTradeWords } from "../sim/turn-words"
import type { Price, Qty } from "../units"

export interface Decision {
  ticker: string
  /** The strategy that the bot names for it (`PlanLeg.id`). Null from a run of one rule and from an older bot, which name none. */
  leg: string | null
  /** The moment the bot decided for. */
  turn: number
  /** `held_back`: the rule wanted to buy and a limit said no. */
  outcome: "bought" | "held_back" | "passed"
  /** The side it wanted. When it wanted none, the one that came closer. Null when neither was looked at. */
  side: Side | null
  /** What one contract of that side cost at that moment. */
  price: Price | null
  /** The most that the order would pay for one. Null without an order. */
  limit: Price | null
  /** The chance that the side wins, 0 to 1. */
  odds: number | null
  /** Odds minus price and fee, in price units. Null where only the log tells of the turn. */
  edge: number | null
  /** How many contracts the order was for. */
  qty: Qty | null
  /** How many of them were bought. Null while that is not known. */
  filled: Qty | null
  /** What one contract cost on average, before the fee, in price units. Null before the first fill. */
  paid: number | null
  /** Why it did not buy, as a sentence without its end. */
  why: string | null
}

const decisionOfTurn = (turn: BotTurn): Decision => {
  const looked =
    turn.side === null
      ? betterSide(turn)
      : (turn.sides.find(({ side }) => side === turn.side) ?? null)
  return {
    ticker: turn.ticker,
    leg: turn.leg ?? null,
    turn: turn.turn,
    outcome: !buys(turn)
      ? "passed"
      : turn.refused === null
        ? "bought"
        : "held_back",
    side: looked?.side ?? turn.side,
    price: looked?.price ?? null,
    limit: turn.limit,
    odds: looked?.odds ?? null,
    edge: looked?.edge ?? null,
    qty: turn.qty,
    filled: null,
    paid: null,
    why: turn.refused ?? noTradeWords(turn),
  }
}

type SignalTold = Extract<SignalLine, { kind: "signal" }>

const decisionOfSignal = (
  {
    ticker,
    leg,
    closeTs,
    ts,
    side,
    quote,
    model,
    blended,
    order,
    refused,
  }: SignalTold,
  everyMs: number | null
): Decision => {
  const yes = blended ?? model
  return {
    ticker,
    leg: leg ?? null,
    turn: everyMs === null ? ts : ts - sinceTurn(everyMs, closeTs, ts),
    outcome: order === null ? "held_back" : "bought",
    side,
    price: bestOffer(side, quote),
    limit: order && onYesScale(side, order.price),
    odds: yes === null || side === "yes" ? yes : 1 - yes,
    edge: null,
    qty: order?.qty ?? null,
    filled: null,
    paid: null,
    why: refused,
  }
}

/** What the order of the signal in line `seq` bought so far. */
function fillsOf(
  seq: number,
  side: Side,
  log: readonly SignalEntry[]
): Pick<Decision, "filled" | "paid"> {
  let qty = 0
  let value = 0
  let isOver = false
  for (const { line } of log) {
    if (line.kind === "fill" && line.signal === seq) {
      qty += line.qty
      value += line.price * line.qty
    }
    if (line.kind === "order" && line.signal === seq) isOver = true
  }
  return {
    filled: qty > 0 || isOver ? qty : null,
    paid: qty > 0 ? onYesScale(side, value / qty) : null,
  }
}

/** What two orders of one decision bought together: the bid that waited first, and the order for what it left. */
function joined(bid: Decision, rest: Decision): Decision {
  const orders = [bid, rest]
  const filled = orders.reduce((sum, order) => sum + (order.filled ?? 0), 0)
  const value = orders.reduce(
    (sum, { filled: qty, paid }) => sum + (qty ?? 0) * (paid ?? 0),
    0
  )
  return {
    ...bid,
    limit: Math.max(bid.limit ?? 0, rest.limit ?? 0),
    filled: bid.filled === null && rest.filled === null ? null : filled,
    paid: filled > 0 ? value / filled : null,
  }
}

/**
 * Whether a contract belongs to this market: the contract itself, or an event with all of
 * its strikes. The `marketKey` of a rule is one or the other.
 */
export const isOfMarket = (ticker: string, market: string): boolean =>
  ticker === market || ticker.startsWith(`${market}-`)

/**
 * Every decision of one strategy on a market that is on record, oldest first and one
 * for each turn. Where the status and the log tell of the same turn, the status says
 * what the bot saw and the log what the order brought.
 *
 * A plan of one rule can stand beside a run of several strategies, which goes on or has
 * just ended. It then shows what all of them did, and of one turn the buy.
 *
 * @param market The contract, or for a ladder rule the event. Each decision names the strike that it is about.
 */
export function decisionsOf(
  market: string,
  told: {
    turns: readonly BotTurn[]
    log: readonly SignalEntry[]
    /** How often the rule decides. Null for a rule that decides at any moment. */
    everyMs: number | null
    /** The strategy, where the bot trades several (`PlanLeg.id`). Null for the one rule of a plan. */
    leg: string | null
  }
): Decision[] {
  const { turns, log, everyMs, leg } = told
  // What does not name its strategy comes from a run of one rule, or from an older bot.
  const isIts = (one: { leg?: string }): boolean =>
    leg === null || one.leg === undefined || one.leg === leg
  const found = new Map<number, Decision>()
  const put = (decision: Decision): void => {
    const other = found.get(decision.turn)
    if (other?.outcome === "bought" && decision.outcome !== "bought") return
    found.set(decision.turn, decision)
  }
  // A rule that bids first sends two orders in one turn (`order.bidFirst`), each with a line of its own.
  const ordered = new Map<string, Decision>()
  for (const { seq, line } of log.toSorted((a, b) => a.seq - b.seq)) {
    if (line.kind !== "signal" || isSaleSignal(line)) continue
    if (!isOfMarket(line.ticker, market) || !isIts(line)) continue
    const decision = {
      ...decisionOfSignal(line, everyMs),
      ...(line.order && fillsOf(seq, line.side, log)),
    }
    if (everyMs === null || line.order === null) {
      put(decision)
      continue
    }
    const { turn, ticker, side } = decision
    const order = [line.runId, turn, decision.leg, ticker, side].join(" ")
    const bid = ordered.get(order)
    const whole = bid ? joined(bid, decision) : decision
    ordered.set(order, whole)
    put(whole)
  }
  for (const turn of turns) {
    if (!isOfMarket(turn.ticker, market) || !isIts(turn)) continue
    const logged = found.get(turn.turn)
    put({
      ...decisionOfTurn(turn),
      filled: logged?.filled ?? null,
      paid: logged?.paid ?? null,
    })
  }
  return [...found.values()].sort((a, b) => a.turn - b.turn)
}
