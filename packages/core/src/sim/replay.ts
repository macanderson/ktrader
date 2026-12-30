/**
 * Replays one finished market, bar by bar, with a rule trading in it.
 *
 * The rule decides at the end of a bar and knows nothing newer than that bar. What
 * it sends arrives after the reaction time. It hears of its own trades at once, but
 * sees no new price before the next bar ends. So a bar a minute means a look at the
 * stop once a minute. What bars do not show is settled like this:
 *
 * - An order that trades at once gets the price of the moment it arrives, better or
 *   worse. That is at least a second later. Where a bar ends in that moment, the bars
 *   show the price. If it has passed the order's limit, nothing fills: an order at the
 *   price of the decision misses the signals whose price runs away, and one that may
 *   pay more gets them at the price that is there. Live an order that missed stays in
 *   the book until the rule looks again, and now and then somebody takes it.
 * - Inside a bar nobody knows the price. It is taken on a straight line between two
 *   bars, and an order pays no worse than its limit there. It does not miss by that
 *   line. The line leans to where the bar ends, so the orders left would be just the
 *   ones made before the price turned against them, and a market where every price is
 *   fair would look like a losing one. So inside a bar no order misses for its price,
 *   and an order at the price it saw looks better than it is. `gone` asks for the
 *   other end: the hard case, in which every move away by the next bar came first.
 * - A person makes an order when it gets there, at the price that is there by then
 *   (`byHand`). A bot's order keeps the limit of the moment the rule decided.
 * - An entry with a target waiting right behind it gets nothing better than the last
 *   price before the bar. The line leans to where the bar ends, and so would the target.
 * - A waiting order fills at its price, and only when a trade went strictly through it.
 * - When both of two quotes could have filled in one bar, only the worse one did.
 * - Orders fill whole, because bars do not say how much was on offer. A quote that
 *   ends a trade fills for what is held.
 *
 * A replay can also go one step at a time (`startReplay`). That lets many markets
 * take turns in the order of time, as they do when they share one account.
 */
import type { BacktestTrade, ExitReason, MarketBars } from "../backtest"
import type { Lookback, MarketView } from "../engine"
import { combine } from "../learning/trust"
import type { Trust } from "../learning/trust"
import { impliedOdds, paidFor } from "../market"
import type { FeeSchedule, MarketSpec, PriceBand, Side } from "../market"
import type { BookSide, Order, OrderRequest, Position } from "../orders"
import {
  applyFill,
  feeOnFill,
  flatPosition,
  settlePosition,
} from "../risk/account"
import type { Rule } from "../rule"
import type { EntrySizer } from "../rules/signal"
import { onYesScale } from "../rules/side"
import { snapDown, snapUp } from "../ticks"
import { DOLLAR, PRICE_ONE } from "../units"
import type { Micros, Price, Qty } from "../units"
import { priceIsGone } from "./gone"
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
   * Whether a person places the orders. A person makes an order when it gets there,
   * at the price that is there by then. Left out, a bot places them: an order keeps
   * the limit of the moment the rule decided.
   */
  byHand?: boolean
  /**
   * How hard the replay is on an order at the very price it saw. Left out, such an
   * order finds its price gone only where the bars show the price of the moment it
   * arrives. With "by the next bar" it also finds it gone wherever the next bar's
   * price is worse at all (`priceIsGone`), as if every such move came before the
   * order. That is the hard case, and the truth lies between the two.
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
}

/** A replay that goes on one step at a time. */
export interface ReplaySteps {
  /** When the next thing happens: an order arrives, a bar ends or the result comes. Null once the market is over. */
  nextTs(): number | null
  /** Lets that one thing happen. */
  step(): void
  /** What is held right now. A fill puts a new object here, so the same object means that nothing changed. */
  position(): Position
  /** The orders that are out and can still open a position: waiting, or on their way. */
  entries(): readonly Order[]
  /**
   * The names of the orders that traded so far, the first one first. An order
   * trades once and whole, and one that missed is never here.
   */
  traded(): readonly string[]
  /** What happened so far. */
  result(): Replay
}

const NO_ORDERS: readonly Order[] = []

/** An order on its way that will trade at once, for the price of the moment `pricedAt`. */
interface Arriving {
  order: Order
  at: number
  pricedAt: number
}

/** An order that waits at the exchange, or is on its way there. */
interface Waiting {
  order: Order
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
}

/** The price has at least this long to move before an order trades, however quick the bot is. */
const LEAST_DELAY_MS = 1_000
/** How much of a bar an order has to be there for. A moment is enough to be hit on the way in. A profit needs most of it. */
const SHARE_TO_ENTER = 0.1
const SHARE_TO_LEAVE = 0.75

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
    byHand = false,
    gone,
  }: ReplaySettings
): ReplaySteps {
  const { ticker, openTs, closeTs, stepMs, result } = bars
  const { target, targetStyle } = rule.exit
  const targetWaits = target !== null && targetStyle === "wait"
  const trades: BacktestTrade[] = []
  const traded: string[] = []
  const run: Run = {
    state: NEW_RULE_STATE,
    position: flatPosition(ticker),
    trade: null,
    arriving: null,
    waiting: [],
    unfilled: 0,
    missed: 0,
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
  /** The last bar that has ended by a moment. That is `now.bar` when the moment comes. */
  const barBy = (ts: number): number =>
    Math.min(bars.ask.length, Math.floor((ts - openTs) / stepMs)) - 1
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
    const step = stepRule(rule, before, view, sizeOf)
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
    asked: Omit<OrderRequest, "clientId">,
    before: RuleState
  ): void {
    const at = now.ts + delayMs
    if (at >= closeTs) return
    const pricedAt = Math.max(at, now.ts + LEAST_DELAY_MS)
    // A person makes the order when it gets there, at the price that is there by then.
    const there =
      byHand && !asked.postOnly
        ? priceThere(asked.book, pricedAt, barBy(at))
        : null
    const request = there === null ? asked : { ...asked, price: there.found }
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
      run.arriving = { order, at, pricedAt }
      return
    }
    // It lives as long as the rule wanted, only everything happens later.
    const until = Math.min((request.expiresTs ?? closeTs) + delayMs, closeTs)
    const isEntry = run.position.qty === 0
    run.waiting.push({ order, isEntry, from: at, until })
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

  function arrive({ order, at, pricedAt }: Arriving): void {
    const { book, reduceOnly } = order
    const held = leaves(book) ? Math.abs(run.position.qty) : 0
    const qty = reduceOnly ? Math.min(order.qty, held) : order.qty
    if (qty === 0) return
    const found = priceFound(order, pricedAt)
    if (found === null) {
      // It trades nothing, and the rule hears of that at its next look.
      if (!reduceOnly) run.missed++
      return
    }
    fill(order, found, qty, at)
    decide(at, false)
  }

  /**
   * The price that is there for an order on this side at the moment `pricedAt`,
   * and whether the bars show it: they do where a bar ends in that moment, and
   * inside a bar the price is a point on the line to where the bar ends. `bar` is
   * the last one that has ended when the order arrives. Null when nobody is there.
   */
  function priceThere(
    book: BookSide,
    pricedAt: number,
    bar: number
  ): { found: Price; last: Price; isKnown: boolean } | null {
    const passed = Math.min(1, (pricedAt - endOf(bar)) / stepMs)
    const { last, price } = priceOnArrival(bars, book, bar, passed)
    if (last === null) return null
    // Inside a bar the line points to where the price will end up. Were it to make
    // an entry cheaper, a target set from there would be hit too often.
    const isCheaper = book === "bid" ? price < last : price > last
    const isTooGood = isCheaper && targetWaits && !leaves(book)
    const found = nearest(isTooGood ? last : price, book, bands) ?? last
    return { found, last, isKnown: passed <= 0 || passed >= 1 }
  }

  /**
   * The price that an order pays or gets at the moment `pricedAt`. Null when it
   * trades nothing: nobody is there, or the bars show that the price has passed
   * its limit. An order never trades past its limit.
   */
  function priceFound(
    { book, price: limit, reduceOnly }: Order,
    pricedAt: number
  ): Price | null {
    const there = priceThere(book, pricedAt, now.bar)
    if (there === null) return null
    // A person made the order at the price that is there.
    if (byHand) return limit
    const { found, last, isKnown } = there
    const isPast = (one: Price): boolean =>
      book === "bid" ? one > limit : one < limit
    // A bar that ended since the rule decided shows the price gone.
    if (isPast(last) || (isKnown && isPast(found))) return null
    // The hard case: a move away that the next bar shows came before the order.
    const isHard = gone === "by the next bar" && !reduceOnly
    if (isHard && priceIsGone(bars, book, limit, now.bar)) return null
    // Inside a bar the line is a guess, and by that guess the order pays its limit at worst.
    return isPast(found) ? limit : found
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
    let filled = accepted.filter(({ order, isEntry, from, until }) => {
      const isExit = leaves(order.book)
      // The trade that it was meant to end is over, and it goes before that happens.
      if (!isEntry && !isExit) return false
      const share = (Math.min(until, end) - Math.max(from, start)) / stepMs
      if (share < (isExit ? SHARE_TO_LEAVE : SHARE_TO_ENTER)) return false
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
    run.unfilled += run.waiting.filter(
      (one) => one.isEntry && !left.includes(one) && !filled.includes(one)
    ).length
    run.waiting = left
    for (const { order } of filled) {
      const held = Math.abs(run.position.qty)
      const qty = leaves(order.book) ? Math.min(order.qty, held) : order.qty
      fill(order, order.price, qty, end)
    }
  }

  /**
   * A fill that buys more of the other side than is held ends one trade and starts
   * the next. It is one fill with one fee, and each of the two trades gets its share.
   */
  function fill(order: Order, price: Price, qty: Qty, ts: number): void {
    const { book, postOnly } = order
    traded.push(order.clientId)
    const fee = feeOnFill(book, price, qty, fees, postOnly ? "maker" : "taker")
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
    const { trade } = run.state
    // A rule that buys in turns only gets flat by buying the other side.
    const reason = rule.every === undefined ? "target" : "reversal"
    finish(run.trade, ts, postOnly ? "target" : (trade?.leaving ?? reason))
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
      return dueBy(end)?.at ?? end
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
    traded: () => traded,
    result: () => ({ trades, unfilled: run.unfilled, missed: run.missed }),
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

/**
 * The price an order that trades at once finds, and the last one that is known for
 * sure by then. `bar` is the last one before it arrives, `passed` the share of the
 * next one that is over: on average a price has made that share of its way. If
 * nobody is left on that side by the end of the bar, it was on its way to the worst
 * price there is.
 */
function priceOnArrival(
  bars: MarketBars,
  book: BookSide,
  bar: number,
  passed: number
): { last: Price | null; price: number } {
  const [column, worst] = book === "bid" ? [bars.ask, PRICE_ONE] : [bars.bid, 0]
  const before = priceIn(column, bar)
  const after = priceIn(column, bar + 1)
  const from = before ?? worst
  return {
    last: passed < 1 ? before : after,
    price: from + ((after ?? worst) - from) * passed,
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
