/**
 * How far a coin is likely to move between now and the close.
 *
 * Volatility has a daily rhythm and a memory. The rhythm is a table: how lively
 * each hour and each minute of the hour usually is. The memory is a regression
 * on how much the price really moved over the last 2 minutes, 5 minutes and so
 * on up to 24 hours, with the rhythm taken out.
 *
 * Every coin has its own numbers (volatility-coins.ts). research/model fits
 * them: export_params.py for Bitcoin, export_coins.py for the others. The
 * formulas are those of the study (research/study/common.py), and a test holds
 * this file to them for every coin.
 */
import { squaredMoves } from "../readings"
import { tradingMs } from "../trading-hours"
import type { TradingHours } from "../trading-hours"
import { BITCOIN_MODEL } from "./volatility-coins"
import type { CoinModel } from "./volatility-coins"

const MINUTE = 60_000
/** Minutes of history a forecast needs. */
export const HISTORY_MINUTES = 1_440
/** This many minutes of trading time in a row without a price still count as a quiet market. More than that is missing data. */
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

/**
 * Everything the forecast remembers. Plain data: replace it, never edit it.
 *
 * A closed night is no part of it, and neither is the first minute after one. The memory
 * goes on where it stopped with the second minute of the morning. The jump from the last
 * price of the evening to the first of the morning is no move of a minute, and it would
 * make the whole next day look wild.
 */
export interface Volatility {
  /** The newest finished minute. */
  last: MinuteClose
  /** Squared moves of the last 24 hours of trading, one a minute, oldest first, with the daily rhythm taken out. */
  moves: readonly number[]
  /** Expected squared move per minute, without the rhythm, for each horizon of the coin's numbers. */
  levels: readonly number[]
  /** The coin's numbers. Left out, they are Bitcoin's. */
  model?: CoinModel
  /** When the price is made. Left out, it is around the clock. */
  tradingHours?: TradingHours
}

/** The numbers a forecast was made with. */
export const modelBehind = ({ model }: Pick<Volatility, "model">): CoinModel =>
  model ?? BITCOIN_MODEL

/** Whether more is missing by `ts` than a quiet market explains. A closed night is not missing. */
export const isOutdated = (
  { last, tradingHours = "always" }: Pick<Volatility, "last" | "tradingHours">,
  ts: number
): boolean => tradingMs(tradingHours, last.ts, ts) > (LONGEST_GAP + 1) * MINUTE

const isPrice = (value: number): boolean => value > 0 && value < Infinity

const minutesBetween = (from: MinuteClose, to: MinuteClose): number =>
  Math.round((to.ts - from.ts) / MINUTE)

/** Where the minute starting at `ts` stands in the two tables of a rhythm, `CoinModel.hours` and `CoinModel.minutes`. */
export function placeInRhythm(ts: number): { hour: number; minute: number } {
  const minute = Math.floor(ts / MINUTE)
  const hour = Math.floor(minute / 60)
  // UTC. Day 0 was a Thursday, so adding 3 makes Monday 0 and the weekend 5 and 6.
  const weekend = (Math.floor(hour / 24) + 3) % 7 >= 5
  return { hour: (hour % 24) + (weekend ? 24 : 0), minute: minute % 60 }
}

/** How lively the minute starting at `ts` usually is, as a multiple of the average variance. */
export function rhythm(
  model: Pick<CoinModel, "hours" | "minutes">,
  ts: number
): number {
  const { hour, minute } = placeInRhythm(ts)
  const size = (model.hours[hour] ?? 1) * (model.minutes[minute] ?? 1)
  return size * size
}

/**
 * Squared moves between two closes. A minute without a price counts as no move. None for
 * the first minute after a closed night. Null when too many are missing.
 */
function movesBetween(
  model: CoinModel,
  from: MinuteClose,
  to: MinuteClose,
  tradingHours: TradingHours
): number[] | null {
  const passed = minutesBetween(from, to)
  const traded =
    passed === 1
      ? 1
      : Math.round(tradingMs(tradingHours, from.ts, to.ts) / MINUTE)
  const missing = traded - 1
  if (missing > LONGEST_GAP) return null
  // It was closed in between, and this minute holds the jump over the night. What was measured
  // inside it does too: a source repeats its old price until some moment after it has opened.
  if (traded < passed) return []
  // After a hole the step between the closes holds all that happened in it.
  const known = missing === 0 ? to.moved : undefined
  const moved = known ?? squaredMoves([from.close, to.close])
  const quiet = Array.from({ length: missing }, () => 0)
  return [...quiet, moved / rhythm(model, to.ts - MINUTE)]
}

const average = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length

function forecast(
  model: CoinModel,
  last: MinuteClose,
  history: readonly number[],
  tradingHours: TradingHours
): Volatility | null {
  const moves = history.slice(-HISTORY_MINUTES)
  const day = average(moves)
  // A price that never moved says nothing about how far it might.
  if (!(day > 0)) return null
  const recent = model.lags.map((lag) =>
    Math.log(Math.max(average(moves.slice(-lag)), model.quietFloor * day))
  )
  const levels = model.horizons.map(({ weights: [base = 0, ...weights] }) => {
    const log = weights.reduce((sum, w, i) => sum + w * (recent[i] ?? 0), base)
    return Math.max(Math.exp(log), model.levelFloor * day)
  })
  return {
    last,
    moves,
    levels,
    // Bitcoin's numbers are the ones that are left out, however they were asked for.
    ...(model !== BITCOIN_MODEL && { model }),
    ...(tradingHours !== "always" && { tradingHours }),
  }
}

/**
 * Starts from history: at least 1,440 closes, oldest first. Null when there are
 * fewer, or when the price never moved. Holes in the history are skipped.
 * `model` holds the coin's numbers (`modelOf` in volatility-coins.ts). Left out,
 * they are Bitcoin's. With `tradingHours`, the closes are those of trading minutes
 * alone (`isTradingMinute`).
 */
export function createVolatility(
  closes: readonly MinuteClose[],
  model: CoinModel = BITCOIN_MODEL,
  tradingHours: TradingHours = "always"
): Volatility | null {
  const moves: number[] = []
  let last: MinuteClose | null = null
  let used = 0
  for (const next of closes) {
    if (!isPrice(next.close)) continue
    if (last && minutesBetween(last, next) < 1) continue
    if (last)
      moves.push(...(movesBetween(model, last, next, tradingHours) ?? []))
    last = next
    used++
  }
  return last && used >= HISTORY_MINUTES
    ? forecast(model, last, moves, tradingHours)
    : null
}

/**
 * Adds a minute that has just finished. A minute it already has is ignored.
 * Null after a gap of more than `LONGEST_GAP` minutes: start again from history.
 */
export function addMinute(
  volatility: Volatility,
  next: MinuteClose
): Volatility | null {
  const { last, moves, tradingHours = "always" } = volatility
  if (!isPrice(next.close) || minutesBetween(last, next) < 1) return volatility
  const model = modelBehind(volatility)
  const added = movesBetween(model, last, next, tradingHours)
  return added && forecast(model, next, [...moves, ...added], tradingHours)
}

/** The level fitted for the horizon closest to this many minutes. The shorter one wins a tie. */
function levelFor(volatility: Volatility, minutes: number): number {
  let level = 0
  let closest = Infinity
  modelBehind(volatility).horizons.forEach((horizon, i) => {
    const distance = Math.abs(minutes - horizon.minutes)
    if (distance >= closest) return
    closest = distance
    level = volatility.levels[i] ?? 0
  })
  return level
}

/** Goes from `from` to `to` minute by minute and adds up the rhythm. `counts` says how many minutes each stretch is worth. */
function addUp(
  model: CoinModel,
  from: number,
  to: number,
  counts: (start: number, end: number) => number
): number {
  let total = 0
  let start = from
  while (start < to) {
    const end = Math.min(to, (Math.floor(start / MINUTE) + 1) * MINUTE)
    total += rhythm(model, start) * counts(start, end)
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
    addUp(
      modelBehind(volatility),
      from,
      to,
      (start, end) => (end - start) / MINUTE
    )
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
    addUp(
      modelBehind(volatility),
      from,
      closeTs,
      (start, end) => worth(start) - worth(end)
    )
  )
}

const WINDOW = 15 * MINUTE

/**
 * How far the coin moved in the 15 minutes before `openTs`, in standard deviations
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
