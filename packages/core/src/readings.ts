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

/** Shrugs off real price jumps, which a mean would spread over the whole minute. */
function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b)
  const middle = sorted.length >> 1
  const high = sorted[middle] ?? 0
  return sorted.length % 2 === 1 ? high : ((sorted[middle - 1] ?? 0) + high) / 2
}
