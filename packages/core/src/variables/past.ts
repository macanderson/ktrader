/**
 * An asset's own past: what is big, fast, wide and far for this series at this hour. It is made of
 * tallies, one for each series and finished UTC day. The job that fills the table writes them, and
 * the bot reads the same ones. A day is measured against the days before it, never against itself.
 */
import type { Micros } from "../units"

export const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000

export const dayOf = (ts: number): number => Math.floor(ts / DAY_MS)
export const hourOf = (ts: number): number =>
  Math.floor((ts % DAY_MS) / HOUR_MS)

/**
 * Which seconds of a market make up "usual": those in which somebody could trade it. An order that
 * comes or goes and a trade show that. So a second counts once the market had one of them before it
 * and has the next one after it (`SubjectCounter` in `day-tallies.ts`). The empty book of a window that
 * waits for its opening has none before, the silence after the end has none after. A whole book, a
 * gap and a `complete` are about the connection and not about the market: a new connection begins
 * and ends nothing, and a busy market goes on counting with its next change.
 *
 * After its close a market counts nothing: its orders are cleared away then, and that is no second in which somebody
 * could trade it. A trade that arrives after the close is missing from the sizes, too.
 *
 * Limits, because nothing here knows when a market opens:
 * - Silence just before the close is left out like the silence after it. A book with one side empty
 *   counts as long as the other side changes or trades. Once both are still, the rest is left out.
 * - A market whose ticker does not say when it closes counts the silence before its orders are cleared away.
 * - What still waits at midnight (UTC) is left out: that day is finished.
 * - A market that a reader joins in the middle counts from its first change or trade on.
 *
 * It is a part of `Registry.id`, so that no past mixes days counted in two ways. Another rule needs
 * other words here.
 */
export const COUNTING =
  "from the first change or trade to the last before the close"

interface Mean {
  /** The sizes added up, without their signs. */
  sum: number
  seconds: number
}

/** One finished day of one series or index. Plain data: saved as JSON. */
export interface DayTally {
  /** The series, or the id of the index. */
  asset: string
  /** Days since 1970, UTC. */
  day: number
  /** `Registry.id` of the code that made it. */
  registry: string
  /** By hour of the day, then by variable. */
  hours: Record<number, Record<string, Mean>>
  /** How many orders there were of each size, by `sizeBand`. */
  sizes: Record<number, number>
}

export const newTally = (
  asset: string,
  day: number,
  registry: string
): DayTally => ({ asset, day, registry, hours: {}, sizes: {} })

export function countValue(
  tally: DayTally,
  hour: number,
  variable: string,
  raw: number
): void {
  const means = (tally.hours[hour] ??= {})
  const mean = (means[variable] ??= { sum: 0, seconds: 0 })
  mean.sum += Math.abs(raw)
  mean.seconds += 1
}

/** Adds what another tally has counted of the same day, without its orders. */
export function addValues(tally: DayTally, { hours }: DayTally): void {
  for (const [hour, more] of Object.entries(hours)) {
    const means = (tally.hours[Number(hour)] ??= {})
    for (const [variable, { sum, seconds }] of Object.entries(more)) {
      const mean = (means[variable] ??= { sum: 0, seconds: 0 })
      mean.sum += sum
      mean.seconds += seconds
    }
  }
}

/** Sizes are counted in bands 3% apart, as in `../flow/tiers.ts`, but from a cent up: the median order is small. */
const BAND = Math.log(1.03)
const CENT: Micros = 10_000
export const sizeBand = (effective: Micros): number =>
  effective < CENT ? 0 : 1 + Math.floor(Math.log(effective / CENT) / BAND)

export function countSize(
  tally: DayTally,
  effective: Micros,
  times: 1 | -1
): void {
  const band = sizeBand(effective)
  tally.sizes[band] = (tally.sizes[band] ?? 0) + times
}

export interface Past {
  /** The usual size of a variable at this hour of the day. Null when nothing is known or it never moved. */
  usual(variable: string, hour: number): number | null
  /** Bands above `big` hold big orders, those below `small` small ones. Null without any order. */
  sizes: { big: number; small: number } | null
}

/** The band that holds the order at this share, counted from the smallest. */
function bandAt(share: number, sizes: readonly [number, number][]): number {
  const all = sizes.reduce((sum, [, count]) => sum + count, 0)
  let seen = 0
  for (const [band, count] of sizes) {
    seen += count
    if (seen >= share * all) return band
  }
  return sizes.at(-1)?.[0] ?? 0
}

/** What `day` is measured against: the tallies of this asset from the `pastDays` days before it. */
export function pastOf(
  tallies: readonly DayTally[],
  {
    asset,
    day,
    registry,
    pastDays,
    bigAbove,
    smallBelow,
  }: Pick<DayTally, "asset" | "day" | "registry"> & {
    pastDays: number
    bigAbove: number
    smallBelow: number
  }
): Past {
  const days = tallies
    .filter(
      (one) => one.asset === asset && one.day < day && one.day >= day - pastDays
    )
    // In a fixed order, or the sums of two readers could differ in the last digit.
    .sort((a, b) => a.day - b.day)
  days.forEach((one, i) => {
    if (one.registry !== registry)
      throw new Error(
        `The tally of ${asset} for day ${one.day} was made by other variables or settings: ${one.registry}. Make it again with ${registry}.`
      )
    if (days[i - 1]?.day === one.day)
      throw new Error(`There are two tallies of ${asset} for day ${one.day}.`)
  })
  const counts = new Map<number, number>()
  for (const { sizes } of days)
    for (const [band, count] of Object.entries(sizes))
      counts.set(Number(band), (counts.get(Number(band)) ?? 0) + count)
  const sorted = [...counts]
    .filter(([, count]) => count > 0)
    .sort(([a], [b]) => a - b)
  const known = new Map<string, number | null>()
  return {
    usual(variable, hour) {
      const key = `${hour} ${variable}`
      const found = known.get(key)
      if (found !== undefined) return found
      const mean: Mean = { sum: 0, seconds: 0 }
      for (const { hours } of days) {
        const one = hours[hour]?.[variable]
        mean.sum += one?.sum ?? 0
        mean.seconds += one?.seconds ?? 0
      }
      const usual = mean.sum > 0 ? mean.sum / mean.seconds : null
      known.set(key, usual)
      return usual
    },
    sizes:
      sorted.length === 0
        ? null
        : { big: bandAt(bigAbove, sorted), small: bandAt(smallBelow, sorted) },
  }
}
