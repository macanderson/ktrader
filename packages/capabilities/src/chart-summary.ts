/** What the model is told about a chart it asked for: enough to talk about it, without every point. */
import type { Chart, ChartSeries } from "./chart"

const round = (value: number): number => Number(value.toPrecision(8))
const rounded = (value: number | null | undefined): number | null =>
  value === null || value === undefined ? null : round(value)

/** Names that are told one by one. Of more, those with the lowest and the highest values. */
const MOST_NAMES = 40
/** Cells of a heatmap that are told, from each end. */
const MOST_CELLS = 6

interface Told {
  name: string
  value: number
  trades?: number | null
}

const told = (
  names: readonly string[],
  values: readonly (number | null)[],
  trades?: readonly (number | null)[]
): Told[] =>
  values.flatMap((value, at) =>
    value === null
      ? []
      : [
          {
            name: names[at] ?? String(at + 1),
            value: round(value),
            ...(trades && { trades: trades[at] ?? null }),
          },
        ]
  )

const ends = (all: readonly Told[], most: number) => {
  const sorted = all.toSorted((a, b) => b.value - a.value)
  return { highest: sorted.slice(0, most), lowest: sorted.slice(-most) }
}

/** The first, the last, the lowest and the highest value of a line over time. */
function summaryOverTime(
  one: Extract<ChartSeries, { points: unknown } | { style: "candles" }>
): object {
  const values =
    one.style === "candles"
      ? one.bars.flatMap(({ ts, high, low, close }) => [
          { ts, value: high },
          { ts, value: low },
          { ts, value: close },
        ])
      : one.points.filter(
          (point): point is { ts: number; value: number } =>
            point.value !== null
        )
  const first = values[0]
  const last = values.at(-1)
  if (!first || !last) return { label: one.label, points: 0 }
  const least = values.reduce((a, b) => (b.value < a.value ? b : a))
  const most = values.reduce((a, b) => (b.value > a.value ? b : a))
  const at = ({ ts, value }: { ts: number; value: number }) => ({
    at: new Date(ts).toISOString(),
    value: round(value),
  })
  return {
    label: one.label,
    points: one.style === "candles" ? one.bars.length : one.points.length,
    first: at(
      one.style === "candles" && one.bars[0]
        ? { ts: one.bars[0].ts, value: one.bars[0].open }
        : first
    ),
    last: at(last),
    lowest: at(least),
    highest: at(most),
  }
}

function summaryOf(one: ChartSeries, names: readonly string[]): object {
  const { label } = one
  switch (one.style) {
    case "line":
    case "steps":
    case "area":
    case "columns":
    case "candles":
      return summaryOverTime(one)
    case "joined":
    case "bars": {
      const all = told(
        names,
        one.values,
        one.style === "bars" ? one.trades : undefined
      )
      return all.length <= MOST_NAMES
        ? { label, values: all }
        : { label, count: all.length, ...ends(all, MOST_NAMES / 4) }
    }
    case "cells": {
      const all = one.values.flatMap((values, row) =>
        told(
          names.map((name) => `${one.rows[row] ?? ""}, ${name}`),
          values,
          one.trades?.[row]
        )
      )
      return { label, cells: all.length, ...ends(all, MOST_CELLS) }
    }
    case "bins":
      return {
        label,
        bins: one.bins
          .filter(({ value }) => value !== 0)
          .map(({ from, to, value }) => [rounded(from), rounded(to), value]),
      }
    case "dots":
      return one.dots.length <= MOST_NAMES
        ? {
            label,
            dots: one.dots.map(({ x, y, trades, low, high }) => ({
              across: round(x),
              up: round(y),
              ...(trades !== undefined && { count: trades }),
              ...(low !== undefined &&
                high !== undefined && { likely: [round(low), round(high)] }),
            })),
          }
        : {
            label,
            count: one.dots.length,
            ...ends(
              one.dots.map(({ x, y }) => ({
                name: `at ${rounded(x) ?? ""} across`,
                value: round(y),
              })),
              3
            ),
          }
  }
}

export const chartSummary = ({
  title,
  panes,
  sources,
  money,
}: Chart): object => ({
  drawn: title,
  ...(money && { money }),
  panes: panes.map(({ unit, title: axis, across, series }) => ({
    unit,
    ...(axis !== undefined && { axis }),
    series: series.map((one) =>
      summaryOf(one, across?.kind === "names" ? across.names : [])
    ),
  })),
  sources,
})
