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
import { cashChange, feePerContract, tradeFee } from "../fees"
import type { Liquidity } from "../fees"
import { paidFor } from "../market"
import type { Ending, FeeSchedule } from "../market"
import type { BookSide, Fill, Order, Position } from "../orders"
import { newYorkDay } from "../time"
import { PRICE_ONE } from "../units"
import type { Micros, Price, Qty } from "../units"

/** What the Bitcoin series charge: 7% of price × (1 − price) for an order that trades at once. */
export const STANDARD_FEES: FeeSchedule = { kind: "quadratic", multiplier: 1 }

/**
 * What the market with this ticker charges. Kalshi can change it at any time, for a
 * series or for one event. Undefined for a market that nobody knows: the orders on it
 * are counted with the usual fees.
 */
export type FeesOf = (ticker: string) => FeeSchedule | undefined

/**
 * Room for rounding. Every fill can cost up to a hundredth of a cent more than
 * its fee, so one cent covers an order that is filled in a hundred pieces.
 */
export const ROUNDING: Micros = 10_000

/** The same for one fill. */
const ROUNDING_OF_A_FILL: Micros = 100

/**
 * The room that an order of `open` needs. A fill is a hundredth of a contract at
 * least, so an order for less than one contract has fewer than a hundred of them.
 * A whole cent for it would keep an account of a cent from trading at all.
 */
const roomFor = (open: Qty): Micros =>
  Math.min(ROUNDING, open * ROUNDING_OF_A_FILL)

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

/** The most that rounding takes from one fill, or gives back with it: a hundredth of a cent of the balance and a millionth of a dollar of the fee. */
const MOST_ROUNDED: Micros = 101

/**
 * How much of a fill's fee is rounding. In micro-dollars, and no whole number. On an
 * order of a hundredth of a contract it is up to a cent for each contract, which says
 * nothing about the price or the odds. Below zero for a fill with which Kalshi gives
 * back what it had rounded away on earlier fills of the order.
 *
 * What is more than rounding can take is a fee that the market charges and that
 * `schedule` does not know yet. That part is no rounding.
 */
export function roundingIn(
  { price, qty, maker, fee }: Pick<Fill, "price" | "qty" | "maker" | "fee">,
  schedule: FeeSchedule
): number {
  const exact = feePerContract(price, schedule, maker ? "maker" : "taker") * qty
  return Math.min(MOST_ROUNDED, Math.max(-MOST_ROUNDED, fee - exact))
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

/**
 * The position after the result: a winning contract pays one dollar, the other side
 * nothing. When the exchange settled at a value in between, a YES contract pays that
 * value and a NO contract one dollar less it. There is no fee.
 */
export function settlePosition(position: Position, result: Ending): Position {
  const side = position.qty > 0 ? "yes" : "no"
  const payout = Math.abs(position.qty) * paidFor(side, result)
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
  readonly results: Readonly<Record<string, Ending>>
  /** What each market held when its result was booked, and when that was. A fill that is reported later starts from there. */
  readonly settled: Readonly<Record<string, SettledMarket>>
  /** By market: the fills that made its position. Books that were saved before these were kept do not have them. */
  readonly trades?: Readonly<Record<string, MarketTrades>>
  readonly fees: Micros
  /** Profit after fees on each New York day. A trade counts on the day it traded, a result on the day it was booked. */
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
    trades: {},
    fees: carried.fees ?? 0,
    days,
    // Without a best point from before, it is the start or where the books stand now.
    peak: carried.peak ?? Math.max(0, booked),
    fillIds: [],
  }
}

/** The order of trading. Ids tell fills of one moment apart, and of two numbered ids the shorter one is the lower number. */
const byTrading = (a: KeptFill, b: KeptFill): number =>
  a.ts - b.ts ||
  a.id.length - b.id.length ||
  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** Plays the fills of one market, and then its result if there is one. */
function play(
  { base, fills }: MarketTrades,
  result: Ending | undefined,
  resultTs: number
): { held: Position; after: Position; days: ReadonlyMap<string, Micros> } {
  const days = new Map<string, Micros>()
  const step = (from: Position, to: Position, ts: number): Position => {
    const day = newYorkDay(ts)
    days.set(day, (days.get(day) ?? 0) + netOf(to) - netOf(from))
    return to
  }
  const held = fills.reduce(
    (position, fill) => step(position, applyFill(position, fill), fill.ts),
    base
  )
  const after = result
    ? step(held, settlePosition(held, result), resultTs)
    : held
  return { held, after, days }
}

const netOf = ({ realized, fees }: Position): Micros => realized - fees

const isSamePosition = (a: Position, b: Position): boolean =>
  a.qty === b.qty &&
  a.cost === b.cost &&
  a.realized === b.realized &&
  a.fees === b.fees

/**
 * The kept fills of a market. Without them, or when they do not lead to the position
 * in the books, an older version kept these books. Then the position is where the
 * market starts, and only the fills from now on can be put in order.
 */
function tradesOf(account: Account, ticker: string): MarketTrades {
  const position = account.positions[ticker] ?? flatPosition(ticker)
  const result = account.results[ticker]
  const settled = account.settled[ticker]
  const held = result
    ? { ...position, qty: settled?.qty ?? 0, cost: settled?.cost ?? 0 }
    : position
  const kept = account.trades?.[ticker]
  if (kept) {
    const played = play(kept, result, settled?.ts ?? 0)
    if (
      isSamePosition(played.after, position) &&
      played.held.qty === held.qty &&
      played.held.cost === held.cost
    )
      return kept
  }
  const paid = result
    ? settlePosition(held, result).realized - held.realized
    : 0
  return { base: { ...held, realized: held.realized - paid }, fills: [] }
}

/**
 * Books a trade. Fills can be reported in another order than they traded, also after
 * the result of their market. What a sale made depends on what was held at that
 * moment, so the fills of the market are played again in the order they traded. The
 * profit of every day is then the same, in whatever order the fills were heard of.
 */
export function recordFill(account: Account, fill: Fill): Account {
  if (account.fillIds.includes(fill.id)) return account
  const { id, ts, book, price, qty, fee, ticker } = fill
  const result = account.results[ticker]
  const resultTs = account.settled[ticker]?.ts ?? ts
  const known = tradesOf(account, ticker)
  const next: MarketTrades = {
    base: known.base,
    fills: [...known.fills, { id, ts, book, price, qty, fee }].sort(byTrading),
  }
  const before = play(known, result, resultTs)
  const now = play(next, result, resultTs)

  const days = { ...account.days }
  for (const [day, profit] of now.days) {
    const change = profit - (before.days.get(day) ?? 0)
    // A day that a new run has left behind comes back only when its profit changes.
    if (change !== 0 || day === newYorkDay(ts))
      days[day] = (days[day] ?? 0) + change
  }
  const profit = netOf(now.after) - netOf(before.after)
  return {
    ...account,
    cash: account.cash + profit - (now.after.cost - before.after.cost),
    positions: { ...account.positions, [ticker]: now.after },
    settled: result
      ? {
          ...account.settled,
          [ticker]: { ts: resultTs, qty: now.held.qty, cost: now.held.cost },
        }
      : account.settled,
    trades: { ...account.trades, [ticker]: next },
    fees: account.fees + fee,
    days,
    peak: Math.max(account.peak, sum(Object.values(days))),
    fillIds: [...account.fillIds, id],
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
  result: Ending,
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
  const after = settlePosition(before, result)
  const profit = netOf(after) - netOf(before)
  const day = newYorkDay(ts)
  const days = { ...account.days, [day]: (account.days[day] ?? 0) + profit }
  return {
    ...account,
    cash: account.cash + profit + before.cost,
    positions: { ...account.positions, [ticker]: after },
    results,
    settled,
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
 *
 * @param fees What this market charges.
 */
export function marketRisk(
  position: Pick<Position, "qty" | "cost">,
  orders: readonly Omit<RiskOrder, "ticker">[],
  fees: FeeSchedule
): Micros {
  const counted = worstCase(position, whatCanTrade(position.qty, orders), fees)
  if (!orders.some(({ reduceOnly }) => reduceOnly === true)) return counted
  // An order that only closes never counts for more than one that can also open.
  // Counted in parts it would now and then, by a fee that is rounded up twice.
  const plain = orders.map((order) => ({ ...order, reduceOnly: false }))
  return Math.min(counted, worstCase(position, whatCanTrade(0, plain), fees))
}

/** The worse of the two results, with every part filled that would hurt in it. */
function worstCase(
  position: Pick<Position, "qty" | "cost">,
  parts: readonly OpenPart[],
  fees: FeeSchedule
): Micros {
  let ifYes = position.cost - Math.max(0, position.qty) * PRICE_ONE
  let ifNo = position.cost - Math.max(0, -position.qty) * PRICE_ONE
  for (const part of parts) {
    const { book, price, open, after } = part
    const fee = (at: Price): Micros =>
      tradeFee(at, open, fees, "taker") + roomFor(open)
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

/** The most that everything open can still lose, each market at the fees that it charges. */
export function totalRisk(
  positions: readonly Position[],
  orders: readonly RiskOrder[],
  feesOf: FeesOf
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
        orders.filter((order) => order.ticker === ticker),
        feesOf(ticker) ?? STANDARD_FEES
      )
    )
  )
}

/**
 * The cash that a new order may still put at risk. Open orders hold the rest. What is
 * held takes nothing from it: that was paid when it was bought. Below zero when the
 * open orders can cost more than the cash that is there.
 *
 * @param atRisk The most that everything open can still lose: `totalRisk`.
 */
export const freeCash = (account: Account, atRisk: Micros): Micros =>
  account.cash + sum(openPositions(account).map(({ cost }) => cost)) - atRisk
