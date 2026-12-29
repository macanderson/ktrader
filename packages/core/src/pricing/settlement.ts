/**
 * The number these contracts settle on: the average of the Bitcoin index over
 * the last 60 seconds, one reading a second. The first reading counts one second
 * after that minute starts, the last one at the close itself. Checked on 8,800
 * finished windows: that average is the official result, give or take a cent.
 *
 * Until the minute starts, the average is as uncertain as the price. Inside it
 * more of the answer is known every second, so the odds firm up much faster than
 * the time left suggests.
 */
import type { Settling } from "../desk"
import type { IndexTick } from "../market"
import {
  LONGEST_GAP,
  returnVariance,
  settlementVariance,
  type Volatility,
} from "./volatility"

const SECOND = 1_000
const READINGS = 60
const MINUTE = READINGS * SECOND

/**
 * How far our own estimate of the index is from the official average, as a share
 * of the price (one standard deviation). Measured on 94 settled windows with
 * Kraken and Bitstamp prices. The official index has no such error. It hardly
 * changes within a minute, so 20 estimated seconds out of 60 leave a third of it.
 */
const ESTIMATE_ERROR = 0.7e-4

/** With more missing seconds than this, the average so far is a guess and is not shown as a fact. */
const MOST_MISSING = 5

/** What is known about one settlement average. Contracts that close together share it. */
export interface SettlementWindow {
  closeTs: number
  /** The newest reading, from inside the last minute or before it. */
  latest: IndexTick | null
  /** The index at second 0 to 60 of the last minute, null where no reading arrived. Second 0 is its start and does not count. */
  readings: readonly (number | null)[]
  /** For the same seconds: 1 where the reading is our own estimate, 0 where it is official. */
  estimated: readonly (number | null)[]
}

export interface AverageForecast {
  /** Time of the Bitcoin reading behind it. */
  ts: number
  /** The same by our own clock: see `IndexTick`. */
  provenTs?: number
  closeTs: number
  /** Where the average is expected to land, in index dollars. */
  mean: number
  /** One standard deviation of it, in index dollars. Zero once every reading is known. */
  sd: number
}

export function createWindow(closeTs: number): SettlementWindow {
  const nothing = Array.from({ length: READINGS + 1 }, () => null)
  return { closeTs, latest: null, readings: nothing, estimated: nothing }
}

const isEstimate = ({ source }: IndexTick): number =>
  source === "estimate" ? 1 : 0

const secondsIn = (window: SettlementWindow, ts: number): number =>
  (ts - window.closeTs) / SECOND + READINGS

/** Takes in one reading. Within a second the newest one counts, and a late one only fills a gap. */
export function addReading(
  window: SettlementWindow,
  tick: IndexTick
): SettlementWindow {
  if (!(tick.value > 0 && tick.value < Infinity)) return window
  const { latest, readings, estimated } = window
  const late = latest !== null && tick.ts < latest.ts
  // A second's reading is the last one at or before that second.
  const second = Math.ceil(secondsIn(window, tick.ts))
  const known = readings[second]
  const fits = known === null || (known !== undefined && !late)
  if (late && !fits) return window
  return {
    ...window,
    latest: late ? latest : tick,
    readings: fits ? readings.with(second, tick.value) : readings,
    estimated: fits ? estimated.with(second, isEstimate(tick)) : estimated,
  }
}

/**
 * Adds up the seconds that have passed. A missing one is filled in on a straight
 * line between its neighbours. `doubt` is the variance those guesses add to the
 * sum, in units of the price variance of one second.
 */
function addUp(
  readings: readonly (number | null)[],
  passed: number,
  latest: number
): { sum: number; doubt: number; received: number } {
  let sum = 0
  let doubt = 0
  let received = 0
  let gap = 0
  let before = readings[0] ?? null
  for (let second = 1; second <= passed + 1; second++) {
    const value = second > passed ? latest : (readings[second] ?? null)
    if (value === null) {
      gap++
      continue
    }
    sum += gap * (before === null ? value : (before + value) / 2)
    doubt +=
      (gap * (gap + 1) * (before === null ? 2 * gap + 1 : gap / 2 + 1)) / 6
    if (second <= passed) {
      sum += value
      received++
    }
    before = value
    gap = 0
  }
  return { sum, doubt, received }
}

/**
 * Where the average is expected to land, as of the newest reading, and how sure
 * that is. Null without a reading, or when the volatility is out of date.
 */
export function forecastAverage(
  window: SettlementWindow,
  volatility: Volatility
): AverageForecast | null {
  const { latest, closeTs } = window
  if (!latest) return null
  const { ts, value, provenTs } = latest
  if (ts - volatility.last.ts > (LONGEST_GAP + 1) * MINUTE) return null

  const elapsed = secondsIn(window, ts)
  let mean = value
  let estimated = isEstimate(latest)
  let variance: number
  if (elapsed <= 0) {
    variance = settlementVariance(volatility, ts, closeTs)
  } else {
    const passed = Math.min(Math.floor(elapsed), READINGS)
    const left = READINGS - passed
    const { sum, doubt } = addUp(window.readings, passed, value)
    mean = (sum + left * value) / READINGS
    // The same average over ones and zeros is the share of our own estimate in it.
    const ours = addUp(window.estimated, passed, estimated)
    estimated = (ours.sum + left * estimated) / READINGS
    // A move in the wait for the next reading shifts all of those left, a move after it one fewer, and so on.
    const wait = passed + 1 - elapsed
    const ahead = left * left * wait + ((left - 1) * left * (2 * left - 1)) / 6
    const oneSecond =
      returnVariance(volatility, closeTs - MINUTE, closeTs) / READINGS
    variance = ((doubt + ahead) * oneSecond) / READINGS ** 2
  }
  const error = estimated * ESTIMATE_ERROR
  const sd = value * Math.sqrt(variance + error * error)
  if (!Number.isFinite(mean + sd)) return null
  return { ts, ...(provenTs !== undefined && { provenTs }), closeTs, mean, sd }
}

/**
 * The last minute as a page shows it. Null before its first reading, and when
 * too many are missing to call the average known.
 */
export function settling(
  window: SettlementWindow,
  strike: number | null
): Settling | null {
  if (!window.latest) return null
  const elapsed = secondsIn(window, window.latest.ts)
  const passed = Math.min(Math.floor(elapsed), READINGS)
  if (passed < 1) return null
  const { sum, received } = addUp(window.readings, passed, window.latest.value)
  if (passed - received > MOST_MISSING) return null
  const left = READINGS - passed
  return {
    readings: received,
    average: sum / passed,
    needed:
      strike === null || left === 0 ? null : (READINGS * strike - sum) / left,
  }
}
