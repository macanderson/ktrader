/**
 * A rule at work on one market.
 *
 * `stepRule` gets the market as it is now and answers with what to do. What it has
 * to remember is in `RuleState`, plain data that can be saved and picked up again.
 * The backtest, the paper account and the bot all run this same function.
 *
 * Whoever runs it has to
 * - save the new state before sending anything,
 * - carry out the intents in order, each one after the last has been answered,
 * - put only what this rule bought into `view.position`: it sells what it finds there,
 * - keep an order in `view.orders` until it can trade no more and all of its fills
 *   are part of `view.position`. Otherwise the rule could buy twice.
 */
import type { ExitReason } from "../backtest"
import type { Intent, MarketView } from "../engine"
import type { Side } from "../market"
import { WAITING_AT_TARGET } from "../orders"
import type { Order, OrderRequest } from "../orders"
import { turnPause } from "../rule"
import type { Entry, Filters, Pace, Rule } from "../rule"
import {
  edgeAt,
  entryPrice,
  entrySignal,
  hasTurned,
  entrySize,
  priceBelowOffer,
  riseInBps,
  takeLimit,
  waitingPrice,
  isSizedByStakeModel,
  kellyShare,
  stakeLimit,
  stakeOddsOf,
  sureOfStake,
} from "../rules/signal"
import type { EntrySizer } from "../rules/signal"
import { bestBid, onGrid, onYesScale } from "../rules/side"
import { newYork } from "../time"
import { CENT, PRICE_ONE, priceFromCents } from "../units"
import type { Micros, Price, Qty } from "../units"

export interface RuleState {
  /**
   * Trades started on this market. Attempts that never filled do not count. For a
   * rule that buys in turns every order counts, filled or not. Only a turn that
   * bids first counts once it has bought something.
   */
  readonly entries: number
  /** Orders placed so far, which gives every order a number of its own. */
  readonly sent: number
  /** No new entry before this time. */
  readonly pausedUntil: number
  readonly attempt: Attempt | null
  readonly trade: Trade | null
  /** Profit locked in on this market when it was last flat. A change shows a trade that came and went between two looks. */
  readonly realized: Micros
  /** When each order that is still listed was asked to go. */
  readonly canceled: Readonly<Record<string, number>>
  /** The turn whose look at the stop line is done. Only for a rule that looks there once in a turn (`pace.exits`). */
  readonly lineTurn?: number
  /** When each order and cancel of the last minute was asked for. Only for a rule with a pace, whose cap counts them. */
  readonly recent?: readonly number[]
}

/** The order, or pair of orders, that is trying to get in. */
interface Attempt {
  readonly side: Side | "both"
  readonly ts: number
  /** Bitcoin at that moment. */
  readonly index: number | null
  /** Only for a turn that bids first: what the market held when the turn began, YES counted up and NO down. */
  readonly from?: Qty
  /** Only for such a turn: what the market holds once the turn has bought all it wants. */
  readonly goal?: Qty
  /**
   * Only while the bid of such a turn is its last order: the limit of the order
   * that buys what the bid leaves, on the YES scale, as the turn decided it.
   */
  readonly limit?: Price
  /** Set while a Kelly stake by a model sizes its orders: their limit goes by it (`stakeLimit`). */
  readonly byModel?: true
  /** With `byModel`: the YES odds by which that model sized them, for `isBeyondStake`. */
  readonly sizedOdds?: number
  /**
   * With `byModel`, while the bid is out: what was on offer when the turn was decided, on the side's
   * own scale. A replay asks what the bid left between two bars, where no price shows.
   */
  readonly offer?: Price
}

/** Reasons to get out at any price. The profit target is not one: it insists on its price. */
type LeaveReason = Exclude<ExitReason, "target" | "result">

/**
 * The trade that is open. A rule that buys in turns has none while it holds: it gets one
 * the moment it leaves at its stop line, and keeps it, so it never buys on that market again.
 */
interface Trade {
  readonly side: Side
  readonly since: number
  /** Set once the rule has to get out. From then on it sells until nothing is left. */
  readonly leaving: LeaveReason | null
  /** When the last order to sell went out. */
  readonly triedTs: number
}

export interface RuleStep {
  readonly state: RuleState
  readonly intents: readonly Intent[]
  /** True when the rule wanted to buy and the cap of its pace held it back. The next look asks again. */
  readonly isCapped?: true
}

export const NEW_RULE_STATE: RuleState = {
  entries: 0,
  sent: 0,
  pausedUntil: 0,
  attempt: null,
  trade: null,
  realized: 0,
  canceled: {},
}

/** How long an order meant to trade at once may exist. It needs an expiry in case its answer gets lost. */
const TAKE_LIFE_MS = 3_000
/** Pause after an entry that did not fill or was refused. */
const BUY_AGAIN_MS = 2_000
const SELL_AGAIN_MS = 1_000
const CANCEL_AGAIN_MS = 2_000
/** How late a rule that buys in turns may still take its turn. The study it follows looks at the turn itself. */
export const TURN_MS = 5_000
/** An order of a turn has to be over before the next turn is decided, so none goes out later than this long before it. */
const LAST_ORDER_MS = TAKE_LIFE_MS + 2_000
/** How long before the next turn a rule that buys at every change stops. Its last order is then over when that turn begins. */
export const CHANGE_LEAD_MS = LAST_ORDER_MS
/** How far below the best bid a sale may go when the rule has to get out. */
const EXIT_SLIPPAGE = 5 * CENT

const ENTRY_WORDS: Record<Entry["kind"], string> = {
  edge: "The odds beat the price.",
  price_move: "The contract made its move.",
  bitcoin_move: "Bitcoin made its move.",
  leader: "The price shows who is ahead.",
  last_window: "The last window made a large move.",
  big_orders: "Big orders bought one side.",
  always: "The rule always wants this side.",
}

/** Added to the reason of the two orders of a turn that bids first. */
const BID_FIRST_WORDS = "It waits at the best bid first."
const BID_BELOW_OFFER_WORDS = "It waits one price step below the offer first."
const AFTER_BID_WORDS = "This is what the bid did not buy."
const BID_OVER_WORDS = "The wait at the bid is over."
const OUTBID_WORDS = "Others bid more, so it moves up."
const NOT_AT_ONCE_WORDS = "It did not trade at once."

const LEAVE_WORDS: Record<LeaveReason, string> = {
  stop: "The stop is reached.",
  time: "The holding time is over.",
  before_close: "The close is near.",
  reversal: "The signal turned around.",
}

/**
 * @param sizeOf How many contracts an entry buys. Left out, the rule's own size.
 * @param reactionMs How long an order or a cancel takes to get there, for a replay: it asks again when it has. Left out by the bot, which looks at the real time.
 */
export function stepRule(
  rule: Rule,
  before: RuleState,
  view: MarketView,
  sizeOf: EntrySizer = entrySize,
  reactionMs = 0
): RuleStep {
  const step =
    rule.every === undefined
      ? stepFree(rule, before, view, sizeOf)
      : takeTurn(rule, rule.every * 1_000, before, view, sizeOf, reactionMs)
  return rule.pace === undefined
    ? step
    : withinPace(rule.pace, before, step, view)
}

const MINUTE_MS = 60_000
const inLastMinute = (
  { recent = [] }: Pick<RuleState, "recent">,
  ts: number
): number[] => recent.filter((at) => at > ts - MINUTE_MS && at <= ts)

/**
 * Keeps a rule to the orders and cancels a minute that its pace allows. Only what buys is held
 * back, and then the whole step: the state stays as it was, so the next look decides anew. A
 * sale and a cancel go whatever the count says, and they are counted.
 */
function withinPace(
  { perMinute }: Pace,
  before: RuleState,
  step: RuleStep,
  view: MarketView
): RuleStep {
  if (step.intents.length === 0) return step
  const sent = inLastMinute(before, view.ts)
  const held = view.position.qty
  const buys = step.intents.filter(
    (intent) =>
      intent.kind === "place" &&
      !intent.request.reduceOnly &&
      (held === 0 || held > 0 === (intent.request.book === "bid"))
  ).length
  if (buys > 0 && sent.length + 2 * buys > perMinute)
    return { state: before, intents: [], isCapped: true }
  const recent = [...sent, ...step.intents.map(() => view.ts)]
  return { ...step, state: { ...step.state, recent } }
}

/** A rule without turns, which decides at every look. */
function stepFree(
  rule: Rule,
  before: RuleState,
  view: MarketView,
  sizeOf: EntrySizer
): RuleStep {
  const step: RuleStep = { state: notice(rule, before, view), intents: [] }
  const { spec, ts, orders } = view
  if (spec.status !== "open" || ts >= spec.closeTs) return step
  // An order is on its way, or its fills are. Whatever is decided now could be wrong a moment later.
  if (orders.some(({ status }) => status !== "resting" && status !== "unknown"))
    return step
  const { trade } = step.state
  if (trade) return manageTrade(rule, step, trade, view)
  // An order that nobody can account for may still turn into a position.
  if (orders.some(({ status }) => status === "unknown")) return step
  return orders.length > 0
    ? pullOrders(rule, step, orders, view)
    : enter(rule, step, view, sizeOf)
}

/** Brings the state up to date with what happened to the position and the orders. */
function notice(rule: Rule, before: RuleState, view: MarketView): RuleState {
  const { ts, position, orders } = view
  const state = forgetCanceled(before, orders)
  const { attempt, trade } = state

  if (position.qty !== 0) {
    const side = position.qty > 0 ? "yes" : "no"
    if (trade?.side === side) return state
    // The clock of an order that trades at once starts when it is sent. For one that waited it starts when the fill is seen.
    const since = attempt && rule.order.kind === "take" ? attempt.ts : ts
    return {
      ...state,
      entries: state.entries + 1,
      trade: { side, since, leaving: null, triedTs: 0 },
    }
  }

  if (trade || position.realized !== state.realized)
    return {
      ...state,
      entries: trade ? state.entries : state.entries + 1,
      pausedUntil: ts + rule.cooldown * 1_000,
      attempt: null,
      trade: null,
      realized: position.realized,
    }
  if (attempt && orders.length === 0)
    return { ...state, attempt: null, pausedUntil: ts + BUY_AGAIN_MS }
  return state
}

function forgetCanceled(state: RuleState, orders: readonly Order[]): RuleState {
  const all = Object.entries(state.canceled)
  const listed = all.filter(([id]) => orders.some((o) => o.clientId === id))
  return listed.length === all.length
    ? state
    : { ...state, canceled: Object.fromEntries(listed) }
}

/* Getting in */

function enter(
  rule: Rule,
  step: RuleStep,
  view: MarketView,
  sizeOf: EntrySizer
): RuleStep {
  const { state } = step
  const { ts, past } = view
  if (state.entries >= rule.maxEntries || ts < state.pausedUntil) return step
  if (!mayEnter(rule.filters, view, ts)) return step
  const index = past.index(0)
  if (index === null && watchesBitcoin(rule)) return step
  const signal = entrySignal(rule, view)
  if (signal === null) return step

  const sides: Side[] = signal === "both" ? ["yes", "no"] : [signal]
  const requests = sides.map((side) => entryOrder(rule, side, view, sizeOf))
  // Quoting both sides means both or none: one alone would be a bet on that side.
  if (!requests.every((request) => request !== null)) return step
  const [bid, offer] = requests
  if (bid && offer && bid.price >= offer.price) return step
  const byModel = sides.some((side) => isByModel(rule, side, view, sizeOf))
  return requests.reduce(place, {
    ...step,
    state: {
      ...state,
      attempt: {
        ...{ side: signal, ts, index },
        ...(byModel && modelMarks(rule, view)),
      },
    },
  })
}

/** `isSizedByStakeModel` at the price that the order of `side` is sized at. */
function isByModel(
  rule: Rule,
  side: Side,
  view: MarketView,
  sizeOf: EntrySizer
): true | false {
  const price = entryPrice(rule, side, view)
  return price !== null && isSizedByStakeModel(rule, side, price, view, sizeOf)
}

/**
 * Whether the Kelly share of a waiting `order` at its own price is nothing by now, or under half of
 * what it was by the odds that sized it. Half, not `stakeLimit`'s 0.8, because a pull loses the
 * place in the queue: a stake of 0.8 then lies at 1.6 times Kelly at most.
 */
function isBeyondStake(
  rule: Rule,
  side: Side,
  order: Order,
  view: MarketView,
  sizedOdds: number | undefined
): boolean {
  if (stakeOddsOf(rule, side, view) === null) return false
  const price = onYesScale(side, order.price)
  const now = kellyShare(rule, side, price, view)
  if (now === 0) return true
  // A state that an older bot saved does not say.
  if (sizedOdds === undefined) return false
  const { stakeModelVersion: modelVersion = "" } = rule
  const stakeOdds = { modelVersion, odds: sizedOdds }
  return now < kellyShare(rule, side, price, { ...view, stakeOdds }) / 2
}

const LESS_STAKE_EDGE_WORDS =
  "The model that sets the stake sees less than half of the edge at its price now."

/** What `Attempt` keeps of a Kelly stake by a model. */
const modelMarks = (
  rule: Rule,
  view: MarketView
): Pick<Attempt, "byModel" | "sizedOdds"> => ({
  byModel: true,
  sizedOdds: stakeOddsOf(rule, "yes", view) ?? undefined,
})

/** Whether a move of Bitcoin pulls the orders of this rule. Then they may not wait while nobody can see it. */
const watchesBitcoin = ({ order }: Rule): boolean =>
  order.kind === "wait" && order.cancelOnMove !== null

/** The filter that keeps a rule out. */
export type KeptOut = "early" | "late" | "news" | "spread" | "hours"

/** Whether the filters let the rule in, with the time taken as `ts`. */
const mayEnter = (filters: Filters, view: MarketView, ts: number): boolean =>
  whyKeptOut(filters, view, ts) === null

/**
 * The first filter that keeps the rule out, with the time taken as `ts`. Null when none does.
 * The gap between the prices comes last, so that "spread" means that no filter without a
 * price keeps it out: `whyUndecided` asks this of a market whose prices nobody knows.
 */
export function whyKeptOut(
  filters: Filters,
  view: MarketView,
  ts: number
): KeptOut | null {
  const { secondsLeft, maxSpread, hours, skipNews } = filters
  const left = (view.spec.closeTs - ts) / 1_000
  if (left < secondsLeft.min) return "late"
  if (left > secondsLeft.max) return "early"
  if (skipNews && view.newsWindow) return "news"
  if (hours !== null && !isWithin(hours, newYork(ts).hour)) return "hours"
  const spread = (view.ask ?? PRICE_ONE) - (view.bid ?? 0)
  return spread > 0 && spread <= priceFromCents(maxSpread) ? null : "spread"
}

/** Whether the rule trades in this hour of New York. Hours can go past midnight. */
const isWithin = (
  { from, to }: NonNullable<Filters["hours"]>,
  hour: number
): boolean =>
  from < to ? hour >= from && hour < to : hour >= from || hour < to

/** How long ago the last turn was. The turns are counted back from the close. */
export const sinceTurn = (
  everyMs: number,
  closeTs: number,
  ts: number
): number => (everyMs - ((closeTs - ts) % everyMs)) % everyMs

/** Whether a rule in turns looks for a buy at every change, and not at its turn alone. */
export const buysAtChanges = ({ pace }: Pick<Rule, "pace">): boolean =>
  pace?.entries === "change"

/**
 * Whether a turn that began `late` ms ago can still be decided. At the pace of the turns only
 * its first moments can. A rule that buys at every change has the whole turn, up to the time
 * that its last order needs. The one that bids first needs the time of its bid too.
 */
export function isTurnOpen(rule: Rule, late: number): boolean {
  if (late <= TURN_MS) return true
  if (!buysAtChanges(rule) || rule.every === undefined) return false
  return late <= rule.every * 1_000 - CHANGE_LEAD_MS - (bidTime(rule) ?? 0)
}

/**
 * The moment that the filters of a rule go by: that of the turn while the turn is new, for
 * both paces alike, and after that the time itself. So whatever a rule buys at its turn, the
 * same rule at every change buys there too, unless it has bought before.
 */
export function judgedAt(
  rule: Rule,
  { ts, spec }: Pick<MarketView, "ts" | "spec">
): number {
  if (rule.every === undefined) return ts
  const late = sinceTurn(rule.every * 1_000, spec.closeTs, ts)
  return buysAtChanges(rule) && late > TURN_MS ? ts : ts - late
}

/**
 * What a rule that buys in turns makes of one turn: the order it wants, or why it
 * wants none. `then` is only there for a turn that bids first: the order that buys
 * what the bid leaves, once the wait is over.
 */
export type Turn =
  | { side: Side; request: NewOrder; then?: NewOrder; why: null }
  | {
      side: Side
      request: null
      why: "price" | "size"
      /** The size is nothing because of the model that sets the stake (`Rule.stakeModelVersion`). */
      stake?: "no odds" | "no edge"
    }
  | { side: null; request: null; why: KeptOut | "no signal" }

/**
 * Judges the turn at `turn` by what the market shows now. `stepRule` buys by this
 * answer, and the bot's live log tells it, so the log cannot say anything else than
 * what was decided.
 *
 * For a rule that bids first the order is the bid, and `then` is the order that
 * the rule would have sent without it. Both are decided here, once.
 */
export function judgeTurn(
  rule: Rule,
  view: MarketView,
  turn: number,
  sizeOf: EntrySizer = entrySize
): Turn {
  const judged = takeNow(rule, view, turn, sizeOf)
  if (judged.request === null) return judged
  const bid = bidInstead(rule, judged.side, judged.request, view)
  return bid === null
    ? judged
    : { ...judged, request: bid, then: judged.request }
}

/** The same judgement for an order that buys at once, whether the rule bids first or not. */
function takeNow(
  rule: Rule,
  view: MarketView,
  turn: number,
  sizeOf: EntrySizer
): Turn {
  const keptOut = whyKeptOut(rule.filters, view, turn)
  if (keptOut !== null) return { side: null, request: null, why: keptOut }
  const side = entrySignal(rule, view)
  if (side === null || side === "both")
    return { side: null, request: null, why: "no signal" }
  const request = entryOrder(rule, side, view, sizeOf)
  if (request !== null) return { side, request, why: null }
  const { min, max } = rule.filters.price
  const price = entryPrice(rule, side, view)
  const isPriceRight =
    price !== null &&
    price >= priceFromCents(min) &&
    price <= priceFromCents(max)
  if (!isPriceRight) return { side, request: null, why: "price" }
  const stake = stakeHeldBack(rule, side, view, sizeOf)
  return { side, request: null, why: "size", ...(stake && { stake }) }
}

/**
 * Why the model that sets the stake keeps an order from going out. Null when it is not
 * that: with a model that is sure of `side` there would still be no order.
 */
function stakeHeldBack(
  rule: Rule,
  side: Side,
  view: MarketView,
  sizeOf: EntrySizer
): "no odds" | "no edge" | null {
  if (rule.stakeModelVersion === undefined) return null
  const sure = sureOfStake(rule, side, view, true)
  if (entryOrder(rule, side, sure, sizeOf) === null) return null
  if (stakeOddsOf(rule, side, view) === null) return "no odds"
  // With an edge at the price it is the size that is too small, or the stake that is full.
  const price = entryPrice(rule, side, view)
  return price !== null && kellyShare(rule, side, price, view) === 0
    ? "no edge"
    : null
}

/** How long a rule waits at its bid before it buys at once. Null for a rule that does not. */
const bidTime = ({ order }: Rule): number | null =>
  order.kind === "take" && order.bidFirst !== undefined
    ? order.bidFirst * 1_000
    : null

/**
 * When the bid that a turn waits on has had its time. What it left may be bought for
 * `TURN_MS` after that. Null when no turn waits on a bid: its `limit` is there for as
 * long as the bid is the last order that went out.
 */
export function bidOverTs(
  rule: Rule,
  { attempt }: Pick<RuleState, "attempt">
): number | null {
  const wait = bidTime(rule)
  return wait === null || attempt?.limit === undefined
    ? null
    : attempt.ts + wait
}

/** Whether the bid that began the turn under way has bought something. */
export const hasBidBought = (
  { attempt }: Pick<RuleState, "attempt">,
  { position }: Pick<MarketView, "position">
): boolean => attempt?.from !== undefined && attempt.from !== position.qty

/**
 * The bid that goes first, in place of `take`: as many contracts, at the best bid
 * for that side or one price step below its offer (`bidAt`), for as long as the rule
 * waits there. Null for a rule that does not bid first, and when there is no such
 * price: when nobody bids for that side, or when no price is below the offer. Then it
 * buys at once.
 *
 * It never bids more than `take` would pay: the limit of `take` is never below the
 * offer that the turn saw, and the bid is always below it.
 */
function bidInstead(
  rule: Rule,
  side: Side,
  take: NewOrder,
  view: MarketView
): NewOrder | null {
  const wait = bidTime(rule)
  if (wait === null) return null
  const { ts, spec } = view
  const isBelowOffer =
    rule.order.kind === "take" && rule.order.bidAt === "below_offer"
  const price = isBelowOffer
    ? priceBelowOffer(side, view)
    : waitingPrice(side, view)
  // Rounded up, so that the exchange keeps it for all of its time. The rule pulls it then.
  const expiresTs = wholeSecond(Math.min(ts + wait + 999, spec.closeTs))
  if (price === null || expiresTs <= ts) return null
  return {
    ...take,
    price: onYesScale(side, price),
    postOnly: true,
    expiresTs,
    reason: `${take.reason} ${isBelowOffer ? BID_BELOW_OFFER_WORDS : BID_FIRST_WORDS}`,
  }
}

/**
 * A rule that buys in turns. It holds everything to the result, unless it has a stop
 * line (`leaveAtLine`). Each turn is decided once, by the first look that shows a
 * price and the odds. What is held does not matter to a turn: when the other side is
 * bought, the exchange sets the two off against each other, which is worth the same
 * as holding both.
 */
function takeTurn(
  rule: Rule,
  everyMs: number,
  before: RuleState,
  view: MarketView,
  sizeOf: EntrySizer,
  reactionMs: number
): RuleStep {
  const { spec, ts, orders, bid, ask } = view
  const listed: RuleStep = {
    state: forgetCanceled(before, orders),
    intents: [],
  }
  if (spec.status !== "open" || ts >= spec.closeTs) return listed
  if (orders.some(({ status }) => status !== "resting")) return listed
  const leaving = leaveAtLine(rule, listed, view)
  if (leaving !== null) return leaving
  const noted = noteLine(rule, listed.state, view)
  const first = noted === listed.state ? listed : { ...listed, state: noted }
  const { attempt } = first.state
  const step =
    attempt === null
      ? first
      : afterBid(rule, everyMs, first, attempt, view, sizeOf, reactionMs)
  const { state } = step
  // A turn that bid first is still under way, or it has just sent something.
  if (state.attempt !== null || step.intents.length > 0) return step
  if (orders.length > 0)
    return orders.reduce(
      (soFar, order) => cancel(soFar, order, ts, NOT_AT_ONCE_WORDS),
      step
    )
  if (state.entries >= rule.maxEntries || ts < state.pausedUntil) return step
  const late = sinceTurn(everyMs, spec.closeTs, ts)
  if (!isTurnOpen(rule, late)) return step
  const { entry } = rule
  if (bid === null && ask === null) return step
  if (entry.kind === "edge" && view[entry.odds] === null) return step

  const turn = ts - late
  const decided = { ...state, pausedUntil: turn + everyMs }
  const judged = judgeTurn(rule, view, judgedAt(rule, view), sizeOf)
  // At every change the turn stays open: the next change may bring what it waits for. So it does
  // while only the odds of the stake's model are missing, as while the entry's are.
  if (judged.request === null)
    return buysAtChanges(rule) ||
      ("stake" in judged && judged.stake === "no odds")
      ? step
      : { state: decided, intents: [] }
  const { side, request } = judged
  // Counted from the turn, so that a look that came late does not cost the next one.
  const pausedUntil = turn + turnPause(everyMs / 1_000, rule.cooldown) * 1_000
  if (bidTime(rule) === null) {
    const bought = { ...decided, entries: state.entries + 1, pausedUntil }
    return place({ state: bought, intents: [] }, request)
  }
  // What a turn that bids first bought only shows once its orders are over, so it is counted then.
  const from = view.position.qty
  const byModel = isByModel(rule, side, view, sizeOf)
    ? {
        ...modelMarks(rule, view),
        offer: entryPrice(rule, side, view) ?? undefined,
      }
    : undefined
  const turnOf: Attempt = {
    ...byModel,
    side,
    ts,
    index: view.past.index(0),
    from,
    goal: from + (side === "yes" ? request.qty : -request.qty),
  }
  const { then } = judged
  const next = then ? { ...turnOf, limit: then.price } : turnOf
  return place(
    { state: { ...decided, pausedUntil, attempt: next }, intents: [] },
    request
  )
}

/**
 * What a rule that buys in turns does about its stop line. Null while it goes on
 * buying: it has no line, it holds nothing, or the bid for what it holds is above the
 * line. From the first look that finds the bid at the line or below it, the rule only
 * sells: its orders go, everything it holds is sold as `manageTrade` sells after a
 * stop, and no turn buys on this market again, whatever the price does. The memory
 * says so twice: `trade` is set for good, and `entries` counts as all used up.
 */
/**
 * Whether the stop line of a rule acts at this look: it holds something, and the bid for
 * that is at the line or the sale is under way. The bot asks before it hides the prices
 * of a turn that waits, because this sale waits for nothing.
 */
export function leavesAtLine(
  rule: Pick<Rule, "exit" | "every" | "pace">,
  state: Pick<RuleState, "trade" | "lineTurn">,
  view: MarketView
): boolean {
  const { stopLine } = rule.exit
  if (stopLine === undefined || view.position.qty === 0) return false
  if (state.trade !== null) return true
  if (!isLineDue(rule, state, view)) return false
  const bid = bestBid(view.position.qty > 0 ? "yes" : "no", view)
  return bid !== null && bid <= priceFromCents(stopLine)
}

/** Whether a rule looks at its stop line now: at every look, or once in each turn (`pace.exits`). */
function isLineDue(
  { every, pace }: Pick<Rule, "every" | "pace">,
  { lineTurn }: Pick<RuleState, "lineTurn">,
  { spec, ts }: MarketView
): boolean {
  if (pace?.exits !== "turn" || every === undefined) return true
  const late = sinceTurn(every * 1_000, spec.closeTs, ts)
  return late <= TURN_MS && lineTurn !== ts - late
}

/** Notes that the line was looked at in this turn, for a rule that does so once. The same state when there is nothing to note. */
function noteLine(rule: Rule, state: RuleState, view: MarketView): RuleState {
  const { every, pace, exit } = rule
  const { position, spec, ts } = view
  if (pace?.exits !== "turn" || every === undefined) return state
  if (exit.stopLine === undefined || state.trade !== null) return state
  // Without a bid nobody can say, so the next look asks again.
  if (
    position.qty === 0 ||
    bestBid(position.qty > 0 ? "yes" : "no", view) === null
  )
    return state
  return isLineDue(rule, state, view)
    ? { ...state, lineTurn: ts - sinceTurn(every * 1_000, spec.closeTs, ts) }
    : state
}

function leaveAtLine(
  rule: Rule,
  step: RuleStep,
  view: MarketView
): RuleStep | null {
  const { stopLine } = rule.exit
  if (stopLine === undefined) return null
  const { ts, position, orders } = view
  const { trade } = step.state
  if (position.qty === 0) return trade === null ? null : step
  const side = position.qty > 0 ? "yes" : "no"
  const bid = bestBid(side, view)
  const isReached = bid !== null && bid <= priceFromCents(stopLine)
  if (trade === null && !(isReached && isLineDue(rule, step.state, view)))
    return null
  const now: Trade = trade ?? { side, since: ts, leaving: "stop", triedTs: 0 }
  const state: RuleState = {
    ...step.state,
    // The turn under way is over: what its bid left is not bought.
    attempt: null,
    trade: now,
    // So every turn after this one reads as one that the rule has no buy left for.
    entries: Math.max(step.state.entries, rule.maxEntries),
  }
  const reason = LEAVE_WORDS.stop
  // The rule's own orders have to go first, or the sale could meet them in the book.
  const cleared = orders.reduce(
    (soFar, order) => cancel(soFar, order, ts, reason),
    { ...step, state }
  )
  if (bid === null) return cleared
  const lowest = Math.max(1, bid - EXIT_SLIPPAGE)
  const limit = onGrid(side, lowest, "up", view)
  return sellNow(cleared, now, Math.abs(position.qty), limit, reason, view)
}

/**
 * The rest of a turn that bids first. The bid waits for its time. When it is gone,
 * what it did not buy is bought at once with the order that the turn decided on:
 * the same limit, and no new look at the signal. A price that ran away from the
 * bid is the one worth paying for. That holds for `TURN_MS` after the bid, as a
 * turn does. The turn counts once it has bought something.
 */
function afterBid(
  rule: Rule,
  everyMs: number,
  step: RuleStep,
  attempt: Attempt,
  view: MarketView,
  sizeOf: EntrySizer,
  reactionMs: number
): RuleStep {
  const { spec, ts, orders, position } = view
  const { side, from, goal, limit } = attempt
  const over = bidOverTs(rule, step.state)
  if (orders.length > 0) {
    // Only the bid waits.
    if (over !== null && ts < over) {
      const [bid] = orders
      // Only the bid goes: what it leaves is asked again, with the odds of that look and at once.
      // It does not wait for the bid's time to be over, so it may pay the offer sooner.
      if (attempt.byModel && side !== "both" && bid)
        if (isBeyondStake(rule, side, bid, view, attempt.sizedOdds))
          return cancel(step, bid, ts, LESS_STAKE_EDGE_WORDS)
      const why = whyTakeBack(rule, side, orders, view)
      if (why === null) return step
      // Without its limit nothing buys what the bid leaves: the signal that wanted it is gone.
      const { limit: _, ...ended } = attempt
      const gone: RuleStep = {
        ...step,
        state: { ...step.state, attempt: ended },
      }
      return orders.reduce((soFar, one) => cancel(soFar, one, ts, why), gone)
    }
    const words = over === null ? NOT_AT_ONCE_WORDS : BID_OVER_WORDS
    return orders.reduce((soFar, one) => cancel(soFar, one, ts, words), step)
  }
  const { state } = step
  if (side === "both" || from === undefined || goal === undefined)
    return { ...step, state: { ...state, attempt: null } }
  const turn = attempt.ts - sinceTurn(everyMs, spec.closeTs, attempt.ts)
  // Nothing is listed, so every fill of this turn is part of what is held.
  const left = side === "yes" ? goal - position.qty : position.qty - goal
  const expiresTs = wholeSecond(Math.min(ts + TAKE_LIFE_MS + 999, spec.closeTs))
  // The limit is from before the bid. A look that comes long after it, as after a restart, would buy at odds that nobody has seen.
  const isInTime =
    over !== null &&
    ts <= over + reactionMs + TURN_MS &&
    ts <= turn + everyMs - LAST_ORDER_MS &&
    expiresTs > ts
  // A Kelly stake by a model asks it again, for the price and for the size. Without its odds, or
  // without a price to size at, it waits, as long as there is time.
  let highest = limit
  let qty = left
  if (attempt.byModel && limit !== undefined && left > 0 && isInTime) {
    const offer = entryPrice(rule, side, view) ?? attempt.offer
    if (stakeOddsOf(rule, side, view) === null || offer === undefined)
      return step
    const most = stakeLimit(rule, side, offer, view)
    const lowest = priceFromCents(rule.filters.price.min)
    // No edge at what is on offer: nothing would fill, and what rested below it is another order.
    if (most === null || most < offer || most < lowest) qty = 0
    else {
      highest = onYesScale(side, Math.min(most, onYesScale(side, limit)))
      qty = Math.min(left, sizeOf(rule, side, offer, view))
    }
  }
  if (highest !== undefined && qty > 0 && isInTime)
    return place(
      {
        ...step,
        state: {
          ...state,
          attempt: {
            ...{ side, ts: attempt.ts, index: attempt.index, from, goal },
            ...(attempt.byModel && { byModel: true as const }),
          },
        },
      },
      {
        ticker: spec.ticker,
        book: side === "yes" ? "bid" : "ask",
        price: highest,
        qty,
        tif: "gtc",
        postOnly: false,
        reduceOnly: false,
        expiresTs,
        reason: `${ENTRY_WORDS[rule.entry.kind]} ${AFTER_BID_WORDS}`,
      }
    )
  const bought = side === "yes" ? position.qty - from : from - position.qty
  const pause =
    bought > 0 ? turnPause(everyMs / 1_000, rule.cooldown) * 1_000 : everyMs
  return {
    ...step,
    state: {
      ...state,
      attempt: null,
      entries: bought > 0 ? state.entries + 1 : state.entries,
      pausedUntil: turn + pause,
    },
  }
}

/**
 * Why the first bid of a turn goes before its time is over. Only for a rule whose exits follow
 * every change, and never while the prices are hidden: then nobody can say what has changed.
 */
function whyTakeBack(
  rule: Rule,
  side: Attempt["side"],
  orders: readonly Order[],
  view: MarketView
): string | null {
  const [bid] = orders
  if (rule.pace?.exits !== "change" || side === "both" || !bid) return null
  if (view.bid === null && view.ask === null) return null
  return whySignalIsGone(rule, side, bid, view)
}

function entryOrder(
  rule: Rule,
  side: Side,
  view: MarketView,
  sizeOf: EntrySizer
): NewOrder | null {
  const { filters, order } = rule
  const { spec, ts } = view
  const lowest = priceFromCents(filters.price.min)
  const highest = priceFromCents(filters.price.max)
  const price = entryPrice(rule, side, view)
  if (price === null || price < lowest || price > highest) return null
  const qty = sizeOf(rule, side, price, view)
  if (!(qty > 0)) return null

  const waits = order.kind === "wait"
  const limit = waits
    ? onGrid(side, price, "down", view)
    : takeLimit(rule, side, price, view)
  // An order may not fill once it is too late to get in. The time to get out before the close comes after that.
  const expiresTs = wholeSecond(
    waits
      ? Math.min(
          ts + order.cancelAfter * 1_000,
          spec.closeTs - filters.secondsLeft.min * 1_000
        )
      : Math.min(ts + TAKE_LIFE_MS + 999, spec.closeTs)
  )
  if (limit === null || expiresTs <= ts) return null
  // A Kelly stake by a model pays no price much dearer than the one it was sized at.
  const most = isSizedByStakeModel(rule, side, price, view, sizeOf)
    ? stakeLimit(rule, side, price, view)
    : null
  return {
    ticker: spec.ticker,
    book: side === "yes" ? "bid" : "ask",
    price: onYesScale(side, most === null ? limit : Math.min(limit, most)),
    qty,
    tif: "gtc",
    postOnly: waits,
    reduceOnly: false,
    expiresTs,
    reason: ENTRY_WORDS[rule.entry.kind],
  }
}

/** Pulls the entries that no longer make sense and lets the others wait. */
function pullOrders(
  rule: Rule,
  step: RuleStep,
  orders: readonly Order[],
  view: MarketView
): RuleStep {
  return orders.reduce((soFar, order) => {
    const reason = whyPull(rule, step.state, order, view)
    return reason === null ? soFar : cancel(soFar, order, view.ts, reason)
  }, step)
}

function whyPull(
  rule: Rule,
  { attempt, recent }: RuleState,
  order: Order,
  view: MarketView
): string | null {
  const { filters } = rule
  const { ts, spec, past } = view
  if (attempt === null) return "It is left over from a finished trade."
  if (rule.order.kind === "take") return "It did not trade at once."
  const isBuy = order.book === "bid" ? "yes" : "no"
  const { byModel, sizedOdds } = attempt
  if (byModel && isBeyondStake(rule, isBuy, order, view, sizedOdds))
    return LESS_STAKE_EDGE_WORDS
  const { cancelAfter, cancelOnMove } = rule.order
  if (ts - order.createdTs >= cancelAfter * 1_000)
    return "It has waited long enough."
  if (filters.skipNews && view.newsWindow) return "News is due."

  const side = order.book === "bid" ? "yes" : "no"
  if (cancelOnMove !== null) {
    const index = past.index(0)
    if (index === null || attempt.index === null)
      return "Nobody can say how Bitcoin moves."
    const rise = riseInBps(attempt.index, index)
    // Bitcoin can leave a range in both directions.
    const against =
      spec.kind === "range" ? Math.abs(rise) : side === "yes" ? -rise : rise
    if (!(against < cancelOnMove)) return "Bitcoin moved against it."
  }
  return (
    whySignalIsGone(rule, side, order, view) ??
    (isOutbid(rule, side, order, view, recent) ? OUTBID_WORDS : null)
  )
}

/** Why a waiting order is not wanted any more by what the market shows now. */
function whySignalIsGone(
  rule: Rule,
  side: Side,
  order: Order,
  view: MarketView
): string | null {
  const { entry } = rule
  if (hasTurned(rule, side, view)) return "The signal turned around."
  if (entry.kind !== "edge") return null
  const price = onYesScale(side, order.price)
  const edge = edgeAt(rule, side, price, view, entry.odds)
  if (edge === null) return "The odds are not known."
  return edge > 0 ? null : "The odds no longer beat its price."
}

/**
 * Whether others bid so much more than a waiting order that it moves (`pace.moveBy`). It never
 * moves for a lower bid: the best one may be its own. The cancel leaves `BUY_AGAIN_MS` before
 * the next order, so it moves every few seconds at most.
 */
function isOutbid(
  { pace }: Rule,
  side: Side,
  order: Order,
  view: MarketView,
  sent: RuleState["recent"] = []
): boolean {
  if (pace?.moveBy === undefined) return false
  // The cancel, the order in its new place and the cancel of that one. Without room for them it would only leave.
  if (inLastMinute({ recent: sent }, view.ts).length + 3 > pace.perMinute)
    return false
  const best = bestBid(side, view)
  const own = onYesScale(side, order.price)
  return best !== null && best - own >= priceFromCents(pace.moveBy)
}

/* Getting out */

function manageTrade(
  rule: Rule,
  step: RuleStep,
  trade: Trade,
  view: MarketView
): RuleStep {
  const { ts, position, orders } = view
  const held = Math.abs(position.qty)
  const paid = position.cost / held
  const bid = bestBid(trade.side, view)

  const leaving = trade.leaving ?? whyLeave(rule, trade, paid, bid, view)
  if (leaving !== null) {
    const now: Trade = { ...trade, leaving }
    const going: RuleStep = { ...step, state: { ...step.state, trade: now } }
    const reason = LEAVE_WORDS[leaving]
    // The rule's own orders have to go first, or the sale could meet them in the book.
    const cleared = orders
      .filter(({ status }) => status === "resting")
      .reduce((soFar, order) => cancel(soFar, order, ts, reason), going)
    if (bid === null) return cleared
    const lowest = Math.max(1, bid - EXIT_SLIPPAGE)
    const limit = onGrid(trade.side, lowest, "up", view)
    return sellNow(cleared, now, held, limit, reason, view)
  }
  // Only selling everything is safe while there may be an order that nobody can see.
  if (orders.some(({ status }) => status === "unknown")) return step

  const buying = trade.side === "yes" ? "bid" : "ask"
  const entries = orders.filter(({ book }) => book === buying)
  const offers = orders.filter(({ book }) => book !== buying)
  const pulled = pullOrders(rule, step, entries, view)
  return workTarget(rule, pulled, trade, offers, paid, view)
}

function whyLeave(
  rule: Rule,
  trade: Trade,
  paid: number,
  bid: Price | null,
  view: MarketView
): LeaveReason | null {
  const { stop, stopLine, beforeClose, after, onReversal } = rule.exit
  const { spec, ts } = view
  if (stop !== null && bid !== null && bid <= paid - priceFromCents(stop))
    return "stop"
  if (stopLine !== undefined && bid !== null && bid <= priceFromCents(stopLine))
    return "stop"
  if (beforeClose !== null && spec.closeTs - ts <= beforeClose * 1_000)
    return "before_close"
  if (after !== null && ts - trade.since >= after * 1_000) return "time"
  if (onReversal && hasTurned(rule, trade.side, view)) return "reversal"
  return null
}

/** Makes sure that all contracts held are on offer at the target, and that nothing else is. */
function workTarget(
  rule: Rule,
  step: RuleStep,
  trade: Trade,
  offers: readonly Order[],
  paid: number,
  view: MarketView
): RuleStep {
  const { exit } = rule
  const { ts, spec, position } = view
  const { side } = trade
  const target =
    exit.target === null
      ? null
      : onGrid(side, paid + priceFromCents(exit.target), "up", view)
  const waits = target !== null && exit.targetStyle === "wait"

  const held = Math.abs(position.qty)
  const offered = offers.reduce((sum, o) => sum + o.qty - o.filledQty, 0)
  const wrong = offers.filter(
    ({ price }) =>
      !waits || offered > held || onYesScale(side, price) !== target
  )
  if (wrong.length > 0)
    return wrong.reduce(
      (soFar, order) =>
        cancel(soFar, order, ts, "It does not match what is held."),
      step
    )
  const rest = held - offered
  if (target === null || rest === 0) return step

  const bid = bestBid(side, view)
  if (bid !== null && bid >= target)
    return sellNow(step, trade, rest, target, "The target is reached.", view)
  if (!waits || ts - trade.triedTs < SELL_AGAIN_MS) return step
  return sell(step, trade, ts, {
    ticker: spec.ticker,
    book: side === "yes" ? "ask" : "bid",
    price: onYesScale(side, target),
    qty: rest,
    tif: "gtc",
    postOnly: true,
    reduceOnly: false,
    expiresTs: spec.closeTs - (exit.beforeClose ?? 0) * 1_000,
    reason: WAITING_AT_TARGET,
  })
}

/** Sells at once, at `limit` or better. What is left is tried again a second later. */
function sellNow(
  step: RuleStep,
  trade: Trade,
  qty: Qty,
  limit: Price | null,
  reason: string,
  view: MarketView
): RuleStep {
  if (limit === null || view.ts - trade.triedTs < SELL_AGAIN_MS) return step
  return sell(step, trade, view.ts, {
    ticker: view.spec.ticker,
    book: trade.side === "yes" ? "ask" : "bid",
    price: onYesScale(trade.side, limit),
    qty,
    tif: "ioc",
    postOnly: false,
    reduceOnly: true,
    expiresTs: null,
    reason,
  })
}

function sell(
  step: RuleStep,
  trade: Trade,
  ts: number,
  request: NewOrder
): RuleStep {
  const state = { ...step.state, trade: { ...trade, triedTs: ts } }
  return place({ ...step, state }, request)
}

/* Orders */

type NewOrder = Omit<OrderRequest, "clientId">

const place = (step: RuleStep, request: NewOrder): RuleStep => ({
  state: { ...step.state, sent: step.state.sent + 1 },
  intents: [...step.intents, { kind: "place", request }],
})

/** Asks once, and leaves some time for it to happen before asking again. */
function cancel(
  step: RuleStep,
  { clientId }: Order,
  ts: number,
  reason: string
): RuleStep {
  const { canceled } = step.state
  const asked = canceled[clientId]
  if (asked !== undefined && ts - asked < CANCEL_AGAIN_MS) return step
  return {
    state: { ...step.state, canceled: { ...canceled, [clientId]: ts } },
    intents: [...step.intents, { kind: "cancel", clientId, reason }],
  }
}

const wholeSecond = (ts: number): number => Math.floor(ts / 1_000) * 1_000

/* A clock that was set back */

/**
 * The state without a time after `ts`. One comes from a clock that ran ahead and was put
 * right since: the rule would do nothing until the old time comes round again. What it
 * did then counts as done now, so a turn that bought does not buy again. The same object
 * when nothing is wrong. Whoever calls it keeps the answer: worked out anew at every look,
 * the pause would move on with the clock.
 *
 * A clock that goes back by less than a turn can bring the start of the last turn round
 * again. That turn stays decided: its times are left alone although they lie ahead.
 */
export function withoutFuture(
  rule: Rule,
  state: RuleState,
  { spec, ts }: Pick<MarketView, "spec" | "ts">
): RuleState {
  const { every, cooldown } = rule
  const everyMs = (every ?? 0) * 1_000
  const turn =
    every === undefined ? ts : ts - sinceTurn(everyMs, spec.closeTs, ts)
  const pause =
    every === undefined
      ? Math.max(cooldown * 1_000, BUY_AGAIN_MS)
      : turnPause(every, cooldown) * 1_000
  /** The latest moment that a rule in turns can have begun the turn that comes next. */
  const latestTry =
    every === undefined
      ? ts
      : turn + everyMs + (buysAtChanges(rule) ? everyMs : TURN_MS)
  const { pausedUntil, attempt, trade, canceled } = state
  const isPauseRight = pausedUntil <= turn + everyMs + pause
  const isAttemptRight = attempt === null || attempt.ts <= latestTry
  const others = [
    trade?.since ?? 0,
    trade?.triedTs ?? 0,
    ...Object.values(canceled),
  ]
  if (isPauseRight && isAttemptRight && others.every((at) => at <= ts))
    return state
  const past = (at: number): number => Math.min(at, ts)
  return {
    ...state,
    pausedUntil: isPauseRight ? pausedUntil : turn + pause,
    attempt: isAttemptRight ? attempt : { ...attempt, ts },
    trade: trade && {
      ...trade,
      since: past(trade.since),
      triedTs: past(trade.triedTs),
    },
    canceled: Object.fromEntries(
      Object.entries(canceled).map(([id, at]) => [id, past(at)])
    ),
  }
}
