/**
 * How far Bitcoin is likely to move between now and the close.
 *
 * Volatility has a daily rhythm and a memory. The rhythm is a table: how lively
 * each hour and each minute of the hour usually is. The memory is a regression
 * on how much the price really moved over the last 2 minutes, 5 minutes and so
 * on up to 24 hours, with the rhythm taken out.
 *
 * research/model/export_params.py fits the numbers. The formulas are those of
 * the study (research/study/common.py), and a test holds this file to them.
 */
import { squaredMoves } from "../readings"
import params from "./volatility-params.json"

const MINUTE = 60_000
/** Minutes of history a forecast needs. */
export const HISTORY_MINUTES = 1_440
/** This many minutes in a row without a price still count as a quiet market. More than that is missing data. */
export const LONGEST_GAP = 5

/** The last price of a finished minute. `ts` is when that minute ended. */
export interface MinuteClose {
  ts: number
  close: number
  /**
   * How much the price moved on the way: `squaredMoves` of official readings 15
   * seconds apart. Where that is unknown, the step from the last close has to do.
   */
  moved?: number
}

/** Everything the forecast remembers. Plain data: replace it, never edit it. */
export interface Volatility {
  /** The newest finished minute. */
  last: MinuteClose
  /** Squared moves of the last 24 hours, one a minute, oldest first, with the daily rhythm taken out. */
  moves: readonly number[]
  /** Expected squared move per minute, without the rhythm, for each horizon in the parameter file. */
  levels: readonly number[]
}

const isPrice = (value: number): boolean => value > 0 && value < Infinity

const minutesBetween = (from: MinuteClose, to: MinuteClose): number =>
  Math.round((to.ts - from.ts) / MINUTE)

/** How lively the minute starting at `ts` usually is, as a multiple of the average variance. */
function rhythm(ts: number): number {
  const minute = Math.floor(ts / MINUTE)
  const hour = Math.floor(minute / 60)
  // UTC. Day 0 was a Thursday, so adding 3 makes Monday 0 and the weekend 5 and 6.
  const weekend = (Math.floor(hour / 24) + 3) % 7 >= 5
  const size =
    (params.hours[(hour % 24) + (weekend ? 24 : 0)] ?? 1) *
    (params.minutes[minute % 60] ?? 1)
  return size * size
}

/** Squared moves between two closes. A minute without a price counts as no move. Null when too many are missing. */
function movesBetween(from: MinuteClose, to: MinuteClose): number[] | null {
  const missing = minutesBetween(from, to) - 1
  if (missing > LONGEST_GAP) return null
  // After a hole the step between the closes holds all that happened in it.
  const known = missing === 0 ? to.moved : undefined
  const moved = known ?? squaredMoves([from.close, to.close])
  const quiet = Array.from({ length: missing }, () => 0)
  return [...quiet, moved / rhythm(to.ts - MINUTE)]
}

const average = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length

function forecast(
  last: MinuteClose,
  history: readonly number[]
): Volatility | null {
  const moves = history.slice(-HISTORY_MINUTES)
  const day = average(moves)
  // A price that never moved says nothing about how far it might.
  if (!(day > 0)) return null
  const recent = params.lags.map((lag) =>
    Math.log(Math.max(average(moves.slice(-lag)), params.quietFloor * day))
  )
  const levels = params.horizons.map(({ weights: [base = 0, ...weights] }) => {
    const log = weights.reduce((sum, w, i) => sum + w * (recent[i] ?? 0), base)
    return Math.max(Math.exp(log), params.levelFloor * day)
  })
  return { last, moves, levels }
}

/**
 * Starts from history: at least 1,440 closes, oldest first. Null when there are
 * fewer, or when the price never moved. Holes in the history are skipped.
 */
export function createVolatility(
  closes: readonly MinuteClose[]
): Volatility | null {
  const moves: number[] = []
  let last: MinuteClose | null = null
  let used = 0
  for (const next of closes) {
    if (!isPrice(next.close)) continue
    if (last && minutesBetween(last, next) < 1) continue
    if (last) moves.push(...(movesBetween(last, next) ?? []))
    last = next
    used++
  }
  return last && used >= HISTORY_MINUTES ? forecast(last, moves) : null
}

/**
 * Adds a minute that has just finished. A minute it already has is ignored.
 * Null after a gap of more than `LONGEST_GAP` minutes: start again from history.
 */
export function addMinute(
  volatility: Volatility,
  next: MinuteClose
): Volatility | null {
  const { last, moves } = volatility
  if (!isPrice(next.close) || minutesBetween(last, next) < 1) return volatility
  const added = movesBetween(last, next)
  return added && forecast(next, [...moves, ...added])
}

/** The level fitted for the horizon closest to this many minutes. The shorter one wins a tie. */
function levelFor(volatility: Volatility, minutes: number): number {
  let level = 0
  let closest = Infinity
  params.horizons.forEach((horizon, i) => {
    const distance = Math.abs(minutes - horizon.minutes)
    if (distance >= closest) return
    closest = distance
    level = volatility.levels[i] ?? 0
  })
  return level
}

/** Goes from `from` to `to` minute by minute and adds up the rhythm. `counts` says how many minutes each stretch is worth. */
function addUp(
  from: number,
  to: number,
  counts: (start: number, end: number) => number
): number {
  let total = 0
  let start = from
  while (start < to) {
    const end = Math.min(to, (Math.floor(start / MINUTE) + 1) * MINUTE)
    total += rhythm(start) * counts(start, end)
    start = end
  }
  return total
}

/**
 * Variance of ln(price at `to` / price at `from`). Its square root times the
 * price is the size of a normal move in dollars.
 */
export function returnVariance(
  volatility: Volatility,
  from: number,
  to: number
): number {
  return (
    levelFor(volatility, (to - from) / MINUTE) *
    addUp(from, to, (start, end) => (end - start) / MINUTE)
  )
}

/**
 * Variance of ln(settlement average / price at `from`) for a contract that
 * settles on the average of the 60 seconds before `closeTs`.
 *
 * A move before that minute shifts the whole average. A move inside it shifts
 * only the part still to come, so the minute as a whole counts for a third.
 * Once it has started, `settlement.ts` also knows the readings so far.
 */
export function settlementVariance(
  volatility: Volatility,
  from: number,
  closeTs: number
): number {
  const worth = (ts: number): number => {
    const minutes = (closeTs - ts) / MINUTE
    return minutes > 1 ? minutes - 2 / 3 : (minutes * minutes * minutes) / 3
  }
  return (
    levelFor(volatility, (closeTs - from) / MINUTE) *
    addUp(from, closeTs, (start, end) => worth(start) - worth(end))
  )
}

const WINDOW = 15 * MINUTE

/**
 * How far Bitcoin moved in the 15 minutes before `openTs`, in standard deviations
 * expected at that moment. `closeAt` knows the last price of the minute that ended
 * then. Null when one of the prices is missing.
 */
export function moveBefore(
  volatility: Volatility,
  openTs: number,
  closeAt: (ts: number) => number | undefined
): number | null {
  /** About the average of a minute, which is what windows open and settle on. */
  const averageBefore = (ts: number): number =>
    ((closeAt(ts - MINUTE) ?? NaN) + (closeAt(ts) ?? NaN)) / 2
  const move = Math.log(averageBefore(openTs) / averageBefore(openTs - WINDOW))
  const expected = returnVariance(volatility, openTs, openTs + WINDOW)
  return Number.isFinite(move) ? move / Math.sqrt(expected) : null
}
