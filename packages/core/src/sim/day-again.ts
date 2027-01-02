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
 * An order that the test did not send and this account does is bought at once, at the price that it
 * would have taken: without the bid of its turn, and without the second look of a stake by a model.
 * So a day is least sure in an account whose stakes are near the smallest trade.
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
import type { Micros, Price, Qty } from "../units"
import { leftOf } from "./day-book"
import type { Day, DaySeat, Spot } from "./day-book"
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

/** An order that is out and can still buy, by its number in the day. */
interface Out extends BuyingOrder {
  at: number
  seat: number
}

const FLAT = flatPosition("")
const NONE: readonly Out[] = []
const NOT_ASKED = -1

/** Whether the turns of a rule bid first. Such a turn counts once it has bought, any other one when its order goes out. */
const bidsFirst = ({ order }: Pick<Rule, "order">): boolean =>
  order.kind === "take" && order.bidFirst !== undefined

/** Puts what happened in the order of `Day.events`. */
function sortDay({ events, orders, results, seats }: Day): void {
  const isOver = (event: number): boolean => event % 2 !== 0
  const when = (event: number): number =>
    (event < 0
      ? results[-1 - event]?.ts
      : (isOver(event) ? orders.overTs : orders.ts)[event >> 1]) ?? 0
  const placeOf = (event: number): number => {
    const at = event >> 1
    const { seat } = (event < 0 ? results[-1 - event] : orders.spot[at]) ?? {}
    const place = seats[seat ?? 0]?.place ?? 0
    // The end of an order that was not sent is written down before what its seat does until then. At the same moment it comes after that.
    return event > 0 && isOver(event) && !orders.isSent[at]
      ? place + 0.5
      : place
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
  const { contracts, asks, orders, results, seats, pairs, hours } = day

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
  const own = new Array<Position>(day.counted).fill(FLAT)
  /** What each ask wanted, and what of it is bought. */
  const wanted = new Float64Array(asks.ts.length).fill(NOT_ASKED)
  const got = new Float64Array(asks.ts.length)
  /** How much of each order went out. */
  const sizes = new Float64Array(orders.ts.length)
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
      : all.filter((one) => (one.seat === seat) === (which === undefined))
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
  const sizeOf = (
    ask: number,
    spot: Spot,
    { rule, hour }: DaySeat,
    /** The ask for what the bid of a turn left: its turn is counted as a buy by then. */
    isRest = false
  ): Qty => {
    const { seat, contract, pair } = spot
    if (!isRest && (entries[seat] ?? 0) >= rule.maxEntries) return 0
    if (!isRest && (asks.ts[ask] ?? 0) < (pausedUntil[seat] ?? 0)) return 0
    if (
      rule.every === undefined &&
      (ownAt(pair).qty !== 0 || (outOf[seat] ?? 0) > 0)
    )
      return 0
    const side = asks.side[ask] ?? "yes"
    let lying: { held: Micros | null; own: Micros | null }
    if (hour === null) {
      const others = ordersAt(contract, seat, "not")
      lying = {
        held: stakeOn(side, heldAt(contract), others),
        own: stakeOn(side, ownAt(pair), NONE),
      }
    } else {
      const strikes = (hours.get(hour) ?? []).map((strike): StrikeStakes => ({
        held: heldAt(strike),
        others: ordersAt(strike, seat, "not"),
        own: ownAt(pairs[seat]?.get(strike)),
      }))
      const all = stakesOfHour(strikes)
      lying = { held: all.held[side], own: all.own[side] }
    }
    const trade = {
      each: asks.each[ask] ?? 0,
      eachAtMost: asks.eachAtMost[ask] ?? 0,
      kelly: asks.kelly[ask] ?? 0,
      edge: asks.edge[ask] ?? 1,
      share: asks.share[ask] ?? 1,
      ...(rule.stakeModelVersion !== undefined && { isByModel: true as const }),
    }
    const stake = stakeBeside(money, worth, trade, lying, trade)
    const offer = asks.offer[ask] ?? null
    if (stake === 0 || offer === null) return stake
    const look = { offer, takers: asks.ahead[ask] ?? [] }
    return Math.min(
      stake,
      leftOf(look, (order) => sizes[order] ?? 0)
    )
  }

  /** What the orders of others leave of the look of a turn by the time that it buys what its bid left. No bound for any other order. */
  const leftFor = (order: number, ask: number): Qty => {
    const takers = orders.ahead[order] ?? null
    const offer = asks.offer[ask] ?? null
    return takers === null || offer === null
      ? Infinity
      : leftOf({ offer, takers }, (taker) => sizes[taker] ?? 0)
  }

  /** Counts an order as one of the buys that the rule may make there. */
  const enter = (ask: number, { seat }: Spot): void => {
    entries[seat] = (entries[seat] ?? 0) + 1
    pausedUntil[seat] = asks.againTs[ask] ?? 0
  }

  const send = (at: number, spot: Spot, seat: DaySeat): void => {
    const { contract, pair } = spot
    const ask = orders.ask[at] ?? null
    const book = orders.book[at] ?? "bid"
    const price = orders.price[at] ?? 0
    const mine = ownAt(pair)
    let qty: Qty
    if (ask === null) qty = closes({ book }, mine) ? Math.abs(mine.qty) : 0
    else {
      if (wanted[ask] === NOT_ASKED) wanted[ask] = sizeOf(ask, spot, seat)
      qty = (wanted[ask] ?? 0) - (got[ask] ?? 0)
      // `afterBid` buys what is left, and no more than its own ask by the model gives.
      const again = orders.again[at] ?? null
      if (again !== null) qty = Math.min(qty, sizeOf(again, spot, seat, true))
    }
    if (!(qty > 0)) return
    const all = outAt(contract)
    const allowed = letOut(
      { book, price, qty },
      {
        own: mine,
        ownOut: ordersAt(contract, spot.seat),
        held: heldAt(contract),
        out: all,
        cash: worth - open - (aside - (asideAt[contract] ?? 0)),
        // An order without an ask is a sale, also that of a rule in turns at its stop line.
        inTurns: seat.rule.every !== undefined && ask !== null,
        fees: seat.fees,
      },
      bounds
    )
    if (allowed.goes === 0) {
      isBelow ||= allowed.cut !== null && bounds.minTrade > 0
      return
    }
    const goes = Math.min(
      allowed.goes,
      ask === null ? Infinity : leftFor(at, ask)
    )
    if (goes === 0) return
    sizes[at] = goes
    if (ask === null) return
    const one = { book, price, qty: goes, filledQty: 0, at, seat: spot.seat }
    out[contract] = [...all, one]
    outOf[spot.seat] = (outOf[spot.seat] ?? 0) + 1
    setAside(contract, seat.fees)
    if (seat.rule.every !== undefined && !bidsFirst(seat.rule)) enter(ask, spot)
  }

  /** @param price What all of it trades at. */
  const fill = (
    at: number,
    price: Price,
    spot: Spot,
    { part, rule, fees }: DaySeat
  ): void => {
    const { contract, pair } = spot
    const ask = orders.ask[at] ?? null
    const book = orders.book[at] ?? "bid"
    const mine = ownAt(pair)
    const went = sizes[at] ?? 0
    const closing = closes({ book }, mine)
      ? Math.min(Math.abs(mine.qty), went)
      : 0
    // Only a buy of a rule that buys in turns turns its position around.
    const isSale = ask === null || (closing > 0 && rule.every === undefined)
    const qty = isSale ? closing : went
    if (qty === 0) return
    const role = orders.postOnly[at] ? "maker" : "taker"
    const one = {
      book,
      price,
      qty,
      fee: feeOnFill(book, price, qty, fees, role),
    }
    own[pair] = applyFill(mine, one)
    hold(contract, applyFill(heldAt(contract), one))
    if (ask === null) return
    bought += qty
    opened[part] = (opened[part] ?? 0) + qty - closing
    const isFirst = got[ask] === 0
    got[ask] = (got[ask] ?? 0) + qty
    if (isFirst && (rule.every === undefined || bidsFirst(rule)))
      enter(ask, spot)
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
    const at = event >> 1
    const spot = orders.spot[at]
    const seat = spot && seats[spot.seat]
    if (!spot || !seat) continue
    if (event % 2 === 0) {
      send(at, spot, seat)
      continue
    }
    if (sizes[at] === 0) continue
    const met = orders.met[at] ?? null
    if (met !== null) fill(at, met, spot, seat)
    const { contract } = spot
    if (orders.ask[at] !== null) {
      out[contract] = outAt(contract).filter((one) => one.at !== at)
      outOf[spot.seat] = (outOf[spot.seat] ?? 0) - 1
    }
    setAside(contract, seat.fees)
  }
  return { start, made: worth - start, bought, opened, isBelow }
}
