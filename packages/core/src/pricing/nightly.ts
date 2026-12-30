/**
 * The price model's numbers, learned again every night.
 *
 * A coin's fixed numbers (volatility-coins.ts) are one picture of six weeks.
 * Markets change, and a forecast made with old numbers drifts away from the
 * one a rule was tested with. So the numbers can also come as a list of
 * nights: one set for each day, made at its first midnight from what was known
 * by then.
 *
 * A night holds from its midnight (UTC) until the next night's. When the set
 * changes, the forecast starts again from the last two days of minutes,
 * because the moves in its memory were divided by the old rhythm.
 *
 * Nothing here reads a clock. A scheduled job keeps the nights and hands them
 * over as data, the way the learned trust is handed over. Without nights every
 * forecast is made with the fixed numbers, as before.
 */
import type { Volatility } from "./volatility"
import type { CoinModel } from "./volatility-coins"

const MINUTE = 60_000

/** The numbers for one day. A part that is left out is the coin's fixed one. */
export interface ModelNight {
  /**
   * Midnight UTC. The numbers hold for every moment after it, until the next
   * night's. They were made only from minutes that had ended by then and from
   * windows that had closed by then. The minute and the window that end at
   * midnight sharp belong to the day that ends.
   */
  ts: number
  /** The rhythm of the day, `CoinModel.hours` and `CoinModel.minutes`. Both or neither. */
  hours?: readonly number[]
  minutes?: readonly number[]
  /** The weights of the regression, `CoinModel.horizons`. */
  horizons?: CoinModel["horizons"]
  /**
   * What the forecast's variance is multiplied by at each look of a 15-minute
   * window: 13 factors, the first for 14 minutes left, the last for 2.
   */
  scale?: readonly number[]
}

/**
 * Which numbers the nightly fit learns, beside the rhythm of the day, which it
 * always learns from the four weeks before.
 *
 * `weights`: the regression is fitted again every seventh night (Fridays, 00:00
 * UTC) on the six weeks before. A regression of logs has to find its way back
 * to sizes, and there are two ways:
 * - "average": it adds the log of the average of what the fit leaves over, and
 *   a label counts as at least a share of the day's average. The fixed numbers
 *   were fitted this way.
 * - "half-variance": it adds half the variance of what the fit leaves over,
 *   and a label has almost no floor.
 * Left out, the weights stay the fixed ones.
 */
export interface Learns {
  weights?: "average" | "half-variance"
}

/** What the nightly fit knows about one coin. Plain data that can be saved as JSON. */
export interface ModelLearning {
  /** Midnight UTC of the newest night. Every minute that ended by then is counted. */
  through: number
  /** Oldest first, one for each day. */
  nights: readonly ModelNight[]
}

/**
 * The night whose numbers hold at `ts`: the newest one that began before it.
 * Null before the first night, and without nights: then the fixed numbers hold.
 * `nights` are oldest first.
 */
export function nightAt(
  nights: readonly ModelNight[] | undefined,
  ts: number
): ModelNight | null {
  if (!nights) return null
  let [low, high] = [0, nights.length]
  while (low < high) {
    const middle = (low + high) >> 1
    if ((nights[middle]?.ts ?? Infinity) < ts) low = middle + 1
    else high = middle
  }
  return nights[low - 1] ?? null
}

/** A coin's numbers with those of a night in place of the fixed ones. The model itself when the night changes nothing. */
export function modelOn(model: CoinModel, night: ModelNight | null): CoinModel {
  if (!night) return model
  const { hours, minutes, horizons } = night
  const rhythm = hours && minutes ? { hours, minutes } : null
  if (!rhythm && !horizons) return model
  return { ...model, ...rhythm, ...(horizons && { horizons }) }
}

/** The look with the most time left that has a factor: 14 minutes before the close. */
const FIRST_LOOK_LEFT = 14

/**
 * What a night multiplies the forecast's variance by, for a contract that
 * closes at `closeTs` and is looked at at `ts`. The time left counts in whole
 * minutes, so a reading that is a few seconds old belongs to its look. 1 where
 * the night has no factor: without a scale, and outside the 13 looks.
 */
export function scaleAt(
  night: ModelNight | null,
  ts: number,
  closeTs: number
): number {
  const left = Math.round((closeTs - ts) / MINUTE)
  return night?.scale?.[FIRST_LOOK_LEFT - left] ?? 1
}

/**
 * A forecast with its variance multiplied by `factor`. The variance is the
 * level times the rhythm ahead, so a factor on the levels is a factor on it.
 */
export const scaled = (volatility: Volatility, factor: number): Volatility =>
  factor === 1
    ? volatility
    : {
        ...volatility,
        levels: volatility.levels.map((level) => level * factor),
      }
