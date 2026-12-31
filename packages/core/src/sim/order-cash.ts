/**
 * How much of an order goes out from an account of a test, once the size is decided: what
 * the largest order and the cash allow, and how much of it sets off what is held.
 *
 * A run (`account.ts`) and a day of it that is traded again in an account of another size
 * (`day-again.ts`) both ask `letOut`, so none of these sums is written down twice. They
 * count as the bot's last check does (`risk/fit.ts`): `apps/bot/src/parity-money.test.ts`.
 */
import { feePerContract, tradeFee } from "../fees"
import type { FeeSchedule, Side } from "../market"
import { stakeOf } from "../money"
import type { OrderRequest, Position } from "../orders"
import { ROUNDING } from "../risk/account"
import { MOST_QTY, PRICE_ONE } from "../units"
import type { Micros, Qty } from "../units"

/**
 * A balance moves in steps of a hundredth of a cent, so a fill can cost that much more
 * than its price and its fee. An order can fill in as many pieces as it has hundredths
 * of a contract. The bot keeps room for all of them, up to `ROUNDING`, and so does the
 * account here, although an order of a backtest fills in one piece.
 */
const ROUNDING_OF_A_FILL: Micros = 100
/** An order that got smaller by no more than this made room for rounding. Neither the bot nor the account here calls it cut. */
const FOR_ROUNDING: Micros = 2 * ROUNDING
/** A size this close below a hundredth of a contract is that hundredth: the sizer counts the same way. */
const NEARLY = 1e-9

/** An order as far as its cost goes. */
export type CashOrder = Pick<OrderRequest, "book" | "price" | "qty">

/** What the side that an order buys pays for one contract. */
export const paidBy = ({
  book,
  price,
}: Pick<CashOrder, "book" | "price">): number =>
  book === "bid" ? price : PRICE_ONE - price

/** The side that an order buys. */
export const sideOf = ({ book }: Pick<CashOrder, "book">): Side =>
  book === "bid" ? "yes" : "no"

/** Whether an order works against what is held, so that it frees money before it costs any. */
export const closes = (
  { book }: Pick<CashOrder, "book">,
  { qty }: Pick<Position, "qty">
): boolean => (book === "ask" ? qty > 0 : qty < 0)

/**
 * How much of an order sets off what is held, after the orders that are out already.
 * The rest opens a position.
 */
function closingOf(
  order: Pick<CashOrder, "book" | "qty">,
  held: Pick<Position, "qty">,
  out: readonly CashOrder[]
): Qty {
  if (!closes(order, held)) return 0
  let left = Math.abs(held.qty)
  for (const { book, qty } of out) if (book === order.book) left -= qty
  return Math.min(order.qty, Math.max(0, left))
}

/**
 * The cash that the orders of one market have to find for one side, as `marketRisk`
 * counts it for the bot. An order counts at its own price, with the fee of one that
 * trades at once, also when it waits, and with room for rounding. A contract that it
 * sets off brings in its dollar, so a side can need less than nothing.
 */
function needsOf(
  side: Side,
  out: readonly CashOrder[],
  { qty: held }: Pick<Position, "qty">,
  fees: FeeSchedule
): Micros {
  let needs = Math.min(0, side === "yes" ? held : -held) * PRICE_ONE
  for (const order of out) {
    if (sideOf(order) !== side) continue
    const { qty } = order
    const paid = paidBy(order)
    needs += paid * qty + tradeFee(paid, qty, fees, "taker")
    needs += Math.min(ROUNDING, qty * ROUNDING_OF_A_FILL)
  }
  return needs
}

/** The cash to set aside for the orders that are out on one market: only one of the two results comes, so it is what the side needs that needs more. */
export const asideFor = (
  out: readonly CashOrder[],
  held: Pick<Position, "qty">,
  fees: FeeSchedule
): Micros =>
  out.length === 0
    ? 0
    : Math.max(
        0,
        needsOf("yes", out, held, fees),
        needsOf("no", out, held, fees)
      )

/**
 * How large an order this much money pays for, counted as in `needsOf`. Not a whole
 * number: the part after the point is money that pays for no other hundredth.
 */
function paidForBy(
  money: Micros,
  order: Pick<CashOrder, "book" | "price">,
  fees: FeeSchedule
): number {
  const paid = paidBy(order)
  const each = paid + feePerContract(paid, fees, "taker")
  return Math.max(
    0,
    (money - ROUNDING) / each,
    money / (each + ROUNDING_OF_A_FILL)
  )
}

/** What the account has where an order wants to go. */
export interface OrderPlace {
  /** What the strategy holds on the contract, and its orders there that can still open a position. */
  own: Pick<Position, "qty">
  ownOut: readonly CashOrder[]
  /** The same for the whole account. */
  held: Pick<Position, "qty">
  out: readonly CashOrder[]
  /** The cash that the orders on other contracts leave. */
  cash: Micros
  /**
   * Whether this is a buy of a rule that buys in turns. Such a buy may turn around what the
   * strategy holds. False for the sale at its stop line (`exit.stopLine`): that only sells.
   */
  inTurns: boolean
  fees: FeeSchedule
}

/** The bounds that the settings of the account put on every order. */
export interface OrderBounds {
  /** The most that an order opens. */
  most: Qty
  minTrade: Micros
}

export interface LetOut {
  /** How much of the order goes out. */
  goes: Qty
  /** How much it was to open for the strategy, and how much of that goes. What only sets off what the strategy holds opens nothing. */
  wanted: Qty
  opens: Qty
  /** What made it smaller: the largest order or the cash. Room for rounding does not count. */
  cut: "capped" | "trimmed" | null
}

/** How much of an order the account lets go out. */
export function letOut(
  order: CashOrder,
  { own, ownOut, held, out, cash, inTurns, fees }: OrderPlace,
  { most, minTrade }: OrderBounds
): LetOut {
  // How much of it sets off what the strategy holds, and how much what the account holds. The
  // second costs no cash. The two differ only where another strategy is on the other side.
  const ending = closingOf(order, own, ownOut)
  const closing = closingOf(order, held, out)
  const freed = Math.min(closing, MOST_QTY)
  // A rule that does not buy in turns only sells what it holds, and no more than the account has left of it.
  if (order.qty <= ending && !inTurns)
    return { goes: freed, wanted: 0, opens: 0, cut: null }
  const asked = order.qty - closing
  const allowed = Math.min(asked, most, MOST_QTY - freed)
  const free = cash - needsOf(sideOf(order), out, held, fees)
  const payable = Math.max(0, paidForBy(free, order, fees) - freed)
  const bought = Math.min(allowed, Math.floor(payable + NEARLY))
  const goes = freed + bought
  if (order.qty <= ending) return { goes, wanted: 0, opens: 0, cut: null }
  const wanted = order.qty - ending
  const cut =
    paidBy(order) * (allowed - bought) > FOR_ROUNDING
      ? "trimmed"
      : allowed < asked
        ? "capped"
        : null
  // The owner wants no trade below the smallest one. What only made room for rounding does not count as cut.
  if (cut !== null && stakeOf({ ...order, qty: goes }, fees) < minTrade)
    return { goes: 0, wanted, opens: 0, cut }
  return { goes, wanted, opens: Math.max(0, goes - ending), cut }
}
