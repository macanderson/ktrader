/**
 * A rule traded on one account.
 *
 * A backtest replays every market by itself, at the size that is written in the
 * rule. This replays the markets together on one sum of money. All of them take
 * their steps in the order of time. Every entry is sized the way the bot sizes it,
 * by what the account is worth at that moment, and every result is back in the
 * account before the next entry is sized. So the answer is in dollars: what the
 * sum would have become.
 *
 * - What the account is worth is its cash plus what is open at what it cost, the
 *   way the bot counts it. Nothing that happens later plays a part.
 * - An order never opens more than the largest order, when its owner set one, and
 *   never costs more than the cash at hand, at its own limit and with its fee. Cash
 *   that another order out there may still need is not at hand. What the cash does
 *   not cover is cut off, to the hundredth of a contract, and an order that cannot
 *   pay for a hundredth is not sent. The cash is counted as the bot's last check
 *   counts it, so both of them cut an order to the same size. An order that was cut
 *   to less than the smallest trade is not sent, as with the bot.
 * - The Kelly stake follows the edge that the run's own trades brought in, when the
 *   settings say so. The run keeps the tally that the bot keeps, by the same
 *   functions: every market goes into it once it has its result.
 * - The data does not say how many contracts the best price offered. So no order
 *   is cut there, and the result counts the orders that were larger than the best
 *   price usually offers.
 * - Markets that are open at the same time share the cash. At the same moment the
 *   one that opened first goes first.
 *
 * The range says what the same days could have brought in another order. A day is
 * not played again as a growth factor: a day that doubled a small account does not
 * double a large one whose orders stop at the largest order, and it does nothing
 * for one that cannot pay for a hundredth of a contract. So every order is written
 * down with the way its size answers to the size of the account, and a day that is
 * drawn again trades the sizes that the same settings give it there, to the hundredth.
 * It keeps the share of the stake that the measured edge left it when it was traded.
 */
import { USUAL_OFFER } from "../account"
import type {
  AccountMonth,
  AccountRange,
  AccountResult,
  AccountSettings,
} from "../account"
import type { BacktestTrade, MarketBars } from "../backtest"
import {
  addTrade,
  expectedEdge,
  NO_TALLY,
  readEdge,
  unboughtContract,
  unboughtMade,
} from "../edge-track"
import type { SettledTrade, UnboughtContract } from "../edge-track"
import { feePerContract, tradeFee } from "../fees"
import type { FeeSchedule, Side } from "../market"
import { createRandom } from "../math/random"
import type { Random } from "../math/random"
import {
  DEFAULT_MONEY,
  edgeFollowing,
  followsEdge,
  moneySizer,
  stakeOf as costOf,
} from "../money"
import type { BotMoney } from "../money"
import type { Order, OrderRequest, Position } from "../orders"
import { flatPosition, ROUNDING } from "../risk/account"
import type { Rule } from "../rule"
import type { EntrySizer } from "../rules/signal"
import { newYorkDay, newYorkDayStart } from "../time"
import { CONTRACT, MOST_QTY, PRICE_ONE, qtyFromContracts } from "../units"
import type { Micros, Qty } from "../units"
import { kScoresOf } from "./k-scores"
import type { ReplaySettings, ReplaySteps } from "./replay"

/**
 * A balance moves in steps of a hundredth of a cent, so a fill can cost that much more
 * than its price and its fee. An order can fill in as many pieces as it has hundredths
 * of a contract. The bot keeps room for all of them, up to `ROUNDING`, and so does the
 * account here, although an order of a backtest fills in one piece.
 */
const ROUNDING_OF_A_FILL: Micros = 100
/** An order that got smaller by no more than this made room for rounding. Neither the bot nor the account here calls it cut. */
const FOR_ROUNDING: Micros = 2 * ROUNDING
const HOUR = 3_600_000
/** Days are drawn again in runs of a week, so that a weekend stays next to its Friday. */
export const DAYS_IN_A_ROW = 7
/** How many times the days are drawn again. */
export const PATHS = 2_000
/** With fewer days that traded, drawing them again says nothing. */
export const MIN_DAYS_TO_DRAW = 20
const MAX_CURVE_POINTS = 400
/**
 * The sizes of account that a day's profit is worked out for ahead of time: from a
 * hundred millionth of what the account was to a hundred million times as much,
 * eight sizes for every power of ten. They bound no account: one that is smaller or
 * larger is counted order by order.
 */
const SCALE_POWERS = 8
const SCALE_STEPS = 8
const SCALES = Float64Array.from(
  { length: 2 * SCALE_POWERS * SCALE_STEPS + 1 },
  (_, i) => 10 ** (i / SCALE_STEPS - SCALE_POWERS)
)
/** The place in `SCALES` of the account as large as it was. */
const SAME = SCALE_POWERS * SCALE_STEPS
/** The sizer is asked about accounts this many times as large, to see how its answer grows. */
const FINE = 1_024
const VAST = 2 ** 40
/** A size this close below a hundredth of a contract is that hundredth: the sizer counts the same way. */
const NEARLY = 1e-9
/**
 * A day that buys less than this in an account is counted there hundredth by
 * hundredth. A day that buys more is read from the sizes worked out ahead of time.
 */
const COUNTED: Qty = 1_024

type Hooks = Required<Pick<ReplaySettings, "sizeOf" | "fit">>

export interface AccountInput {
  rule: Rule
  /** The markets in which the rule may want to trade, in any order. */
  markets: readonly MarketBars[]
  /** The first open and the last close of the whole run. It may hold more markets than are listed here. */
  from: number
  to: number
  settings: AccountSettings
  fees: FeeSchedule
  /** Starts the replay of one market with the sizes that the account gives it. */
  start: (market: MarketBars, hooks: Hooks) => ReplaySteps
  /** For drawing the days again: the same seed draws the same days. */
  seed: number
}

/** Why an account cannot be traded, in words for its owner. Null when it can. */
export function accountProblem({
  start,
  money,
  mostContracts,
  usualOffer = null,
}: AccountSettings): string | null {
  if (!(Number.isSafeInteger(start) && start > 0))
    return "The account has to start with some money."
  if (mostContracts !== null && !(qtyFromContracts(mostContracts) >= 1))
    return "The largest order has to be a hundredth of a contract or more."
  if (usualOffer !== null && !(usualOffer > 0))
    return "What the best price offers has to be more than nothing."
  const { sizing, minTrade, maxTrade } = money
  if (!(sizeIn(sizing) > 0 && sizeIn(sizing) < Infinity))
    return "The size of a trade has to be more than zero."
  if (!(minTrade >= 0 && minTrade < Infinity))
    return "The smallest trade has to be zero or more."
  if (maxTrade !== null && !(maxTrade > 0))
    return "The largest trade has to be more than zero."
  return null
}

/** The one number that a way of sizing is set by. */
function sizeIn(sizing: BotMoney["sizing"]): number {
  switch (sizing.kind) {
    case "kelly":
      return sizing.fraction
    case "percent":
      return sizing.percent
    case "dollars":
      return sizing.dollars
    case "contracts":
      return sizing.contracts
  }
}

type Priced = Pick<OrderRequest, "book" | "price" | "postOnly">

/** What the side that an order buys pays for one contract. */
const paidBy = ({ book, price }: Pick<Priced, "book" | "price">): number =>
  book === "bid" ? price : PRICE_ONE - price

/** What `qty` of an order costs at its own price, with its fee. */
function stakeOf(order: Priced, qty: Qty, fees: FeeSchedule): Micros {
  const paid = paidBy(order)
  const liquidity = order.postOnly ? "maker" : "taker"
  return paid * qty + tradeFee(paid, qty, fees, liquidity)
}

/** Whether an order works against what is held, so that it frees money before it costs any. */
const closes = (
  { book }: Pick<OrderRequest, "book">,
  { qty }: Pick<Position, "qty">
): boolean => (book === "ask" ? qty > 0 : qty < 0)

/** The side that an order buys. */
const sideOf = ({ book }: Pick<OrderRequest, "book">): Side =>
  book === "bid" ? "yes" : "no"

/**
 * How much of an order sets off what is held, after the orders that are out already.
 * The rest opens a position.
 */
function closingOf(
  order: Pick<OrderRequest, "book" | "qty">,
  held: Pick<Position, "qty">,
  entries: readonly Order[]
): Qty {
  if (!closes(order, held)) return 0
  let left = Math.abs(held.qty)
  for (const { book, qty } of entries) if (book === order.book) left -= qty
  return Math.min(order.qty, Math.max(0, left))
}

/**
 * The cash that the orders of one market have to find for each side, as `marketRisk`
 * counts it for the bot. An order counts at its own price, with the fee of one that
 * trades at once, also when it waits, and with room for rounding. A contract that it
 * sets off brings in its dollar, so a side can need less than nothing.
 */
function needsOf(
  orders: readonly Order[],
  { qty: held }: Pick<Position, "qty">,
  fees: FeeSchedule
): Record<Side, Micros> {
  const needs = {
    yes: Math.min(0, held) * PRICE_ONE,
    no: Math.min(0, -held) * PRICE_ONE,
  }
  for (const order of orders) {
    const [paid, { qty }] = [paidBy(order), order]
    const room = Math.min(ROUNDING, qty * ROUNDING_OF_A_FILL)
    needs[sideOf(order)] +=
      paid * qty + tradeFee(paid, qty, fees, "taker") + room
  }
  return needs
}

/** What one market needs: only one of the two results comes, so it is the side that needs more. */
const cashFor = ({ yes, no }: Record<Side, Micros>): Micros =>
  Math.max(0, yes, no)

/**
 * How large an order this much money pays for, counted as in `needsOf`. Not a whole
 * number: the part after the point is money that pays for no other hundredth.
 */
function paidForBy(
  money: Micros,
  order: Pick<OrderRequest, "book" | "price">,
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

/** What became of an order that the money made smaller: cut to the largest order, or to the cash at hand. */
type Cut = "capped" | "trimmed" | null

/** What the account wrote down about an order that went out to buy, for the moment it trades. */
interface Sent {
  /** When it went out. */
  ts: number
  qty: Qty
  /** The edge that the rule expected of one contract. Null when it had no odds. */
  edge: Micros | null
  /** For the part of it that opens a position. Null when all of it sets off what is held. */
  opens: {
    sized: Sized
    cut: Cut
    /** Whether it is larger than the best price usually offers. */
    isBeyond: boolean
  } | null
}

/** What the sizer said the last time it was asked for one side. */
interface Answer {
  qty: Qty
  /**
   * How that size grows with the account, and the edge that the rule expects of a
   * contract. Worked out when the first order goes out, by what the market shows
   * then, and the same for every order after it.
   */
  terms: () => { growth: Growth; edge: Micros | null }
  /** The signal as one contract, for when no order can go out. Null when nobody could say what an order would have made. */
  unbought: () => UnboughtContract | null
}

/** What the rule expected of all that a market bought. */
interface Expected {
  orders: number
  qty: Qty
  edge: Micros
}

/** What one market adds to the account, as of its last step. */
interface Share {
  position: Position
  cash: Micros
  worth: Micros
  /** Cash set aside for its orders that are out. */
  aside: Micros
  /** Whether the money said no the last time the rule wanted to get in. For a rule that buys in turns: in this turn. */
  isRefused: boolean
  /** The newest size for each side. A turn that bids first sends both of its orders by one of them. */
  answers: Partial<Record<Side, Answer>>
  /** Its orders that went out to open a position and have not traded, by name. */
  sent: Map<string, Sent>
  /** How many of its orders that traded are counted. */
  counted: number
  /** The orders that opened its positions, and when the first of them went out. */
  sized: Sized[]
  firstTs: number
  /** Null once it bought without knowing the edge. Then nobody can tell which contracts made what, and the market is not measured. */
  expected: Expected | null
  /** Signals that no order went out for, because the cash did not pay for one. By turn, or by side for a rule that does not buy in turns. */
  unbought: Map<string, UnboughtContract & { side: Side }>
}

const newShare = (ticker: string): Share => ({
  position: flatPosition(ticker),
  cash: 0,
  worth: 0,
  aside: 0,
  isRefused: false,
  answers: {},
  sent: new Map(),
  counted: 0,
  sized: [],
  firstTs: 0,
  expected: { orders: 0, qty: 0, edge: 0 },
  unbought: new Map(),
})

/** One market at the table. */
interface Seat {
  /** Its place in the order the markets open: at the same moment the lower one goes first. */
  place: number
  /** When its next step is due. */
  ts: number
  steps: ReplaySteps
  share: Share
}

const isFirst = (a: Seat, b: Seat): boolean =>
  a.ts < b.ts || (a.ts === b.ts && a.place < b.place)

/** Adds a seat to the table. The one that moves next is always at the front. */
function sitDown(table: Seat[], seat: Seat): void {
  let at = table.length
  table.push(seat)
  while (at > 0) {
    const above = (at - 1) >> 1
    const other = table[above]
    if (!other || !isFirst(seat, other)) break
    table[at] = other
    at = above
  }
  table[at] = seat
}

/** Puts a seat in its place again, starting at the front, where a seat has just moved or left. */
function sink(table: Seat[], seat: Seat): void {
  let at = 0
  for (;;) {
    const left = 2 * at + 1
    const [a, b] = [table[left], table[left + 1]]
    if (!a) break
    const [below, other] = b && isFirst(b, a) ? [left + 1, b] : [left, a]
    if (!isFirst(other, seat)) break
    table[at] = other
    at = below
  }
  table[at] = seat
}

const byOpen = (a: MarketBars, b: MarketBars): number =>
  a.openTs - b.openTs ||
  a.closeTs - b.closeTs ||
  (a.ticker < b.ticker ? -1 : a.ticker > b.ticker ? 1 : 0)

export function runAccount(input: AccountInput): AccountResult {
  const { fees, from, to } = input
  const { start, usualOffer = USUAL_OFFER } = input.settings
  const edge = edgeFollowing(input.settings.money)
  const settings: AccountSettings = {
    ...input.settings,
    money: { ...input.settings.money, edge },
    usualOffer,
  }
  const { sizing, minTrade, maxTrade } = settings.money
  // The size of the account is its own: the bot's starting money plays no part here.
  // The smallest and the largest trade are sums here, and none of the bot's shares of the account comes along.
  const money: BotMoney = {
    ...DEFAULT_MONEY,
    sizing,
    minTrade,
    maxTrade,
    edge,
    bankroll: start,
    openedTs: 0,
  }
  const most =
    settings.mostContracts === null
      ? MOST_QTY
      : Math.min(qtyFromContracts(settings.mostContracts), MOST_QTY)
  /** An order of more than this is more than the best price usually offers. */
  const offered = usualOffer === null ? Infinity : qtyFromContracts(usualOffer)
  const inTurns = input.rule.every !== undefined

  /** The account, with every market counted as of its last step. */
  let cash = start
  let worth = start
  let aside = 0
  let [orders, capped, trimmed, beyond] = [0, 0, 0, 0]
  let [skipped, unstaked, missed] = [0, 0, 0]
  const moves: Move[] = []
  const trades: BacktestTrade[] = []

  /** A trade that is not made: the settings gave it no stake, or the money leaves less of it than can be bought or than the smallest trade. */
  const leaveOut = (share: Share, why: "no stake" | "no cash"): void => {
    // The rule asks again at every look, or for the rest of a turn whose bid was refused. That is still one trade.
    if (share.isRefused) return
    if (why === "no stake") unstaked++
    else skipped++
    share.isRefused = true
  }
  const count = (cut: Cut, by: number): void => {
    if (cut === "capped") capped += by
    else if (cut === "trimmed") trimmed += by
  }

  /** What the trades of this run say so far of the edge that the rule expects. The bot keeps the same tally of its own trades. */
  const follows = followsEdge(money)
  let tally = NO_TALLY
  let lowest = 1
  let read = { tally, hour: 0, share: 1 }
  /** The share of the Kelly stake that the tally leaves. Read at the full hour, as the bot does. */
  const shareAt = (ts: number): number => {
    if (!follows) return 1
    const hour = ts - (ts % HOUR)
    if (read.tally !== tally || read.hour !== hour)
      read = { tally, hour, share: readEdge(tally, hour, edge).share }
    return read.share
  }

  const { kind } = money.sizing
  const isFixed = kind === "contracts" || kind === "dollars"
  const unbound: BotMoney = { ...money, minTrade: 0, maxTrade: null }
  /**
   * How the size that the sizer gave grows with the account. The sizer is asked
   * about the same market in accounts of other sizes, with what is held grown
   * alike. So none of its sums is written down a second time here: its answer in
   * a vast account without bounds says how fast the size grows, its answer in a
   * tiny account is the least it buys, and its answer in a vast one the most. It
   * gives no size above `MOST_QTY`, so a large one is not asked about a vaster account.
   */
  const growthOf = (
    qty: Qty,
    now: Micros,
    share: number,
    [rule, side, price, view]: Parameters<EntrySizer>
  ): Growth => {
    if (isFixed) return { raw: 0, least: qty, most: Infinity }
    const { position } = view
    const ask = (settings: BotMoney, times: number): Qty =>
      moneySizer(settings, now * times, { edge: share })(rule, side, price, {
        ...view,
        position: {
          ...position,
          qty: position.qty * times,
          cost: position.cost * times,
        },
      })
    const times = ask(unbound, 1) < MOST_QTY / FINE / 2 ? FINE : 1
    return {
      raw: ask(unbound, times) / times,
      least: ask(money, 1 / VAST),
      most: money.maxTrade === null ? Infinity : ask(money, VAST),
    }
  }

  /**
   * The least of an order that still goes out once the money has cut it: what the
   * smallest trade buys at the order's own limit, or a little less than the sizer
   * asks for at least, because room for rounding may come off.
   */
  const smallestOf = (
    order: Priced,
    { least, most: largest }: Growth
  ): number => {
    const paid = paidBy(order)
    const each = paid + feePerContract(paid, fees, "taker")
    return Math.min(minTrade / each, least - FOR_ROUNDING / paid, largest)
  }

  const hooksOf = (share: Share): Hooks => ({
    sizeOf(...asked) {
      const [rule, side, price, view] = asked
      const { position } = view
      // A rule that buys in turns asks once a turn, and every turn is a trade of its own.
      if (inTurns) share.isRefused = false
      const now = worth - share.worth + position.realized - position.fees
      const arrived = shareAt(view.ts)
      const sizer = moneySizer(money, now, { edge: arrived })
      const qty = sizer(rule, side, price, view)
      if (qty > 0) {
        lowest = Math.min(lowest, arrived)
        let known: ReturnType<Answer["terms"]> | null = null
        share.answers[side] = {
          qty,
          terms: () =>
            (known ??= {
              growth: growthOf(qty, now, arrived, asked),
              edge: follows ? expectedEdge(rule, side, view) : null,
            }),
          unbought: () => unboughtContract(rule, side, view),
        }
        return qty
      }
      // When enough is held already, the size is at work, and no trade is left out.
      const flat = { ...view, position: flatPosition(position.ticker) }
      const isEnough = position.qty !== 0 && sizer(rule, side, price, flat) > 0
      if (!isEnough) leaveOut(share, "no stake")
      return 0
    },
    fit(order, ts, held, entries) {
      const closing = closingOf(order, held, entries)
      const freed = Math.min(closing, MOST_QTY)
      const asked = order.qty - closing
      const name = order.clientId
      // A rule that does not buy in turns only sells what it holds.
      if (asked <= 0 && !inTurns) return freed
      const side = sideOf(order)
      const answer = share.answers[side] ?? {
        qty: order.qty,
        terms: () => ({
          growth: { raw: 0, least: order.qty, most: Infinity },
          edge: null,
        }),
        unbought: () => null,
      }
      // Asked now, while the market looks as it did when the size was worked out.
      const { growth, edge: expects } = answer.terms()
      if (asked <= 0) {
        share.sent.set(name, { ts, qty: freed, edge: expects, opens: null })
        return freed
      }
      const bound = Math.min(most, MOST_QTY - freed)
      const wanted = Math.min(asked, bound)
      const mine = held.realized - held.fees - held.cost
      const elsewhere = aside - share.aside
      const needed = needsOf(entries, held, fees)[side]
      const free = cash - share.cash + mine - elsewhere - needed
      const payable = Math.max(0, paidForBy(free, order, fees) - freed)
      const bought = Math.min(wanted, Math.floor(payable + NEARLY))
      const cut: Cut =
        paidBy(order) * (wanted - bought) > FOR_ROUNDING
          ? "trimmed"
          : wanted < asked
            ? "capped"
            : null
      // The owner wants no trade below the smallest one. What only made room for rounding does not count as cut.
      const isBelow =
        cut !== null &&
        costOf({ ...order, qty: freed + bought }, fees) < minTrade
      if (bought <= 0 || isBelow) {
        const left = isBelow ? 0 : freed
        // What the bid of a turn left. The bid bought the rest of it, so the turn is no trade that was left out.
        if (order.qty < answer.qty) return left
        leaveOut(share, "no cash")
        const signal = follows ? answer.unbought() : null
        if (signal !== null)
          share.unbought.set(inTurns ? String(ts) : side, { ...signal, side })
        return left
      }
      share.isRefused = false
      // How much of the size this order opens. The rest sets off what is held, or the bid of the turn has bought it.
      const part = asked / answer.qty
      const sized: Sized = {
        stake: stakeOf(order, bought, fees),
        scaling: {
          raw: growth.raw * part,
          least: growth.least * part,
          most: growth.most * part,
          cap: bound,
          cash: payable,
          floor: Math.ceil(smallestOf(order, growth) * part - NEARLY),
        },
      }
      // Whether the order trades is not known yet. It is counted when it does.
      share.sent.set(name, {
        ts,
        qty: freed + bought,
        edge: expects,
        opens: { sized, cut, isBeyond: bought > offered },
      })
      return freed + bought
    },
  })

  /**
   * Counts the orders of a market that traded since the last time. An order that
   * went out and bought nothing is in no count, and no day of the range has it.
   */
  const countTraded = ({ steps, share }: Seat): void => {
    const traded = steps.traded()
    while (share.counted < traded.length) {
      const name = traded[share.counted++]
      const one = name === undefined ? undefined : share.sent.get(name)
      // An order that sold what was held has nothing written down.
      if (name === undefined || one === undefined) continue
      share.sent.delete(name)
      const { expected } = share
      share.expected =
        expected === null || one.edge === null
          ? null
          : {
              orders: expected.orders + 1,
              qty: expected.qty + one.qty,
              edge: expected.edge + (one.edge * one.qty) / CONTRACT,
            }
      if (one.opens === null) continue
      const { sized, cut, isBeyond } = one.opens
      orders++
      count(cut, 1)
      if (isBeyond) beyond++
      if (share.sized.length === 0) share.firstTs = one.ts
      share.sized.push(sized)
    }
  }

  /**
   * Takes a market that is over into the tally: what it made of the edge that the rule
   * expected there. What rounding took is no part of it, as in the bot's books: the
   * account pays it, but it says nothing about the edge.
   */
  const measure = (
    { steps, share: { expected, unbought, worth: made } }: Seat,
    at: MarketBars
  ): void => {
    const add = (trade: Omit<SettledTrade, "ts">): void => {
      tally = addTrade(tally, { ts: at.closeTs, ...trade }, edge.halfLifeDays)
    }
    if (expected !== null && expected.orders > 0)
      add({
        orders: expected.orders,
        qty: expected.qty,
        expected: expected.edge,
        made: made + steps.rounding(),
      })
    // A rule that does not buy in turns asks until its order leaves. Once it has bought, the order is the signal.
    if (!inTurns && (expected === null || expected.orders > 0)) return
    for (const { side, cost, expected: hoped } of unbought.values())
      add({
        orders: 1,
        qty: CONTRACT,
        expected: hoped,
        made: unboughtMade({ cost }, side, at.result),
      })
  }

  /** Counts what a market did in its last step, at the moment `ts`. */
  const book = (seat: Seat, ts: number): void => {
    const { steps, share } = seat
    const position = steps.position()
    const entries = steps.entries()
    if (position === share.position && entries.length + share.aside === 0)
      return
    countTraded(seat)
    const mine = position.realized - position.fees
    const needs = cashFor(needsOf(entries, position, fees))
    if (mine !== share.worth) moves.push({ ts, worth: mine - share.worth })
    cash += mine - position.cost - share.cash
    worth += mine - share.worth
    aside += needs - share.aside
    share.position = position
    share.cash = mine - position.cost
    share.worth = mine
    share.aside = needs
  }

  const starts = dayStarts(from, to)
  const byDay = dayBook(starts.length)
  const waiting = input.markets.toSorted(byOpen)
  const table: Seat[] = []
  let opened = 0
  for (;;) {
    const [first, next] = [table[0], waiting[opened]]
    // A market sits down before anything happens at or after its open.
    if (next && (!first || next.openTs <= first.ts)) {
      const share = newShare(next.ticker)
      const steps = input.start(next, hooksOf(share))
      const ts = steps.nextTs()
      if (ts !== null) sitDown(table, { place: opened, ts, steps, share })
      opened++
      continue
    }
    if (!first) break
    first.steps.step()
    book(first, first.ts)
    const ts = first.steps.nextTs()
    if (ts !== null) {
      first.ts = ts
      sink(table, first)
      continue
    }
    const done = first.steps.result()
    for (const trade of done.trades) trades.push(trade)
    missed += done.missed
    const { sized, firstTs, worth: made } = first.share
    if (sized.length > 0) byDay.add(dayAt(starts, firstTs), made, sized)
    const over = waiting[first.place]
    if (follows && over) measure(first, over)
    const last = table.pop()
    if (last && last !== first) sink(table, last)
  }

  const path = pathOf(start, moves, from, to)
  const tradesOn = new Map<string, number>()
  for (const { entryTs } of trades) {
    const day = newYorkDay(entryTs)
    tradesOn.set(day, (tradesOn.get(day) ?? 0) + 1)
  }
  const days = path.days.length
  const outcomes =
    tradesOn.size < MIN_DAYS_TO_DRAW ? null : byDay.outcomes(start)
  return {
    settings,
    end: path.end,
    lowest: path.lowest,
    highest: path.highest,
    worstFall: path.worstFall,
    worstFallShare: path.worstFallShare,
    days,
    tradingDays: tradesOn.size,
    trades: trades.length,
    orders,
    capped,
    trimmed,
    skipped,
    unstaked,
    ...(usualOffer === null ? {} : { beyondOffer: beyond }),
    missed,
    ...(follows && {
      edge: { lowest, reading: readEdge(tally, to - (to % HOUR), edge) },
    }),
    fees: trades.reduce((sum, trade) => sum + trade.fees, 0),
    monthlyGrowth: days < 2 ? null : monthlyGrowth(start, path.end, days),
    byMonth: monthsOf(path.days, tradesOn),
    curve: path.curve,
    range: outcomes && rangeOf(start, outcomes, createRandom(input.seed)),
    kScores: outcomes && kScoresOf(start, outcomes, input.seed),
  }
}

/** Growth in thirty days, had every day grown alike. An account that is empty lost all of it. */
export const monthlyGrowth = (
  start: Micros,
  end: Micros,
  days: number
): number => (end <= 0 ? -1 : (end / start) ** (30 / days) - 1)

/** A change in what the account is worth, at one moment. */
export interface Move {
  ts: number
  worth: Micros
}

/** One New York day of the account: what it was worth when the day began and when it ended. */
export interface AccountDay {
  /** As "2026-12-29". */
  day: string
  start: Micros
  end: Micros
}

export interface Path {
  end: Micros
  lowest: Micros
  highest: Micros
  worstFall: Micros
  worstFallShare: number
  /** Every New York day from the first market to the last, also the ones without a trade. */
  days: AccountDay[]
  curve: AccountResult["curve"]
}

/** Midnight in New York of every day that has a part between `from` and `to`. */
function dayStarts(from: number, to: number): number[] {
  if (!(from <= to && to < Infinity)) return []
  const starts = [newYorkDayStart(from)]
  for (;;) {
    // A day in New York has 23 to 25 hours, so a day and a half later it is always the next one.
    const next = newYorkDayStart((starts.at(-1) ?? from) + 36 * HOUR)
    if (next >= to) return starts
    starts.push(next)
  }
}

/** Which of the days a moment is in: the last one that began at or before it. */
function dayAt(starts: readonly number[], ts: number): number {
  let [low, high] = [0, starts.length - 1]
  while (low < high) {
    const middle = (low + high + 1) >> 1
    if ((starts[middle] ?? Infinity) <= ts) low = middle
    else high = middle - 1
  }
  return low
}

/**
 * Walks the account through its moves, the first one first, from `from` to `to`.
 * A result that comes in at midnight belongs to the day that just ended. The
 * deepest fall in money and the deepest as a share of its high point need not be
 * the same fall: an account that grows falls further in money later on.
 */
export function pathOf(
  start: Micros,
  moves: readonly Move[],
  from: number,
  to: number
): Path {
  const starts = dayStarts(from, to)
  const days = starts.map((midnight): AccountDay => ({
    day: newYorkDay(midnight),
    start,
    end: start,
  }))
  /** One point at most for each of this many equal stretches of time: the last one in it. */
  const stretch = Math.max(1, (to - from) / MAX_CURVE_POINTS)
  const curve: AccountResult["curve"] = []
  if (days.length > 0) curve.push({ ts: from, worth: start })
  let slot = -1

  let worth = start
  let peak = start
  let [lowest, worstFall, worstFallShare] = [start, 0, 0]
  let today = 0
  const begin = (day: AccountDay | undefined): void => {
    if (!day) return
    day.start = worth
    day.end = worth
  }
  for (const move of moves) {
    while (today + 1 < days.length && move.ts > (starts[today + 1] ?? Infinity))
      begin(days[++today])
    worth += move.worth
    const day = days[today]
    if (day) day.end = worth
    peak = Math.max(peak, worth)
    lowest = Math.min(lowest, worth)
    worstFall = Math.max(worstFall, peak - worth)
    if (peak > 0)
      worstFallShare = Math.max(worstFallShare, (peak - worth) / peak)
    const at = Math.min(
      MAX_CURVE_POINTS - 1,
      Math.floor((move.ts - from) / stretch)
    )
    const point = { ts: move.ts, worth }
    if (at === slot) curve[curve.length - 1] = point
    else curve.push(point)
    slot = at
  }
  while (today + 1 < days.length) begin(days[++today])
  // The line ends where the run ends, also when the last trade came long before.
  if ((curve.at(-1)?.ts ?? to) < to) curve.push({ ts: to, worth })
  return {
    end: worth,
    lowest,
    highest: peak,
    worstFall,
    worstFallShare,
    days,
    curve,
  }
}

function monthsOf(
  days: readonly AccountDay[],
  tradesOn: ReadonlyMap<string, number>
): AccountMonth[] {
  const months = new Map<string, AccountMonth>()
  for (const { day, start, end } of days) {
    const month = day.slice(0, "2026-12".length)
    const one = months.get(month) ?? { month, start, end, trades: 0 }
    one.end = end
    one.trades += tradesOn.get(day) ?? 0
    months.set(month, one)
  }
  return [...months.values()]
}

/**
 * Which days a path is made of: runs of seven days in a row. Each run begins on a
 * day picked by chance, and after the last day comes the first one. As many days
 * as there were.
 */
export function drawDays(
  count: number,
  random: Random,
  wanted = count
): number[] {
  const drawn: number[] = []
  while (drawn.length < wanted) {
    const first = Math.floor(random.uniform() * count)
    for (let i = 0; i < DAYS_IN_A_ROW && drawn.length < wanted; i++)
      drawn.push((first + i) % count)
  }
  return drawn
}

/**
 * How the size of one order answers to the size of the account. All of it counts
 * hundredths of a contract, as a `Qty` does, for the account as it was, and none of
 * it need be a whole number. In an account `scale` times as large the sizer wants `raw`
 * times `scale`, kept between `least` and `most`. A size that is fixed has no
 * `raw`, and its `least` is that size. The order then stops at `cap`, the largest
 * order, and at what the cash pays for, which grows with the account. When that
 * leaves less than `floor`, by the smallest trade, the order does not go out.
 */
export interface Scaling {
  raw: number
  least: number
  most: number
  cap: number
  cash: number
  floor: number
}

type Growth = Pick<Scaling, "raw" | "least" | "most">

/**
 * How large an order would have been in an account `scale` times as large: to the
 * hundredth of a contract, as the bot buys them, and none where it is less than one.
 */
export function sizeAt(
  { raw, least, most, cap, cash, floor }: Scaling,
  scale: number
): Qty {
  const wanted = Math.min(most, Math.max(least, raw * scale))
  const size = Math.floor(Math.min(wanted, cap, cash * scale) + NEARLY)
  return size < floor ? 0 : size
}

/**
 * The smallest account, as a multiple of the one that was, in which the order is
 * this large. Infinity when it never is. It says the same as `sizeAt`, asked the
 * other way round.
 */
export function scaleFor(
  { raw, least, most, cap, cash, floor }: Scaling,
  qty: Qty
): number {
  // The first hundredths come all at once, with the smallest trade.
  const size = Math.max(qty, floor) - NEARLY
  if (size > cap || size > most) return Infinity
  // The cash has to pay for it, and the sizer has to ask for it.
  return Math.max(size / cash, least >= size ? 0 : size / raw)
}

/** One order that opened a position: what it cost with its fee, and how its size grows with the account. */
export interface Sized {
  stake: Micros
  scaling: Scaling
}

/** What a day makes of an account: what it is worth at the end of the day, given what it is worth at the start. */
export type DayOutcome = (worth: number) => number

/** What the book keeps of one day with a trade. */
interface Day {
  /** Its profit in an account of each of the sizes in `SCALES`. */
  profits: Float64Array
  /** How much it buys in each of them. */
  bought: Float64Array
  /** Its orders that have a size: what each made for a hundredth of a contract, and how its size grows. */
  orders: [made: number, scaling: Scaling][]
  /** What its orders without a size made. It is the same in every account. */
  fixed: number
}

/**
 * Keeps what every market made, under the day it began on, so that the day can be
 * played again in an account of another size.
 *
 * A market's profit is shared among the orders that opened its positions, by what
 * they cost. In another account each order has the size that the same settings
 * give it there, to the hundredth of a contract, and it makes that much more or
 * less. The whole day is taken as that many times larger or smaller, from its first
 * trade to its last.
 *
 * Where the day buys less than `COUNTED`, every hundredth of a contract is counted:
 * an account that cannot pay for one does not trade. Where the day buys more, its
 * profit is read from a row of account sizes that were worked out ahead of time, on
 * the straight line between the two nearest. That is at most a hundredth of a
 * contract for each order off, a little more right where an order reaches a bound.
 * An account beyond either end of that row is counted order by order, and so is every
 * account that has a smallest trade: there an order jumps from nothing to that size.
 */
export function dayBook(days: number): {
  /** A market that began on `day` and made `profit` in all, with the orders that opened its positions. */
  add: (day: number, profit: Micros, orders: readonly Sized[]) => void
  /** One outcome for each day, for an account that started the run with `start`. */
  outcomes: (start: Micros) => DayOutcome[]
} {
  const book: (Day | undefined)[] = Array.from({ length: days })
  return {
    add(day, profit, orders) {
      const staked = orders.reduce((sum, { stake }) => sum + stake, 0)
      if (!(staked > 0) || profit === 0) return
      const one = (book[day] ??= {
        profits: new Float64Array(SCALES.length),
        bought: new Float64Array(SCALES.length),
        orders: [],
        fixed: 0,
      })
      const { profits, bought } = one
      for (const { stake, scaling } of orders) {
        const share = (profit * stake) / staked
        const was = sizeAt(scaling, 1)
        if (was === 0) {
          // It had no size that the account explains: it makes the same in every account.
          one.fixed += share
          for (let i = 0; i < profits.length; i++)
            profits[i] = (profits[i] ?? 0) + share
          continue
        }
        const each = share / was
        one.orders.push([each, scaling])
        for (let i = 0; i < profits.length; i++) {
          const size = sizeAt(scaling, SCALES[i] ?? 1)
          profits[i] = (profits[i] ?? 0) + each * size
          bought[i] = (bought[i] ?? 0) + size
        }
      }
    },
    outcomes(start) {
      let worth = start
      return book.map((day): DayOutcome => {
        if (!day) return (now) => now
        // What the account was worth when this day began, by the days before it.
        const was = worth
        worth += day.profits[SAME] ?? 0
        const made = profitIn(day)
        return (now) =>
          now > 0 && was > 0 ? Math.max(0, now + made(now / was)) : now
      })
    },
  }
}

/** What a day makes in an account `scale` times as large as it was. */
function profitIn({
  profits,
  bought,
  orders,
  fixed,
}: Day): (scale: number) => number {
  const counted = (scale: number): number =>
    orders.reduce(
      (sum, [made, scaling]) => sum + made * sizeAt(scaling, scale),
      fixed
    )
  if (orders.some(([, { floor }]) => floor > 1)) return counted
  const last = profits.length - 1
  const [smallest, least] = [SCALES[0] ?? 1, profits[0] ?? 0]
  const largest = SCALES[last] ?? 1
  // From this size of account on the day buys so much that a hundredth of a contract hardly counts.
  const large = bought.findIndex((qty) => qty >= COUNTED)
  const limit = SCALES[large < 0 ? last : large] ?? 1
  // Below it: the account in which each hundredth of the day is first bought, and what that hundredth makes.
  const steps: [scale: number, made: number][] = []
  for (const [made, scaling] of orders) {
    for (let qty = sizeAt(scaling, smallest) + 1; ; qty++) {
      const scale = scaleFor(scaling, qty)
      if (!(scale < limit)) break
      steps.push([scale, made])
    }
  }
  steps.sort((a, b) => a[0] - b[0])
  const from = Float64Array.from(steps, ([scale]) => scale)
  /** What the day has made once the account is large enough for this step. */
  const sums = new Float64Array(steps.length)
  let sum = least
  steps.forEach(([, made], i) => {
    sum += made
    sums[i] = sum
  })
  return (scale) => {
    if (!(scale >= smallest && scale < largest)) return counted(scale)
    if (scale < limit) {
      // How many of the steps this account has reached.
      let [low, high] = [0, from.length]
      while (low < high) {
        const middle = (low + high) >>> 1
        if ((from[middle] ?? Infinity) <= scale) low = middle + 1
        else high = middle
      }
      return low > 0 ? (sums[low - 1] ?? least) : least
    }
    const at = (Math.log10(scale) + SCALE_POWERS) * SCALE_STEPS
    // A scale just below the largest can be the largest once its logarithm is rounded.
    const i = Math.min(last - 1, Math.max(0, Math.floor(at)))
    const [a, b] = [profits[i] ?? 0, profits[i + 1] ?? 0]
    const [below, above] = [SCALES[i] ?? 1, SCALES[i + 1] ?? 1]
    return a + ((b - a) * (scale - below)) / (above - below)
  }
}

/**
 * What the account could have ended with, had the same days come in another
 * order, some of them twice and some not at all. Each day that is drawn makes of
 * the account what `days` says for the worth it has by then.
 */
export function rangeOf(
  start: Micros,
  days: readonly DayOutcome[],
  random: Random,
  paths = PATHS
): AccountRange {
  const ends = Array.from({ length: paths }, () => {
    let worth: number = start
    for (const day of drawDays(days.length, random))
      worth = days[day]?.(worth) ?? worth
    return Math.round(worth)
  }).sort((a, b) => a - b)
  /** What this share of the paths ended at or below. */
  const at = (share: number): Micros =>
    ends[Math.max(0, Math.ceil(share * paths) - 1)] ?? start
  return {
    paths,
    low: at(0.05),
    middle: at(0.5),
    high: at(0.95),
    profitable: ends.filter((end) => end > start).length / paths,
  }
}
