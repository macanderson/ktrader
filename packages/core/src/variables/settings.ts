/** The numbers behind the variables. None is a rule of the code, so none has a default where its source names none. */
import type { Stream } from "./events"

export interface VariableSettings {
  /**
   * How old each input is when a bot decides with it, in seconds. A variable of second t uses
   * nothing with a time after t minus this, however soon it arrived. What arrived later than
   * this is missing from the second, in the bot and in the table alike, and is counted
   * (`Seconds.arrivals`): that count says whether the age is honest.
   */
  ageSeconds: Readonly<Record<Stream, number>>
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

/**
 * The age of the index at which the strategies were tested. No source gives one for books or
 * trades, nor how late the past days are, nor a reach for bars: whoever makes a registry has to say them.
 */
export const TESTED_INDEX_AGE = 1

const isRising = (list: readonly number[]): boolean =>
  list.length > 0 && list.every((one, i) => one > (list[i - 1] ?? 0))

/** Throws unless the numbers make sense. They come from a file. */
export function checkSettings(settings: VariableSettings): VariableSettings {
  const { ageSeconds, spansSeconds, bigAbove, smallBelow, bars } = settings
  const whole = [
    ...spansSeconds,
    ...bars,
    settings.pastDays,
    settings.pastAgeSeconds,
    settings.barSeconds,
    settings.barReachSeconds,
  ]
  const problem = [ageSeconds.book, ageSeconds.trades, ageSeconds.index].some(
    (age) => !(age >= 0 && Number.isInteger(age * 1_000))
  )
    ? "ageSeconds needs book, trades and index, each from 0 up and in whole milliseconds"
    : !isRising(spansSeconds) || !isRising(bars)
      ? "spansSeconds and bars have to rise from above 0"
      : whole.some((one) => !(Number.isInteger(one) && one > 0))
        ? "spansSeconds, bars, pastDays, pastAgeSeconds, barSeconds and barReachSeconds are whole numbers above 0"
        : !(smallBelow > 0 && smallBelow <= bigAbove && bigAbove < 1)
          ? "smallBelow and bigAbove are shares, and small lies below big"
          : null
  if (problem !== null)
    throw new Error(`Settings of the variables: ${problem}.`)
  return settings
}
