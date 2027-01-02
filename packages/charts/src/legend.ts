/** What tells the series of a chart apart, in words and with a small picture of each. */
import type { Chart, ChartSeries, Hue } from "@ktrader/capabilities/chart"

import { barMarks, colorOf, type Frame, shapeOf } from "./frame"
import { type Ink, PALETTES, printStyle } from "./palette"
import { dotAt, lineTo, type Mark, type Scene } from "./scene"
import { keyOf } from "./series"
import { FEW_TRADES } from "./words"

export interface LegendItem {
  /** What it is hidden by. */
  key: string
  label: string
  hue: Hue
  look: "line" | "box" | "dot"
  isAlone: boolean
}

const LOOKS: Readonly<Record<ChartSeries["style"], LegendItem["look"]>> = {
  line: "line",
  steps: "line",
  area: "line",
  joined: "line",
  columns: "box",
  candles: "box",
  bars: "box",
  bins: "box",
  cells: "box",
  dots: "dot",
}

/**
 * Every series. A chart with only one has none: its title says what it is. On paper nobody
 * presses a name, so panes with one series each have none either.
 */
export function legendOf(
  { panes }: Pick<Chart, "panes">,
  ink: Ink
): LegendItem[] {
  if (ink === "print" && panes.every(({ series }) => series.length === 1))
    return []
  const items = panes.flatMap(({ series }, pane) =>
    series.map(({ label, hue, style }, at) => ({
      key: keyOf(pane, at),
      label,
      hue,
      look: LOOKS[style],
      isAlone: series.length === 1,
    }))
  )
  return items.length > 1 ? items : []
}

/** What the look of its marks means, where nobody can know it. */
export function hintsOf({ panes }: Pick<Chart, "panes">, ink: Ink): string[] {
  const all = panes.flatMap(({ series, stacked, equal, unit }) =>
    series.map((one) => ({ one, stacked, equal, unit }))
  )
  const isPrint = ink === "print"
  return [
    ...(all.some(
      ({ one, stacked }) =>
        one.style === "bars" &&
        !stacked &&
        one.trades?.some(
          (trades, at) =>
            trades !== null &&
            trades < FEW_TRADES &&
            (one.values[at] ?? null) !== null
        )
    )
      ? [
          `${isPrint ? "Dashed outline" : "Pale bar"}: fewer than ${FEW_TRADES} trades, so luck alone can do it.`,
        ]
      : []),
    ...(all.some(({ one }) => one.style === "bars" && one.margins)
      ? ["Thin line: where the true value probably lies."]
      : []),
    ...(all.some(
      ({ one }) =>
        one.style === "dots" && one.dots.some(({ low }) => low !== undefined)
    )
      ? ["Line through a dot: where the true value probably lies."]
      : []),
    ...(panes.some(({ equal }) => equal)
      ? ["Dashed line: odds that are exactly right."]
      : []),
    ...(all.some(({ one }) => one.style === "cells")
      ? [
          isPrint
            ? "Full square: up. Empty square: down. A larger one is more. Empty cell: no trades."
            : "Empty cell: no trades.",
        ]
      : []),
    ...(isPrint &&
    all.some(
      ({ one }) =>
        one.hue === "sign" && (one.style === "bars" || one.style === "bins")
    )
      ? ["Hatched: down."]
      : []),
    ...(all.some(({ one }) => one.style === "candles")
      ? ["Hollow candle: up. Full candle: down."]
      : []),
  ]
}

const SIZE = { width: 20, height: 12 }

/** A small piece of the series itself. */
export function swatch({ hue, look, isAlone }: LegendItem, ink: Ink): Scene {
  const frame: Pick<Frame, "ink" | "flipped" | "isAlone"> = {
    ink,
    flipped: false,
    isAlone,
  }
  const color = colorOf(PALETTES[ink], hue, 1)
  const middle = SIZE.height / 2
  const line = lineTo([
    [1, middle],
    [SIZE.width - 1, middle],
  ])
  const marks: Mark[] = []
  if (look === "box") {
    const values = hue === "sign" ? [1, -1] : [1]
    for (const [at, value] of values.entries())
      marks.push(
        ...barMarks(
          // Only its ink and its side are read.
          frame as Frame,
          {
            x: hue === "sign" ? 1 + at * 9 : 3,
            y: 1,
            width: hue === "sign" ? 8 : 13,
            height: 10,
          },
          hue,
          value
        )
      )
  } else if (ink === "print" && hue !== "sign") {
    const style = printStyle(hue, isAlone)
    if (look === "line")
      marks.push({
        kind: "path",
        d: line,
        stroke: color,
        width: 1.1,
        dash: style.dash,
      })
    marks.push({
      kind: "path",
      d: shapeOf(
        look === "dot" && style.mark === "none" ? "circle" : style.mark,
        [SIZE.width / 2, middle],
        2.8
      ),
      stroke: color,
      width: 0.9,
      fill: look === "dot" && hue === "main" ? color : "#ffffff",
    })
  } else
    marks.push(
      look === "line"
        ? { kind: "path", d: line, stroke: color, width: 2.5, round: true }
        : {
            kind: "path",
            d: dotAt([SIZE.width / 2, middle]),
            stroke: color,
            width: 8,
            round: true,
          }
    )
  return { ...SIZE, marks }
}
