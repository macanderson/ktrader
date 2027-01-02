/**
 * What the charts of a bot's trades are drawn from: trades put together by day, hour,
 * strategy or price, a profit that adds up, and how single trades are spread. Dollars, cents
 * and percent come out as numbers for a drawing. The sums behind them are whole numbers.
 */
import { paidFor } from "../market"
import { shareInterval } from "../learning/margins"
import type { BotTrade } from "../records/bot-trades"
import { newYork, newYorkDay } from "../time"
import { CENT, CONTRACT, DOLLAR, type Micros, PRICE_ONE } from "../units"

/** A trade with a result, and the names it can be put together by. */
export interface ChartTrade {
  ticker: string
  ts: number
  side: BotTrade["side"]
  pnl: Micros
  paid: Micros
  fees: Micros
  qty: number
  price: number
  /** From 0 to 1: what its side of the contract paid. Null with contracts of both sides. */
  paidOut: number | null
  /** 0: money that belongs to a trade that is counted elsewhere. */
  count: 0 | 1
  names: Readonly<Partial<Record<NameGroup, string>>>
}
export type NameGroup = "strategy" | "contract_type" | "asset" | "bot"
export type TradeGroupBy =
  NameGroup | "day" | "week" | "weekday" | "hour" | "side" | "entry_price"
export type TradeMeasure =
  | "profit"
  | "average_profit"
  | "return"
  | "win_rate"
  | "trades"
  | "contracts"
  | "paid"
  | "fees"
type Value = number | null

/** The trades that have a result. The others made nothing yet, and nobody knows what they will. */
export const settledForChart = (
  trades: readonly BotTrade[],
  namesOf: (trade: BotTrade) => ChartTrade["names"]
): ChartTrade[] =>
  trades
    .flatMap((trade) => {
      const { ticker, ts, side, pnl, paid, fees, qty, price, result } = trade
      if (pnl === null || result === null) return []
      return [
        {
          ...{
            ticker,
            ts,
            side,
            pnl,
            paid,
            fees,
            qty,
            price,
            count: 1 as const,
          },
          paidOut: side === "both" ? null : paidFor(side, result) / PRICE_ONE,
          names: namesOf(trade),
        },
      ]
    })
    .sort((a, b) => a.ts - b.ts)

/* Groups */

const DAY = 86_400_000
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ")
const SIDES = { yes: "Yes", no: "No", both: "Both sides" } as const
/** Ends of the prices. Most of what is traded lies close to a dollar, so it is told apart more finely there. */
const PRICE_ENDS = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 95, 98, 100]
/** What is not in the list of names any more. */
const NO_NAME = "Not known"
export const OTHERS = "Others"

/** Days since 1970 of a day in New York. */
const dayNumber = (ts: number): number =>
  Date.parse(`${newYorkDay(ts)}T00:00:00Z`) / DAY
const dayName = (number: number): string => {
  const date = new Date(number * DAY)
  return `${MONTHS[date.getUTCMonth()] ?? ""} ${date.getUTCDate()}`
}
/** 1 January 1970 was a Thursday. */
const weekdayOf = (day: number): number => (day + 3) % 7

const hourName = (hour: number): string =>
  `${hour % 12 || 12} ${hour < 12 ? "AM" : "PM"}`

const priceRange = (price: number): number => {
  const end = PRICE_ENDS.findIndex((one) => price < one * CENT)
  return end < 0 ? PRICE_ENDS.length - 2 : Math.max(0, end - 1)
}

/** Where a trade stands in an order that the group has by itself. Null for names. */
function placeIn(by: TradeGroupBy, { ts, price, side }: ChartTrade): Value {
  switch (by) {
    case "day":
      return dayNumber(ts)
    case "week":
      return dayNumber(ts) - weekdayOf(dayNumber(ts))
    case "weekday":
      return weekdayOf(dayNumber(ts))
    case "hour":
      return newYork(ts).hour
    case "entry_price":
      return priceRange(price)
    case "side":
      return side === "yes" ? 0 : side === "no" ? 1 : 2
    case "strategy":
    case "contract_type":
    case "asset":
    case "bot":
      return null
  }
}

const range = (from: number, to: number, step = 1): number[] =>
  Array.from(
    { length: Math.floor((to - from) / step) + 1 },
    (_, at) => from + at * step
  )

/** Every place from the first to the last, so that one without a trade is there and empty. */
function placesOf(
  by: TradeGroupBy,
  trades: readonly ChartTrade[]
): { places: number[]; name: (place: number) => string } | null {
  const used = trades.flatMap((trade) => placeIn(by, trade) ?? [])
  const [from, to] = [Math.min(...used), Math.max(...used)]
  switch (by) {
    case "day":
      return { places: range(from, to), name: dayName }
    case "week":
      return { places: range(from, to, 7), name: dayName }
    case "weekday":
      return { places: range(0, 6), name: (at) => WEEKDAYS[at] ?? "" }
    case "hour":
      return { places: range(0, 23), name: hourName }
    case "entry_price":
      return {
        places: range(from, to),
        name: (at) => `${PRICE_ENDS[at] ?? 0}–${PRICE_ENDS[at + 1] ?? 100}¢`,
      }
    case "side":
      return {
        places: [...new Set(used)].sort(),
        name: (at) => Object.values(SIDES)[at] ?? "",
      }
    case "strategy":
    case "contract_type":
    case "asset":
    case "bot":
      return null
  }
}

export interface Group {
  name: string
  trades: ChartTrade[]
}

/**
 * The trades of each group. Days, hours and prices are all there, in their order. Names come
 * by how much they made, and the smallest of more than `most` are one group together.
 */
export function groupsOf(
  trades: readonly ChartTrade[],
  by: TradeGroupBy,
  most: number
): Group[] {
  if (trades.length === 0) return []
  const places = placesOf(by, trades)
  if (places) {
    const found = new Map(
      places.places.map((place) => [place, [] as ChartTrade[]])
    )
    for (const trade of trades) found.get(placeIn(by, trade) ?? -1)?.push(trade)
    return [...found].map(([place, own]) => ({
      name: places.name(place),
      trades: own,
    }))
  }
  const named = new Map<string, ChartTrade[]>()
  for (const trade of trades) {
    const name = trade.names[by as NameGroup] ?? NO_NAME
    const own = named.get(name)
    if (own) own.push(trade)
    else named.set(name, [trade])
  }
  const groups = [...named].map(([name, own]) => ({ name, trades: own }))
  const made = ({ trades: own }: Group): number =>
    own.reduce((sum, { pnl }) => sum + pnl, 0)
  const weight = (group: Group): number => Math.abs(made(group))
  const kept = groups.toSorted((a, b) => weight(b) - weight(a))
  const rest = kept.splice(groups.length > most ? most - 1 : most)
  return [
    ...kept.sort((a, b) => made(b) - made(a)),
    ...(rest.length > 0
      ? [{ name: OTHERS, trades: rest.flatMap((one) => one.trades) }]
      : []),
  ]
}

/* Measures */

/** The parts of a whole: only these can stand on each other. */
export const addsUp = (measure: TradeMeasure): boolean =>
  ["profit", "trades", "contracts", "paid", "fees"].includes(measure)

const sumOf = (
  trades: readonly ChartTrade[],
  key: "pnl" | "paid" | "fees" | "qty" | "count"
): number => trades.reduce((sum, trade) => sum + trade[key], 0)

export const countOf = (trades: readonly ChartTrade[]): number =>
  sumOf(trades, "count")

/** In dollars, percent or a count. Null without a trade: nothing was traded, which is not a zero. */
export function measured(
  trades: readonly ChartTrade[],
  measure: TradeMeasure
): Value {
  if (trades.length === 0) return null
  const count = countOf(trades)
  const paid = sumOf(trades, "paid")
  switch (measure) {
    case "profit":
      return sumOf(trades, "pnl") / DOLLAR
    case "average_profit":
      return count === 0 ? null : sumOf(trades, "pnl") / DOLLAR / count
    case "return":
      return paid === 0 ? null : (sumOf(trades, "pnl") / paid) * 100
    case "win_rate": {
      const counted = trades.filter((trade) => trade.count === 1)
      return count === 0
        ? null
        : (counted.filter(({ pnl }) => pnl > 0).length / count) * 100
    }
    case "trades":
      return count
    case "contracts":
      return sumOf(trades, "qty") / CONTRACT
    case "paid":
      return paid / DOLLAR
    case "fees":
      return sumOf(trades, "fees") / DOLLAR
  }
}

/** How far an average profit of a trade can be off, with 95% certainty, in dollars. Null for fewer than two. */
export function averageMargin(trades: readonly ChartTrade[]): Value {
  const made = trades.flatMap(({ count, pnl }) => (count ? [pnl / DOLLAR] : []))
  if (made.length < 2) return null
  const mean = made.reduce((sum, one) => sum + one, 0) / made.length
  const spread = made.reduce((sum, one) => sum + (one - mean) ** 2, 0)
  return 1.96 * Math.sqrt(spread / (made.length - 1) / made.length)
}

/** What each name made, divided by another group. Empty where a pair had no trade. */
export function crossed(
  trades: readonly ChartTrade[],
  {
    by,
    split,
    measure,
    most,
    mostParts,
  }: {
    by: TradeGroupBy
    split: TradeGroupBy
    measure: TradeMeasure
    most: number
    mostParts: number
  }
): {
  names: string[]
  parts: { name: string; values: Value[]; trades: Value[] }[]
} {
  const groups = groupsOf(trades, by, most)
  const placed = new Map<ChartTrade, number>()
  for (const [at, group] of groups.entries())
    for (const trade of group.trades) placed.set(trade, at)
  return {
    names: groups.map(({ name }) => name),
    parts: groupsOf(trades, split, mostParts).map((part) => {
      const cells = groups.map((): ChartTrade[] => [])
      for (const trade of part.trades)
        cells[placed.get(trade) ?? -1]?.push(trade)
      return {
        name: part.name,
        values: cells.map((own) => measured(own, measure)),
        trades: cells.map((own) => (own.length === 0 ? null : countOf(own))),
      }
    }),
  }
}

/* Over time and one by one */

/** The profit after each trade, and how far it was below its best until then. Both in dollars. The best starts at nothing. */
export function addedUp(
  trades: readonly ChartTrade[]
): { ts: number; made: number; below: number; trades: number }[] {
  let [made, best, count] = [0, 0, 0]
  const points: { ts: number; made: number; below: number; trades: number }[] =
    []
  for (const trade of trades) {
    made += trade.pnl
    count += trade.count
    best = Math.max(best, made)
    const point = {
      ts: trade.ts,
      made: made / DOLLAR,
      below: (made - best) / DOLLAR,
      trades: count,
    }
    // Two trades of one moment are one step.
    if (points.at(-1)?.ts === trade.ts) points[points.length - 1] = point
    else points.push(point)
  }
  return points
}

/** At most about `most` of them, in order, with the lowest and the highest of every stretch and the last. */
export function outlined<T>(
  points: readonly T[],
  most: number,
  valueOf: (point: T) => number
): T[] {
  if (points.length <= most) return [...points]
  const stretch = Math.ceil((points.length * 3) / most)
  const kept: T[] = []
  for (let from = 0; from < points.length; from += stretch) {
    const end = Math.min(points.length, from + stretch)
    let [low, high] = [from, from]
    for (let at = from; at < end; at++) {
      const point = points[at] as T
      if (valueOf(point) < valueOf(points[low] as T)) low = at
      if (valueOf(point) > valueOf(points[high] as T)) high = at
    }
    for (const at of [...new Set([low, high, end - 1])].sort((a, b) => a - b))
      kept.push(points[at] as T)
  }
  return kept
}

export type TradeNumber =
  "profit" | "return" | "entry_price" | "paid" | "contracts" | "hour"

/** One number of one trade: dollars, percent, cents, contracts, or an hour with its minutes. */
export function numberOf(
  { pnl, paid, price, qty, ts }: ChartTrade,
  of: TradeNumber
): Value {
  switch (of) {
    case "profit":
      return pnl / DOLLAR
    case "return":
      return paid === 0 ? null : (pnl / paid) * 100
    case "entry_price":
      return price / CENT
    case "paid":
      return paid / DOLLAR
    case "contracts":
      return qty / CONTRACT
    case "hour": {
      const { hour, minute } = newYork(ts)
      return hour + minute / 60
    }
  }
}

export interface Bin {
  from: number
  to: number
  value: number
}
/** How many numbers lie in each of about `count` ranges with round ends. One of them always ends at zero, so gains and losses never share one. */
export function binsOf(values: readonly number[], count: number): Bin[] {
  if (values.length === 0) return []
  const [min, max] = values.reduce(
    ([low, high], value) => [Math.min(low, value), Math.max(high, value)],
    [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]
  )
  const rough = (max - min || Math.abs(max) || 1) / count
  const power = 10 ** Math.floor(Math.log10(rough))
  const step = ([1, 2, 5].find((one) => one * power >= rough) ?? 10) * power
  const first = Math.floor(min / step)
  const last = Math.max(first, Math.ceil(max / step) - 1)
  const round = (value: number): number => Number(value.toPrecision(12))
  const bins = range(first, last).map((at) => ({
    from: round(at * step),
    to: round((at + 1) * step),
    value: 0,
  }))
  for (const value of values) {
    const bin =
      bins[Math.min(bins.length - 1, Math.floor(value / step) - first)]
    if (bin) bin.value += 1
  }
  return bins
}

/** What was paid as the odds, against how often that side won, in percent: a range of prices is one dot. */
export function paidAgainstWon(trades: readonly ChartTrade[]): {
  from: number
  to: number
  paid: number
  won: number
  low: number
  high: number
  trades: number
}[] {
  const ranges = new Map<number, ChartTrade[]>()
  for (const trade of trades) {
    if (trade.paidOut === null || trade.count === 0) continue
    const place = priceRange(trade.price)
    const own = ranges.get(place)
    if (own) own.push(trade)
    else ranges.set(place, [trade])
  }
  return [...ranges]
    .sort(([a], [b]) => a - b)
    .map(([place, own]) => {
      const mean = (read: (trade: ChartTrade) => number): number =>
        own.reduce((sum, trade) => sum + read(trade), 0) / own.length
      const { low, high } = shareInterval(
        own.map(({ ts, paidOut }) => ({
          day: newYorkDay(ts),
          value: paidOut ?? 0,
        }))
      )
      return {
        from: PRICE_ENDS[place] ?? 0,
        to: PRICE_ENDS[place + 1] ?? 100,
        paid: mean(({ price }) => price / CENT),
        won: mean(({ paidOut }) => paidOut ?? 0) * 100,
        ...{ low: low * 100, high: high * 100, trades: own.length },
      }
    })
}
