/**
 * The price model's numbers, learned again every night.
 *
 * A coin's fixed numbers (volatility-coins.ts) are one picture of six weeks.
 * Markets change, and a forecast made with old numbers drifts away from the one
 * a rule was tested with. So the numbers can also come as a list of nights: one
 * set for each day, made at its first midnight from what was known by then.
 *
 * Every night learns the rhythm of the day from the four weeks before. Every
 * seventh, on Fridays, the regression is fitted again on the six weeks before.
 * It is a regression of logs, and it finds its way back to sizes by half the
 * variance of what the fit leaves over. This is the fit that the rule was
 * tested with (`research/study/official.py`), and the program that a test holds
 * it to is `research/model/export_nights.py`.
 *
 * A night holds from its midnight (UTC) until the next night's. When the set
 * changes, the forecast starts again from the last two days of minutes, because
 * the moves in its memory were divided by the old rhythm.
 *
 * Nothing here reads a clock or a store. A scheduled job keeps the minutes and
 * the nights and hands them over as data, the way the trust is handed over.
 */
import type { Learned } from "../learning/trust"
import { leastSquares } from "../math/least-squares"
import { squaredMoves } from "../readings"
import type { Rule } from "../rule"
import { placeInRhythm, rhythm } from "./volatility"
import type { MinuteClose } from "./volatility"
import type { CoinModel } from "./volatility-coins"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const MINUTES_A_DAY = 1_440

/** Days before a midnight from which the rhythm of the day is learned. */
const RHYTHM_DAYS = 28
/** Days before a refit from which the weights are learned, and the time from one refit to the next. */
const FIT_DAYS = 42
const REFIT_DAYS = 7
/** Every fifth minute is one line of the fit. The ones between would say nearly the same. */
const FIT_STEP = 5
/** A stretch without any move counts as this much a minute. It has no logarithm of its own. */
const STILL = 1e-13
/** The numbers of a night are kept to this many digits. */
const DIGITS = 8

/**
 * Days of minutes that a night rests on, counted back from its midnight: up to six
 * to the last refit, the days of the fit, one more for the averages of its first
 * line, and the days that the rhythm of that one is learned from.
 */
export const DAYS_BEHIND_A_NIGHT = REFIT_DAYS - 1 + FIT_DAYS + 1 + RHYTHM_DAYS

/** The numbers for one day. They take the place of the coin's fixed ones. */
export interface ModelNight extends Pick<
  CoinModel,
  "hours" | "minutes" | "horizons"
> {
  /**
   * Midnight UTC. The numbers hold for every moment after it, until the next
   * night's. They were made only from minutes that had ended by then. The minute
   * that ends at midnight sharp belongs to the day that ends.
   */
  ts: number
}

/**
 * Everything a night job has learned, for rules that go by it (`entry.numbers`).
 * Plain data that can be saved as JSON.
 */
export interface NightlyNumbers {
  /** By coin ("BTC"), oldest first. */
  nights: Readonly<Record<string, readonly ModelNight[]>>
  /**
   * What results have taught about the odds that these nights give, by series. It
   * belongs to these odds and to no others: how far odds can be trusted depends on
   * the numbers they were made with.
   */
  learned: Readonly<Record<string, Learned>>
}

/** How much a coin moved in every minute of a stretch of time. There are no holes. */
export interface MinuteMoves {
  /** When the first of the minutes ended. The next one ended a minute later, and so on. */
  from: number
  /** Each minute's four squared 15-second steps of the log price, added up. */
  moved: readonly number[]
}

/**
 * The moves of every minute that ended from `from` to `until`, both included.
 *
 * `index` are the minutes of the coin's official index. A minute counts as it was
 * measured there (`moved`). Where a reading was missing, the step between the last
 * prices of the two minutes on one exchange stands in: `spot`, oldest first, only
 * minutes in which it traded. A price holds until the next trade, so a minute that
 * nobody knows counts as one without a move. Whoever calls this has to know that
 * both sources were read to the end.
 */
export function minuteMoves(
  index: readonly MinuteClose[],
  spot: readonly MinuteClose[],
  from: number,
  until: number
): MinuteMoves {
  const measured = new Map(index.map(({ ts, moved }) => [ts, moved]))
  const moved: number[] = []
  let next = 0
  let price: number | null = null
  const priceAt = (ts: number): number | null => {
    for (let one = spot[next]; one && one.ts <= ts; one = spot[++next])
      price = one.close
    return price
  }
  let before = priceAt(from - MINUTE)
  for (let ts = from; ts <= until; ts += MINUTE) {
    const now = priceAt(ts)
    moved.push(
      measured.get(ts) ??
        (before === null || now === null ? 0 : squaredMoves([before, now]))
    )
    before = now
  }
  return { from, moved }
}

/**
 * The nights from midnight `from` to midnight `until`, both included, oldest first.
 * One is left out when `moves` does not reach back `DAYS_BEHIND_A_NIGHT` days from
 * it, when they end before it, and when the coin did not move enough to learn from.
 * What is later than a night's midnight has no influence on it.
 */
export function learnNights(
  model: CoinModel,
  moves: MinuteMoves,
  from: number,
  until: number
): ModelNight[] {
  const rhythms = new Map<number, Rhythm | null>()
  const rhythmOf = (midnight: number): Rhythm | null => {
    const known = rhythms.get(midnight)
    if (known !== undefined) return known
    const made = rhythmBefore(moves, midnight)
    rhythms.set(midnight, made)
    return made
  }
  const fits = new Map<number, CoinModel["horizons"] | null>()
  const nights: ModelNight[] = []
  for (let ts = Math.ceil(from / DAY) * DAY; ts <= until; ts += DAY) {
    const refit = lastRefit(ts)
    if (!fits.has(refit)) fits.set(refit, fitAt(model, moves, refit, rhythmOf))
    const own = rhythmOf(ts)
    const horizons = fits.get(refit)
    if (!own || !horizons) continue
    nights.push({
      ts,
      hours: own.hours.map(rounded),
      minutes: own.minutes.map(rounded),
      horizons: horizons.map(({ minutes, weights }) => ({
        minutes,
        weights: weights.map(rounded),
      })),
    })
  }
  return nights
}

type Rhythm = Pick<CoinModel, "hours" | "minutes">

const rounded = (value: number): number => Number(value.toPrecision(DIGITS))

/** The last Friday, 00:00 UTC, by a midnight. The first Friday of 1970 was day 1. */
function lastRefit(midnight: number): number {
  const day = midnight / DAY
  return (day - ((day - 1) % REFIT_DAYS)) * DAY
}

/** Whether the minutes from `began` to `ended` are all there. */
const covers = (
  { from, moved }: MinuteMoves,
  began: number,
  ended: number
): boolean =>
  from - MINUTE <= began && ended <= from + (moved.length - 1) * MINUTE

/** The move of the minute that began at `began`. */
const moveFrom = ({ from, moved }: MinuteMoves, began: number): number =>
  moved[(began + MINUTE - from) / MINUTE] ?? 0

/**
 * The rhythm of the day by the four weeks before a midnight: how large the moves of
 * each hour and of each minute of the hour were against all of them. It is scaled so
 * that taking it out leaves the average variance as it was.
 */
function rhythmBefore(moves: MinuteMoves, midnight: number): Rhythm | null {
  const first = midnight - RHYTHM_DAYS * DAY
  if (!covers(moves, first, midnight)) return null
  const byHour = createMeans(48)
  const byMinute = createMeans(60)
  const all = createMeans(1)
  for (let began = first; began < midnight; began += MINUTE) {
    const size = Math.sqrt(moveFrom(moves, began))
    const place = placeInRhythm(began)
    byHour.add(place.hour, size)
    byMinute.add(place.minute, size)
    all.add(0, size)
  }
  const [usual = 0] = all.read()
  const hours = byHour.read().map((size) => size / usual)
  const minutes = byMinute.read().map((size) => size / usual)
  // An hour in which nothing ever moves has no rhythm that could be taken out.
  if (![...hours, ...minutes].every((size) => size > 0 && size < Infinity))
    return null
  const squares = createMeans(1)
  for (let began = first; began < midnight; began += MINUTE)
    squares.add(0, rhythm({ hours, minutes }, began))
  const [square = 1] = squares.read()
  return { hours: hours.map((size) => size / Math.sqrt(square)), minutes }
}

/** The averages of `length` groups of numbers. */
function createMeans(length: number) {
  const sums = new Float64Array(length)
  const counts = new Float64Array(length)
  return {
    add(group: number, value: number): void {
      sums[group] = (sums[group] ?? 0) + value
      counts[group] = (counts[group] ?? 0) + 1
    },
    read: (): number[] =>
      Array.from(sums, (sum, group) => sum / Math.max(1, counts[group] ?? 0)),
  }
}

/**
 * The weights of the regression by the six weeks before a refit. Every line is one
 * moment: how much the coin had moved over each of the lags, and how much it moved
 * over the horizon that followed. No horizon reaches past the refit.
 */
function fitAt(
  model: CoinModel,
  moves: MinuteMoves,
  refit: number,
  rhythmOf: (midnight: number) => Rhythm | null
): CoinModel["horizons"] | null {
  const start = refit - (FIT_DAYS + 1) * DAY
  if (!covers(moves, start, refit)) return null
  /** The moves without their rhythm, added up: `total[i]` holds the first `i` minutes. */
  const total = new Float64Array((FIT_DAYS + 1) * MINUTES_A_DAY + 1)
  for (let i = 0; i < total.length - 1; i++) {
    const began = start + i * MINUTE
    const own = rhythmOf(Math.floor(began / DAY) * DAY)
    if (!own) return null
    total[i + 1] = (total[i] ?? 0) + moveFrom(moves, began) / rhythm(own, began)
  }
  /** The average move of the minutes from the `from`th to the `to`th. */
  const between = (from: number, to: number): number =>
    ((total[to] ?? 0) - (total[from] ?? 0)) / (to - from)

  const lines: number[] = []
  const columns = [1, ...model.lags].map((): number[] => [])
  for (let i = MINUTES_A_DAY; i < total.length; i += FIT_STEP) {
    const day = between(i - MINUTES_A_DAY, i)
    if (!(day > 0)) continue
    lines.push(i)
    const recent = model.lags.map((lag) =>
      Math.log(Math.max(between(i - lag, i), model.quietFloor * day))
    )
    for (const [place, value] of [1, ...recent].entries())
      columns[place]?.push(value)
  }

  const fitted: { minutes: number; weights: number[] }[] = []
  for (const { minutes } of model.horizons) {
    const used = lines.filter((i) => i + minutes < total.length - 1)
    const ahead = used.map((i) =>
      Math.log(Math.max(between(i, i + minutes), STILL))
    )
    const own = columns.map((column) => column.slice(0, used.length))
    const weights = leastSquares(own, ahead)
    if (!weights) return null
    const left = ahead.map((value, line) =>
      weights.reduce((rest, w, i) => rest - w * (own[i]?.[line] ?? 0), value)
    )
    const [base = 0, ...others] = weights
    fitted.push({ minutes, weights: [base + variance(left) / 2, ...others] })
  }
  return fitted
}

function variance(values: readonly number[]): number {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length
  return (
    values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length
  )
}

/**
 * The night whose numbers hold at `ts`: the newest one that began before it. Null
 * before the first. `nights` are oldest first.
 */
export function nightAt(
  nights: readonly ModelNight[],
  ts: number
): ModelNight | null {
  let [low, high] = [0, nights.length]
  while (low < high) {
    const middle = (low + high) >> 1
    if ((nights[middle]?.ts ?? Infinity) < ts) low = middle + 1
    else high = middle
  }
  return nights[low - 1] ?? null
}

/** A coin's numbers with those of a night in place of the fixed ones. */
export const modelOn = (
  model: CoinModel,
  { hours, minutes, horizons }: ModelNight
): CoinModel => ({ ...model, hours, minutes, horizons })

/** Where the numbers behind a rule's odds come from: `"nightly"`, or left out for the fixed ones and for a rule without odds. */
export const numbersOf = ({
  entry,
}: Pick<Rule, "entry">): "nightly" | undefined =>
  entry.kind === "edge" ? entry.numbers : undefined
