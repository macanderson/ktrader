/**
 * Small, pure steps on the bot's books. They are kept apart from the trader so
 * that each can be tested with plain numbers.
 */
import type {
  Book,
  Ending,
  Fill,
  MarketView,
  Micros,
  Order,
  OrderRequest,
  Position,
  Price,
  Qty,
  SeenBook,
} from "@ktrader/core"
import { CENT, contractsText, PRICE_ONE } from "@ktrader/core"
import type { Account } from "@ktrader/core/risk/account"
import {
  applyFill,
  flatPosition,
  openAccount,
  openPositions,
  pnlOnDay,
  settlePosition,
  totalPnl,
} from "@ktrader/core/risk/account"
import type { OwnChange } from "@ktrader/core/risk/loss-base"
import { newClientId } from "@ktrader/core/risk/order-machine"
import type { OrderLedger } from "@ktrader/core/risk/order-machine"
import { bestBid, onGrid, onYesScale } from "@ktrader/core/rules/side"
import { newYorkDay } from "@ktrader/core/time"

/** What the fills of one order that are in the account cost, and their fees. */
export interface Tally {
  value: number
  fees: number
}

/**
 * The fills that are missing from the account, for an order whose totals the
 * exchange has reported without reporting each trade. That happens to an order
 * that was open when the process ended: the next one is told what became of it,
 * not how.
 *
 * The fills are made so that the account ends up with exactly the exchange's
 * totals: the same contracts, the same cash, the same fees. Null when the
 * totals do not allow that, which means the books and the exchange disagree.
 */
export function remainderFills(
  order: Order,
  booked: number,
  tally: Tally
): Fill[] | null {
  const qty = order.filledQty - booked
  if (qty === 0) return []
  if (qty < 0 || order.avgPrice === null) return null
  const value = Math.round(order.avgPrice * order.filledQty) - tally.value
  const fee = order.fees - tally.fees
  const low = Math.floor(value / qty)
  /** Contracts that have to cost one step more, so that the sum comes out to the last unit. */
  const more = value - low * qty
  if (!Number.isSafeInteger(value) || fee < 0 || low < 1 || low > 9_999)
    return null
  if (more > 0 && low + 1 > 9_999) return null
  const part = (
    n: number,
    price: number,
    size: number,
    fees: number
  ): Fill => ({
    id: `${order.clientId}:rest:${order.filledQty}:${n}`,
    orderId: order.orderId ?? "",
    clientId: order.clientId,
    ticker: order.ticker,
    book: order.book,
    price,
    qty: size,
    // Nobody said which. The fee is the one that was charged, either way.
    maker: false,
    fee: fees,
    ts: order.updatedTs,
  })
  return more === 0
    ? [part(1, low, qty, fee)]
    : [part(1, low + 1, more, fee), part(2, low, qty - more, 0)]
}

/**
 * What each run has traded on each market, by market and then by run: a position
 * made of the fills of its own orders alone. Together the runs of a market hold
 * what the account holds. A market is taken out once its result is counted.
 *
 * So a run gets the result of what it bought, whichever run is on by then. When a
 * later run sells what an earlier one bought, the later one gets the price of its
 * sale and the earlier one the result, as in the trade record: a contract and its
 * opposite pay one dollar together, so the two add up to what the account made.
 *
 * The account replays the fills of a market in the order in which they traded. A
 * share takes them as they are heard. When one comes late, the profit that a run
 * shows can differ by some cents until it holds nothing there. Limits and stops use
 * the account.
 */
export type Shares = Readonly<
  Record<string, Readonly<Record<string, Position>>>
>

/** What a fill or a result brought one run, after fees, and the fees in it. */
export interface RunGain {
  runId: string
  pnl: number
  fees: number
}

const gainOf = (runId: string, before: Position, after: Position): RunGain => {
  const fees = after.fees - before.fees
  return { runId, pnl: after.realized - before.realized - fees, fees }
}

/** Counts a fill to the run that sent its order. `result` is the market's, when that is booked already. */
export function shareFill(
  shares: Shares,
  runId: string,
  fill: Fill,
  result: Ending | undefined
): { shares: Shares; gain: RunGain } {
  const runs = shares[fill.ticker]
  const before = runs?.[runId] ?? flatPosition(fill.ticker)
  const traded = applyFill(before, fill)
  if (result !== undefined)
    return {
      shares,
      gain: gainOf(runId, before, settlePosition(traded, result)),
    }
  return {
    shares: { ...shares, [fill.ticker]: { ...runs, [runId]: traded } },
    gain: gainOf(runId, before, traded),
  }
}

/** Counts the result of a market to every run that traded there. */
export function shareResult(
  shares: Shares,
  ticker: string,
  result: Ending
): { shares: Shares; gains: RunGain[] } {
  const { [ticker]: runs = {}, ...rest } = shares
  return {
    shares: rest,
    gains: Object.entries(runs).map(([runId, position]) =>
      gainOf(runId, position, settlePosition(position, result))
    ),
  }
}

/** Contracts of the bot's orders that no fill reached the books for, below zero for sold ones, and the YES price that they traded at. */
export interface Unbooked {
  qty: Qty
  price: Price
}

/**
 * The bot's own part of a difference between what the exchange holds on a market
 * and what the books hold. The exchange's totals of the bot's orders say how much
 * they traded, bought less sold. What the shares lack of that is the bot's, and the
 * rest of the difference is a person's trade by hand. An order that the owner
 * cleared may have traded all of it: nobody knows what became of it. Null when the
 * bot's orders explain nothing.
 *
 * @param difference What the exchange holds, less what the books hold.
 * @param cleared The ids of the orders that the owner cleared.
 */
export function unbookedPart(
  { ledger, shares }: { ledger: OrderLedger; shares: Shares },
  ticker: string,
  difference: Qty,
  cleared: ReadonlySet<string>
): Unbooked | null {
  const orders = Object.values(ledger)
    .map(({ order }) => order)
    .filter((order) => order.ticker === ticker)
  const traded = orders.reduce(
    (sum, { book, clientId, qty, filledQty }) =>
      sum +
      (book === "bid" ? 1 : -1) * (cleared.has(clientId) ? qty : filledQty),
    0
  )
  const own = Object.values(shares[ticker] ?? {})
  const known = own.reduce((sum, { qty }) => sum + qty, 0)
  const missing = traded - known
  if (missing * difference <= 0) return null
  const book = difference > 0 ? "bid" : "ask"
  const last = orders.findLast((order) => order.book === book)
  // Without such an order a fill was booked after all that this function had counted before. It goes back at what it cost.
  const each = Math.round(
    own.reduce((sum, { cost }) => sum + cost, 0) / Math.max(1, Math.abs(known))
  )
  const qty = Math.min(Math.abs(missing), Math.abs(difference))
  return {
    qty: difference > 0 ? qty : -qty,
    price: last
      ? Math.round(last.avgPrice ?? last.price)
      : known > 0
        ? each
        : PRICE_ONE - each,
  }
}

/** A run's own contracts with some that its orders traded and no fill reached the books for. Their fee is not known, so none is booked. */
export const withUnbooked = (
  shares: Shares,
  runId: string,
  ticker: string,
  { qty, price }: Unbooked
): Shares => ({
  ...shares,
  [ticker]: {
    ...shares[ticker],
    [runId]: applyFill(shares[ticker]?.[runId] ?? flatPosition(ticker), {
      book: qty > 0 ? "bid" : "ask",
      price,
      qty: Math.abs(qty),
      fee: 0,
    }),
  },
})

/** The markets on which some run still waits for a result, also when the runs together hold nothing. */
export const sharedMarkets = (shares: Shares): string[] =>
  Object.entries(shares).flatMap(([ticker, runs]) =>
    Object.values(runs).some(({ qty }) => qty !== 0) ? [ticker] : []
  )

/**
 * The books of a new run. What is held stays, and so does what today has
 * brought so far, so that the loss of a day counts across runs: a run that
 * starts after a loss on the same day starts that far below its best point.
 * Earlier days and the fees start over: they belong to earlier runs.
 */
export function newRunAccount(account: Account, now: number): Account {
  const today = pnlOnDay(account, now)
  const fresh = openAccount(account.cash, {
    positions: account.positions,
    days: today === 0 ? {} : { [newYorkDay(now)]: today },
    fees: 0,
  })
  // What was counted stays counted: a trade or a result that is reported again changes nothing.
  const { results, settled, trades, fillIds } = account
  return { ...fresh, results, settled, trades, fillIds }
}

/**
 * The same books with the cash that the exchange shows. Money that was paid in
 * or taken out is no profit and no loss: what was booked stays, what is held
 * stays at its cost, and the sum that the books started from moves.
 */
export function withCash(account: Account, cash: number): Account {
  const { days, fees, peak, positions } = account
  // Only what is still held was paid for out of the cash. A market with its result has been paid out.
  const held = Object.fromEntries(
    openPositions(account).map((position) => [position.ticker, position])
  )
  const fresh = openAccount(cash, { days, fees, peak, positions: held })
  const { results, settled, trades, fillIds } = account
  return { ...fresh, positions, results, settled, trades, fillIds }
}

/**
 * What the bot's own orders made of a trade or a result that the account has just
 * booked, after fees, on a market where a person has a part. Null where nobody but
 * the bot has one: then all that the account booked is the bot's.
 *
 * The gains of the runs do not add up to it at that moment. A run that sells what an
 * earlier one bought gets the price of its sale, and the earlier one the result,
 * while the account books what the two made together at the sale.
 *
 * Not exact where a run buys again after it netted contracts of another run:
 * `together` pairs at the average cost of each run, not in the order of the trades.
 * A day can then hold more or less than the trade made. At the result the days of the
 * market add up again, unless the person came only after such a purchase.
 *
 * @param byHand The markets on which the books have taken a person's trades. Such a trade can leave the contracts as they were and change their cost.
 * @param held What the bot's orders held there before it, and `booked` what they are with it, with what it made still in them.
 */
export function ownOfBooked(
  { before, after }: { before: Account; after: Account },
  byHand: Readonly<Record<string, Qty>>,
  { ticker, before: held, after: left }: OwnChange,
  booked: Position
): Micros | null {
  const qtyIn = (account: Account) => account.positions[ticker]?.qty ?? 0
  const isBotsAlone =
    byHand[ticker] === undefined &&
    qtyIn(before) === held.qty &&
    qtyIn(after) === left.qty
  return isBotsAlone
    ? null
    : booked.realized - booked.fees - (held.realized - held.fees)
}

/**
 * The books with a trade or a result in them, and of its profit only what the bot's
 * orders made. A person traded by hand on a market that the bot follows, and the
 * books booked what the account holds there. The person's part is neither profit nor
 * loss of the strategy, so it goes to the sum that the books started from. The cash
 * stays what it is.
 *
 * No day has any of it: the days are those from before, with the bot's part on the day
 * of the trade or the result. That is not always the day on which the bot hears of it.
 *
 * @param before The books before that booking.
 * @param own What the bot's orders made of it, after fees.
 * @param ts When the trade or the result was.
 */
export function withoutHandProfit(
  account: Account,
  before: Account,
  own: number,
  ts: number
): Account {
  const day = newYorkDay(ts)
  const days = { ...before.days, [day]: (before.days[day] ?? 0) + own }
  const booked = Object.values(days).reduce((sum, one) => sum + one, 0)
  return {
    ...account,
    start: account.start + totalPnl(account) - booked,
    days,
    peak: Math.max(before.peak, booked),
  }
}

/**
 * The books without the markets that are long over. Their profit stays in the
 * days it was booked on. `fillIds` are the fills of those markets.
 */
export function forgetMarkets(
  account: Account,
  tickers: ReadonlySet<string>,
  fillIds: ReadonlySet<string>
): Account {
  const without = <T>(by: Readonly<Record<string, T>>): Record<string, T> =>
    Object.fromEntries(
      Object.entries(by).filter(([ticker]) => !tickers.has(ticker))
    )
  // A market with something open is never forgotten, whoever asks.
  const held = openPositions(account).some(({ ticker }) => tickers.has(ticker))
  if (held)
    throw new Error("A market with an open position cannot be forgotten.")
  return {
    ...account,
    positions: without(account.positions),
    results: without(account.results),
    settled: without(account.settled),
    // An older version leaves the fills of a market behind when it forgets the rest.
    trades: Object.fromEntries(
      Object.entries(without(account.trades ?? {})).filter(
        ([ticker]) => account.positions[ticker]
      )
    ),
    fillIds: account.fillIds.filter((id) => !fillIds.has(id)),
  }
}

/**
 * The books with what the exchange holds on one market, at the cost the exchange
 * names. Nobody knows the trades in between, so no profit and no fee is booked
 * for them: what the market has made so far stays, and the cash moves by the
 * cost alone. The cash itself is put right from the exchange's once nothing is
 * open.
 */
export function withPosition(
  account: Account,
  theirs: Pick<Position, "ticker" | "qty" | "cost">
): Account {
  const { ticker, qty } = theirs
  const mine = account.positions[ticker] ?? flatPosition(ticker)
  // A contract costs a dollar at most, and nothing held costs nothing.
  const most = Math.abs(qty) * PRICE_ONE
  const cost = qty === 0 ? 0 : Math.min(most, Math.max(0, theirs.cost))
  const position: Position = { ...mine, qty, cost }
  return {
    ...account,
    cash: account.cash - (cost - mine.cost),
    positions: { ...account.positions, [ticker]: position },
    // The market starts over from here: the fills before do not lead to this position.
    trades: { ...account.trades, [ticker]: { base: position, fills: [] } },
  }
}

/** What the exchange holds on a market where the books hold something else. Flat where it holds nothing. */
export function differences(
  account: Account,
  theirs: readonly Position[],
  tickers: Iterable<string>
): Position[] {
  const held = new Map(theirs.map((position) => [position.ticker, position]))
  return [...tickers].flatMap((ticker) => {
    const other = held.get(ticker) ?? flatPosition(ticker)
    return (account.positions[ticker]?.qty ?? 0) === other.qty ? [] : [other]
  })
}

/** How many prices of each side of the book a signal line keeps. */
const LEVELS_KEPT = 5

export const seenBook = ({ ts, bids, asks }: Book): SeenBook => ({
  ts,
  bids: bids.slice(0, LEVELS_KEPT).map(({ price, qty }) => [price, qty]),
  asks: asks.slice(0, LEVELS_KEPT).map(({ price, qty }) => [price, qty]),
})

/** How far below the best bid a sale may go when the bot was told to sell what it holds. The same as the rule engine allows itself. */
const EXIT_SLIPPAGE = 5 * CENT

/**
 * The order that sells everything held on one market, right now or not at all.
 * Null when nobody bids. It can only close: the exchange caps it at what is held.
 */
export function flattenRequest(
  runId: string,
  view: Pick<MarketView, "spec" | "bid" | "ask" | "ts">,
  position: Position
): OrderRequest | null {
  if (position.qty === 0) return null
  const side = position.qty > 0 ? "yes" : "no"
  const bid = bestBid(side, view)
  if (bid === null) return null
  const limit = onGrid(side, Math.max(1, bid - EXIT_SLIPPAGE), "up", view)
  if (limit === null) return null
  return {
    // One a second at most, and the same one again if the same second is tried twice.
    clientId: newClientId(
      `${runId}x`,
      view.spec.ticker,
      Math.floor(view.ts / 1_000)
    ),
    ticker: view.spec.ticker,
    book: side === "yes" ? "ask" : "bid",
    price: onYesScale(side, limit),
    qty: Math.abs(position.qty),
    tif: "ioc",
    postOnly: false,
    reduceOnly: true,
    expiresTs: null,
    reason: "The bot was stopped and sells what it holds.",
  }
}

/**
 * The first market on which the exchange holds something else than the books
 * say, as one sentence. Null when they agree on every market in `tickers`.
 */
export function positionMismatch(
  account: Account,
  theirs: readonly Position[],
  tickers: Iterable<string>
): string | null {
  const held = new Map(theirs.map(({ ticker, qty }) => [ticker, qty]))
  for (const ticker of tickers) {
    const own = account.positions[ticker]?.qty ?? 0
    const other = held.get(ticker) ?? 0
    if (own !== other)
      return `On ${ticker} the exchange shows ${contractsText(other)} contracts and the bot's books show ${contractsText(own)}.`
  }
  return null
}
