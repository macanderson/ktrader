/**
 * The index readings behind Kalshi's public chart.
 *
 * The chart shows the average of the last 60 readings, once a second, so it runs
 * about half a minute behind the price. To replay an old window as it was, the
 * readings themselves are needed.
 *
 * Each step of the running sum is the newest reading minus the one a minute
 * earlier. That gives every reading except for 60 unknown starting values. They
 * are chosen so that the price moves as little as possible from one second to
 * the next, which puts a few hours of readings within about a dollar.
 */

const MINUTE = 60

/** `averages` holds one value a second without gaps, at least an hour of them. The result has the same length. */
export function readingsFromAverage(averages: ArrayLike<number>): Float64Array {
  const n = averages.length
  if (n < 60 * MINUTE)
    throw new Error("an hour of averages is needed to recover the readings")

  // How far each second has moved from the starting value it shares with every 60th second.
  const moved = new Float64Array(n)
  for (let t = MINUTE; t < n; t++)
    moved[t] =
      (moved[t - MINUTE] ?? 0) +
      MINUTE * ((averages[t] ?? 0) - (averages[t - 1] ?? 0))

  const typical: number[] = []
  for (let phase = 0; phase < MINUTE; phase++) {
    const jumps: number[] = []
    for (let t = phase || MINUTE; t < n; t += MINUTE)
      jumps.push((moved[t] ?? 0) - (moved[t - 1] ?? 0))
    typical.push(median(jumps))
  }
  // Going once around the minute must lead back to where it started.
  const excess = typical.reduce((sum, jump) => sum + jump, 0) / MINUTE

  const start: number[] = [0]
  for (let phase = 1; phase < MINUTE; phase++)
    start.push((start[phase - 1] ?? 0) - (typical[phase] ?? 0) + excess)
  const level =
    (averages[MINUTE - 1] ?? 0) - start.reduce((sum, v) => sum + v, 0) / MINUTE

  return moved.map((value, t) => value + (start[t % MINUTE] ?? 0) + level)
}

/** One finished minute of the index. */
export interface IndexMinute {
  /** The end of the minute. */
  ts: number
  /** The reading at its end. */
  close: number
  /** How much the price moved on the way: `squaredMoves` of the readings 15 seconds apart. */
  moved: number
}

/** The whole minutes in readings one second apart. The first reading was known at `ts`, a full second. */
export function minutesFromReadings(
  ts: number,
  readings: ArrayLike<number>
): IndexMinute[] {
  const minutes: IndexMinute[] = []
  const secondsIn = (ts / 1_000) % MINUTE
  const first = secondsIn === 0 ? 0 : MINUTE - secondsIn
  for (let end = first + MINUTE; end < readings.length; end += MINUTE) {
    const prices = [60, 45, 30, 15, 0].map((ago) => readings[end - ago] ?? 0)
    minutes.push({
      ts: ts + end * 1_000,
      close: readings[end] ?? 0,
      moved: squaredMoves(prices),
    })
  }
  return minutes
}

/**
 * Steps of the log price, squared and added up. Over a minute that measures how
 * lively the price was far better than the distance between start and end does.
 */
export function squaredMoves(prices: readonly number[]): number {
  let sum = 0
  prices.forEach((price, i) => {
    const step = Math.log(price / (prices[i - 1] ?? price))
    sum += step * step
  })
  return sum
}

/** Shrugs off real price jumps, which a mean would spread over the whole minute. */
function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b)
  const middle = sorted.length >> 1
  const high = sorted[middle] ?? 0
  return sorted.length % 2 === 1 ? high : ((sorted[middle - 1] ?? 0) + high) / 2
}
