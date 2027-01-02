/**
 * What a searched rule can look at. Each variable is a column over the rows of `Looks`,
 * with its name, its version, its unit and the time at which the bot could know it. The
 * scoring knows none of them by name: to add one, write it here, and the leak test, the
 * grid and the coverage take it from this list.
 *
 * A published variable never changes, because the hash of a rule holds its name with the
 * version. Another way to work it out is another version.
 *
 * `read` gets the bars of one market and the last bar that has ended. It may look at that
 * bar and at the ones before it, and at what the market had when it opened. Whatever it
 * reads after that is a leak: `leaksOf` in `leaks.ts` finds it. It answers NaN for what
 * nobody knew, and a condition on NaN is never met.
 *
 * A value inside a minute is never worked out from bars of a minute. Variables of seconds
 * and of the order book come with a data layer of their own (`packages/core/src/variables`).
 */
import type { MarketBars } from "../backtest"
import { feePerContract } from "../fees"
import { combine } from "../learning/trust"
import { impliedOdds } from "../market"
import { newYork } from "../time"
import { PRICE_ONE } from "../units"
import { bidAt, endOfLook, offerAt, spreadAt } from "./looks"
import type { Looks, RowSide } from "./looks"

export interface SearchVariable {
  /** The name and the version: "price@1". */
  id: string
  /** Thresholds are in it. A column in cents holds price units, hundredths of a cent, so that nothing is rounded before it is compared. */
  unit:
    | "cents"
    | "bps"
    | "minutes"
    | "deviations"
    | "ratio"
    | "hour"
    | "day"
    | "flag"
  words: string
  /** How many minutes it looks back. Left out, it has no such number. */
  lookbacks?: readonly number[]
  /** When the bot has it, in milliseconds after the bar ended. */
  knownAfterMs: number
  /** Whether it says the opposite for the other side, so that one row mirrors the other. */
  isMirrored: boolean
  read: (
    bars: MarketBars,
    bar: number,
    side: RowSide,
    lookback: number,
    looks: Pick<Looks, "fees" | "trustOf">
  ) => number
}

const sign = (side: RowSide): number => (side === 0 ? 1 : -1)

/** The middle of bid and ask of YES, in price units. NaN when one of them is missing. */
function middle(bars: MarketBars, bar: number): number {
  const bid = bars.bid[bar] ?? 0
  const ask = bars.ask[bar] ?? 0
  return bid > 0 && ask > 0 ? (bid + ask) / 2 : NaN
}

/** The index at the end of a bar. -1 is the open, and what is below lies before it. */
function indexAt(bars: MarketBars, bar: number): number {
  const value =
    bar < 0 ? bars.history[bars.history.length + bar] : bars.index[bar]
  return value !== undefined && value > 0 ? value : NaN
}

/** How far the index rose over these minutes, in hundredths of a percent. */
const rise = (bars: MarketBars, bar: number, minutes: number): number =>
  (indexAt(bars, bar) / indexAt(bars, bar - minutes) - 1) * 10_000

/** The size of a usual minute of the index over the last minutes, in hundredths of a percent. */
function usualMinute(bars: MarketBars, bar: number, minutes: number): number {
  let sum = 0
  for (let back = 0; back < minutes; back++)
    sum += rise(bars, bar - back, 1) ** 2
  return Math.sqrt(sum / minutes)
}

/** Odds minus price minus fee for the buyer of a side, in price units, worked out step by step as `edgeAt` in rules/signal.ts does. Odds of 0 are unknown. */
function edge(
  yes: number,
  bars: MarketBars,
  bar: number,
  side: RowSide,
  { fees }: Pick<Looks, "fees">
): number {
  const price = offerAt(bars, bar, side)
  if (!(yes > 0) || price === 0) return NaN
  const mine = side === 0 ? yes : 1 - yes
  return mine * PRICE_ONE - price - feePerContract(price, fees, "taker")
}

const oddsMove = (bars: MarketBars, bar: number, back: number): number => {
  const now = bars.nightly?.odds[bar] ?? 0
  const then = bars.nightly?.odds[bar - back] ?? 0
  return now > 0 && then > 0 ? now - then : NaN
}

const priceMove = (bars: MarketBars, bar: number, back: number): number =>
  middle(bars, bar) - middle(bars, bar - back)

const MINUTES_IN_MARKET = [1, 2, 3, 5, 8] as const
const MINUTES_OF_INDEX = [1, 2, 3, 5, 10, 15, 30] as const

export const SEARCH_VARIABLES: readonly SearchVariable[] = [
  {
    id: "price@1",
    unit: "cents",
    words: "What the side costs now",
    knownAfterMs: 0,
    isMirrored: false,
    read: (bars, bar, side) => offerAt(bars, bar, side) || NaN,
  },
  {
    id: "bid@1",
    unit: "cents",
    words: "The best bid for the side: what an order that waits there pays",
    knownAfterMs: 0,
    isMirrored: false,
    read: (bars, bar, side) => bidAt(bars, bar, side) || NaN,
  },
  {
    id: "middle@1",
    unit: "cents",
    words: "The middle of bid and ask of the side",
    knownAfterMs: 0,
    isMirrored: false,
    read: (bars, bar, side) => {
      const yes = middle(bars, bar)
      return side === 0 ? yes : PRICE_ONE - yes
    },
  },
  {
    id: "edge@1",
    unit: "cents",
    words: "The nightly odds of the side above its price after the fee",
    knownAfterMs: 0,
    isMirrored: false,
    read: (bars, bar, side, _, looks) =>
      edge((bars.nightly?.odds[bar] ?? 0) / PRICE_ONE, bars, bar, side, looks),
  },
  {
    id: "edge-fixed@1",
    unit: "cents",
    words: "The odds with the fixed numbers above the price after the fee",
    knownAfterMs: 0,
    isMirrored: false,
    read: (bars, bar, side, _, looks) =>
      edge((bars.odds[bar] ?? 0) / PRICE_ONE, bars, bar, side, looks),
  },
  {
    id: "edge-blended@1",
    unit: "cents",
    words:
      "The nightly odds, mixed with the price by how far they were right so far, above the price after the fee",
    knownAfterMs: 0,
    isMirrored: false,
    read: (bars, bar, side, _, looks) => {
      const model = (bars.nightly?.odds[bar] ?? 0) / PRICE_ONE
      const market = impliedOdds({
        bid: bars.bid[bar] || null,
        ask: bars.ask[bar] || null,
      })
      if (!looks.trustOf || model === 0 || market === null) return NaN
      const ts = endOfLook(bars, bar)
      const { odds } = combine(looks.trustOf(bars), bars, ts, model, market)
      return edge(odds, bars, bar, side, looks)
    },
  },
  {
    id: "minutes-left@1",
    unit: "minutes",
    words: "Minutes to the close",
    knownAfterMs: 0,
    isMirrored: false,
    read: (bars, bar) => (bars.closeTs - endOfLook(bars, bar)) / 60_000,
  },
  {
    id: "spread@1",
    unit: "cents",
    words: "How far bid and ask are apart",
    knownAfterMs: 0,
    isMirrored: false,
    read: (bars, bar) => spreadAt(bars, bar),
  },
  {
    id: "price-move@1",
    unit: "cents",
    words: "How far the price moved toward the side",
    lookbacks: MINUTES_IN_MARKET,
    knownAfterMs: 0,
    isMirrored: true,
    read: (bars, bar, side, back) => sign(side) * priceMove(bars, bar, back),
  },
  {
    id: "index-move@1",
    unit: "bps",
    words: "How far the underlying moved toward the side",
    lookbacks: MINUTES_OF_INDEX,
    knownAfterMs: 0,
    isMirrored: true,
    read: (bars, bar, side, back) => sign(side) * rise(bars, bar, back),
  },
  {
    id: "index-speed@1",
    unit: "ratio",
    words:
      "The same move against the usual minute of the half hour before it began",
    lookbacks: [1, 2, 3],
    knownAfterMs: 0,
    isMirrored: true,
    read: (bars, bar, side, back) =>
      (sign(side) * rise(bars, bar, back)) /
      (usualMinute(bars, bar - back, 20) * Math.sqrt(back)),
  },
  {
    id: "wildness@1",
    unit: "bps",
    words: "The size of a usual minute of the underlying",
    lookbacks: [5, 15, 30],
    knownAfterMs: 0,
    isMirrored: false,
    read: (bars, bar, _, back) => usualMinute(bars, bar, back),
  },
  {
    id: "waking@1",
    unit: "ratio",
    words: "The usual minute of the last 5 against that of the last 30",
    knownAfterMs: 0,
    isMirrored: false,
    read: (bars, bar) => usualMinute(bars, bar, 5) / usualMinute(bars, bar, 30),
  },
  {
    id: "distance@1",
    unit: "bps",
    words: "How far the underlying is on the winning side of the strike",
    knownAfterMs: 0,
    isMirrored: true,
    read: (bars, bar, side) =>
      bars.floorStrike === null
        ? NaN
        : sign(side) * (indexAt(bars, bar) / bars.floorStrike - 1) * 10_000,
  },
  {
    id: "safety@1",
    unit: "deviations",
    words: "That distance against the move that is still to be expected",
    knownAfterMs: 0,
    isMirrored: true,
    read: (bars, bar, side) => {
      const move = bars.nightly?.expectedMove ?? bars.expectedMove
      if (bars.floorStrike === null || move === null) return NaN
      const left =
        (bars.closeTs - endOfLook(bars, bar)) / (bars.closeTs - bars.openTs)
      const away = indexAt(bars, bar) / bars.floorStrike - 1
      return (sign(side) * away) / (move * Math.sqrt(left))
    },
  },
  {
    id: "bar-range@1",
    unit: "cents",
    words: "Between the lowest and the highest trade of the last minute",
    knownAfterMs: 0,
    isMirrored: false,
    read: (bars, bar) => {
      const low = bars.low[bar] ?? 0
      const high = bars.high[bar] ?? 0
      return low > 0 && high > 0 ? high - low : NaN
    },
  },
  {
    id: "last-window@1",
    unit: "deviations",
    words: "How far the window before went toward the side",
    knownAfterMs: 0,
    isMirrored: true,
    read: (bars, _bar, side) =>
      bars.lastWindowSd === null ? NaN : sign(side) * bars.lastWindowSd,
  },
  {
    id: "odds-move@1",
    unit: "cents",
    words: "How far the nightly odds moved toward the side",
    lookbacks: [1, 2, 3, 5],
    knownAfterMs: 0,
    isMirrored: true,
    read: (bars, bar, side, back) => sign(side) * oddsMove(bars, bar, back),
  },
  {
    id: "price-lag@1",
    unit: "cents",
    words: "How much further the odds moved toward the side than its price",
    lookbacks: [1, 2, 3, 5],
    knownAfterMs: 0,
    isMirrored: true,
    read: (bars, bar, side, back) =>
      sign(side) * (oddsMove(bars, bar, back) - priceMove(bars, bar, back)),
  },
  {
    id: "time-ahead@1",
    unit: "ratio",
    words: "The share of the minutes so far that ended with the side ahead",
    knownAfterMs: 0,
    isMirrored: false,
    read: (bars, bar, side) => {
      let [ahead, known] = [0, 0]
      for (let at = 0; at <= bar; at++) {
        const yes = middle(bars, at)
        if (Number.isNaN(yes)) continue
        known++
        if ((side === 0 ? yes : PRICE_ONE - yes) > PRICE_ONE / 2) ahead++
      }
      return known === 0 ? NaN : ahead / known
    },
  },
  {
    id: "hour@1",
    unit: "hour",
    words: "The hour of the day in New York",
    knownAfterMs: 0,
    isMirrored: false,
    read: (bars, bar) => hourOf(endOfLook(bars, bar)),
  },
  {
    id: "weekend@1",
    unit: "flag",
    words: "1 on Saturday and Sunday in New York",
    knownAfterMs: 0,
    isMirrored: false,
    read: (bars, bar) => {
      const { weekday } = newYork(endOfLook(bars, bar))
      return weekday === 0 || weekday === 6 ? 1 : 0
    },
  },
  {
    id: "side-yes@1",
    unit: "flag",
    words: "1 for YES and 0 for NO",
    knownAfterMs: 0,
    isMirrored: false,
    read: (_bars, _bar, side) => (side === 0 ? 1 : 0),
  },
]

const hourOf = (ts: number): number => newYork(ts).hour

/** What nobody can search yet, and what would open it. The coverage shows these as "no data". */
export const MISSING_VARIABLES: readonly { id: string; needs: string }[] = [
  {
    id: "big-orders",
    needs: "The size of single trades. Saved days of a minute have none.",
  },
  {
    id: "book-depth",
    needs: "Recorded order books, and a replay of events for the fills.",
  },
  {
    id: "speed-in-seconds",
    needs: "Recorded trades and prices by the second, and a replay of events.",
  },
]

export function variableOf(id: string): SearchVariable {
  const found = SEARCH_VARIABLES.find((one) => one.id === id)
  if (!found)
    throw new Error(
      `There is no search variable ${id}. packages/core/src/search/variables.ts has the list.`
    )
  return found
}
