/**
 * The swing forecast of the experiment own-bid-in-front-in-wide-5-pm-books: the chance
 * that a coin ends above a price at the 5 PM close. Pure. `forecast-golden.json` holds
 * what the study's own program answers on made-up prices, and the test compares them.
 *
 * It is not the forecast of `@ktrader/core/pricing`: that one has other inputs and
 * other numbers, so its answers would not be those of the study.
 */
import { studentCdf } from "@ktrader/core/math/student"

const HOUR = 3_600_000
export const MINUTE = 60_000
export const QUARTER = 15 * MINUTE
/** How far back the forecast looks. */
export const LOOK_BACK = 720 * HOUR
const SPANS = [3, 24, 168, 720]

/** The fitted numbers of one coin. They belong to the private study, so they are read from a file and never committed here. */
export interface Model {
  /** How lively each hour usually is, by UTC: 24 of weekdays, then 24 of weekends. */
  hours: readonly number[]
  /** By hours to the close, from 1 to 24. `weights`: a constant, then one for each of `SPANS`. */
  looks: readonly {
    hours: number
    weights: readonly number[]
    nu: number
    size: number
  }[]
}

/** Throws when the file does not hold a model of this coin. */
export function modelFrom(file: unknown, coin: string): Model {
  const model = (file as Record<string, Model | undefined> | null)?.[coin]
  const numbers = model && [
    ...model.hours,
    ...model.looks.flatMap((x) => [x.hours, x.nu, x.size, ...x.weights]),
  ]
  const isWhole =
    model?.hours.length === 48 &&
    model.looks[0]?.hours === 1 &&
    model.looks.at(-1)?.hours === 24 &&
    model.looks.every(({ weights }) => weights.length === SPANS.length + 1)
  if (!isWhole || !numbers?.every((x) => Number.isFinite(x)))
    throw new Error(`The file of the model has no whole model of ${coin}.`)
  return model
}

/** Closes by the moment at which their candle ended, in epoch ms, without gaps. */
export type Closes = ReadonlyMap<number, number>

export interface Swing {
  /** The scale of Student's t, for the logarithm of the price. */
  width: number
  nu: number
}

/** How lively the quarter hour that ends at `endTs` usually is. By UTC, weekends apart. */
function usual(model: Model, endTs: number): number {
  const start = new Date(endTs - QUARTER)
  const isWeekend = start.getUTCDay() === 0 || start.getUTCDay() === 6
  return model.hours[start.getUTCHours() + (isWeekend ? 24 : 0)] ?? NaN
}

/** How far the coin may still move from `minuteTs` to `closeTs`. Null when a close it needs is missing. */
export function swingAt(
  model: Model,
  quarters: Closes,
  minuteTs: number,
  closeTs: number
): Swing | null {
  const at = Math.floor(minuteTs / QUARTER) * QUARTER
  const recent: number[] = []
  let sum = 0
  for (let back = 0; back < LOOK_BACK / QUARTER; back++) {
    const end = at - back * QUARTER
    const [close, before] = [quarters.get(end), quarters.get(end - QUARTER)]
    if (close === undefined || before === undefined) return null
    sum += (Math.log(close) - Math.log(before)) ** 2 / usual(model, end)
    const hours = (back + 1) / 4
    if (SPANS.includes(hours))
      recent.push(Math.log(Math.max(sum / (4 * hours), 1e-10)))
  }

  let ahead = 0
  for (let end = at + QUARTER; end <= closeTs; end += QUARTER)
    ahead += usual(model, end)
  const gone = (usual(model, at + QUARTER) * (minuteTs - at)) / QUARTER
  const left = Math.max(ahead - gone, 1e-9)

  const hours = Math.min(24, Math.max(1, (closeTs - at) / HOUR))
  const next = Math.max(
    1,
    model.looks.findIndex((look) => look.hours > hours)
  )
  const upper = hours >= 24 ? model.looks.length - 1 : next
  const [low, high] = [model.looks[upper - 1], model.looks[upper]]
  if (!low || !high) return null
  const part = Math.log(hours / low.hours) / Math.log(high.hours / low.hours)
  const mix = (a: number, b: number): number => a * (1 - part) + b * part
  const level = ({ weights, size }: typeof low): number =>
    [1, ...recent].reduce((all, x, i) => all + x * (weights[i] ?? NaN), 0) +
    2 * Math.log(size)
  return {
    width: Math.exp(mix(level(low), level(high)) / 2) * Math.sqrt(left),
    nu: Math.exp(mix(Math.log(low.nu), Math.log(high.nu))),
  }
}

/** The chance, from 0 to 1, that a coin at `price` ends above `strike`. */
export const chanceAbove = (
  price: number,
  strike: number,
  { width, nu }: Swing
): number =>
  // `studentCdf` counts in standard deviations, the study in the scale of Student's t.
  studentCdf((Math.log(price / strike) / width) * Math.sqrt((nu - 2) / nu), nu)
