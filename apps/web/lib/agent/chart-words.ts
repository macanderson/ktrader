/** The numbers of an agent's chart as words, for the line above it, its axes and its table. */
import type { Chart, ChartSeries, Unit } from "@ktrader/capabilities/chart"
import { bitcoin, dayOfYear, decimal, timeOfDay } from "@ktrader/ui/lib/format"

export const inUnit = (value: number, unit: Unit): string => {
  switch (unit) {
    case "dollars":
      return bitcoin(value)
    case "cents":
      return `${decimal(value, 1)}¢`
    case "percent":
      return `${decimal(value, 1)}%`
    case "contracts":
      return decimal(value, 0)
    case "index":
      return decimal(value, 1)
  }
}

export const momentWords = (ts: number): string =>
  `${dayOfYear(ts)}, ${timeOfDay(ts)}`

/** The chart library knows whole seconds only. */
export const secondOf = (ts: number): number => Math.floor(ts / 1_000)

/** The last moment of a second of the library's, so that a point drawn there counts as reached. */
export const underPointer = (second: number): number => second * 1_000 + 999

const valueOf = (one: ChartSeries, ts: number): number | null | undefined =>
  one.style === "candles"
    ? one.bars.findLast((bar) => bar.ts <= ts)?.close
    : one.points.findLast((point) => point.ts <= ts)?.value

/** The value of a series at a moment, or its last one. A dash where there is none. */
export function readAt(
  one: ChartSeries,
  unit: Unit,
  ts: number | null
): string {
  const value = valueOf(one, ts ?? Number.POSITIVE_INFINITY)
  return value === null || value === undefined ? "–" : inUnit(value, unit)
}

const MOST_ROWS = 120

/** Every series side by side, newest first, thinned to what a person can go through. */
export function tableOf({ panes }: Chart): {
  head: string[]
  rows: string[][]
} {
  const all = panes.flatMap(({ unit, series }) =>
    series.map((one) => ({ one, unit }))
  )
  const moments = [
    ...new Set(
      all.flatMap(({ one }) =>
        (one.style === "candles" ? one.bars : one.points).map(({ ts }) => ts)
      )
    ),
  ].sort((a, b) => b - a)
  const every = Math.ceil(moments.length / MOST_ROWS)
  return {
    head: ["Time", ...all.map(({ one }) => one.label)],
    rows: moments
      .filter((_, index) => index % every === 0)
      .map((ts) => [
        momentWords(ts),
        ...all.map(({ one, unit }) => readAt(one, unit, ts)),
      ]),
  }
}
