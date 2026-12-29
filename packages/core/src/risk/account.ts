/**
 * The books of one run: cash, positions, profit and what could still be lost.
 *
 * They are built only from fills and results, in whole millionths of a dollar, so
 *
 *   cash = start + realized profit - fees - cost of what is open
 *
 * holds exactly at every moment. Fees come from the fill itself: Kalshi carries
 * rounding from one fill of an order to the next, so they are recorded, not
 * worked out again.
 */
import { cashChange, tradeFee } from "../fees"
import type { Liquidity } from "../fees"
import type { FeeSchedule, Side } from "../market"
import type { BookSide, Fill, Order, Position } from "../orders"
import { newYorkDay } from "../time"
import { PRICE_ONE } from "../units"
import type { Micros, Price, Qty } from "../units"

/** What the Bitcoin series charge: 7% of price × (1 − price) for an order that trades at once. */
export const STANDARD_FEES: FeeSchedule = { kind: "quadratic", multiplier: 1 }

/**
 * Room for rounding. Every fill can cost up to a hundredth of a cent more than
 * its fee, so one cent covers an order that is filled in a hundred pieces.
 */
const ROUNDING: Micros = 10_000

export const flatPosition = (ticker: string): Position => ({
  ticker,
  qty: 0,
  cost: 0,
  realized: 0,
  fees: 0,
})

/**
 * The fee of one fill plus the sliver lost when the balance is rounded down.
 * With both in one number, price × size and this fee explain every change in cash.
 */
export function feeOnFill(
  book: BookSide,
  price: Price,
  qty: Qty,
  schedule: FeeSchedule,
  liquidity: Liquidity
): Micros {
  const direction = book === "bid" ? -1 : 1
  const fee = tradeFee(price, qty, schedule, liquidity)
  return direction * price * qty - cashChange(price, qty, fee, direction)
}

/** What `part` of `held` contracts cost, rounded down. Done in two steps, so that no number gets too large to be exact. */
function costOf(part: Qty, { qty, cost }: Position): Micros {
  const held = Math.abs(qty)
  if (part === held) return cost
  const each = Math.floor(cost / held)
  return each * part + Math.floor(((cost - each * held) * part) / held)
}

/** The position after one more trade. Opposite contracts close first, at their average cost. */
export function applyFill(
  position: Position,
  fill: Pick<Fill, "book" | "price" | "qty" | "fee">
): Position {
  const change = fill.book === "bid" ? fill.qty : -fill.qty
  const held = Math.abs(position.qty)
  const closing = position.qty * change < 0 ? Math.min(held, fill.qty) : 0
  // Rounding stays with the contracts that are left, so not one millionth goes missing.
  const released = costOf(closing, position)
  const received =
    closing * (position.qty > 0 ? fill.price : PRICE_ONE - fill.price)
  const paid =
    (fill.qty - closing) *
    (fill.book === "bid" ? fill.price : PRICE_ONE - fill.price)
  return {
    ticker: position.ticker,
    qty: position.qty + change,
    cost: position.cost - released + paid,
    realized: position.realized + received - released,
    fees: position.fees + fill.fee,
  }
}

/** The position after the result: a winning contract pays one dollar, the other side nothing. There is no fee. */
export function settlePosition(position: Position, result: Side): Position {
  const won = result === "yes" ? position.qty > 0 : position.qty < 0
  const payout = won ? Math.abs(position.qty) * PRICE_ONE : 0
  return {
    ...position,
    qty: 0,
    cost: 0,
    realized: position.realized + payout - position.cost,
  }
}

/** A market at the moment its result was booked. */
export interface SettledMarket {
  readonly ts: number
  /** The contracts that the result paid out, and what they had cost. */
  readonly qty: Qty
  readonly cost: Micros
}

/** A fill as the books keep it: what is needed to play it again in its place. */
export type KeptFill = Pick<
  Fill,
  "id" | "ts" | "book" | "price" | "qty" | "fee"
>

/** What one market went through before its result. */
export interface MarketTrades {
  /** What was held before the first of these fills. */
  readonly base: Position
  /** In the order they traded, which is not always the order they were reported. */
  readonly fills: readonly KeptFill[]
}

/** Plain data, so it can be saved as it is and picked up after a restart. */
export interface Account {
  /** Cash at the start, with open positions counted at cost. */
  readonly start: Micros
  readonly cash: Micros
  /** Every market traded so far, by ticker. Finished ones stay, with nothing open. */
  readonly positions: Readonly<Record<string, Position>>
  readonly results: Readonly<Record<string, Side>>
  /** What each market held when its result was booked, and when that was. A fill that is reported later starts from there. */
  readonly settled: Readonly<Record<string, SettledMarket>>
  /** By market: the fills that made its position. Books that were saved before these were kept do not have them. */
  readonly trades?: Readonly<Record<string, MarketTrades>>
  readonly fees: Micros
  /** Profit after fees booked on each New York day. */
  readonly days: Readonly<Record<string, Micros>>
  /** The best point: the most that the profit after fees has been since the books were opened. It starts at zero and never goes down. */
  readonly peak: Micros
  /** Fills already counted. The same one reported again changes nothing. */
  readonly fillIds: readonly string[]
}

/**
 * Opens the books. Pass what is known from before, so that a loss made earlier today
 * still counts, and so does the way down from the best point.
 */
export function openAccount(
  cash: Micros,
  carried: Partial<Pick<Account, "positions" | "days" | "fees" | "peak">> = {}
): Account {
  const positions = carried.positions ?? {}
  const days = carried.days ?? {}
  const booked = sum(Object.values(days))
  return {
    start:
      cash +
      sum(Object.values(positions).map((position) => position.cost)) -
      booked,
    cash,
    positions,
    results: {},
    settled: {},
    fees: carried.fees ?? 0,
    days,
    // Without a best point from before, it is the start or where the books stand now.
    peak: carried.peak ?? Math.max(0, booked),
    fillIds: [],
  }
}

export function recordFill(account: Account, fill: Fill): Account {
  if (account.fillIds.includes(fill.id)) return account
  const fillIds = [...account.fillIds, fill.id]
  const before = account.positions[fill.ticker] ?? flatPosition(fill.ticker)
  const result = account.results[fill.ticker]
  if (!result) {
    const after = applyFill(before, fill)
    return { ...book(account, before, after, fill.ts), fillIds }
  }

  // The fill is reported after the result, but it traded before it. So the books are
  // put the way they would be if it had come in time: the trade counts on its own day,
  // and what the result paid changes on the day of the result.
  const then = account.settled[fill.ticker] ?? { ts: fill.ts, qty: 0, cost: 0 }
  const held = { ...before, qty: then.qty, cost: then.cost }
  const traded = applyFill(held, fill)
  const paid = (position: Position): Micros =>
    settlePosition(position, result).realized - position.realized
  const afterTrade: Position = {
    ...before,
    realized: before.realized + traded.realized - held.realized,
    fees: traded.fees,
  }
  const afterResult: Position = {
    ...afterTrade,
    realized: afterTrade.realized + paid(traded) - paid(held),
  }
  const corrected = book(
    book(account, before, afterTrade, fill.ts),
    afterTrade,
    afterResult,
    then.ts
  )
  return {
    ...corrected,
    // The books never stood where they were between these two steps.
    peak: Math.max(account.peak, totalPnl(corrected)),
    settled: {
      ...account.settled,
      [fill.ticker]: { ts: then.ts, qty: traded.qty, cost: traded.cost },
    },
    fillIds,
  }
}

/**
 * Pays out a market. Call it once the result is final: a second, different result is
 * ignored. Call it after the last fill of the market is in, which `canSettle` of the
 * order machine tells. A fill that is reported later still ends up in the right place,
 * but until then the books are off, and the best point may keep what it saw.
 */
export function recordResult(
  account: Account,
  ticker: string,
  result: Side,
  ts: number
): Account {
  if (account.results[ticker]) return account
  const before = account.positions[ticker]
  const results = { ...account.results, [ticker]: result }
  const settled = {
    ...account.settled,
    [ticker]: { ts, qty: before?.qty ?? 0, cost: before?.cost ?? 0 },
  }
  if (!before) return { ...account, results, settled }
  return {
    ...book(account, before, settlePosition(before, result), ts),
    results,
    settled,
  }
}

function book(
  account: Account,
  before: Position,
  after: Position,
  ts: number
): Account {
  const fees = after.fees - before.fees
  const profit = after.realized - before.realized - fees
  const day = newYorkDay(ts)
  const days = { ...account.days, [day]: (account.days[day] ?? 0) + profit }
  return {
    ...account,
    cash: account.cash + profit - (after.cost - before.cost),
    positions: { ...account.positions, [after.ticker]: after },
    fees: account.fees + fees,
    days,
    peak: Math.max(account.peak, sum(Object.values(days))),
  }
}

const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0)

/** Profit after fees since the books were opened. Open positions count once they are closed or settled. */
export const totalPnl = (account: Account): Micros =>
  sum(Object.values(account.days))

/** How far the profit after fees is below its best point. Zero at the best point itself. */
export const drawdown = (account: Account): Micros =>
  account.peak - totalPnl(account)

/** Profit after fees booked on the New York day that contains `ts`. It starts at zero at midnight. */
export const pnlOnDay = (account: Account, ts: number): Micros =>
  account.days[newYorkDay(ts)] ?? 0

export const openPositions = (account: Account): Position[] =>
  Object.values(account.positions).filter((position) => position.qty !== 0)

/**
 * An order that may still trade, as far as risk is concerned. One that does not say
 * whether it only closes counts as one that can open a position.
 */
export type RiskOrder = Pick<
  Order,
  "ticker" | "book" | "price" | "qty" | "filledQty"
> &
  Partial<Pick<OpenOrder, "reduceOnly" | "mayHaveClosed">>

/** An order as the limits get to see it. */
export type OpenOrder = Order & {
  /**
   * For an order that only closes: contracts that other orders have traded in its
   * direction since it went out. News can come out of order, so it may have traded
   * before them, when there was that much more to close than the books show now.
   * The order machine keeps count.
   */
  readonly mayHaveClosed?: Qty
}

/**
 * The most one market can still lose from here: the worse of the two results,
 * with every open order filled that would hurt in it. Every order is counted at
 * the full fee, although a waiting order usually pays none.
 */
export function marketRisk(
  position: Pick<Position, "qty" | "cost">,
  orders: readonly Omit<RiskOrder, "ticker">[]
): Micros {
  const counted = worstCase(position, whatCanTrade(position.qty, orders))
  if (!orders.some(({ reduceOnly }) => reduceOnly === true)) return counted
  // An order that only closes never counts for more than one that can also open.
  // Counted in parts it would now and then, by a fee that is rounded up twice.
  const plain = orders.map((order) => ({ ...order, reduceOnly: false }))
  return Math.min(counted, worstCase(position, whatCanTrade(0, plain)))
}

/** The worse of the two results, with every part filled that would hurt in it. */
function worstCase(
  position: Pick<Position, "qty" | "cost">,
  parts: readonly OpenPart[]
): Micros {
  let ifYes = position.cost - Math.max(0, position.qty) * PRICE_ONE
  let ifNo = position.cost - Math.max(0, -position.qty) * PRICE_ONE
  for (const part of parts) {
    const { book, price, open, after } = part
    const fee = (at: Price): Micros =>
      tradeFee(at, open, STANDARD_FEES, "taker") + ROUNDING
    const sign = book === "bid" ? 1 : -1
    if (after === null) {
      // A bid loses its price when NO wins and gains the rest when YES does. An offer is the mirror image.
      ifNo += Math.max(0, sign * price * open + fee(price))
      ifYes += Math.max(0, sign * (price - PRICE_ONE) * open + fee(price))
      continue
    }
    // Bought and sold again, or sold and bought back: what is lost is the difference
    // and both fees. The first of the two trades alone is counted with its own order.
    const loss = Math.max(
      0,
      sign * (price - after) * open + fee(price) + fee(after)
    )
    if (book === "bid") ifNo += loss
    else ifYes += loss
  }
  return Math.max(0, ifYes, ifNo)
}

/** A part of an order that can still trade. */
interface OpenPart {
  book: BookSide
  price: Price
  open: Qty
  /**
   * For a part that only closes, and has nothing to close yet: the price of the
   * order on the other side that has to trade first. Null for every other part.
   */
  after: Price | null
}

/**
 * What is left of each order, as far as it can still trade.
 *
 * The exchange caps an order that only closes at the position. So all of them
 * together trade no more than what is held, plus what the other orders may still
 * add to it. The ones that would lose the most are counted first: against what is
 * held, then against the other orders, of which the ones come first that leave
 * the most to lose.
 */
function whatCanTrade(
  held: Qty,
  orders: readonly Omit<RiskOrder, "ticker">[]
): OpenPart[] {
  const left = orders
    .map(({ book, price, qty, filledQty, reduceOnly, mayHaveClosed }) => ({
      book,
      price,
      open: qty - filledQty,
      closesOnly: reduceOnly === true,
      mayHaveClosed: mayHaveClosed ?? 0,
    }))
    .filter(({ open }) => open > 0)
  const opening = left.filter(({ closesOnly }) => !closesOnly)
  const parts: OpenPart[] = opening.map(({ book, price, open }) => ({
    book,
    price,
    open,
    after: null,
  }))
  for (const book of ["ask", "bid"] as const) {
    // The cheaper it sells, or the dearer it buys, the more it can lose.
    const worstFirst = (a: { price: Price }, b: { price: Price }): number =>
      book === "ask" ? a.price - b.price : b.price - a.price
    const closing = left
      .filter((order) => order.closesOnly && order.book === book)
      .sort(worstFirst)
    // Offers close what was bought, bids close what was sold. There may have been
    // more of that when they traded than there is now.
    const closable =
      (book === "ask" ? held : -held) +
      Math.max(0, ...closing.map(({ mayHaveClosed }) => mayHaveClosed))
    let own = Math.max(0, closable)
    const others = opening
      .filter((order) => order.book !== book)
      .map(({ price, open }) => ({ price, open }))
      .sort((a, b) => -worstFirst(a, b))
    // A position the other way has to go first, before there is anything for these
    // to close. Orders that only close it can do that, and the rest is up to the others.
    const closers = sum(
      left
        .filter((order) => order.closesOnly && order.book !== book)
        .map(({ open }) => open)
    )
    let wrongWay = Math.max(0, -closable - closers)
    for (const other of others) {
      const part = Math.min(wrongWay, other.open)
      other.open -= part
      wrongWay -= part
    }
    for (const { price, open } of closing) {
      const fromOwn = Math.min(open, own)
      own -= fromOwn
      if (fromOwn > 0) parts.push({ book, price, open: fromOwn, after: null })
      let rest = open - fromOwn
      for (const other of others) {
        const part = Math.min(rest, other.open)
        if (part === 0) continue
        other.open -= part
        rest -= part
        parts.push({ book, price, open: part, after: other.price })
      }
    }
  }
  return parts
}

export function totalRisk(
  positions: readonly Position[],
  orders: readonly RiskOrder[]
): Micros {
  const tickers = new Set([
    ...positions.map((position) => position.ticker),
    ...orders.map((order) => order.ticker),
  ])
  return sum(
    [...tickers].map((ticker) =>
      marketRisk(
        positions.find((position) => position.ticker === ticker) ??
          flatPosition(ticker),
        orders.filter((order) => order.ticker === ticker)
      )
    )
  )
}
