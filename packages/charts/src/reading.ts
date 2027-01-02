/** What a person reads in a chart: every place where the pointer and the arrow keys can stop, and the exact values there. */
import type { ChartSeries, Hue, Unit } from "@ktrader/capabilities/chart"

import { type Frame, spotOf } from "./frame"
import type { Layout } from "./layout"
import { place, valueAt } from "./scale"
import type { Spot } from "./scene"
import { isOverTime, namesOf, pointAt, pointsOf } from "./series"
import { axisTitle, countWords, FEW_TRADES, inUnit, momentWords } from "./words"

/** A moment, a name, a cell, a bin or a dot. */
export interface Stop {
  /** Along the axis. */
  at: number
  /** Of a heatmap: the row. Of dots: which one. */
  which?: number
  series?: number
}

export interface ReadRow {
  label: string
  hue: Hue
  /** The number itself, for the colour of `sign`. */
  value: number | null
  text: string
  /** "42 trades" or how far off it can be. */
  more?: string
}
export interface Reading {
  title: string
  rows: ReadRow[]
  /** Where the line under the pointer stands. */
  spot: Spot
  /** Points to mark, with their colour. */
  dots: { spot: Spot; hue: Hue; value: number }[]
  /** The box with the values stands below `band`, as beside it are other names. */
  isBelow?: boolean
  /** A box to mark, for bars, bins and cells. */
  band: { x: number; y: number; width: number; height: number } | null
}

const shownOf = (frame: Frame): { one: ChartSeries; at: number }[] =>
  frame.shown.flatMap((at) => {
    const one = frame.pane.series[at]
    return one ? [{ one, at }] : []
  })

/** Every place to stop at, from the left to the right, within what is looked at. */
export function stopsOf({ frames }: Layout): Stop[] {
  const [first] = frames
  if (!first) return []
  const { from, to } = first.along
  const { across } = first.pane
  if (across?.kind === "names") {
    const cells = shownOf(first).find(({ one }) => one.style === "cells")?.one
    const names = across.names
      .map((_, at) => at)
      .filter((at) => at + 1 > from && at < to)
    if (cells?.style !== "cells") return names.map((at) => ({ at }))
    return cells.rows.flatMap((_, which) => names.map((at) => ({ at, which })))
  }
  if (across?.kind === "numbers")
    return shownOf(first)
      .flatMap(({ one, at: series }): Stop[] =>
        one.style === "bins"
          ? one.bins.map((bin, which) => ({
              at: (bin.from + bin.to) / 2,
              which,
              series,
            }))
          : one.style === "dots"
            ? one.dots.map(({ x }, which) => ({ at: x, which, series }))
            : []
      )
      .filter(({ at }) => at >= from && at <= to)
      .sort((a, b) => a.at - b.at)
  const moments = new Set<number>()
  for (const frame of frames)
    for (const { one } of shownOf(frame))
      if (isOverTime(one))
        for (const { ts } of pointsOf(one))
          if (ts >= from && ts <= to) moments.add(ts)
  return [...moments].sort((a, b) => a - b).map((at) => ({ at }))
}

/** The stop that is nearest to the pointer. Its place in the list, or -1. */
export function nearestStop(
  layout: Layout,
  stops: readonly Stop[],
  [x, y]: Spot
): number {
  const [first] = layout.frames
  if (!first || stops.length === 0) return -1
  const { along, flipped, pane, box } = first
  const wanted = valueAt(along, flipped ? y : x)
  const style = shownOf(first)[0]?.one.style
  if (style === "cells") {
    const rows = stops.at(-1)?.which ?? 0
    const row = Math.floor(((y - box.y) / box.height) * (rows + 1))
    return stops.findIndex(
      ({ at, which }) =>
        at === clamped(Math.floor(wanted), 0, namesOf(pane).length - 1) &&
        which === clamped(row, 0, rows)
    )
  }
  if (pane.across?.kind === "names")
    return stops.findIndex(
      ({ at }) =>
        at ===
        clamped(Math.floor(wanted), stops[0]?.at ?? 0, stops.at(-1)?.at ?? 0)
    )
  if (style === "dots") {
    let best = -1
    let least = Number.POSITIVE_INFINITY
    for (const [index, stop] of stops.entries()) {
      const spot = dotSpot(first, stop)
      if (!spot) continue
      const far = (spot[0] - x) ** 2 + (spot[1] - y) ** 2
      if (far < least) [best, least] = [index, far]
    }
    return best
  }
  // In order, so the nearest is one of the two around it.
  let [low, high] = [0, stops.length - 1]
  while (low < high) {
    const middle = (low + high) >> 1
    if ((stops[middle]?.at ?? 0) < wanted) low = middle + 1
    else high = middle
  }
  const [before, after] = [stops[low - 1], stops[low]]
  return before && after && wanted - before.at < after.at - wanted
    ? low - 1
    : low
}
const clamped = (value: number, least: number, most: number): number =>
  Math.min(most, Math.max(least, value))

function dotSpot(frame: Frame, { series, which }: Stop): Spot | null {
  const one = frame.pane.series[series ?? 0]
  const dot = one?.style === "dots" ? one.dots[which ?? 0] : undefined
  return dot ? spotOf(frame, dot.x, dot.y) : null
}

const few = (
  trades: number | null | undefined,
  of?: string
): string | undefined =>
  trades === null || trades === undefined
    ? undefined
    : trades < FEW_TRADES
      ? `${countWords(trades, of)}, which is few`
      : countWords(trades, of)

const valueWords = (value: number | null, unit: Unit): string =>
  value === null ? "No data" : inUnit(value, unit)

export function readStop(layout: Layout, stop: Stop): Reading | null {
  const [first] = layout.frames
  if (!first) return null
  const { across } = first.pane
  if (across?.kind === "names") return readName(layout, stop)
  if (across?.kind === "numbers") return readNumber(first, stop)
  return readMoment(layout, stop.at)
}

function readMoment({ frames }: Layout, ts: number): Reading {
  const rows: ReadRow[] = []
  const dots: Reading["dots"] = []
  for (const frame of frames)
    for (const { one } of shownOf(frame)) {
      if (!isOverTime(one)) continue
      const { label, hue } = one
      const point = pointAt(one, ts)
      const value = point?.value ?? null
      const bar =
        one.style === "candles"
          ? one.bars.find((candle) => candle.ts === ts)
          : undefined
      const more = bar
        ? `${inUnit(bar.low, frame.pane.unit)} to ${inUnit(bar.high, frame.pane.unit)}`
        : few(point?.trades)
      rows.push({
        label,
        hue,
        value: bar ? bar.close - bar.open : value,
        text: valueWords(value, frame.pane.unit),
        ...(more !== undefined && { more }),
      })
      if (value !== null && one.style !== "columns" && one.style !== "candles")
        dots.push({ spot: spotOf(frame, ts, value), hue, value })
    }
  const x = frames[0] ? place(frames[0].along, ts) : 0
  return { title: momentWords(ts), rows, spot: [x, 0], dots, band: null }
}

function readName({ frames }: Layout, { at, which }: Stop): Reading {
  const rows: ReadRow[] = []
  const dots: Reading["dots"] = []
  let band: Reading["band"] = null
  let title = ""
  for (const frame of frames) {
    const { pane, box, along, flipped } = frame
    title ||= namesOf(pane)[at] ?? ""
    const from = place(along, at)
    const size = place(along, at + 1) - from
    band ??= flipped
      ? { x: box.x, y: from, width: box.width, height: size }
      : { x: from, y: box.y, width: size, height: box.height }
    for (const { one } of shownOf(frame)) {
      const { label, hue } = one
      if (one.style === "cells") {
        const row = which ?? 0
        const value = one.values[row]?.[at] ?? null
        const height = box.height / one.rows.length
        band = { x: from, y: box.y + row * height, width: size, height }
        title = `${one.rows[row] ?? ""}, ${title}`
        const more = few(one.trades?.[row]?.[at])
        rows.push({
          label,
          hue,
          value,
          text: value === null ? "No trades" : inUnit(value, pane.unit),
          ...(more !== undefined && value !== null && { more }),
        })
      } else if (one.style === "bars" || one.style === "joined") {
        const value = one.values[at] ?? null
        const margin = one.style === "bars" ? one.margins?.[at] : null
        const more = [
          margin
            ? `give or take ${inUnit(margin, pane.unit).replace(/^\+/, "")}`
            : null,
          one.style === "bars" ? few(one.trades?.[at]) : null,
        ].filter((words) => typeof words === "string")
        // The parts of a stack that are not there would only make the list long.
        if (value === null && pane.stacked) continue
        rows.push({
          label,
          hue,
          value,
          text: valueWords(value, pane.unit),
          ...(more.length > 0 && { more: more.join(", ") }),
        })
        if (value !== null && one.style === "joined")
          dots.push({ spot: spotOf(frame, at + 0.5, value), hue, value })
      }
    }
    if (pane.stacked && rows.length > 1)
      rows.push({
        label: "Together",
        hue: "main",
        value: null,
        text: inUnit(
          rows.reduce((sum, { value }) => sum + (value ?? 0), 0),
          pane.unit
        ),
      })
  }
  const spot: Spot = band ? [band.x + band.width / 2, band.y] : [0, 0]
  const isBelow = frames.some(
    ({ flipped, pane }) => flipped || pane.series[0]?.style === "cells"
  )
  return { title, rows, spot, dots, band, isBelow }
}

function readNumber(frame: Frame, stop: Stop): Reading | null {
  const { pane } = frame
  const one = pane.series[stop.series ?? 0]
  const across = pane.across?.kind === "numbers" ? pane.across : null
  if (!one || !across) return null
  const { label, hue } = one
  if (one.style === "bins") {
    const bin = one.bins[stop.which ?? 0]
    if (!bin) return null
    const from = place(frame.along, bin.from)
    return {
      title: `${inUnit(bin.from, across.unit)} to ${inUnit(bin.to, across.unit)}`,
      rows: [
        { label, hue, value: stop.at, text: inUnit(bin.value, pane.unit) },
      ],
      spot: [place(frame.along, stop.at), frame.box.y],
      dots: [],
      band: {
        x: from,
        y: frame.box.y,
        width: place(frame.along, bin.to) - from,
        height: frame.box.height,
      },
    }
  }
  if (one.style !== "dots") return null
  const dot = one.dots[stop.which ?? 0]
  if (!dot) return null
  const more = few(dot.trades, pane.counted)
  const spot = spotOf(frame, dot.x, dot.y)
  return {
    title: dot.name ?? label,
    rows: [
      {
        label: across.title,
        hue: "kalshi",
        value: null,
        text: inUnit(dot.x, across.unit),
      },
      {
        label: pane.title ?? axisTitle(pane.unit),
        hue,
        value: dot.y,
        text: inUnit(dot.y, pane.unit),
        ...(more !== undefined && { more }),
      },
      ...(dot.low !== undefined && dot.high !== undefined
        ? [
            {
              label: "Likely between",
              hue: "kalshi" as const,
              value: null,
              text: `${inUnit(dot.low, pane.unit)} and ${inUnit(dot.high, pane.unit)}`,
            },
          ]
        : []),
    ],
    spot,
    dots: [{ spot, hue, value: dot.y }],
    band: null,
  }
}

/** The reading in one sentence, for a screen reader. */
export const spoken = ({ title, rows }: Reading): string =>
  `${title}: ${rows.map(({ label, text, more }) => `${label} ${text}${more ? ` (${more})` : ""}`).join(", ")}`
