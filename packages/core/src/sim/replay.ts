/**
 * Replays one finished market, bar by bar, with a rule trading in it. The hour of a
 * ladder rule has a replay of its own (`ladder-replay.ts`), where orders fill as they do here.
 *
 * The rule decides at the end of a bar and knows nothing newer than that bar. What
 * it sends arrives after the reaction time. It hears of its own trades at once, but
 * sees no new price before the next bar ends. So a bar a minute means a look at the
 * stop once a minute. What bars do not show is settled like this:
 *
 * - An order that trades at once meets the last price that the bars show by the
 *   moment it is priced. That is at least a second after the rule decided, and later
 *   when the order is longer on its way. If that price is past the order's limit, or
 *   nobody is there, nothing fills, and the rule hears of it at its next look. An
 *   order never trades past its limit. Live an order that missed stays in the book
 *   until the rule looks again, and now and then somebody takes it.
 * - Nothing that comes after that moment plays a part. Were a fill to follow where
 *   the bar ends, it would be picked by the future: an order would buy in the bars
 *   that end lower and miss the ones that end higher, and a market where every
 *   price is fair would look like a losing one.
 * - Bars show that a price moved within a bar, not when. Inside a bar an order
 *   meets the price the rule saw, as if every move came after the order. That is
 *   the kind end. `gone` asks for the other one, the hard case: every move away by
 *   the next bar came before the order. Live the truth lies between the two.
 * - A waiting order fills at its price, and only when a trade went strictly through it.
 * - A rule that bids first is asked again the moment its bid is over, inside a bar
 *   too, and what the bid did not buy goes out then. The bid fills only in bars that
 *   ended while it waited, because what comes later may not decide whether the rest
 *   is bought. So on bars of a minute a bid of a few seconds never fills, and the
 *   result shows nothing of what such a bid saves.
 * - When both of two quotes could have filled in one bar, only the worse one did.
 * - Orders fill whole, because bars do not say how much was on offer. A quote that
 *   ends a trade fills for what is held.
 *
 * A replay can also go one step at a time (`startMarket`). That lets many markets
 * take turns in the order of time, as they do when they share one account.
 */
import type {
  BacktestTrade,
  FirstBids,
  MarketBars,
  TestMarket,
} from "../backtest"
import type { Intent, MarketView } from "../engine"
import type { Trust } from "../learning/trust"
import type { FeeSchedule, PriceBand } from "../market"
import type { Fill, Order, OrderRequest, Position } from "../orders"
import type { Rule } from "../rule"
import type { EntrySizer } from "../rules/signal"
import { PRICE_ONE } from "../units"
import type { Price, Qty } from "../units"
import {
  newOrder,
  nothingBooked,
  openBooks,
  priceIn,
  priceMet,
  sendOff,
  showBar,
  viewOf,
  withTurnFreed,
  wouldMeet,
} from "./contract-books"
import type { Arriving, Now } from "./contract-books"
import { startHour } from "./ladder-replay"
import { NEW_RULE_STATE, stepRule } from "./rule-engine"
import type { RuleState } from "./rule-engine"

export interface ReplaySettings {
  rule: Rule
  /** Milliseconds from a decision to its effect. */
  delayMs: number
  fees: FeeSchedule
  bands: PriceBand[]
  /** How far our own odds were trusted on that day. */
  trust: Trust
  /** Whether a moment is too close to scheduled news. */
  isQuiet: (ts: number) => boolean
  /** How many contracts an entry buys. Left out, the rule's own size. */
  sizeOf?: EntrySizer
  /** For a run on an account: how much of each order the account takes. Left out, every order goes out whole. */
  fit?: Fit
  /**
   * Bars show that a price moved within a bar, not when. Left out, an order that
   * trades at once meets the last price the bars show by the moment it is priced,
   * as if every move came after the order. "by the next bar" is the other end: an
   * order to get in at the very price it saw also trades nothing where the next
   * bar's price is worse or nobody is left on that side (`priceIsGone`), as if
   * every move had come before the order.
   */
  gone?: "by the next bar"
  /**
   * Decides in place of `rule`, at the same moments and with the same fills: a program that
   * the factory judges (`factory/program.ts`). `rule` then only stands in, and has to buy without turns.
   */
  decide?: (view: MarketView, isBarEnd: boolean) => readonly Intent[]
}

/**
 * How many contracts of an order the money behind it takes at the moment `ts`.
 * `held` is what the rule holds then on the contract of the order, and `entries` are its
 * orders there that are out already and can still open a position. Zero sends nothing.
 *
 * It is asked once for each order, when the order goes out, with the order's own
 * limit: an order never trades at a worse price, so that is the most it can cost.
 * `clientId` is the name that the order carries if any of it goes out. `traded`
 * of the replay tells by that name which orders bought or sold something.
 *
 * `hasArrived` is false every time. It is from the time when an order was asked
 * about twice, and it stays until nobody reads it.
 */
export type Fit = (
  order: Pick<
    OrderRequest,
    "clientId" | "ticker" | "book" | "price" | "qty" | "postOnly" | "reduceOnly"
  >,
  ts: number,
  held: Position,
  entries: readonly Order[],
  hasArrived: boolean
) => Qty

export interface Replay {
  /** In the order they ended. */
  trades: BacktestTrade[]
  /** Waiting orders to get in that never filled. */
  unfilled: number
  /** Orders to get in that were to trade at once, and found their price gone or nobody there. */
  missed: number
  /** Only for a rule that bids first. */
  bids?: FirstBids
}

/** What one order traded. */
export type ReplayFill = Pick<
  Fill,
  "clientId" | "ticker" | "book" | "price" | "qty" | "fee"
>

/** A replay that goes on one step at a time. */
export interface ReplaySteps {
  /** When the next thing happens: an order arrives, the bid of a turn is over, a bar ends or the result comes. Null once the market is over. */
  nextTs(): number | null
  /** Lets that one thing happen. */
  step(): void
  /** What is held right now, on the contract or on each strike of the hour. */
  positions(): readonly Position[]
  /** The orders that are out and can still open a position: waiting, or on their way. */
  entries(): readonly Order[]
  /**
   * What traded so far, the first one first. An order trades once and whole, and
   * one that missed is never here.
   */
  fills(): readonly ReplayFill[]
  /** The names of the orders in `fills`. */
  traded(): readonly string[]
  /** What rounding took from all fills so far, in micro-dollars and no whole number: `roundingIn`. */
  rounding(): number
  /**
   * What an order would trade for that went out now to buy at once, when it would get there,
   * and what the book shows there: for one that the money behind it does not let go. Null when
   * it would be too late.
   */
  meets(
    order: Pick<OrderRequest, "ticker" | "book" | "price">
  ): { ts: number; price: Price | null; shown: Price | null } | null
  /** What happened so far. */
  result(): Replay
}

/** The replay of one contract. */
export interface ContractSteps extends ReplaySteps {
  /** The one of `positions`. A fill puts a new object here, so the same object means that nothing changed. */
  position(): Position
}

const NO_ORDERS: readonly Order[] = []

/** An order that waits at the exchange, or is on its way there. */
interface Waiting {
  /** Whether a bar has shown by now if it would have filled. */
  isSeen: boolean
  order: Order
  /** False for one that was sent to end a trade. A rule that buys in turns sends none: it only buys. */
  isEntry: boolean
  from: number
  until: number
}

interface Run {
  state: RuleState
  /** One at most: the rule sends nothing new before it knows what became of it. */
  arriving: Arriving | null
  waiting: Waiting[]
  unfilled: number
  missed: number
  bids: FirstBids
}

/**
 * How much of a bar an order has to be there for. A moment is enough to be hit on
 * the way in. What is good for the rule needs most of the bar: a profit, or a bid
 * that saves the price of buying at once.
 */
const SHARE_TO_ENTER = 0.1
const SHARE_TO_GAIN = 0.75

export function replayMarket(
  market: TestMarket,
  settings: ReplaySettings
): Replay {
  const steps = startMarket(market, settings)
  while (steps.nextTs() !== null) steps.step()
  return steps.result()
}

/** The replay of whatever the rule trades as one market: `startReplay` for a contract, `startHour` for the hour of a ladder rule. */
export const startMarket = (
  market: TestMarket,
  settings: ReplaySettings
): ReplaySteps =>
  market.kind === "ladder"
    ? startHour(market, settings)
    : startReplay(market, settings)

export function startReplay(
  bars: MarketBars,
  settings: ReplaySettings
): ContractSteps {
  const { rule, delayMs, fees, bands, sizeOf, fit, gone } = settings
  const { openTs, closeTs, stepMs } = bars
  /** Such a rule only buys, whatever it holds. An order of it that waits is the bid that a turn began with. */
  const inTurns = rule.every !== undefined
  const { order: way } = rule
  const bidsFirst = inTurns && way.kind === "take" && way.bidFirst !== undefined
  const run: Run = {
    state: NEW_RULE_STATE,
    arriving: null,
    waiting: [],
    unfilled: 0,
    missed: 0,
    bids: { sent: 0, filled: 0, unseen: 0 },
  }
  const booked = nothingBooked()
  const books = openBooks(bars, fees, booked, ({ postOnly }) =>
    // A rule that buys in turns only gets flat by buying the other side, or at its stop line.
    inTurns
      ? (run.state.trade?.leaving ?? "reversal")
      : ((postOnly ? null : run.state.trade?.leaving) ?? "target")
  )
  let sent = 0
  const now: Now = { ts: openTs, bar: -1 }
  const view = viewOf(bars, settings, now)

  const endOf = (bar: number): number =>
    Math.min(closeTs, openTs + (bar + 1) * stepMs)
  /** A waiting order that was sent to end a trade never opens one: it goes when that trade is over. */
  const entries = (): readonly Order[] =>
    run.arriving === null && run.waiting.length === 0
      ? NO_ORDERS
      : [
          ...run.waiting.flatMap(({ order, isEntry }) =>
            isEntry ? [order] : []
          ),
          ...(run.arriving && !run.arriving.order.reduceOnly
            ? [run.arriving.order]
            : []),
        ]

  function decide(ts: number, isBarEnd: boolean): void {
    now.ts = ts
    showBar(view, bars, settings, now, isBarEnd)
    view.position = books.position()
    view.orders = [
      ...run.waiting.map(({ order, from }): Order =>
        from > ts ? order : { ...order, status: "resting" }
      ),
      ...(run.arriving ? [run.arriving.order] : []),
    ]
    const before = run.state
    const step = settings.decide
      ? { state: before, intents: settings.decide(view, isBarEnd) }
      : stepRule(rule, before, view, sizeOf, delayMs)
    run.state = step.state
    for (const intent of step.intents) {
      if (intent.kind === "place") send(intent.request, before)
      else
        for (const one of run.waiting)
          if (one.order.clientId === intent.clientId)
            one.until = Math.min(one.until, ts + delayMs)
    }
  }

  function send(
    request: Omit<OrderRequest, "clientId">,
    before: RuleState
  ): void {
    const at = now.ts + delayMs
    if (at >= closeTs) return
    const clientId = String(sent + 1)
    const position = books.position()
    const qty = fit
      ? fit({ ...request, clientId }, now.ts, position, entries(), false)
      : request.qty
    if (!(qty > 0)) {
      run.state = withTurnFreed(rule, run.state, before, now.ts, closeTs)
      return
    }
    sent++
    const order = newOrder(request, clientId, qty, at)
    if (!request.postOnly) {
      const leaves = books.leaves(order.book)
      run.arriving = sendOff(bars, order, gone, now, leaves)
      return
    }
    // It lives as long as the rule wanted, only everything happens later.
    const until = Math.min((request.expiresTs ?? closeTs) + delayMs, closeTs)
    const isEntry = inTurns || position.qty === 0
    run.waiting.push({ order, isEntry, from: at, until, isSeen: false })
    if (inTurns) run.bids.sent++
  }

  function arrive(arriving: Arriving): void {
    const { order, at } = arriving
    const { book, reduceOnly } = order
    const held = books.leaves(book) ? Math.abs(books.position().qty) : 0
    const qty = reduceOnly ? Math.min(order.qty, held) : order.qty
    if (qty === 0) return
    const found = priceMet(bars, arriving, bands, now, endOf(now.bar + 1))
    if (found === null) {
      // It trades nothing, and the rule hears of that at its next look.
      if (!reduceOnly) run.missed++
      return
    }
    books.fill(order, found, qty, at)
    decide(at, false)
  }

  /** What happened to the waiting orders in the bar after the last finished one. */
  function workWaiting(bar: number): void {
    const [start, end] = [endOf(bar - 1), endOf(bar)]
    const [bid, ask] = [priceIn(bars.bid, bar - 1), priceIn(bars.ask, bar - 1)]
    const [low, high] = [priceIn(bars.low, bar), priceIn(bars.high, bar)]

    // The exchange refuses one that would trade at once.
    const accepted = run.waiting.filter(
      ({ order: { book, price }, from }) =>
        from < start ||
        from >= end ||
        (book === "bid" ? price < (ask ?? PRICE_ONE) : price > (bid ?? 0))
    )
    let filled = accepted.filter((one) => {
      const { order, isEntry, from, until } = one
      const isExit = books.leaves(order.book)
      // The trade that it was meant to end is over, and it goes before that happens.
      if (!isEntry && !isExit) return false
      const share = (Math.min(until, end) - Math.max(from, start)) / stepMs
      const least = isExit || inTurns ? SHARE_TO_GAIN : SHARE_TO_ENTER
      if (share < least) return false
      one.isSeen = true
      return order.book === "bid"
        ? low !== null && low < order.price
        : high !== null && high > order.price
    })
    if (books.position().qty === 0 && filled.length > 1) {
      const lastBid = priceIn(bars.bid, bar) ?? 0
      const lastAsk = priceIn(bars.ask, bar) ?? PRICE_ONE
      const middle = (lastBid + lastAsk) / 2
      const gain = ({ order: { book, price } }: Waiting): number =>
        book === "bid" ? middle - price : price - middle
      filled = filled.toSorted((a, b) => gain(a) - gain(b)).slice(0, 1)
    }
    const left = accepted.filter(
      (one) => one.until > end && !filled.includes(one)
    )
    const over = run.waiting.filter(
      (one) => one.isEntry && !left.includes(one) && !filled.includes(one)
    )
    // What the bid of a turn leaves is bought by the next order of that turn, so it is no order that was lost.
    if (!inTurns) run.unfilled += over.length
    else {
      run.bids.filled += filled.length
      run.bids.unseen += over.filter(
        (one) => accepted.includes(one) && !one.isSeen
      ).length
    }
    run.waiting = left
    for (const { order } of filled) {
      const held = Math.abs(books.position().qty)
      const isExit = !inTurns && books.leaves(order.book)
      const qty = isExit ? Math.min(order.qty, held) : order.qty
      books.fill(order, order.price, qty, end)
    }
  }

  /** The bar that is next to end. */
  let bar = 0
  let isOver = closeTs <= openTs

  /** The order on its way, if it gets there before the bar ends. */
  const dueBy = (end: number): Arriving | null =>
    run.arriving && run.arriving.at < end ? run.arriving : null
  /** The bid of a turn, if its time is over before the bar ends. Then nothing else is on its way. */
  const bidOverBy = (end: number): Waiting | null =>
    (inTurns && run.waiting.find(({ until }) => until < end)) || null

  return {
    nextTs() {
      if (isOver) return null
      const end = endOf(bar)
      return dueBy(end)?.at ?? bidOverBy(end)?.until ?? end
    },
    step() {
      if (isOver) return
      const end = endOf(bar)
      const due = dueBy(end)
      if (due) {
        run.arriving = null
        arrive(due)
        return
      }
      const over = bidOverBy(end)
      if (over) {
        // No bar that ended by now shows that it filled. The rule goes on with its turn.
        run.waiting = run.waiting.filter((one) => one !== over)
        if (!over.isSeen) run.bids.unseen++
        decide(over.until, false)
        return
      }
      if (run.waiting.length > 0) workWaiting(bar)
      if (end >= closeTs) {
        isOver = true
        books.settle()
        return
      }
      now.bar = bar
      decide(end, true)
      // A rule that has had all its entries, and holds and waits for nothing, has nothing left to do.
      const isDone = run.state.entries >= rule.maxEntries
      isOver =
        isDone &&
        !books.isTrading() &&
        !run.arriving &&
        run.waiting.length === 0
      bar++
    },
    position: () => books.position(),
    positions: () => [books.position()],
    entries,
    fills: () => booked.fills,
    traded: () => booked.fills.map(({ clientId }) => clientId),
    rounding: () => booked.rounding,
    meets: (order) =>
      wouldMeet(bars, order, settings, now, books.leaves(order.book)),
    result: () => ({
      trades: booked.trades,
      unfilled: run.unfilled,
      missed: run.missed,
      ...(bidsFirst && { bids: { ...run.bids } }),
    }),
  }
}
