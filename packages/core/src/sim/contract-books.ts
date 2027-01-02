/**
 * One contract in a replay on bars: what a rule sees of it when a bar ends, the price
 * that an order meets there, and what its fills come to. `replay.ts` replays one
 * contract with it and says how orders fill, `ladder-replay.ts` the strikes of an hour.
 */
import type { BacktestTrade, ExitReason, MarketBars } from "../backtest"
import type { Lookback, MarketView } from "../engine"
import { combine } from "../learning/trust"
import { impliedOdds, paidFor } from "../market"
import type { FeeSchedule, MarketSpec, PriceBand, Side } from "../market"
import type { BookSide, Order, OrderRequest, Position } from "../orders"
import {
  applyFill,
  feeOnFill,
  flatPosition,
  roundingIn,
  settlePosition,
} from "../risk/account"
import type { Rule } from "../rule"
import { onYesScale } from "../rules/side"
import { snapDown, snapUp } from "../ticks"
import { DOLLAR, PRICE_ONE } from "../units"
import type { Micros, Price, Qty } from "../units"
import { offeredAt, priceIsGone } from "./gone"
import type { ReplayFill, ReplaySettings } from "./replay"
import { sinceTurn } from "./rule-engine"
import type { RuleState } from "./rule-engine"

// ---------------------------------------------------------------------------
// What a rule sees
// ---------------------------------------------------------------------------

/** Where a replay is. `bar` is the last one that is finished. */
export interface Now {
  ts: number
  bar: number
}

/** A price from one of the columns, where 0 means that there was none. */
export function priceIn(column: Uint16Array, bar: number): Price | null {
  const price = column[bar] ?? 0
  return price > 0 ? price : null
}

function oddsIn(column: Uint16Array, bar: number): number | null {
  const price = priceIn(column, bar)
  return price === null ? null : price / PRICE_ONE
}

/** What a rule sees of a contract. `showBar` keeps the prices and the odds up to date, and whoever trades the position and the orders. */
export const viewOf = (
  bars: MarketBars,
  { fees, bands }: Pick<ReplaySettings, "fees" | "bands">,
  now: Readonly<Now>,
  eventTicker = bars.ticker
): MarketView => ({
  ts: now.ts,
  spec: specOf(bars, fees, bands, eventTicker),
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
  position: flatPosition(bars.ticker),
  orders: [],
})

/** Puts into the view what the last finished bar says. Only at the end of a bar anybody sees a price. */
export function showBar(
  view: MarketView,
  bars: MarketBars,
  { trust, isQuiet }: Pick<ReplaySettings, "trust" | "isQuiet">,
  { ts, bar }: Readonly<Now>,
  isBarEnd: boolean
): void {
  view.ts = ts
  view.bid = isBarEnd ? priceIn(bars.bid, bar) : null
  view.ask = isBarEnd ? priceIn(bars.ask, bar) : null
  view.newsWindow = isQuiet(ts)
  view.model = oddsIn(bars.odds, bar)
  if (bars.stakeOdds) {
    const { modelVersion, odds } = bars.stakeOdds
    const staked = oddsIn(odds, bar)
    view.stakeOdds = staked === null ? null : { modelVersion, odds: staked }
  }
  const market = impliedOdds(view)
  view.blended =
    view.model === null || market === null
      ? null
      : combine(trust, bars, ts, view.model, market).odds
}

/** The bars seen from `now`. Nothing after `now.bar` ever comes out of here. */
function pastOf(bars: MarketBars, now: Readonly<Now>): Lookback {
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

function specOf(
  bars: MarketBars,
  fees: FeeSchedule,
  bands: PriceBand[],
  eventTicker: string
): MarketSpec {
  const { ticker, kind, openTs, closeTs, floorStrike, capStrike } = bars
  return {
    ticker,
    eventTicker,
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

// ---------------------------------------------------------------------------
// An order that trades at once
// ---------------------------------------------------------------------------

/** An order as it goes out. */
export const newOrder = (
  request: Omit<OrderRequest, "clientId">,
  clientId: string,
  qty: Qty,
  at: number
): Order => ({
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
})

/** An order on its way that will trade at once, for the price of the moment `pricedAt`. */
export interface Arriving<Sent = Order> {
  order: Sent
  at: number
  pricedAt: number
  /** Whether the price it saw is taken as gone before it arrives: see `ReplaySettings.gone`. */
  isGone: boolean
}

/** The price has at least this long to move before an order trades, however quick the bot is. */
const LEAST_DELAY_MS = 1_000

/** @param leaves Whether the order works against what is held. */
export const sendOff = <
  Sent extends Pick<Order, "book" | "price" | "createdTs">,
>(
  bars: MarketBars,
  order: Sent,
  gone: ReplaySettings["gone"],
  { ts, bar }: Readonly<Now>,
  leaves: boolean
): Arriving<Sent> => ({
  order,
  at: order.createdTs,
  pricedAt: Math.max(order.createdTs, ts + LEAST_DELAY_MS),
  isGone:
    gone !== undefined &&
    !leaves &&
    priceIsGone(bars, order.book, order.price, bar),
})

/** The best price that the bars show at the moment an order is priced. A bar that ends at this very moment is known. */
const shownTo = (
  bars: MarketBars,
  { order, pricedAt }: Arriving<Pick<Order, "book">>,
  bar: number,
  nextEnd: number
): Price | null =>
  offeredAt(bars, order.book, pricedAt >= nextEnd ? bar + 1 : bar)

/**
 * The price that an order meets at the moment it is priced: the last one that the bars
 * show by then. Null when it trades nothing: the price it saw is gone, nobody is there,
 * or the price is past the order's limit. What comes after that moment plays no part.
 *
 * @param nextEnd When the bar ends that is not finished yet.
 */
export function priceMet(
  bars: MarketBars,
  arriving: Arriving<Pick<Order, "book" | "price">>,
  bands: readonly PriceBand[],
  { bar }: Readonly<Now>,
  nextEnd: number
): Price | null {
  if (arriving.isGone) return null
  const { book, price: limit } = arriving.order
  const shown = shownTo(bars, arriving, bar, nextEnd)
  if (shown === null) return null
  const found = nearest(shown, book, bands) ?? shown
  const isPast = book === "bid" ? found > limit : found < limit
  return isPast ? null : found
}

/**
 * What an order would trade for that went out now, when it would get there, and what the book
 * shows there (`shown`), which can lie between two prices that the market takes. Null when it
 * would be too late. A replay says so of an order that the money behind it did not let go.
 *
 * @param leaves Whether the order works against what is held.
 */
export function wouldMeet(
  bars: MarketBars,
  { book, price }: Pick<OrderRequest, "book" | "price">,
  { delayMs, gone, bands }: Pick<ReplaySettings, "delayMs" | "gone" | "bands">,
  now: Readonly<Now>,
  leaves: boolean
): { ts: number; price: Price | null; shown: Price | null } | null {
  const { openTs, closeTs, stepMs } = bars
  const ts = now.ts + delayMs
  if (ts >= closeTs) return null
  /** The last bar that is finished by then. */
  const bar = Math.max(now.bar, Math.floor((ts - openTs) / stepMs) - 1)
  const order = { book, price, createdTs: ts }
  const arriving = sendOff(bars, order, gone, now, leaves)
  const nextEnd = Math.min(closeTs, openTs + (bar + 2) * stepMs)
  const met = priceMet(bars, arriving, bands, { ts, bar }, nextEnd)
  const shown = met === null ? null : shownTo(bars, arriving, bar, nextEnd)
  return { ts, price: met, shown }
}

/**
 * Where a price that the book showed an order of this side at `from` stands in it at `to`. "best":
 * it is the best one. "behind": a better one is in front of it. "gone": in between the best
 * price was a worse one, or nobody was there, so the book stopped showing it. A real book shows
 * the prices behind its best one too. Bars have the best one alone, and one that changed and
 * came back within a bar has stayed.
 */
export function standingOf(
  bars: MarketBars,
  { book, price }: Pick<OrderRequest, "book" | "price">,
  from: number,
  to: number
): "best" | "behind" | "gone" {
  const barAt = (ts: number): number =>
    Math.floor((ts - bars.openTs) / bars.stepMs) - 1
  const last = barAt(to)
  for (let bar = barAt(from) + 1; bar <= last; bar++) {
    const best = offeredAt(bars, book, bar)
    if (best === null || (book === "bid" ? best > price : best < price))
      return "gone"
  }
  return offeredAt(bars, book, last) === price ? "best" : "behind"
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

/**
 * The memory of a rule after an order that did not go out. For a rule that buys in turns
 * it is then none of the buys that the rule may make, and no pause follows it. The turn
 * itself is over. The bot counts the same way. An order that went out and missed is
 * another matter: it was one of the buys, here and in the bot.
 *
 * @param before The memory from before that order.
 */
export function withTurnFreed(
  { every }: Pick<Rule, "every">,
  state: RuleState,
  { entries }: Pick<RuleState, "entries">,
  ts: number,
  closeTs: number
): RuleState {
  if (every === undefined) return state
  const everyMs = every * 1_000
  const turn = ts - sinceTurn(everyMs, closeTs, ts)
  return { ...state, entries, pausedUntil: turn + everyMs }
}

// ---------------------------------------------------------------------------
// What is held
// ---------------------------------------------------------------------------

/** What all fills of a market came to: of one contract, or of the strikes of an hour together. */
export interface Booked {
  /** In the order they ended. */
  trades: BacktestTrade[]
  /** The first one first. */
  fills: ReplayFill[]
  /** What rounding took from all fills, in micro-dollars and no whole number: `roundingIn`. */
  rounding: number
}

export const nothingBooked = (): Booked => ({
  trades: [],
  fills: [],
  rounding: 0,
})

/** The trade that is open, with the money that went each way so far, fees excluded. */
interface OpenTrade {
  side: Side
  ts: number
  waited: boolean
  qty: Qty
  paid: Micros
  received: Micros
  /** How many of `qty` were sold. */
  soldQty: Qty
  before: Position
}

/** What a rule holds on one contract. */
export interface ContractBooks {
  /** A fill puts a new object here, so the same object means that nothing changed. */
  position(): Position
  isTrading(): boolean
  /** Whether an order on this side works against what is held. */
  leaves(book: BookSide): boolean
  fill(order: Order, price: Price, qty: Qty, ts: number): void
  /** The result comes, and pays for what is held. */
  settle(): void
}

/**
 * @param booked Where the trades and the fills go. The strikes of an hour share one.
 * @param exitOf Why a trade is over that a fill of this order ended.
 * @param market The name of the hour, for a strike of one: see `BacktestTrade.market`.
 */
export function openBooks(
  {
    ticker,
    closeTs,
    result,
  }: Pick<MarketBars, "ticker" | "closeTs" | "result">,
  fees: FeeSchedule,
  booked: Booked,
  exitOf: (order: Order) => ExitReason,
  market?: string
): ContractBooks {
  let position = flatPosition(ticker)
  let trade: OpenTrade | null = null

  const leaves = (book: BookSide): boolean =>
    book === "ask" ? position.qty > 0 : position.qty < 0

  /**
   * A fill that buys more of the other side than is held ends one trade and starts
   * the next. It is one fill with one fee, and each of the two trades gets its share.
   */
  function fill(order: Order, price: Price, qty: Qty, ts: number): void {
    const { clientId, book, postOnly } = order
    const fee = feeOnFill(book, price, qty, fees, postOnly ? "maker" : "taker")
    booked.fills.push({ clientId, ticker, book, price, qty, fee })
    booked.rounding += roundingIn({ price, qty, maker: postOnly, fee }, fees)
    const held = leaves(book) ? Math.abs(position.qty) : 0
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
    const before = position
    position = applyFill(before, { book, price, qty, fee })
    trade ??= {
      side: book === "bid" ? "yes" : "no",
      ts,
      waited: postOnly,
      qty: 0,
      paid: 0,
      received: 0,
      soldQty: 0,
      before,
    }
    const money = onYesScale(trade.side, price) * qty
    if (isExit) {
      trade.received += money
      trade.soldQty += qty
    } else {
      trade.qty += qty
      trade.paid += money
    }
    if (position.qty === 0) finish(trade, ts, exitOf(order))
  }

  /** @param sold What was sold before the result: `BacktestTrade.sold`. */
  function finish(
    done: OpenTrade,
    exitTs: number,
    exit: ExitReason,
    sold?: BacktestTrade["sold"]
  ): void {
    const { side, ts, waited, qty, paid, received, before } = done
    const { realized, fees: allFees } = position
    booked.trades.push({
      ticker,
      ...(market !== undefined && { market }),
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
      ...(sold !== undefined && { sold }),
    })
    trade = null
  }

  return {
    position: () => position,
    isTrading: () => trade !== null,
    leaves,
    fill,
    settle() {
      if (!trade) return
      const { qty } = position
      const { soldQty, received } = trade
      const sold = soldQty > 0 ? { qty: soldQty, received } : undefined
      // A market that was settled between yes and no pays each side its part, as the exchange does.
      trade.received += Math.abs(qty) * paidFor(qty > 0 ? "yes" : "no", result)
      position = settlePosition(position, result)
      finish(trade, closeTs, "result", sold)
    },
  }
}
