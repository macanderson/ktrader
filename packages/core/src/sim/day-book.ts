/**
 * What an account test (`account.ts`) writes down of every day, so that the day can be traded
 * again in an account of another size (`day-again.ts`), and what such a day makes of it.
 *
 * A day has all contracts that close on it, with everything that the rules asked for there: also
 * what the account of the test did not buy, because another one may. `days.outcomes` is what the
 * range and the K scores draw from.
 */
import type { MarketBars } from "../backtest"
import type { FeeSchedule, Side } from "../market"
import type { AskedTrade, StakeShares } from "../money"
import type { OrderRequest } from "../orders"
import { turnPause } from "../rule"
import type { Rule } from "../rule"
import type { Micros, Price, Qty } from "../units"
import { tradeDay } from "./day-again"
import type { DayMoney, Traded } from "./day-again"
import { sinceTurn } from "./rule-engine"

/** One contract of the test, whichever strategies trade it. The same object every time. */
export interface DayContract {
  bars: Pick<MarketBars, "result" | "closeTs">
  /** The name of the hour that the contract is a strike of. Null for any other contract. */
  hour: string | null
}

/** One strategy at one market of the test. The same object every time. */
export interface DaySeat {
  /** Which strategy of the set. */
  part: number
  /** At the same moment the seat with the lower place goes first. */
  place: number
  rule: Rule
  fees: FeeSchedule
  /** The hour, for a rule that has one stake for all of its strikes. */
  hour: string | null
}

/** What a rule asked for at one moment. */
interface AskRow
  extends AskedTrade, Required<Pick<StakeShares, "edge" | "share">> {
  spot: Spot
  ts: number
  /** For a rule that buys in turns: when it asks again once this one counts as one of its buys. */
  againTs: number
  side: Side
  /** What the look at the book offered. Null when the size was held to no look. */
  offer: Qty | null
  /** The orders that take from the same look before it. */
  ahead: readonly number[]
}

/** An order of the test, or one that would have gone out had the account been another one. */
interface OrderRow extends Pick<OrderRequest, "book" | "price" | "postOnly"> {
  spot: Spot
  ts: number
  /** The ask that it buys for, or what the ask has left. Null for a sale. */
  ask: number | null
  /** Of an order for what the bid of its turn left: the ask of its own, by which the model of the stake sized it. Null for any other. */
  again: number | null
  /** Of an order that buys at once what the bid of its turn left: the orders that take from the look before it, by then. Null for any other. */
  ahead: readonly number[] | null
  /** Whether the account of the test let it go. */
  isSent: boolean
  /** When it was over, and the price that all of it traded at. Null when it bought nothing. */
  overTs: number
  met: Price | null
}

/**
 * The rows of a table, each field in an array of its own. A set that trades every minute of a
 * year asks more than a million times. As objects that takes five times the memory, which is
 * more than the nightly job has (`SET_DAYS` in `packages/live/src/jobs/score-sets.ts`).
 */
type Columns<Row> = { [Field in keyof Row]: Row[Field][] }

/** @returns The number of the row. */
function addRow<Row extends { ts: number }>(
  columns: Columns<Row>,
  row: Row
): number {
  for (const field in row) columns[field].push(row[field])
  return columns.ts.length - 1
}

/** An ask of a day, for as long as the test works on it. */
export interface DayAsk {
  at: number
  look: BookLook | null
  /** See `again` of an `OrderRow`. */
  again?: number
}

/** An order of a day, for as long as it is out. */
export interface DayOrder {
  at: number
  day: Day
  isSale: boolean
}

/** One seat at one contract, by their numbers in the day. */
export interface Spot {
  day: Day
  seat: number
  contract: number
  /** The number of the two together. */
  pair: number
}

/**
 * One look at one side of the book of a contract. All orders of an account that are decided
 * at that moment share it, whichever strategy sends them: each finds what those before it leave.
 */
export interface BookLook {
  ts: number
  /** What the book offered. */
  offer: Qty
  /** The orders that take from it, in the order they went out. One that waits in the book takes nothing. */
  takers: Taker[]
  /** Those before it that took at a price which now stands behind the best one. They count again once that is the best one. */
  behind: readonly Taker[]
}

export interface Taker {
  order: DayOrder
  /** How much of it went out in the test. */
  qty: Qty
  /** When it gets there. Until then the book does not show what it takes. */
  overTs: number
  /** What the book shows there. Null when it finds nobody, and so takes nothing. */
  shown: Price | null
}

/** What a look has left for the next order. The bot counts the same way (`apps/bot/src/book-left.ts`). */
export function leftOf<Taking>(
  { offer, takers }: { offer: Qty; takers: readonly Taking[] },
  sizeOf: (taker: Taking) => Qty
): Qty {
  let left = offer
  for (const taker of takers) left -= sizeOf(taker)
  return Math.max(0, left)
}

/** The result of a contract, as it came to one of the seats. */
export interface DayResult {
  ts: number
  seat: number
  contract: number
}

/** All contracts that close on one day of the test. */
export interface Day {
  asks: Columns<AskRow>
  orders: Columns<OrderRow>
  results: DayResult[]
  /**
   * What happened, once `isSorted` by time, then by the places of the seats, then as it was written
   * down. An order that goes out is twice its number, and one that is over is one more. A result is
   * -1 less its number.
   */
  events: number[]
  isSorted: boolean
  contracts: DayContract[]
  seats: DaySeat[]
  /** The pairs of each seat, by contract. */
  pairs: Map<number, number>[]
  /** The strikes of each hour. */
  hours: Map<string, number[]>
  /** How many spots there are. */
  counted: number
  /** What the test made on it. */
  made: Micros
}

const newDay = (): Day => ({
  asks: {
    ...{ spot: [], ts: [], againTs: [], side: [], offer: [], ahead: [] },
    ...{ each: [], eachAtMost: [], kelly: [], edge: [], share: [] },
  },
  orders: {
    ...{ spot: [], ts: [], book: [], price: [], postOnly: [] },
    ...{ ask: [], again: [], ahead: [], isSent: [], overTs: [], met: [] },
  },
  results: [],
  events: [],
  isSorted: true,
  contracts: [],
  seats: [],
  pairs: [],
  hours: new Map(),
  counted: 0,
  made: 0,
})

const NOBODY: readonly number[] = []
/** The numbers of these orders in their day. */
const numbersOf = (takers: readonly Taker[]): readonly number[] =>
  takers.length === 0 ? NOBODY : takers.map(({ order }) => order.at)

/** What a day makes of an account: what it is worth at the end of the day, given what it is worth at the start. */
export type DayOutcome = (worth: number) => number

/**
 * How much of the edge of a test the days have when they are played again: all of it, half
 * of it, or none. With half, every contract makes less by half of what a contract of its
 * strategy made on average. With none, by so much that a contract on average loses its fee
 * and no more, which is what buying at fair prices does. Where the test itself did no better
 * than that, nothing is taken off.
 */
export type Edge = "whole" | "half" | "none"

/** One order that opened a position in the test: how much of it, what that cost with its fee, and what the account was worth before it. */
export interface Opened {
  stake: Micros
  qty: Qty
  worth: Micros
}

/**
 * The orders of one strategy, each at the size that it has in an account of one size: how much
 * they bought, what that made, and what it paid in fees. The orders of a stake that follows the
 * edge are the larger the more edge they have. Were each counted once, the average would be too
 * low for the large ones, and an account "without an edge" would keep some of it.
 */
interface Average {
  qty: number
  made: number
  fees: number
}

type NewDayOrder = Pick<OrderRow, "ts" | "book" | "price" | "postOnly"> & {
  ask: DayAsk | null
  /** See `ahead` of an `OrderRow`. */
  takers?: readonly Taker[] | undefined
}

export interface DayBook {
  ask: (
    seat: DaySeat,
    contract: DayContract,
    ask: Omit<AskRow, "spot" | "againTs" | "offer" | "ahead"> &
      Pick<DayAsk, "look">
  ) => DayAsk
  /** An order that goes out. */
  out: (seat: DaySeat, contract: DayContract, order: NewDayOrder) => DayOrder
  /** The end of an order: the price that all of it traded at, or null when it bought nothing. */
  over: (order: DayOrder, ts: number, met: Price | null) => void
  /** An order that the account of the test did not let go, with what it would have met. */
  notSent: (
    seat: DaySeat,
    contract: DayContract,
    order: NewDayOrder,
    over: Pick<OrderRow, "overTs" | "met">
  ) => DayOrder
  /** The result of a contract, as it comes to this seat. */
  result: (contract: DayContract, seat: DaySeat) => void
  /** What the account of the test made on a contract in all. */
  made: (contract: DayContract, made: Micros) => void
  /** What one strategy made on one market, with the orders that opened its positions. */
  count: (
    part: number,
    made: Micros,
    fees: Micros,
    opened: readonly Opened[]
  ) => void
  /** What a day makes in an account that is worth so much when it begins, to the millionth of a dollar. */
  again: (day: number, worth: number) => number
  /** One outcome for each day, for a test that started with `start`: `again`, read from accounts close by. */
  outcomes: (start: Micros, edge?: Edge) => DayOutcome[]
}

/**
 * @param dayOf Which of the `days` a contract belongs to that closes at this moment.
 * @param settings Those of the account, which hold for every size of it.
 */
export function dayBook(
  days: number,
  dayOf: (closeTs: number) => number,
  settings: DayMoney
): DayBook {
  const book: (Day | undefined)[] = Array.from({ length: days })
  const { kind } = settings.money.sizing
  /** What the size of an order is a share of. A fixed stake is the same in every account. */
  const growsWith = ({ worth }: Opened): number =>
    kind === "contracts" || kind === "dollars" ? 1 : worth
  const averages: Average[] = []
  const spots = new Map<DaySeat, Map<DayContract, Spot>>()
  const places = new Map<DayContract, { day: Day; number: number }>()

  const placeOf = (contract: DayContract): { day: Day; number: number } => {
    const known = places.get(contract)
    if (known) return known
    const { bars, hour } = contract
    const day = (book[dayOf(bars.closeTs)] ??= newDay())
    const number = day.contracts.push(contract) - 1
    if (hour !== null)
      day.hours.set(hour, [...(day.hours.get(hour) ?? []), number])
    const place = { day, number }
    places.set(contract, place)
    return place
  }
  /** All contracts of a market close at the same time, so all spots of a seat are in one day. */
  const spotOf = (seat: DaySeat, contract: DayContract): Spot => {
    const at = spots.get(seat) ?? new Map<DayContract, Spot>()
    spots.set(seat, at)
    const known = at.get(contract)
    if (known) return known
    const { day, number } = placeOf(contract)
    const [first] = at.values()
    const own = first?.seat ?? day.seats.push(seat) - 1
    const spot = { day, seat: own, contract: number, pair: day.counted++ }
    ;(day.pairs[own] ??= new Map<number, number>()).set(number, spot.pair)
    at.set(contract, spot)
    return spot
  }
  const write = (day: Day, event: number): void => {
    day.events.push(event)
    day.isSorted = false
  }
  const addOrder = (
    seat: DaySeat,
    contract: DayContract,
    { ask, takers, ...order }: NewDayOrder,
    isSent: boolean
  ): DayOrder => {
    const spot = spotOf(seat, contract)
    const { day } = spot
    const at = addRow(day.orders, {
      ...order,
      ...{ spot, isSent, overTs: Infinity, met: null },
      ...{ ask: ask?.at ?? null, again: ask?.again ?? null },
      ahead: takers ? numbersOf(takers) : null,
    })
    write(day, 2 * at)
    return { at, day, isSale: ask === null }
  }
  const over: DayBook["over"] = ({ at, day }, ts, met) => {
    day.orders.overTs[at] = ts
    day.orders.met[at] = met
    write(day, 2 * at + 1)
  }
  /** The days that somebody asked about, with what the account was worth when they began. */
  let read: { start: Micros; readings: (Reading | null)[] } | null = null
  const readingsOf = (start: Micros): (Reading | null)[] => {
    if (read?.start === start) return read.readings
    let worth = start
    const readings = book.map((day): Reading | null => {
      if (!day) return null
      const was = worth
      worth += day.made
      return readingOf(day, was > 0 ? was : start, settings)
    })
    read = { start, readings }
    return readings
  }

  return {
    ask(seat, contract, { look, ...ask }) {
      const spot = spotOf(seat, contract)
      const { every, cooldown } = seat.rule
      const { ts } = ask
      const { closeTs } = contract.bars
      const againTs =
        every === undefined
          ? ts
          : ts -
            sinceTurn(every * 1_000, closeTs, ts) +
            turnPause(every, cooldown) * 1_000
      const offer = look?.offer ?? null
      const ahead = numbersOf(look?.takers ?? [])
      const row = { ...ask, spot, againTs, offer, ahead }
      return { at: addRow(spot.day.asks, row), look }
    },
    out: (seat, contract, order) => addOrder(seat, contract, order, true),
    over,
    notSent(seat, contract, one, { overTs, met }) {
      const order = addOrder(seat, contract, one, false)
      over(order, overTs, met)
      return order
    },
    result(contract, seat) {
      // Nobody asked for anything there.
      if (!places.has(contract)) return
      const { day, seat: number, contract: at } = spotOf(seat, contract)
      const ts = contract.bars.closeTs
      day.results.push({ ts, seat: number, contract: at })
      write(day, -day.results.length)
    },
    made(contract, made) {
      const known = places.get(contract)
      if (known) known.day.made += made
    },
    count(part, made, fees, opened) {
      const staked = opened.reduce((sum, { stake }) => sum + stake, 0)
      const average = (averages[part] ??= { qty: 0, made: 0, fees: 0 })
      for (const order of opened) {
        const per = growsWith(order)
        // What a market made is shared among its orders by what they cost.
        const share = order.stake / staked / per
        average.qty += order.qty / per
        average.made += made * share
        average.fees += fees * share
      }
    },
    again(at, worth) {
      const day = book[at]
      return day ? tradeDay(day, worth, settings).made : 0
    },
    outcomes(start, edge = "whole") {
      const less = averages.map(({ qty, made, fees }) =>
        qty === 0 || edge === "whole"
          ? 0
          : Math.max(0, edge === "half" ? made / 2 : made + fees) / qty
      )
      return readingsOf(start).map(
        (reading): DayOutcome =>
          (worth) =>
            reading && worth > 0
              ? Math.max(0, worth + reading(worth, less))
              : worth
      )
    },
  }
}

/** @param less What every hundredth of a contract makes less than in the test, by strategy. */
type Reading = (worth: number, less: readonly number[]) => number

/**
 * The sizes of account that a day is traded in to read the others from: so many for every
 * power of ten, each once somebody comes near it. Any other account makes what lies on the
 * straight line between the two next to it.
 */
const STEPS = 8
/**
 * Between two of those a day is traded in so many more accounts where a small difference in
 * size can change a lot: where a hundredth of a contract more or less counts, because the day
 * buys less than `COUNTED` with a few orders, and where the smallest trade kept an order back.
 */
const CLOSER = 8
const COUNTED: Qty = 1_024
const FEW_ORDERS = 64

/**
 * What `day` makes in accounts of any size. Trading it for every replay that draws it would
 * take minutes for a test of a year.
 *
 * @param was What the account of the test was worth when the day began. It is one of the accounts that the day is traded in.
 */
function readingOf(day: Day, was: Micros, settings: DayMoney): Reading {
  const known = new Map<number, Traded>()
  /** The largest account so far that bought nothing. No smaller one buys anything either. */
  let tooSmall = 0
  const tradedAt = (step: number): Traded => {
    const before = known.get(step)
    if (before) return before
    const start = was * 10 ** (step / STEPS / CLOSER)
    const traded = tradeDay(day, start, settings)
    if (traded.bought === 0) tooSmall = Math.max(tooSmall, start)
    known.set(step, traded)
    return traded
  }
  const isRough = ({ bought, isBelow }: Traded): boolean =>
    isBelow || (day.orders.ts.length < FEW_ORDERS && bought < COUNTED)
  const madeOf = (
    { made, opened }: Traded,
    less: readonly number[]
  ): number => {
    let left = made
    for (let part = 0; part < opened.length; part++)
      left -= (less[part] ?? 0) * (opened[part] ?? 0)
    return left
  }
  return (worth, less) => {
    if (worth <= tooSmall) return 0
    const at = Math.log10(worth / was) * STEPS
    let low = tradedAt(Math.floor(at) * CLOSER)
    let high = tradedAt((Math.floor(at) + 1) * CLOSER)
    if (isRough(low) || isRough(high)) {
      const step = Math.floor(at * CLOSER)
      low = tradedAt(step)
      high = tradedAt(step + 1)
    }
    const made = madeOf(low, less)
    const more = madeOf(high, less) - made
    return made + (more * (worth - low.start)) / (high.start - low.start)
  }
}
