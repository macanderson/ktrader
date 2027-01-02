/** What the drawing, the reading and the table all ask of a series: its values, its gaps and where they lie. */
import type {
  Chart,
  ChartPane,
  ChartPoint,
  ChartSeries,
} from "@ktrader/capabilities/chart"

export type TimeSeries = Extract<
  ChartSeries,
  { points: unknown } | { style: "candles" }
>
export type SeriesOf<Style extends ChartSeries["style"]> = Extract<
  ChartSeries,
  { style: Style }
>

export const isOverTime = (one: ChartSeries): one is TimeSeries =>
  "points" in one || one.style === "candles"

/** Where a series is in its chart. It is hidden and shown by this name. */
export const keyOf = (pane: number, series: number): string =>
  `${pane}.${series}`

const inOrder = new WeakMap<TimeSeries, ChartPoint[]>()
/** Its points from the first to the last, once for each moment: what was sent last counts. The close of a candle is its value. */
export function pointsOf(one: TimeSeries): ChartPoint[] {
  const known = inOrder.get(one)
  if (known) return known
  const all: readonly ChartPoint[] =
    one.style === "candles"
      ? one.bars.map(({ ts, close }) => ({ ts, value: close }))
      : one.points
  let isSorted = true
  for (let at = 1; at < all.length; at++)
    if ((all[at]?.ts ?? 0) <= (all[at - 1]?.ts ?? 0)) isSorted = false
  const points = isSorted
    ? [...all]
    : [...new Map(all.map((point) => [point.ts, point])).values()].sort(
        (a, b) => a.ts - b.ts
      )
  inOrder.set(one, points)
  return points
}

const steps = new WeakMap<TimeSeries, number>()
/** The usual time from one point to the next. Infinite for fewer than three points. */
export function stepOf(one: TimeSeries): number {
  const known = steps.get(one)
  if (known !== undefined) return known
  const points = pointsOf(one)
  const gaps = points
    .slice(1)
    .map(({ ts }, at) => ts - (points[at]?.ts ?? ts))
    .sort((a, b) => a - b)
  const step =
    gaps.length < 2
      ? Number.POSITIVE_INFINITY
      : (gaps[Math.floor(gaps.length / 2)] ?? Number.POSITIVE_INFINITY)
  steps.set(one, step)
  return step
}

/** Whether a value holds until the next one: a profit stays where it is between two trades. */
export const isHeld = (one: TimeSeries): boolean =>
  one.style === "steps" || one.style === "area"

/**
 * How long after a point nothing may come before the line is broken. A value that is read
 * every minute and then not for ten is not known in between. One that holds never breaks.
 */
export const longestGap = (one: TimeSeries): number =>
  isHeld(one) ? Number.POSITIVE_INFINITY : stepOf(one) * 3.5

/** The place of the last point at or before a moment. -1 when there is none. */
export function lastAt(points: readonly ChartPoint[], ts: number): number {
  let [low, high] = [0, points.length]
  while (low < high) {
    const middle = (low + high) >> 1
    if ((points[middle]?.ts ?? 0) <= ts) low = middle + 1
    else high = middle
  }
  return low - 1
}

/** What a series says at a moment. Null where nothing is known. */
export function pointAt(one: TimeSeries, ts: number): ChartPoint | null {
  const points = pointsOf(one)
  const point = points[lastAt(points, ts)]
  if (point === undefined || point.value === null) return null
  const isSolid = one.style === "columns" || one.style === "candles"
  return ts - point.ts > (isSolid ? 0 : longestGap(one)) ? null : point
}

/** Names of the axis, or none. */
export const namesOf = ({ across }: ChartPane): readonly string[] =>
  across?.kind === "names" ? across.names : []

const isEmptySeries = (one: ChartSeries): boolean => {
  switch (one.style) {
    case "candles":
      return one.bars.length === 0
    case "bars":
    case "joined":
      return one.values.every((value) => value === null)
    case "cells":
      return one.values.flat().every((value) => value === null)
    case "bins":
      return one.bins.every(({ value }) => value === 0)
    case "dots":
      return one.dots.length === 0
    case "line":
    case "steps":
    case "area":
    case "columns":
      return one.points.every(({ value }) => value === null)
  }
}
/** Whether there is not one number in it. */
export const isEmptyChart = ({ panes }: Pick<Chart, "panes">): boolean =>
  panes.every(({ series }) => series.every(isEmptySeries))
