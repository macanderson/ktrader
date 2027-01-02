/**
 * The live log's sentences: what a rule saw in a turn and why it bought or did
 * not, and what an order was. Every number in them comes from the same functions
 * that decide.
 */
import type { MarketView } from "../engine"
import { impliedOdds, paidFor } from "../market"
import type { Ending, MarketSpec, Side } from "../market"
import { contractsText } from "../orders"
import type { Fill, OrderRequest, Position } from "../orders"
import type { Undecided } from "../records/turn-counts"
import type { Rule } from "../rule"
import { edgeAt, entryPrice, isEdgeTooLarge } from "../rules/signal"
import type { EntrySizer } from "../rules/signal"
import { onYesScale } from "../rules/side"
import { CENT, CONTRACT, DOLLAR } from "../units"
import { judgeTurn, whyKeptOut } from "./rule-engine"
import type { RuleState, Turn } from "./rule-engine"
import { isTooLarge } from "./turn-reading"
import type { RuledOut, TurnReading } from "./turn-reading"

type Kind = Pick<MarketSpec, "kind">

/** Only the 15-minute contract is a bet on up or down. */
export const sideName = ({ kind }: Kind, side: Side): string =>
  kind === "updown"
    ? side === "yes"
      ? "UP"
      : "DOWN"
    : side === "yes"
      ? "YES"
      : "NO"

const cents = (price: number): string => {
  const text = (price / CENT).toFixed(1)
  return `${text === "-0.0" ? "0.0" : text}¢`
}

/** An edge as the rule has it, in cents: "1.0¢", and "0.25¢" where one decimal would be another edge. */
const edgeSetting = (inCents: number): string => {
  const exact = inCents.toFixed(2)
  return `${exact.endsWith("0") ? exact.slice(0, -1) : exact}¢`
}

const minutesLeft = ({ closeTs }: MarketSpec, turn: number): string => {
  const seconds = Math.round((closeTs - turn) / 1_000)
  return seconds % 60 === 0 ? `${seconds / 60} min left` : `${seconds} s left`
}

const WHY: Record<RuledOut, string> = {
  early: "it is too early in the window",
  late: "it is too late in the window",
  news: "news is due",
  spread: "the gap between the two prices is too wide",
  hours: "it is outside the rule's hours",
  "no signal": "the rule has no signal",
  price: "the price is outside the rule's range",
  // The last part: other strategies of the bot, or a person, hold all that one result may take.
  size: "the order would be too small or too late, or the whole stake is already bought",
}

const BY_STAKE_MODEL = {
  "no odds": "the model that sets the stake has no odds",
  "no edge": "the model that sets the stake sees no edge at this price",
}

const TOO_LARGE = "the edge is too large for this rule"

/** Why a turn ended without an order, as the end of a sentence. Null when it wanted one. */
export function noTradeWords({
  why,
  needed,
  neededBelow,
  sides,
  stake,
}: Pick<TurnReading, "why" | "needed" | "neededBelow" | "sides" | "stake">):
  string | null {
  if (why === null) return null
  if (why === "paused") return "the rule pauses after its last order"
  if (why === "missed") return "the bot could not look at that moment"
  if (stake) return BY_STAKE_MODEL[stake]
  if (why !== "no signal" || needed === null) return WHY[why]
  if (isTooLarge({ neededBelow, sides })) return TOO_LARGE
  return sides.some(({ edge }) => edge !== null)
    ? "neither side is cheap enough"
    : "there are no odds or no price"
}

/** "Odds of UP 55.1%. UP costs 54.0¢, edge -0.6¢. DOWN costs 47.0¢, edge -3.7¢. The rule needs 2.0¢." */
function seenWords(rule: Rule, view: MarketView): string {
  const { entry } = rule
  const { spec } = view
  const which = entry.kind === "edge" ? entry.odds : "blended"
  const odds = view[which]
  const sides = (["yes", "no"] as const).map((side) => {
    const name = sideName(spec, side)
    const price = entryPrice(rule, side, view)
    if (price === null) return `${name} has no price.`
    const edge = edgeAt(rule, side, price, view, which)
    return `${name} costs ${cents(price)}${edge === null ? "" : `, edge ${cents(edge)}`}.`
  })
  return [
    odds === null
      ? "No odds."
      : `Odds of ${sideName(spec, "yes")} ${(odds * 100).toFixed(1)}%.`,
    ...sides,
    ...(entry.kind === "edge"
      ? [
          `The rule needs ${edgeSetting(entry.minEdge)}${entry.maxEdge === undefined ? "" : ` or more, and less than ${edgeSetting(entry.maxEdge)}`}.`,
        ]
      : []),
  ].join(" ")
}

/** What a turn that bids first may pay once the bid is over: "1 UP at 50.0¢ first, then at 51.0¢ or better". Empty for any other. */
const thenWords = ({ side, then }: Turn & { why: null }): string =>
  then === undefined
    ? ""
    : ` first, then at ${cents(onYesScale(side, then.price))} or better`

/** One turn that was decided. `turn` is its moment, and `view` what the decision was made on. */
export function turnWords(
  rule: Rule,
  view: MarketView,
  turn: number,
  judged: Turn
): string {
  const { spec } = view
  const noSignal = isEdgeTooLarge(rule, view)
    ? TOO_LARGE
    : "neither side is cheap enough"
  const goesByEdge = judged.why === "no signal" && rule.entry.kind === "edge"
  const decision =
    judged.why === null
      ? `Wants to buy ${orderName(spec, judged.request)}${thenWords(judged)}`
      : `No trade: ${goesByEdge ? noSignal : "stake" in judged && judged.stake ? BY_STAKE_MODEL[judged.stake] : WHY[judged.why]}`
  return `${minutesLeft(spec, turn)}. ${decision}. ${seenWords(rule, view)}`
}

const UNDECIDED: Record<Undecided, string> = {
  open_order: "An earlier order was still open.",
  most_buys: "The rule has bought as often as it may in this window.",
  no_price: "There was no price.",
  old_price: "The price was too old.",
  no_odds: "There were no odds.",
  no_strike:
    "The hourly levels around the strike of the 15-minute window are not known.",
  not_seen: "The bot was not looking at that moment.",
  exchange: "No order could go to the exchange at that moment.",
}

export const undecidedWords = (why: Undecided): string => UNDECIDED[why]

/** For `no_odds` where the odds that are missing are those of the model that sets the stake. */
export const NO_STAKE_ODDS = "The model that sets the stake had no odds."

/**
 * Whether the rule wants to buy at `view` and only the odds of the model that sets its stake
 * are missing. Never for a fixed stake, so the sizer has to be the one that the rule is
 * stepped with.
 */
export function lacksStakeOdds(
  rule: Rule,
  view: MarketView,
  turn: number,
  sizeOf?: EntrySizer
): boolean {
  if (rule.stakeModelVersion === undefined) return false
  const judged = judgeTurn(rule, view, turn, sizeOf)
  return "stake" in judged && judged.stake === "no odds"
}

/** One contract: whether a price is one to buy at does not depend on how much the order would buy. */
const ONE: EntrySizer = () => CONTRACT

/**
 * Why the rule buys nothing at the prices of `view`, whatever its odds are. Null when
 * some odds would make it buy. `judgeTurn` answers, so this is the rule's own range,
 * fee and edge. A side is never worth more than when it is sure to win, so the two ends
 * tell for all odds between them.
 */
function whyNever(rule: Rule, view: MarketView, turn: number): RuledOut | null {
  const { entry } = rule
  if (entry.kind !== "edge") return judgeTurn(rule, view, turn, ONE).why
  // A rule with a highest edge leaves a sure side to others and buys at lower odds.
  const buyer: Rule = { ...rule, entry: { ...entry, maxEdge: undefined } }
  const buysAt = (odds: number): boolean =>
    judgeTurn(buyer, { ...view, model: odds, blended: odds }, turn, ONE)
      .request !== null
  if (!buysAt(0) && !buysAt(1)) return "price"
  // The blend needs both prices, close together. Without them the tested rule has no odds either.
  return entry.odds === "blended" && impliedOdds(view) === null
    ? "spread"
    : null
}

/** The market with prices that nobody knows, for a look that may not go by them. */
export const withoutPrices = (view: MarketView): MarketView => ({
  ...view,
  bid: null,
  ask: null,
  quoteAgeMs: Infinity,
})

/**
 * Why a turn is not decided, going by one look at it.
 *
 * What keeps the rule itself from buying goes before whatever the bot lacked: with all of
 * it there, the rule would have bought nothing either. So a reason of `isLostLook`
 * (`records/turn-counts.ts`) comes out only when the rule could have bought.
 *
 * @param view Its prices have to be right. Whoever cannot vouch for them takes them out with `withoutPrices`.
 * @param waitsFor What the bot itself waited for before it let the rule decide.
 * @param sizeOf The sizer that the rule is stepped with. Left out, the rule's own size.
 */
export function whyUndecided(
  rule: Rule,
  { entries }: RuleState,
  view: MarketView,
  turn: number,
  waitsFor: Undecided | null = null,
  sizeOf?: EntrySizer
): Undecided | RuledOut {
  const { entry, filters, maxEntries } = rule
  if (entries >= maxEntries) return "most_buys"
  // A price that is null with an age is known: nobody is on that side of the book.
  const isKnown =
    view.bid !== null || view.ask !== null || Number.isFinite(view.quoteAgeMs)
  const keptOut = whyKeptOut(filters, view, turn)
  // Two prices that nobody knows are no gap between them.
  if (keptOut !== null && (isKnown || keptOut !== "spread")) return keptOut
  const never = isKnown ? whyNever(rule, view, turn) : null
  if (never !== null) return never
  if (view.orders.length > 0) return "open_order"
  if (waitsFor !== null) return waitsFor
  if (!isKnown) return "no_price"
  return (entry.kind === "edge" && view[entry.odds] === null) ||
    lacksStakeOdds(rule, view, turn, sizeOf)
    ? "no_odds"
    : "not_seen"
}

export const isRuledOut = (why: Undecided | RuledOut): why is RuledOut =>
  Object.hasOwn(WHY, why)

/** A turn that nobody decided, in which the rule would have bought nothing anyway. */
export const ruledOutWords = (
  spec: MarketSpec,
  turn: number,
  why: RuledOut
): string => `${minutesLeft(spec, turn)}. No trade: ${WHY[why]}.`

/** A turn that is left out because the rule bought a short while ago. */
export const pausedWords = (spec: MarketSpec, turn: number): string =>
  `${minutesLeft(spec, turn)}. No trade: the rule pauses after its last order.`

/** A turn that went by without a decision. */
export const missedWords = (
  spec: MarketSpec,
  turn: number,
  why: string
): string => `${minutesLeft(spec, turn)}. Turn missed. ${why}`

/** "10 UP at 54.0¢". */
function orderName(
  spec: Kind,
  {
    book,
    price,
    qty,
    reduceOnly = false,
  }: Pick<OrderRequest, "book" | "price" | "qty"> & { reduceOnly?: boolean }
): string {
  // An offer of YES sells YES when it may only close, and buys NO otherwise.
  const side: Side = (book === "bid") === reduceOnly ? "no" : "yes"
  return `${contractsText(qty)} ${sideName(spec, side)} at ${cents(onYesScale(side, price))}`
}

/** "Sent: buy 10 UP at 54.0¢ or better. The odds beat the price." */
export const sentWords = (
  spec: Kind,
  request: Omit<OrderRequest, "clientId">
): string =>
  `Sent: ${request.reduceOnly ? "sell" : "buy"} ${orderName(spec, request)} or better. ${request.reason}`

/** "Not sent: buy 10 UP at 54.0¢. The price is too old." A sale says "sell". */
export const refusedWords = (
  spec: Kind,
  request: Omit<OrderRequest, "clientId">,
  why: string
): string =>
  `Not sent: ${request.reduceOnly ? "sell" : "buy"} ${orderName(spec, request)}. ${why}`

const heldName = (spec: Kind, qty: number): string =>
  `${contractsText(Math.abs(qty))} ${sideName(spec, qty > 0 ? "yes" : "no")}`

/**
 * "Settled: UP. Held 2 DOWN, lost $0.92 before fees." For a market that was settled
 * at a value in between: "Settled between: UP pays 40.0¢, DOWN pays 60.0¢."
 */
export function settledWords(
  spec: Kind,
  result: Ending,
  { qty, cost }: Pick<Position, "qty" | "cost">
): string {
  const pays = (side: Side): string =>
    `${sideName(spec, side)} pays ${cents(paidFor(side, result))}`
  const settled =
    typeof result === "number"
      ? `Settled between: ${pays("yes")}, ${pays("no")}.`
      : `Settled: ${sideName(spec, result)}.`
  if (qty === 0) return `${settled} Nothing was held.`
  const profit = Math.abs(qty) * paidFor(qty > 0 ? "yes" : "no", result) - cost
  const change = `${profit < 0 ? "lost" : "made"} $${(Math.abs(profit) / DOLLAR).toFixed(2)}`
  return `${settled} Held ${heldName(spec, qty)}, ${change} before fees.`
}

/** "The run starts with 1 DOWN from an earlier run. Its result counts to the run that bought it." */
export const heldOverWords = (spec: Kind, qty: number): string =>
  `The run starts with ${heldName(spec, qty)} from an earlier run. Its result counts to the run that bought it.`

/** "Filled: bought 10 UP at 54.0¢, fee $0.18." */
export const fillWords = (
  spec: Kind,
  fill: Pick<Fill, "book" | "price" | "qty" | "fee">,
  reduceOnly: boolean
): string =>
  `Filled: ${reduceOnly ? "sold" : "bought"} ${orderName(spec, { ...fill, reduceOnly })}, fee $${(fill.fee / DOLLAR).toFixed(2)}.`
