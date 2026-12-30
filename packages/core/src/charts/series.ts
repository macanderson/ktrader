/**
 * What the agent's charts are drawn from: bars out of single prices, and the lines that
 * traders put over them. Every function answers with one value for each bar, null as long
 * as it has seen too few, and a value rests on its own bar and those before it only.
 */

export interface TimedValue {
  ts: number
  value: number
}
export interface Bar {
  /** When it begins. */
  ts: number
  open: number
  high: number
  low: number
  close: number
}
type Line = (number | null)[]

const MINUTE = 60_000
const YEAR_MINUTES = 365 * 24 * 60

/** Bars of `minutes` each, on the clock. A stretch without a price has no bar. */
export function barsOf(points: readonly TimedValue[], minutes: number): Bar[] {
  const span = minutes * MINUTE
  const bars: Bar[] = []
  for (const { ts, value } of points) {
    const start = Math.floor(ts / span) * span
    const last = bars.at(-1)
    if (last?.ts === start) {
      last.high = Math.max(last.high, value)
      last.low = Math.min(last.low, value)
      last.close = value
    } else
      bars.push({
        ts: start,
        open: value,
        high: value,
        low: value,
        close: value,
      })
  }
  return bars
}

/** Joins bars into longer ones. */
export function longerBars(bars: readonly Bar[], minutes: number): Bar[] {
  const span = minutes * MINUTE
  const longer: Bar[] = []
  for (const bar of bars) {
    const start = Math.floor(bar.ts / span) * span
    const last = longer.at(-1)
    if (last?.ts === start) {
      last.high = Math.max(last.high, bar.high)
      last.low = Math.min(last.low, bar.low)
      last.close = bar.close
    } else longer.push({ ...bar, ts: start })
  }
  return longer
}

/** How long a bar is so that a chart of `minutes` stays readable. */
export const barMinutesFor = (minutes: number): number =>
  [1, 2, 5, 10, 15, 30, 60, 120].find((one) => minutes / one <= 240) ?? 240

/** The average of the last `count` values. */
export function movingAverage(values: readonly number[], count: number): Line {
  let sum = 0
  return values.map((value, at) => {
    sum += value - (at >= count ? (values[at - count] ?? 0) : 0)
    return at + 1 >= count ? sum / count : null
  })
}

/** An average in which newer values count more. It starts from the plain average of the first `count`. */
export function exponentialAverage(
  values: readonly number[],
  count: number
): Line {
  const weight = 2 / (count + 1)
  const plain = movingAverage(values.slice(0, count), count)
  let last: number | null = null
  return values.map((value, at) => {
    last = last === null ? (plain[at] ?? null) : last + weight * (value - last)
    return last
  })
}

/** The standard deviation of the last `count` values, around their own average. */
function deviation(values: readonly number[], count: number): Line {
  return values.map((_, at) => {
    if (at + 1 < count) return null
    const part = values.slice(at + 1 - count, at + 1)
    const mean = part.reduce((sum, value) => sum + value, 0) / count
    return Math.sqrt(
      part.reduce((sum, value) => sum + (value - mean) ** 2, 0) / count
    )
  })
}

/** The average with a band `widths` standard deviations above and below it. */
export function bands(
  values: readonly number[],
  count: number,
  widths: number
): { middle: Line; upper: Line; lower: Line } {
  const middle = movingAverage(values, count)
  const around = deviation(values, count)
  const at = (sign: 1 | -1): Line =>
    middle.map((value, index) => {
      const width = around[index]
      return value === null || width == null
        ? null
        : value + sign * widths * width
    })
  return { middle, upper: at(1), lower: at(-1) }
}

/** Wilder's relative strength index over `count` changes, from 0 to 100. 50 when nothing moved. */
export function relativeStrength(
  values: readonly number[],
  count: number
): Line {
  let up = 0
  let down = 0
  return values.map((value, at) => {
    const change = at === 0 ? 0 : value - (values[at - 1] ?? value)
    const gain = Math.max(change, 0)
    const loss = Math.max(-change, 0)
    if (at <= count) {
      up += gain / count
      down += loss / count
      if (at < count) return null
    } else {
      up += (gain - up) / count
      down += (loss - down) / count
    }
    return up + down === 0 ? 50 : (100 * up) / (up + down)
  })
}

/** How much the price moves, in percent a year, from the last `count` moves between bars. */
export function volatility(
  values: readonly number[],
  count: number,
  barMinutes: number
): Line {
  const moves = values.map((value, at) =>
    at === 0 ? 0 : Math.log(value / (values[at - 1] ?? value))
  )
  const scale = 100 * Math.sqrt(YEAR_MINUTES / barMinutes)
  // The first value has no move before it.
  return [null, ...deviation(moves.slice(1), count)]
    .slice(0, values.length)
    .map((one) => (one === null ? null : one * scale))
}

/** What each day added, from a running total. `dayOf` says when a moment's day began. */
export function dailyChanges(
  total: readonly TimedValue[],
  dayOf: (ts: number) => number
): TimedValue[] {
  const days: TimedValue[] = []
  let before = 0
  let last = 0
  for (const { ts, value } of total) {
    const day = dayOf(ts)
    const current = days.at(-1)
    if (current?.ts !== day) {
      before = last
      days.push({ ts: day, value: value - before })
    } else current.value = value - before
    last = value
  }
  return days
}
