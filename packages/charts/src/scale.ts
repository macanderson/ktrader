/** Where values lie in a pane, and where its axes have their marks. */
import { newYork, newYorkDayStart } from "@ktrader/core/time"
import { ticks } from "@ktrader/ui/lib/chart"

export interface Scale {
  from: number
  to: number
  /** Pixels at `from` and at `to`. */
  start: number
  end: number
}

export const scaleOf = (
  [from, to]: readonly [number, number],
  [start, end]: readonly [number, number]
): Scale => ({ from, to: to > from ? to : from + 1, start, end })

export const place = ({ from, to, start, end }: Scale, value: number): number =>
  start + ((value - from) / (to - from)) * (end - start)
export const valueAt = (
  { from, to, start, end }: Scale,
  pixel: number
): number => from + ((pixel - start) / (end - start)) * (to - from)

export interface AxisMark {
  at: number
  /** Of time: whether it is a midnight in New York. */
  isDay?: boolean
}

/** Room around the values, out to where no line touches the edge. Zero stays an edge where the values begin there. */
export function roomy(
  min: number,
  max: number,
  isFromZero: boolean
): [number, number] {
  let low = isFromZero ? Math.min(0, min) : min
  let high = isFromZero ? Math.max(0, max) : max
  if (low === high) {
    const room = Math.abs(low) * 0.05 || 1
    ;[low, high] = isFromZero && low === 0 ? [0, 1] : [low - room, high + room]
  }
  const room = (high - low) * 0.08
  return [
    isFromZero && low === 0 ? 0 : low - room,
    isFromZero && high === 0 ? 0 : high + room,
  ]
}

/** Round values for an axis, with the step between them. */
export function valueMarks(
  { from, to }: Scale,
  count: number
): { marks: number[]; step: number } {
  const marks = ticks(from, to, count)
  const [first, second] = marks
  return {
    marks,
    step: first !== undefined && second !== undefined ? second - first : 1,
  }
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const STEPS = [
  ...[1, 2, 5, 10, 15, 30].map((minutes) => minutes * MINUTE),
  ...[1, 2, 3, 6, 12].map((hours) => hours * HOUR),
  ...[1, 2, 3, 7, 14, 28, 56, 91, 182, 364].map((days) => days * DAY),
]

/**
 * Round times on a clock in New York, `count` at most. Every one is counted from a midnight
 * there, so that a mark says 3 PM and not 2 PM once the clocks were changed.
 */
export function timeMarks({ from, to }: Scale, count: number): AxisMark[] {
  const step =
    STEPS.find((one) => (to - from) / one <= count) ?? STEPS.at(-1) ?? DAY
  const marks: AxisMark[] = []
  const nextDay = (ts: number): number => newYorkDayStart(ts + DAY + 2 * HOUR)
  if (step >= DAY) {
    // Counted in days since a fixed Monday, so that a mark stays where it is while somebody pans.
    const every = Math.round(step / DAY)
    for (let day = newYorkDayStart(from); day <= to; day = nextDay(day)) {
      const { year, month, day: date } = newYork(day)
      const number = Date.UTC(year, month - 1, date) / DAY - 4
      if (day >= from && number % every === 0)
        marks.push({ at: day, isDay: true })
    }
    return marks
  }
  // By the hour and then by what its clock says: the day of a change has 23 or 25 of them.
  const hours = step / HOUR
  const tick = Math.min(step, HOUR)
  for (let day = newYorkDayStart(from); day <= to; day = nextDay(day)) {
    const end = Math.min(to, nextDay(day) - 1)
    const skipped = Math.max(0, Math.ceil((from - day) / tick))
    for (let at = day + skipped * tick; at <= end; at += tick)
      if (hours <= 1 || newYork(at).hour % hours === 0)
        marks.push({ at, isDay: at === day })
  }
  return marks
}
