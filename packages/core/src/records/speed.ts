/**
 * How fast the bot is: how late the numbers were that a turn was decided on, and
 * how long each step of an order took.
 *
 * Every time is put into a step of a tenth of a second and counted by the hour, so
 * the books stay small and the middle of a whole day can still be told. The exact
 * times of a signal stand in the signal log.
 */
import type { MarketView } from "../engine"

export type SpeedKey =
  /** How far the index in the odds was behind the price of the market. One that was ahead counts as zero. */
  | "index"
  /** From the end of the newest minute in the forecast to that reading of the index. */
  | "minute"
  /** The steps of an order, each from the end of the one before: from the price to the decision, */
  | "decided"
  /** until the books with the order in them were safe, */
  | "saved"
  /** until the order was handed to the place to trade, */
  | "sent"
  /** and until the exchange had answered. */
  | "answered"
  /** The whole way: from the moment that the index reading in the odds describes until the order was handed over. */
  | "tick"
  /** The bot's own part of that way: from hearing the reading. */
  | "heard"
  /**
   * How long the order waited until the books and then the signal log were saved, tries that failed included. `saved` is
   * the books alone. Also of an order that came too late. An older version reads past it.
   */
  | "waited"

export const SPEED_KEYS: readonly SpeedKey[] = [
  "index",
  "minute",
  "decided",
  "saved",
  "sent",
  "answered",
  "tick",
  "heard",
  "waited",
]

/** Times in milliseconds. One that nobody can tell is null or left out. */
export type Times = Partial<Record<SpeedKey, number | null>>

/** How often each step of time came up, by its length in milliseconds. */
type Steps = Record<string, number>

export interface SpeedHour {
  ts: number
  steps: Partial<Record<SpeedKey, Steps>>
}

/** What the bot keeps in its books. */
export interface SpeedCounts {
  /** When the counting began. */
  sinceTs: number
  /** Oldest first, one for each hour in which something was measured. */
  hours: SpeedHour[]
}

export interface SpeedOf {
  /** How many times it was measured. */
  count: number
  /** Half of them took no longer than this. */
  middleMs: number
  /** The slowest tenth took at least this long. */
  slowMs: number
}

/** What the status says about the hour that is under way and the 23 before it. */
export interface SpeedReport {
  sinceTs: number
  /** A step that was not measured is left out. */
  day: Partial<Record<SpeedKey, SpeedOf>>
}

const SECOND = 1_000
const HOUR = 3_600_000
const HOURS = 24

/** A tenth of a second below ten seconds, a whole one above, and ten minutes for everything longer. */
function stepOf(ms: number): number {
  const size = ms < 10 * SECOND ? 100 : SECOND
  return Math.min(600 * SECOND, Math.round(Math.max(0, ms) / size) * size)
}

const hourOf = (ts: number): number => Math.floor(ts / HOUR) * HOUR

/** How late the numbers were that a decision on this market rests on. */
export const latenessOf = ({
  indexDelayMs = null,
  minuteAgeMs = null,
}: Pick<MarketView, "indexDelayMs" | "minuteAgeMs">): Times => ({
  index: indexDelayMs,
  minute: minuteAgeMs,
})

/** The counts with these times added at `now`. The same counts when there is nothing to add. */
export function countSpeed(
  counts: SpeedCounts | null,
  now: number,
  times: Times
): SpeedCounts | null {
  const known = SPEED_KEYS.flatMap((key) => {
    const ms = times[key] ?? null
    return ms === null || !Number.isFinite(ms) ? [] : [{ key, ms }]
  })
  if (known.length === 0) return counts
  const { sinceTs, hours } = counts ?? { sinceTs: now, hours: [] }
  const ts = hourOf(now)
  const steps = { ...hours.find((hour) => hour.ts === ts)?.steps }
  for (const { key, ms } of known) {
    const step = `${stepOf(ms)}`
    steps[key] = { ...steps[key], [step]: (steps[key]?.[step] ?? 0) + 1 }
  }
  return {
    sinceTs,
    hours: [...hours.filter((hour) => hour.ts !== ts), { ts, steps }]
      .filter((hour) => hour.ts > ts - HOURS * HOUR)
      .sort((a, b) => a.ts - b.ts),
  }
}

function sumUp(all: readonly Steps[]): SpeedOf | null {
  const sums = new Map<number, number>()
  for (const steps of all)
    for (const [ms, n] of Object.entries(steps))
      sums.set(Number(ms), (sums.get(Number(ms)) ?? 0) + n)
  const sorted = [...sums].sort(([a], [b]) => a - b)
  const count = sorted.reduce((sum, [, n]) => sum + n, 0)
  /** The time at this place, counted from the fastest one. */
  const at = (place: number): number => {
    let passed = 0
    return sorted.find(([, n]) => (passed += n) >= place)?.[0] ?? 0
  }
  return count === 0
    ? null
    : {
        count,
        middleMs: at(Math.ceil(count / 2)),
        // The first of the slowest tenth, which is one time at least.
        slowMs: at(count - Math.ceil(count / 10) + 1),
      }
}

export function speedReport(counts: SpeedCounts, now: number): SpeedReport {
  const first = hourOf(now) - (HOURS - 1) * HOUR
  const hours = counts.hours.filter(({ ts }) => ts >= first)
  const day: SpeedReport["day"] = {}
  for (const key of SPEED_KEYS) {
    const sum = sumUp(
      hours.flatMap(({ steps }) => (steps[key] ? [steps[key]] : []))
    )
    if (sum !== null) day[key] = sum
  }
  return { sinceTs: counts.sinceTs, day }
}

/**
 * The step that takes longest in the middle, of those that were measured. The age of
 * the newest minute is no step: it says what the forecast rests on, not how long
 * something took. The way from the index and the wait for both saves are none either: they hold others. Null when there are not two steps to compare.
 */
export function slowestStep({
  day,
}: Pick<SpeedReport, "day">): Exclude<
  SpeedKey,
  "minute" | "tick" | "heard" | "waited"
> | null {
  const steps = (
    ["index", "decided", "saved", "sent", "answered"] as const
  ).flatMap((key) => {
    const speed = day[key]
    return speed ? [{ key, ...speed }] : []
  })
  const [slowest, next] = steps.sort(
    (a, b) => b.middleMs - a.middleMs || b.slowMs - a.slowMs
  )
  return slowest && next ? slowest.key : null
}

/* Reading what was saved. What cannot be read is left out, so that a measure is never a reason to stop. */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const isWhole = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0

const readSteps = (value: unknown): Steps =>
  Object.fromEntries(
    Object.entries(isRecord(value) ? value : {}).filter(
      (one): one is [string, number] =>
        /^\d{1,6}$/.test(one[0]) && isWhole(one[1])
    )
  )

/** Counts as they were saved. Null when there are none. */
export function readSpeed(value: unknown): SpeedCounts | null {
  if (!isRecord(value) || !isWhole(value.sinceTs)) return null
  const hours: unknown[] = Array.isArray(value.hours) ? value.hours : []
  return {
    sinceTs: value.sinceTs,
    hours: hours.flatMap((hour) => {
      if (!isRecord(hour) || !isWhole(hour.ts)) return []
      const saved = isRecord(hour.steps) ? hour.steps : {}
      const steps: SpeedHour["steps"] = {}
      for (const key of SPEED_KEYS)
        if (saved[key] !== undefined) steps[key] = readSteps(saved[key])
      return [{ ts: hour.ts, steps }]
    }),
  }
}

/** A report as a status holds it. Null when there is none. */
export function readSpeedReport(value: unknown): SpeedReport | null {
  if (!isRecord(value) || !isWhole(value.sinceTs)) return null
  const saved = isRecord(value.day) ? value.day : {}
  const day: SpeedReport["day"] = {}
  for (const key of SPEED_KEYS) {
    const one = saved[key]
    if (!isRecord(one)) continue
    const { count, middleMs, slowMs } = one
    if (isWhole(count) && count > 0 && isWhole(middleMs) && isWhole(slowMs))
      day[key] = { count, middleMs, slowMs }
  }
  return { sinceTs: value.sinceTs, day }
}
