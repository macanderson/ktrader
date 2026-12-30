/**
 * Replays one finished market, bar by bar, with a rule trading in it.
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
 * A replay can also go one step at a time (`startReplay`). That lets many markets
 * take turns in the order of time, as they do when they share one account.
 */
import type {
  BacktestTrade,
  ExitReason,
  FirstBids,
  MarketBars,
} from "../backtest"
import type { Lookback, MarketView } from "../engine"
import { combine } from "../learning/trust"
import type { Trust } from "../learning/trust"
import { impliedOdds, paidFor } from "../market"
import type { FeeSchedule, MarketSpec, PriceBand, Side } from "../market"
import type { BookSide, Fill, Order, OrderRequest, Position } from "../orders"
import {
  applyFill,
  feeOnFill,
  flatPosition,
  roundingIn,
  settlePosition,
} from "../risk/account"
import type { Rule } from "../rule"
import type { EntrySizer } from "../rules/signal"
import { onYesScale } from "../rules/side"
import { snapDown, snapUp } from "../ticks"
import { DOLLAR, PRICE_ONE } from "../units"
import type { Micros, Price, Qty } from "../units"
import { offeredAt, priceIsGone } from "./gone"
import { NEW_RULE_STATE, sinceTurn, stepRule } from "./rule-engine"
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
}

/**
 * How many contracts of an order the money behind it takes at the moment `ts`.
 * `held` is what this market holds then, and `entries` are its orders that are out
 * already and can still open a position. Zero sends nothing.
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
  order: Pick<OrderRequest, "clientId" | "book" | "price" | "qty" | "postOnly">,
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
  "clientId" | "book" | "price" | "qty" | "fee"
>

/** A replay that goes on one step at a time. */
export interface ReplaySteps {
  /** When the next thing happens: an order arrives, the bid of a turn is over, a bar ends or the result comes. Null once the market is over. */
  nextTs(): number | null
  /** Lets that one thing happen. */
  step(): void
  /** What is held right now. A fill puts a new object here, so the same object means that nothing changed. */
  position(): Position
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
  /** What happened so far. */
  result(): Replay
}

const NO_ORDERS: readonly Order[] = []

/** An order on its way that will trade at once, for the price of the moment `pricedAt`. */
interface Arriving {
  order: Order
  at: number
  pricedAt: number
  /** Whether the price it saw is taken as gone before it arrives: see `ReplaySettings.gone`. */
  isGone: boolean
}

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

/** The trade that is open, with the money that went each way so far, fees excluded. */
interface OpenTrade {
  side: Side
  ts: number
  waited: boolean
  qty: Qty
  paid: Micros
  received: Micros
  before: Position
}

interface Run {
  state: RuleState
  position: Position
  trade: OpenTrade | null
  /** One at most: the rule sends nothing new before it knows what became of it. */
  arriving: Arriving | null
  waiting: Waiting[]
  unfilled: number
  missed: number
  rounding: number
  bids: FirstBids
}

/** The price has at least this long to move before an order trades, however quick the bot is. */
const LEAST_DELAY_MS = 1_000
/**
 * How much of a bar an order has to be there for. A moment is enough to be hit on
 * the way in. What is good for the rule needs most of the bar: a profit, or a bid
 * that saves the price of buying at once.
 */
const SHARE_TO_ENTER = 0.1
const SHARE_TO_GAIN = 0.75

export function replayMarket(
  bars: MarketBars,
  settings: ReplaySettings
): Replay {
  const steps = startReplay(bars, settings)
  while (steps.nextTs() !== null) steps.step()
  return steps.result()
}

export function startReplay(
  bars: MarketBars,
  {
    rule,
    delayMs,
    fees,
    bands,
    trust,
    isQuiet,
    sizeOf,
    fit,
    gone,
  }: ReplaySettings
): ReplaySteps {
  const { ticker, openTs, closeTs, stepMs, result } = bars
  /** Such a rule only buys, whatever it holds. An order of it that waits is the bid that a turn began with. */
  const inTurns = rule.every !== undefined
  const { order: way } = rule
  const bidsFirst = inTurns && way.kind === "take" && way.bidFirst !== undefined
  const trades: BacktestTrade[] = []
  const fills: ReplayFill[] = []
  const run: Run = {
    state: NEW_RULE_STATE,
    position: flatPosition(ticker),
    trade: null,
    arriving: null,
    waiting: [],
    unfilled: 0,
    missed: 0,
    rounding: 0,
    bids: { sent: 0, filled: 0, unseen: 0 },
  }
  let sent = 0
  /** `bar` is the last one that is finished. */
  const now = { ts: openTs, bar: -1 }
  const view: MarketView = {
    ts: openTs,
    spec: specOf(bars, fees, bands),
    bid: null,
    ask: null,
    bidQty: 0,
    askQty: 0,
    quoteAgeMs: 0,
    model: null,
    blended: null,
    lastWindowSd: bars.lastWindowSd,
    newsWindow: false,
    past: pastOf(bars, now),
    position: run.position,
    orders: [],
  }

  const endOf = (bar: number): number =>
    Math.min(closeTs, openTs + (bar + 1) * stepMs)
  /** Whether an order works against what is held. */
  const leaves = (book: BookSide): boolean =>
    book === "ask" ? run.position.qty > 0 : run.position.qty < 0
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
    view.ts = ts
    view.bid = isBarEnd ? priceIn(bars.bid, now.bar) : null
    view.ask = isBarEnd ? priceIn(bars.ask, now.bar) : null
    view.newsWindow = isQuiet(ts)
    view.model = oddsIn(bars.odds, now.bar)
    const market = impliedOdds(view)
    view.blended =
      view.model === null || market === null
        ? null
        : combine(trust, bars, ts, view.model, market).odds
    view.position = run.position
    view.orders = [
      ...run.waiting.map(({ order, from }): Order =>
        from > ts ? order : { ...order, status: "resting" }
      ),
      ...(run.arriving ? [run.arriving.order] : []),
    ]
    const before = run.state
    const step = stepRule(rule, before, view, sizeOf, delayMs)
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
    const qty = fit
      ? fit({ ...request, clientId }, now.ts, run.position, entries(), false)
      : request.qty
    if (!(qty > 0)) {
      freeTurn(before)
      return
    }
    sent++
    const order: Order = {
      ...request,
      qty,
      clientId,
      orderId: null,
      status: "pending",
      filledQty: 0,
      avgPrice: null,
      fees: 0,
      createdTs: at,
      updatedTs: at,
      error: null,
    }
    if (!request.postOnly) {
      const pricedAt = Math.max(at, now.ts + LEAST_DELAY_MS)
      const isGone =
        gone !== undefined &&
        !leaves(order.book) &&
        priceIsGone(bars, order.book, order.price, now.bar)
      run.arriving = { order, at, pricedAt, isGone }
      return
    }
    // It lives as long as the rule wanted, only everything happens later.
    const until = Math.min((request.expiresTs ?? closeTs) + delayMs, closeTs)
    const isEntry = inTurns || run.position.qty === 0
    run.waiting.push({ order, isEntry, from: at, until, isSeen: false })
    if (inTurns) run.bids.sent++
  }

  /**
   * An order that did not go out bought nothing. For a rule that buys in turns it
   * is then none of the buys that the rule may make, and no pause follows it. The
   * turn itself is over. The bot counts the same way. An order that went out and
   * missed is another matter: it was one of the buys, here and in the bot.
   */
  function freeTurn({ entries: bought }: RuleState): void {
    if (rule.every === undefined) return
    const everyMs = rule.every * 1_000
    const turn = now.ts - sinceTurn(everyMs, closeTs, now.ts)
    run.state = {
      ...run.state,
      entries: bought,
      pausedUntil: turn + everyMs,
    }
  }

  function arrive({ order, at, pricedAt, isGone }: Arriving): void {
    const { book, reduceOnly } = order
    const held = leaves(book) ? Math.abs(run.position.qty) : 0
    const qty = reduceOnly ? Math.min(order.qty, held) : order.qty
    if (qty === 0) return
    const found = isGone ? null : priceFound(order, pricedAt)
    if (found === null) {
      // It trades nothing, and the rule hears of that at its next look.
      if (!reduceOnly) run.missed++
      return
    }
    fill(order, found, qty, at)
    decide(at, false)
  }

  /**
   * The price that an order meets at the moment `pricedAt`: the last one that the
   * bars show by then. Null when it trades nothing: nobody is there, or that price
   * is past the order's limit. What comes after that moment plays no part.
   */
  function priceFound(
    { book, price: limit }: Order,
    pricedAt: number
  ): Price | null {
    // A bar that ends at this very moment is known.
    const bar = pricedAt >= endOf(now.bar + 1) ? now.bar + 1 : now.bar
    const shown = offeredAt(bars, book, bar)
    if (shown === null) return null
    const found = nearest(shown, book, bands) ?? shown
    const isPast = book === "bid" ? found > limit : found < limit
    return isPast ? null : found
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
      const isExit = leaves(order.book)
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
    if (run.position.qty === 0 && filled.length > 1) {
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
      const held = Math.abs(run.position.qty)
      const isExit = !inTurns && leaves(order.book)
      const qty = isExit ? Math.min(order.qty, held) : order.qty
      fill(order, order.price, qty, end)
    }
  }

  /**
   * A fill that buys more of the other side than is held ends one trade and starts
   * the next. It is one fill with one fee, and each of the two trades gets its share.
   */
  function fill(order: Order, price: Price, qty: Qty, ts: number): void {
    const { clientId, book, postOnly } = order
    const fee = feeOnFill(book, price, qty, fees, postOnly ? "maker" : "taker")
    fills.push({ clientId, book, price, qty, fee })
    run.rounding += roundingIn({ price, qty, maker: postOnly, fee }, fees)
    const held = leaves(book) ? Math.abs(run.position.qty) : 0
    const ending = held > 0 && held < qty ? held : qty
    const feeOfEnding = ending === qty ? fee : Math.round((fee * ending) / qty)
    bookPart(order, price, ending, feeOfEnding, ts)
    if (ending < qty)
      bookPart(order, price, qty - ending, fee - feeOfEnding, ts)
  }

  /** Books a fill, or the part of one that belongs to one trade. */
  function bookPart(
    order: Order,
    price: Price,
    qty: Qty,
    fee: Micros,
    ts: number
  ): void {
    const { book, postOnly } = order
    const isExit = leaves(book)
    const before = run.position
    run.position = applyFill(before, { book, price, qty, fee })
    run.trade ??= {
      side: book === "bid" ? "yes" : "no",
      ts,
      waited: postOnly,
      qty: 0,
      paid: 0,
      received: 0,
      before,
    }
    const money = onYesScale(run.trade.side, price) * qty
    if (isExit) run.trade.received += money
    else {
      run.trade.qty += qty
      run.trade.paid += money
    }
    if (run.position.qty !== 0) return
    // A rule that buys in turns only gets flat by buying the other side.
    if (inTurns) finish(run.trade, ts, "reversal")
    else {
      const { trade } = run.state
      const leaving = postOnly ? null : trade?.leaving
      finish(run.trade, ts, leaving ?? "target")
    }
  }

  function finish(trade: OpenTrade, exitTs: number, exit: ExitReason): void {
    const { side, ts, waited, qty, paid, received, before } = trade
    const { realized, fees: allFees } = run.position
    trades.push({
      ticker,
      side,
      entryTs: ts,
      entryPrice: Math.round(paid / qty),
      exitTs,
      exitPrice: Math.round(received / qty),
      exit,
      qty,
      fees: allFees - before.fees,
      pnl: realized - allFees - (before.realized - before.fees),
      waited,
    })
    run.trade = null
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

  function settle(): void {
    isOver = true
    if (!run.trade) return
    const { qty } = run.position
    // A market that was settled between yes and no pays each side its part, as the exchange does.
    run.trade.received +=
      Math.abs(qty) * paidFor(qty > 0 ? "yes" : "no", result)
    run.position = settlePosition(run.position, result)
    finish(run.trade, closeTs, "result")
  }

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
      if (end >= closeTs) return settle()
      now.bar = bar
      decide(end, true)
      // A rule that has had all its entries, and holds and waits for nothing, has nothing left to do.
      const isDone = run.state.entries >= rule.maxEntries
      isOver = isDone && !run.trade && !run.arriving && run.waiting.length === 0
      bar++
    },
    position: () => run.position,
    entries,
    fills: () => fills,
    traded: () => fills.map(({ clientId }) => clientId),
    rounding: () => run.rounding,
    result: () => ({
      trades,
      unfilled: run.unfilled,
      missed: run.missed,
      ...(bidsFirst && { bids: { ...run.bids } }),
    }),
  }
}

/** A price from one of the columns, where 0 means that there was none. */
function priceIn(column: Uint16Array, bar: number): Price | null {
  const price = column[bar] ?? 0
  return price > 0 ? price : null
}

function oddsIn(column: Uint16Array, bar: number): number | null {
  const price = priceIn(column, bar)
  return price === null ? null : price / PRICE_ONE
}

/** The bars seen from `now`. Nothing after `now.bar` ever comes out of here. */
function pastOf(
  bars: MarketBars,
  now: Readonly<{ ts: number; bar: number }>
): Lookback {
  /** The last bar that was finished this many seconds ago. -1 is the open, and what is below lies before it. */
  const barBefore = (secondsAgo: number): number =>
    Math.min(
      now.bar,
      Math.floor((now.ts - secondsAgo * 1_000 - bars.openTs) / bars.stepMs) - 1
    )
  return {
    mid(secondsAgo) {
      const bar = barBefore(secondsAgo)
      const [bid, ask] = [priceIn(bars.bid, bar), priceIn(bars.ask, bar)]
      return bid === null || ask === null ? null : (bid + ask) / 2
    },
    index(secondsAgo) {
      const bar = barBefore(secondsAgo)
      // The last reading of the history is the one at the open.
      const reading =
        bar < 0 ? bars.history[bars.history.length + bar] : bars.index[bar]
      return reading !== undefined && reading > 0 ? reading : null
    },
    bigNet(seconds) {
      let sum = 0
      for (let i = Math.max(-1, barBefore(seconds)) + 1; i <= now.bar; i++)
        sum += bars.bigNet[i] ?? 0
      return Math.round(sum * DOLLAR)
    },
  }
}

/** The closest price the market takes. Halfway between two it is the worse one. */
function nearest(
  price: number,
  book: BookSide,
  bands: readonly PriceBand[]
): Price | null {
  const [down, up] = [snapDown(price, bands), snapUp(price, bands)]
  if (down === null || up === null) return down ?? up
  if (price - down === up - price) return book === "bid" ? up : down
  return price - down < up - price ? down : up
}

function specOf(
  bars: MarketBars,
  fees: FeeSchedule,
  bands: PriceBand[]
): MarketSpec {
  const { ticker, kind, openTs, closeTs, floorStrike, capStrike } = bars
  return {
    ticker,
    eventTicker: ticker,
    seriesTicker: ticker.split("-")[0] ?? ticker,
    kind,
    title: ticker,
    label: ticker,
    openTs,
    closeTs,
    floorStrike,
    capStrike,
    floorInclusive: kind !== "above",
    bands,
    fees,
    shard: 0,
    // As it was then. Nobody knew the result.
    status: "open",
    result: null,
    settledAt: null,
  }
}
