/**
 * Trades a day of a test again, in an account of another size.
 *
 * The range and the K scores of a test (`rangeOf`, `kScoresOf`) draw its days again, and each
 * drawn day meets an account that is not worth what the test was worth then. So the test writes
 * down what its rules asked for (`day-book.ts`), and `tradeDay` goes through it from the first
 * order of the day to its last result:
 *
 * - Every ask is sized by the bot's own sizer (`stakeBeside`), for what this account is worth at
 *   that moment, beside what this account bought there so far. So the first order of a market
 *   that a book cut short leaves more for the next turn, and one that got its whole stake leaves
 *   nothing. Were each order grown by itself, the turns of a market would bet its stake many
 *   times over.
 * - It finds the look at the book that the test found, less what the orders before it take here.
 * - The largest order, the cash and the smallest trade cut it as they do in the test (`letOut`).
 *   It trades at the price that it had in the test, and pays the fee of its own size.
 * - Results come in at the moment they did, so the account grows and shrinks within the day.
 *
 * What stays as it was in the test: the share of a stake that the measured edge left, the moments
 * at which a rule asks, and when it sells. A sale sells all that the strategy holds here. So three
 * kinds of orders are missing, all of them where this account did not buy what the test did: a turn
 * that the test let go by after the last order that the rule allows or during the pause after one, a
 * second try of a rule that had bought, and what a rule buys that sells before the result, or that
 * waits in the book, when the test sent nothing: nobody knows when that would have traded.
 *
 * `day-again.test.ts` holds a day that is traded again to the same day traded by `runSetAccount`.
 */
import type { FeeSchedule } from "../market"
import { stakeBeside, stakeOn, stakesOfHour } from "../money"
import type { BotMoney, BuyingOrder, StrikeStakes } from "../money"
import type { Position } from "../orders"
import {
  applyFill,
  feeOnFill,
  flatPosition,
  settlePosition,
} from "../risk/account"
import type { Rule } from "../rule"
import type { Price, Qty } from "../units"
import { leftOf } from "./day-book"
import type { Day, DayAsk, DayOrder, DaySeat } from "./day-book"
import { asideFor, closes, letOut } from "./order-cash"
import type { OrderBounds } from "./order-cash"

/** The settings of the account, which hold for every size of it. */
export interface DayMoney extends OrderBounds {
  money: BotMoney
}

/** What a day made in an account of one size. */
export interface Traded {
  start: number
  made: number
  /** What it bought in all, and how much of that opened a position, by strategy. */
  bought: Qty
  opened: Qty[]
  /** Whether the smallest trade kept an order back. */
  isBelow: boolean
}

/** An order that is out and can still buy. */
interface Out extends BuyingOrder {
  order: DayOrder
}

const FLAT = flatPosition("")
const NONE: readonly Out[] = []
const NOT_ASKED = -1

/** Whether the turns of a rule bid first. Such a turn counts once it has bought, any other one when its order goes out. */
const bidsFirst = ({ order }: Pick<Rule, "order">): boolean =>
  order.kind === "take" && order.bidFirst !== undefined

/** Puts what happened in the order of `Day.events`. */
function sortDay({ events, orders, results, seats }: Day): void {
  const when = (event: number): number =>
    event < 0
      ? (results[-1 - event]?.ts ?? 0)
      : ((event % 2 === 0 ? orders[event / 2]?.ts : orders[event >> 1]?.overTs) ??
        0)
  const placeOf = (event: number): number => {
    if (event < 0) return seats[results[-1 - event]?.seat ?? 0]?.place ?? 0
    const order = orders[event >> 1]
    const place = seats[order?.spot.seat ?? 0]?.place ?? 0
    // The end of an order that was not sent is written down before what its seat does until then. At the same moment it comes after that.
    return event % 2 === 1 && !order?.isSent ? place + 0.5 : place
  }
  events.sort((a, b) => when(a) - when(b) || placeOf(a) - placeOf(b))
}

/** @param start What the account is worth when the day begins. */
export function tradeDay(
  day: Day,
  start: number,
  { money, ...bounds }: DayMoney
): Traded {
  if (!day.isSorted) {
    sortDay(day)
    day.isSorted = true
  }
  const { contracts, orders, results, seats, pairs, hours, counts } = day

  /** What the account is worth, what of that is in positions, and the cash set aside for the orders that are out. */
  let worth = start
  let open = 0
  let aside = 0
  let bought = 0
  let isBelow = false
  const opened: Qty[] = []
  /** By contract: what the account holds, its orders that are out, and the cash set aside for them. */
  const held = new Array<Position>(contracts.length).fill(FLAT)
  const out = new Array<readonly Out[]>(contracts.length).fill(NONE)
  const asideAt = new Float64Array(contracts.length)
  /** What a strategy holds on a contract itself. */
  const own = new Array<Position>(counts.pairs).fill(FLAT)
  /** What each ask wanted, and what of it is bought. */
  const wanted = new Float64Array(counts.asks).fill(NOT_ASKED)
  const got = new Float64Array(counts.asks)
  /** How much of each order went out. */
  const sizes = new Float64Array(orders.length)
  /** What a rule remembers: how often it bought on this market, until when it waits, and how many of its orders are out. */
  const entries = new Int32Array(seats.length)
  const pausedUntil = new Float64Array(seats.length)
  const outOf = new Int32Array(seats.length)

  const outAt = (contract: number): readonly Out[] => out[contract] ?? NONE
  const heldAt = (contract: number): Position => held[contract] ?? FLAT
  const ownAt = (pair: number | undefined): Position =>
    (pair === undefined ? undefined : own[pair]) ?? FLAT
  /** The orders there of one strategy, or with `not` those of the others. */
  const ordersAt = (
    contract: number,
    seat: number,
    which?: "not"
  ): readonly Out[] => {
    const all = outAt(contract)
    return all.length === 0
      ? NONE
      : all.filter(
          ({ order }) => (order.spot.seat === seat) === (which === undefined)
        )
  }

  const setAside = (contract: number, fees: FeeSchedule): void => {
    const needs = asideFor(outAt(contract), heldAt(contract), fees)
    aside += needs - (asideAt[contract] ?? 0)
    asideAt[contract] = needs
  }
  const hold = (contract: number, after: Position): void => {
    const before = heldAt(contract)
    worth += after.realized - after.fees - (before.realized - before.fees)
    open += after.cost - before.cost
    held[contract] = after
  }

  /** What an ask gets. The rule engine asks under the same terms: here the rule can have bought already what it did not buy in the test. */
  const sizeOf = (ask: DayAsk, { rule, hour }: DaySeat): Qty => {
    const { ts, side, look, spot } = ask
    const { seat, contract, pair } = spot
    if ((entries[seat] ?? 0) >= rule.maxEntries) return 0
    if (ts < (pausedUntil[seat] ?? 0)) return 0
    if (
      rule.every === undefined &&
      (ownAt(pair).qty !== 0 || (outOf[seat] ?? 0) > 0)
    )
      return 0
    let stake: Qty
    if (hour === null) {
      const others = ordersAt(contract, seat, "not")
      const lying = {
        held: stakeOn(side, heldAt(contract), others),
        own: stakeOn(side, ownAt(pair), NONE),
      }
      stake = stakeBeside(money, worth, ask, lying, ask)
    } else {
      const strikes = (hours.get(hour) ?? []).map((strike): StrikeStakes => ({
        held: heldAt(strike),
        others: ordersAt(strike, seat, "not"),
        own: ownAt(pairs[seat]?.get(strike)),
      }))
      const all = stakesOfHour(strikes)
      const lying = { held: all.held[side], own: all.own[side] }
      stake = stakeBeside(money, worth, ask, lying, ask)
    }
    if (stake === 0 || look === null) return stake
    return Math.min(
      stake,
      leftOf(look, ({ order }) => sizes[order.at] ?? 0)
    )
  }

  /** Counts an order as one of the buys that the rule may make there. */
  const enter = ({ againTs, spot: { seat } }: DayAsk): void => {
    entries[seat] = (entries[seat] ?? 0) + 1
    pausedUntil[seat] = againTs
  }

  const send = (seat: DaySeat, order: DayOrder): void => {
    const { ask, book, price, spot } = order
    const { contract, pair } = spot
    const mine = ownAt(pair)
    let qty: Qty
    if (ask === null) qty = closes(order, mine) ? Math.abs(mine.qty) : 0
    else {
      if (wanted[ask.at] === NOT_ASKED) wanted[ask.at] = sizeOf(ask, seat)
      qty = (wanted[ask.at] ?? 0) - (got[ask.at] ?? 0)
    }
    if (!(qty > 0)) return
    const all = outAt(contract)
    const { goes, cut } = letOut(
      { book, price, qty },
      {
        own: mine,
        ownOut: ordersAt(contract, spot.seat),
        held: heldAt(contract),
        out: all,
        cash: worth - open - (aside - (asideAt[contract] ?? 0)),
        inTurns: seat.rule.every !== undefined,
        fees: seat.fees,
      },
      bounds
    )
    if (goes === 0) {
      isBelow ||= cut !== null && bounds.minTrade > 0
      return
    }
    sizes[order.at] = goes
    if (ask === null) return
    out[contract] = [...all, { book, price, qty: goes, filledQty: 0, order }]
    outOf[spot.seat] = (outOf[spot.seat] ?? 0) + 1
    setAside(contract, seat.fees)
    if (seat.rule.every !== undefined && !bidsFirst(seat.rule)) enter(ask)
  }

  const fill = (
    { part, rule, fees }: DaySeat,
    { at, ask, book, postOnly, spot }: DayOrder,
    price: Price
  ): void => {
    const { contract, pair } = spot
    const mine = ownAt(pair)
    const went = sizes[at] ?? 0
    const closing = closes({ book }, mine) ? Math.min(Math.abs(mine.qty), went) : 0
    // Only a rule that buys in turns turns its position around.
    const isSale = ask === null || (closing > 0 && rule.every === undefined)
    const qty = isSale ? closing : went
    if (qty === 0) return
    const fee = feeOnFill(book, price, qty, fees, postOnly ? "maker" : "taker")
    const one = { book, price, qty, fee }
    own[pair] = applyFill(mine, one)
    hold(contract, applyFill(heldAt(contract), one))
    if (ask === null) return
    bought += qty
    opened[part] = (opened[part] ?? 0) + qty - closing
    const isFirst = got[ask.at] === 0
    got[ask.at] = (got[ask.at] ?? 0) + qty
    if (isFirst && (rule.every === undefined || bidsFirst(rule))) enter(ask)
  }

  for (const event of day.events) {
    if (event < 0) {
      const result = results[-1 - event]
      if (!result) continue
      const { seat, contract } = result
      const [over, by] = [contracts[contract], seats[seat]]
      if (!over || !by || heldAt(contract).qty === 0) continue
      hold(contract, settlePosition(heldAt(contract), over.bars.result))
      setAside(contract, by.fees)
      continue
    }
    const order = orders[event >> 1]
    const seat = order && seats[order.spot.seat]
    if (!order || !seat) continue
    if (event % 2 === 0) {
      send(seat, order)
      continue
    }
    if ((sizes[order.at] ?? 0) === 0) continue
    if (order.met !== null) fill(seat, order, order.met)
    const { contract, seat: number } = order.spot
    if (order.ask !== null) {
      out[contract] = outAt(contract).filter((one) => one.order !== order)
      outOf[number] = (outOf[number] ?? 0) - 1
    }
    setAside(contract, seat.fees)
  }
  return { start, made: worth - start, bought, opened, isBelow }
}
