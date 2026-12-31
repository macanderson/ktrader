/**
 * What the engine knows about one coin's price: every reading of the last 20
 * minutes, the last hour by the second and two days by the minute.
 *
 * The official index and our own estimate can arrive side by side. They are kept
 * apart, and wherever there is an official reading, that one counts.
 */
import { THRESHOLDS } from "../decide"
import type { IndexTick } from "../market"
import { modelOn, nightAt } from "../pricing/nightly"
import type { ModelNight } from "../pricing/nightly"
import { addReading, createWindow } from "../pricing/settlement"
import type { SettlementWindow } from "../pricing/settlement"
import {
  addMinute,
  createVolatility,
  HISTORY_MINUTES,
  isOutdated,
  returnVariance,
} from "../pricing/volatility"
import type { MinuteClose, Volatility } from "../pricing/volatility"
import { BITCOIN_MODEL } from "../pricing/volatility-coins"
import type { CoinModel } from "../pricing/volatility-coins"
import { squaredMoves } from "../readings"
import { isTradingMinute } from "../trading-hours"
import type { TradingHours } from "../trading-hours"
import { createRecent } from "./recent"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const WINDOW = 15 * MINUTE

/**
 * The official index comes once a second. When its newest reading is older than
 * this, our own estimate counts, if it has reached a later second. This is the age
 * up to which a reading is good for odds, so the odds go on without a break while
 * one of the two sources does.
 */
const SILENCE_MS = THRESHOLDS.maxIndexAgeMs
/** How long one official reading stands for the seconds after it: in the price of a moment long ago, and in the measure of a minute. */
const OFFICIAL_MS = 5 * SECOND
/** After this long without any reading the price is unknown. */
export const READING_MS = 15 * SECOND
/** Enough to redraw a whole 15-minute window. */
const MINUTES_OF_READINGS = 20
const READINGS_KEPT = MINUTES_OF_READINGS * 60
const MINUTES_KEPT = 2 * HISTORY_MINUTES

export interface CoinPrice {
  /** Late and repeated readings are fine. False when this one adds nothing. */
  add(tick: IndexTick): boolean
  /**
   * Adds a longer history, oldest first. Minutes held from before its first one or after its last one
   * are kept. In between it decides which there are, and one measured by official readings keeps that measure.
   */
  addHistory(closes: readonly MinuteClose[]): void
  /** Forgets our own estimates, because the clock that dated them was wrong. Finished minutes stay, but for those that the next reading finds in the future. */
  dropEstimates(): void
  /** The reading that counts at `ts`: the newest official one, or our own estimate once the official index has been silent for too long. */
  latest(ts: number): IndexTick | null
  /** The price at `ts`. Null when unknown, or when the last reading before it was too old by then. */
  at(ts: number): number | null
  /** The last price of the minute that ended at or just before `ts`. */
  closeBefore(ts: number): number | null
  /** What was known at `ts` about the average that settles everything closing at `closeTs`. */
  settlement(closeTs: number, ts: number): SettlementWindow
  /**
   * How lively the coin was expected to be at `ts`. Null without enough history, when
   * that was out of date, and for a coin without numbers. With `nights`, oldest first,
   * it is the forecast from the numbers of the night that held then, and null before
   * the first of them.
   */
  volatility(ts: number, nights?: readonly ModelNight[]): Volatility | null
  /** How far the coin moved in the 15 minutes before `openTs`, in standard deviations expected at that moment. Null while unknown. `nights` as above. */
  windowBefore(openTs: number, nights?: readonly ModelNight[]): number | null
}

/**
 * @param model The coin's numbers (`modelOf` in pricing/volatility-coins.ts). Left out, they are Bitcoin's.
 *   Null for a coin that has none: its price is followed, and nothing is forecast.
 * @param tradingHours When the price is made. A minute outside of them is never kept: a weekend in which
 *   a source repeats its last price would push all the trading before it out of the memory.
 */
export function createCoinPrice(
  model: CoinModel | null = BITCOIN_MODEL,
  tradingHours: TradingHours = "always"
): CoinPrice {
  const forecastFrom = (closes: readonly MinuteClose[]): Volatility | null =>
    model && createVolatility(closes, model, tradingHours)

  /** By source, at most one reading a second, newest last. */
  const readings = { official: [] as IndexTick[], estimate: [] as IndexTick[] }
  const recent = {
    official: createRecent(undefined, OFFICIAL_MS),
    estimate: createRecent(undefined, READING_MS),
  }
  /** Finished minutes, oldest first. */
  let minutes: readonly MinuteClose[] = []
  /** The minute still running, with its price so far. */
  let running: MinuteClose | null = null
  /** The forecast from the coin's own numbers. It goes along with the minutes. */
  let volatility: Volatility | null = null
  /** The answers to the last question about an earlier moment and about the window before, by the numbers that they rest on. */
  const earlier = new WeakMap<
    CoinModel,
    {
      minute: number
      minutes: readonly MinuteClose[]
      volatility: Volatility | null
    }
  >()
  const before = new WeakMap<CoinModel, { openTs: number; move: number }>()
  /** The coin's numbers with those of a night in place of its own. */
  const onNights = new WeakMap<ModelNight, CoinModel>()

  function latest(ts: number): IndexTick | null {
    const official = readings.official[lastBefore(readings.official, ts)]
    const own = readings.estimate[lastBefore(readings.estimate, ts)]
    if (!official || !own) return official ?? own ?? null
    // A second that the official index has reached is never the estimate's.
    const isSilent =
      ts - official.ts > SILENCE_MS && secondOf(own) > secondOf(official)
    return isSilent ? own : official
  }

  /** The time of the newest reading of either source. */
  const newestTs = (): number =>
    Math.max(
      readings.official.at(-1)?.ts ?? -Infinity,
      readings.estimate.at(-1)?.ts ?? -Infinity
    )

  function at(ts: number): number | null {
    const reading = latest(ts)
    return reading && ts - reading.ts <= READING_MS
      ? reading.value
      : (recent.official.at(ts) ?? recent.estimate.at(ts))
  }

  /** The numbers that hold at `ts`: the coin's own, or those of a night. Null for none. */
  function numbersAt(
    ts: number,
    nights: readonly ModelNight[] | undefined
  ): CoinModel | null {
    if (!nights || !model) return model
    const night = nightAt(nights, ts)
    if (!night) return null
    const known = onNights.get(night) ?? modelOn(model, night)
    onNights.set(night, known)
    return known
  }

  /** The forecast as it was at an earlier moment, from the minutes that had ended by then. */
  function volatilityThen(numbers: CoinModel, ts: number): Volatility | null {
    const minute = Math.floor(ts / MINUTE) * MINUTE
    const last = earlier.get(numbers)
    // An answer from before the newest minute ended would leave it out.
    if (last?.minute === minute && last.minutes === minutes)
      return last.volatility
    const known = minutes.filter((one) => one.ts <= minute)
    const made = createVolatility(known, numbers, tradingHours)
    earlier.set(numbers, { minute, minutes, volatility: made })
    return made
  }

  /** About the average of the minute before `ts`, which is what windows open and settle on. */
  function averageBefore(ts: number): number | null {
    const at = lastBefore(minutes, ts)
    const [start, end] = [minutes[at - 1], minutes[at]]
    return start?.ts === ts - MINUTE && end?.ts === ts
      ? (start.close + end.close) / 2
      : null
  }

  function finish(minute: MinuteClose): void {
    if (minute.ts <= (minutes.at(-1)?.ts ?? 0)) return
    if (!isTradingMinute(tradingHours, minute.ts)) return
    minutes = [...minutes.slice(1 - MINUTES_KEPT), minute]
    // After a long gap the forecast starts again from the minutes that are known.
    volatility =
      (volatility && addMinute(volatility, minute)) ?? forecastFrom(minutes)
  }

  /** The minute that ended at `ts` as the official index saw it. Null when part of that is missing or still to come. */
  function measure(ts: number): MinuteClose | null {
    if ((readings.official.at(-1)?.ts ?? 0) < ts) return null
    const prices = [60, 45, 30, 15, 0].flatMap((ago) => {
      const then = ts - ago * SECOND
      const reading = readings.official[lastBefore(readings.official, then)]
      return reading && then - reading.ts < OFFICIAL_MS ? [reading.value] : []
    })
    const close = prices[4]
    return close === undefined
      ? null
      : { ts, close, moved: squaredMoves(prices) }
  }

  /** An official reading completes the minute that ended last, at the reading itself or before it. That one can be known already, from a history that came first. */
  function improve(readingTs: number): void {
    const ts = Math.floor(readingTs / MINUTE) * MINUTE
    const place = lastBefore(minutes, ts)
    const known = minutes[place]
    if (known?.ts !== ts || known.moved !== undefined) return
    const measured = measure(ts)
    if (!measured) return
    minutes = minutes.with(place, measured)
    volatility = forecastFrom(minutes) ?? volatility
  }

  return {
    add(tick) {
      if (!(tick.value > 0 && tick.value < Infinity)) return false
      if (!insert(readings[tick.source], tick)) return false
      recent[tick.source].add(tick)

      const newest = newestTs()
      const { ts, value } = latest(newest) ?? tick
      // A reading exactly on the minute is the last one of the minute that ends there.
      const end = Math.ceil(ts / MINUTE) * MINUTE
      // The running minute began after the newest reading there is, so estimates began it that were
      // dropped for their wrong dates. Left there, it would stop every minute until its own time comes.
      if (running && running.ts - MINUTE >= newest) {
        running = null
        minutes = minutes.filter((minute) => minute.ts < end)
        volatility = forecastFrom(minutes)
      }
      if (running && end > running.ts) finish(running)
      if (!running || end >= running.ts) running = { ts: end, close: value }
      // With that reading the minute is over at once: a rule that decides on the minute needs it in the odds.
      // One that comes late can stand on an earlier minute, and the running one goes on.
      if (ts === running.ts) finish(running)
      if (tick.source === "official") improve(tick.ts)
      return true
    },
    addHistory(history) {
      const closes = history.filter(({ ts }) =>
        isTradingMinute(tradingHours, ts)
      )
      const [first, last] = [closes[0], closes.at(-1)]
      if (!first || !last) return
      // An exchange only knows how a minute ended. What was measured here says more.
      const measured = new Map(
        minutes
          .filter(({ moved }) => moved !== undefined)
          .map((minute) => [minute.ts, minute])
      )
      const covered = [
        ...closes.map(
          (minute) => measured.get(minute.ts) ?? measure(minute.ts) ?? minute
        ),
        ...minutes.filter(({ ts }) => ts > last.ts),
      ]
      // A source that fails partway makes a read shorter. The minutes it does not reach back to stay:
      // without them there can be too few for a forecast with a night's numbers.
      minutes = [
        ...minutes.filter(({ ts }) => ts < first.ts),
        ...covered,
      ].slice(
        // The cap drops the oldest of those, never a minute of the read.
        -Math.max(MINUTES_KEPT, covered.length)
      )
      volatility = forecastFrom(minutes) ?? volatility
      // A minute that nobody watched is still known by its last price on one exchange.
      for (const { ts, close: value } of closes.slice(-MINUTES_OF_READINGS))
        if (at(ts) === null)
          insert(readings.estimate, {
            ts,
            value,
            source: "estimate",
            venues: 1,
          })
    },
    dropEstimates() {
      readings.estimate = []
      recent.estimate = createRecent(undefined, READING_MS)
    },
    latest,
    at,
    closeBefore(ts) {
      const minute = minutes[lastBefore(minutes, ts)]
      return minute && ts - minute.ts < MINUTE ? minute.close : null
    },
    settlement(closeTs, ts) {
      const newest = latest(ts)
      if (!newest) return createWindow(closeTs)
      const start = closeTs - MINUTE - SECOND
      // Official readings come second, so they replace an estimate of the same second.
      const bySecond = new Map(
        [...readings.estimate, ...readings.official, newest]
          .filter((tick) => tick.ts > start && tick.ts <= newest.ts)
          .map((tick) => [secondOf(tick), tick])
      ).set(secondOf(newest), newest)
      return [...bySecond.values()]
        .sort((a, b) => a.ts - b.ts)
        .reduce(addReading, createWindow(closeTs))
    },
    volatility(ts, nights) {
      const numbers = numbersAt(ts, nights)
      if (!numbers) return null
      const known =
        numbers === model && volatility && volatility.last.ts <= ts
          ? volatility
          : volatilityThen(numbers, ts)
      return known && !isOutdated(known, ts) ? known : null
    },
    windowBefore(openTs, nights) {
      const numbers = numbersAt(openTs, nights)
      if (!numbers) return null
      const last = before.get(numbers)
      if (last?.openTs === openTs) return last.move
      const from = averageBefore(openTs - WINDOW)
      const to = averageBefore(openTs)
      if (from === null || to === null) return null
      const expected = volatilityThen(numbers, openTs)
      if (!expected) return null
      const variance = returnVariance(expected, openTs, openTs + WINDOW)
      const move = Math.log(to / from) / Math.sqrt(variance)
      before.set(numbers, { openTs, move })
      return move
    },
  }
}

const secondOf = (tick: IndexTick): number => Math.ceil(tick.ts / SECOND)

/** Position of the last one at or before `ts`, -1 when there is none. They are in order of time. */
function lastBefore(rows: readonly { ts: number }[], ts: number): number {
  let [low, high] = [0, rows.length]
  while (low < high) {
    const middle = (low + high) >> 1
    if ((rows[middle]?.ts ?? Infinity) <= ts) low = middle + 1
    else high = middle
  }
  return low - 1
}

/** Keeps the readings in order of time and only the newest of each second. False for one that adds nothing. */
function insert(readings: IndexTick[], tick: IndexTick): boolean {
  const at = lastBefore(readings, tick.ts)
  const [before, after] = [readings[at], readings[at + 1]]
  if (before?.ts === tick.ts) return false
  if (after && secondOf(after) === secondOf(tick)) return false
  if (before && secondOf(before) === secondOf(tick)) readings[at] = tick
  else readings.splice(at + 1, 0, tick)
  if (readings.length > READINGS_KEPT) readings.shift()
  return true
}
