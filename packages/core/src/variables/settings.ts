/** The numbers behind the variables. None is a rule of the code, so none has a default where its source names none. */
import { STREAMS } from "./events"
import type { Stream } from "./events"
import { tradingHoursProblem } from "../trading-hours"
import type { Timetable } from "../trading-hours"

export interface VariableSettings {
  /**
   * How old each input is when a bot decides with it, in seconds. A variable of second t uses
   * nothing with a time after t minus this, however soon it arrived. What arrived later than
   * this is missing from the second, in the bot and in the table alike, and is counted
   * (`Seconds.arrivals`): that count says whether the age is honest.
   */
  ageSeconds: Readonly<
    Record<"book" | "trades" | "index", number> &
      // Left out, no variable of it is made.
      Partial<Record<Exclude<Stream, "book" | "trades" | "index">, number>>
  >
  /** The spans over which speed is measured. */
  spansSeconds: readonly number[]
  /** An order is big above this share of the series' own orders of the past days, small below the other. */
  bigAbove: number
  smallBelow: number
  /** How many days before the day in question are the asset's own past. */
  pastDays: number
  /**
   * How long after midnight (UTC) the day that ended is ready to be measured against, in seconds:
   * the job has to have made its tally, and the bot has to have read it. The past days have an age too.
   */
  pastAgeSeconds: number
  /** One volume bar is what the series trades on average in this many seconds of the same hour. */
  barSeconds: number
  /** Over how many of the last bars. */
  bars: readonly number[]
  /** How far back the trades of a bar may lie, in seconds. A quieter market has no bars. */
  barReachSeconds: number
  /**
   * The longer spans over which the index is looked at: swing, trend, range. Left out, no variable of them is made, so
   * settings from before they were added give the registry that they gave.
   */
  indexSpansSeconds?: readonly number[]
  /** The ids of indexes that every other index is read against, such as the one of Bitcoin. Left out: none. */
  leadingIndexes?: readonly string[]
  /** Lookbacks over whole minutes, in minutes, shortest first. Left out: no variable of them. */
  minuteSpans?: readonly number[]
  /** When US stocks trade, with the holidays and the short days of the years in question. Left out: no variable of them. */
  stockHours?: Timetable
}

/** The numbers that have a source. */
export const SOURCED_SETTINGS = {
  // The owner's plan for the per-second table, 31 December 2026.
  spansSeconds: [1, 5, 15, 60],
  bigAbove: 0.95,
  smallBelow: 0.5,
  pastDays: 7,
  // The study of volume bars of 31 December 2026.
  barSeconds: 15,
  bars: [1, 3, 10],
} as const satisfies Partial<VariableSettings>

/** How far back the price model looks (`lags` in `../pricing/volatility-params.json`), in seconds. */
export const INDEX_SPANS_SECONDS = [
  120, 300, 900, 1_800, 7_200, 28_800, 86_400,
] as const

/**
 * Numbers of the variables of the book that nobody measured and no source names: choices. Each one is a part of the name of
 * every column that reads it, so another number is another column and changes none that is there
 * (`book-choices.test.ts`). Put new ones behind the others.
 */
export const BOOK_CHOICES = {
  /** Which levels behind the best price have a column of their own. The best is 1. */
  deeperLevels: [2, 3, 4, 5],
  /** How far behind the best price the slope, the widest gap, the largest level and large changes are looked for, in cents. */
  nearCents: 10,
  /** How many contracts are bought or sold at once: a small order, and one ten and a hundred times as big. */
  orderContracts: [10, 100, 1_000],
  /** From how many times the usual size at the best price on a change of the book is large. */
  largeTimes: 5,
} as const

/**
 * The age of the index at which the strategies were tested. No source gives one for books or
 * trades, nor how late the past days are, nor a reach for bars: whoever makes a registry has to say them.
 */
export const TESTED_INDEX_AGE = 1

/** The moves of a longer span are taken over this many seconds, as the price model takes them (`../readings.ts`). */
const SWING_STEP = 15
/** A span has at most this many of them, so that a day costs no more than four hours. */
const MOST_STEPS = 960

/** How many seconds each move of a longer span takes. Null for a span that does not divide into whole ones. */
export function swingStepOf(span: number): number | null {
  const step = Math.max(SWING_STEP, span / MOST_STEPS)
  const isWhole = Number.isInteger(step) && Number.isInteger(span / step)
  return isWhole && span >= 2 * step ? step : null
}

/** How far back anything is looked at, in ms. Who keeps that much can forget the rest. */
export function reachOf({
  ageSeconds,
  spansSeconds,
  barReachSeconds,
  indexSpansSeconds,
}: VariableSettings): { market: number; index: number } {
  const market =
    Math.ceil(
      Math.max(
        // A change of speed compares two spans.
        2 * (spansSeconds.at(-1) ?? 0),
        barReachSeconds,
        // The newest minute is the newest for as long.
        ageSeconds.minutes === undefined ? 0 : 60
      ) +
        Math.max(...STREAMS.map((stream) => ageSeconds[stream] ?? 0)) +
        // A reading of the index counts for a second.
        1
    ) * 1_000
  return { market, index: market + (indexSpansSeconds?.at(-1) ?? 0) * 1_000 }
}

/** The id of an index as a part of a column's name: "ETHUSD_RTI" is "ethusd_rti". */
export const indexName = (id: string): string =>
  id.toLowerCase().replaceAll(/[^a-z0-9]+/g, "_")

const isRising = (list: readonly number[]): boolean =>
  list.length > 0 && list.every((one, i) => one > (list[i - 1] ?? 0))

/** Throws unless the numbers make sense. They come from a file. */
export function checkSettings(settings: VariableSettings): VariableSettings {
  const { ageSeconds, spansSeconds, bigAbove, smallBelow, bars } = settings
  const {
    indexSpansSeconds,
    leadingIndexes = [],
    minuteSpans = [],
    stockHours,
  } = settings
  const whole = [
    ...spansSeconds,
    ...bars,
    settings.pastDays,
    settings.pastAgeSeconds,
    settings.barSeconds,
    settings.barReachSeconds,
  ]
  const isAge = (age: number): boolean =>
    age >= 0 && Number.isInteger(age * 1_000)
  const hoursProblem = stockHours ? tradingHoursProblem(stockHours) : null
  const problem = ![
    ...[ageSeconds.book, ageSeconds.trades, ageSeconds.index],
  ].every(isAge)
    ? "ageSeconds needs book, trades and index, each from 0 up and in whole milliseconds"
    : !isRising(spansSeconds) || !isRising(bars)
      ? "spansSeconds and bars have to rise from above 0"
      : whole.some((one) => !(Number.isInteger(one) && one > 0))
        ? "spansSeconds, bars, pastDays, pastAgeSeconds, barSeconds and barReachSeconds are whole numbers above 0"
        : !(smallBelow > 0 && smallBelow <= bigAbove && bigAbove < 1)
          ? "smallBelow and bigAbove are shares, and small lies below big"
          : indexSpansSeconds !== undefined &&
              !(
                isRising(indexSpansSeconds) &&
                indexSpansSeconds.every((span) => swingStepOf(span) !== null)
              )
            ? "indexSpansSeconds have to rise, each from 30 up and a multiple of 15, and above 4 hours of 960"
            : new Set(leadingIndexes.map(indexName)).size !==
                  leadingIndexes.length ||
                leadingIndexes.some((id) => !/[a-z0-9]$/i.test(id))
              ? "leadingIndexes are ids of indexes, each named once"
              : !Object.values(ageSeconds).every(isAge)
                ? "every age in ageSeconds is from 0 up and in whole milliseconds"
                : !minuteSpans.every(
                      (one, i) =>
                        Number.isInteger(one) && one > (minuteSpans[i - 1] ?? 0)
                    )
                  ? "minuteSpans are whole minutes, the shortest first"
                  : hoursProblem && `stockHours: ${hoursProblem}`
  if (problem !== null)
    throw new Error(`Settings of the variables: ${problem}.`)
  return settings
}
