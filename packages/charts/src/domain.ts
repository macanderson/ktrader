/** From where to where the axes go. */
import type { ChartPane, ChartSeries } from "@ktrader/capabilities/chart"

import type { View } from "./layout"
import { roomy } from "./scale"
import { isOverTime, namesOf, pointsOf, stepOf } from "./series"

/** All of the axis that the panes share. */
export function alongOf(
  panes: readonly ChartPane[],
  shown: readonly (readonly number[])[]
): View {
  const names = Math.max(0, ...panes.map((pane) => namesOf(pane).length))
  if (names > 0) return { from: 0, to: names }
  let [from, to] = [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]
  let isNumbers = false
  const reach = (low: number, high = low) => {
    if (low < from) from = low
    if (high > to) to = high
  }
  const all = panes.flatMap((pane, index) =>
    // A chart with every line switched off keeps its axis.
    (shown[index]?.length
      ? shown[index]
      : pane.series.map((_, at) => at)
    ).flatMap((at) => pane.series[at] ?? [])
  )
  for (const one of all) {
    if (one.style === "bins")
      for (const bin of one.bins) reach(bin.from, bin.to)
    else if (one.style === "dots") {
      isNumbers = true
      for (const { x } of one.dots) reach(x)
    } else if (isOverTime(one)) {
      const points = pointsOf(one)
      // A column and a candle stand on their moment, and need room on both sides of it.
      const isSolid = one.style === "columns" || one.style === "candles"
      const step = stepOf(one)
      const room = isSolid && Number.isFinite(step) ? step / 2 : 0
      const [first] = points
      const last = points.at(-1)
      if (first && last) reach(first.ts - room, last.ts + room)
    }
  }
  if (panes.some(({ equal }) => equal)) return { from: 0, to: 100 }
  if (!Number.isFinite(from)) return { from: 0, to: 1 }
  if (from === to) {
    const room = isNumbers ? Math.abs(from) * 0.1 || 1 : 30 * 60_000
    return { from: from - room, to: to + room }
  }
  if (!isNumbers) return { from, to }
  const room = (to - from) * 0.03
  return { from: from - room, to: to + room }
}

/** A bar says its value by its length, so it has to begin at zero. */
const standsOnZero = (one: ChartSeries): boolean =>
  ["bars", "bins", "columns"].includes(one.style)

/** The values of a pane within what is looked at. */
export function valuesOf(
  pane: ChartPane,
  shown: readonly number[],
  view: View
): [number, number] {
  if (pane.equal) return [0, 100]
  let [min, max] = [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]
  const reach = (value: number | null | undefined) => {
    if (value === null || value === undefined) return
    if (value < min) min = value
    if (value > max) max = value
  }
  const series = shown.flatMap((at) => pane.series[at] ?? [])
  const names = namesOf(pane)
  for (const one of series) {
    if (isOverTime(one)) {
      const points = pointsOf(one)
      for (const [at, { ts, value }] of points.entries()) {
        // The one before and the one after too: the line goes on to them.
        if ((points[at + 1]?.ts ?? ts) < view.from) continue
        if ((points[at - 1]?.ts ?? ts) > view.to) break
        reach(value)
      }
      if (one.style === "candles")
        for (const { ts, high, low } of one.bars) {
          if (ts < view.from || ts > view.to) continue
          reach(high)
          reach(low)
        }
    } else if (one.style === "dots")
      for (const { x, y, low, high } of one.dots) {
        if (x < view.from || x > view.to) continue
        for (const value of [y, low, high]) reach(value)
      }
    else if (one.style === "bins")
      for (const { from, to, value } of one.bins) {
        if (to >= view.from && from <= view.to) reach(value)
      }
    else if (one.style !== "cells" && !pane.stacked)
      for (const [name, value] of one.values.entries()) {
        if (value === null || name + 1 < view.from || name > view.to) continue
        const margin = (one.style === "bars" && one.margins?.[name]) || 0
        reach(value - margin)
        reach(value + margin)
      }
  }
  if (pane.stacked)
    for (const name of names.keys()) {
      if (name + 1 < view.from || name > view.to) continue
      let [up, down] = [0, 0]
      for (const one of series) {
        const value = one.style === "bars" ? (one.values[name] ?? 0) : 0
        if (value > 0) up += value
        else down += value
      }
      reach(up)
      reach(down)
    }
  for (const { value } of pane.levels) reach(value)
  if (!Number.isFinite(min)) return [0, 1]
  // A profit is read from zero. A price is not: its moves would be gone.
  const isMade = pane.unit === "profit" || pane.unit === "edge"
  return roomy(min, max, isMade || series.some(standsOnZero))
}
