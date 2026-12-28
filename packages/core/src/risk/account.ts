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

/** Plain data, so it can be saved as it is and picked up after a restart. */
export interface Account {
  /** Cash at the start, with open positions counted at cost. */
  readonly start: Micros
  readonly cash: Micros
  /** Every market traded so far, by ticker. Finished ones stay, with nothing open. */
  readonly positions: Readonly<Record<string, Position>>
  readonly results: Readonly<Record<string, Side>>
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
    fees: carried.fees ?? 0,
    days,
    // Without a best point from before, it is the start or where the books stand now.
    peak: carried.peak ?? Math.max(0, booked),
    fillIds: [],
  }
}

export function recordFill(account: Account, fill: Fill): Account {
  if (account.fillIds.includes(fill.id)) return account
  const before = account.positions[fill.ticker] ?? flatPosition(fill.ticker)
  const traded = applyFill(before, fill)
  // A fill can be reported after the result. Then it settles on the spot.
  const result = account.results[fill.ticker]
  const after = result ? settlePosition(traded, result) : traded
  return {
    ...book(account, before, after, fill.ts),
    fillIds: [...account.fillIds, fill.id],
  }
}

/** Pays out a market. Call it once the result is final: a second, different result is ignored. */
export function recordResult(
  account: Account,
  ticker: string,
  result: Side,
  ts: number
): Account {
  if (account.results[ticker]) return account
  const results = { ...account.results, [ticker]: result }
  const before = account.positions[ticker]
  if (!before) return { ...account, results }
  return {
    ...book(account, before, settlePosition(before, result), ts),
    results,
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

/** An order that may still trade, as far as risk is concerned. */
export type RiskOrder = Pick<
  Order,
  "ticker" | "book" | "price" | "qty" | "filledQty"
>

/**
 * The most one market can still lose from here: the worse of the two results,
 * with every open order filled that would hurt in it. Every order is counted at
 * the full fee, although a waiting order usually pays none.
 */
export function marketRisk(
  position: Pick<Position, "qty" | "cost">,
  orders: readonly Omit<RiskOrder, "ticker">[]
): Micros {
  let ifYes = position.cost - Math.max(0, position.qty) * PRICE_ONE
  let ifNo = position.cost - Math.max(0, -position.qty) * PRICE_ONE
  for (const order of orders) {
    const open = order.qty - order.filledQty
    if (open <= 0) continue
    const fee = tradeFee(order.price, open, STANDARD_FEES, "taker") + ROUNDING
    // A bid loses its price when NO wins and gains the rest when YES does. An offer is the mirror image.
    const sign = order.book === "bid" ? 1 : -1
    ifNo += Math.max(0, sign * order.price * open + fee)
    ifYes += Math.max(0, sign * (order.price - PRICE_ONE) * open + fee)
  }
  return Math.max(0, ifYes, ifNo)
}

/** The most that everything open could still lose. A certain gain in one market never hides a loss in another. */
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
