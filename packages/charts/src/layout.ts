/**
 * From a chart and a width to a scene: where the panes lie, their scales, axes and words. It
 * measures nothing in the page and reads no clock, so the server draws what a browser draws.
 */
import type { Chart, ChartPane } from "@ktrader/capabilities/chart"

import { axisMarks, flips, gutterOf, isNarrow, NAME_ROOM } from "./axes"
import { alongOf, valuesOf } from "./domain"
import { type Frame, paletteOf } from "./frame"
import { seriesMarks } from "./marks"
import type { Ink } from "./palette"
import { place, scaleOf } from "./scale"
import { lineTo, type Mark, type Scene, widthOf } from "./scene"
import { isOverTime, keyOf } from "./series"
import { onAxis } from "./words"

export interface View {
  from: number
  to: number
}
export interface LayoutOptions {
  width: number
  ink: Ink
  /** Keys of series that are switched off. */
  hidden?: ReadonlySet<string>
  /** The part of the axis that is looked at. Null for all of it. */
  view?: View | null
  /** Left out, what reads well. Full screen gives its own. */
  height?: number
}
export interface Layout {
  scene: Scene
  frames: Frame[]
  /** All of the axis, whatever is looked at. */
  whole: View
  canZoom: boolean
}

const TITLE_ROOM = 22
const PANE_GAP = 16
const LEAST_CELL = 19
/** The smallest part of a pane that a value label beside a bar needs. */
const LABEL = 50

/** A heatmap that is too narrow stands on its other side: seven weekdays fit a phone, and 24 hours do not. */
function turned(pane: ChartPane, width: number): ChartPane {
  const { across } = pane
  const [cells] = pane.series
  if (across?.kind !== "names" || cells?.style !== "cells") return pane
  const room = width - 60
  if (
    room / across.names.length >= LEAST_CELL ||
    cells.rows.length >= across.names.length
  )
    return pane
  const flip = (rows: readonly (readonly (number | null)[])[]) =>
    across.names.map((_, name) => rows.map((row) => row[name] ?? null))
  return {
    ...pane,
    across: { ...across, title: cells.down, names: cells.rows },
    series: [
      {
        ...cells,
        down: across.title,
        rows: across.names,
        values: flip(cells.values),
        ...(cells.trades && { trades: flip(cells.trades) }),
      },
    ],
  }
}

/** How high the plot of a pane is. */
function heightOf(
  pane: ChartPane,
  index: number,
  flipped: boolean,
  width: number
): number {
  const [first] = pane.series
  if (first?.style === "cells")
    return (
      first.rows.length * Math.min(34, Math.max(20, 240 / first.rows.length))
    )
  if (flipped && pane.across?.kind === "names") {
    const bars = pane.stacked ? 1 : pane.series.length
    const room = Math.max(26, 15 * bars + 8)
    return Math.max(
      60,
      pane.across.names.length * (room + (isNarrow(width) ? NAME_ROOM : 0))
    )
  }
  if (pane.equal) return Math.min(340, Math.max(220, width * 0.72))
  return index === 0 ? Math.min(280, Math.max(210, width * 0.42)) : 104
}

export function layoutChart(chart: Chart, options: LayoutOptions): Layout {
  const { width, ink, hidden, view = null } = options
  const panes = chart.panes.map((pane) => turned(pane, width))
  const shown = panes.map((pane, index) =>
    pane.series.flatMap((_, at) => (hidden?.has(keyOf(index, at)) ? [] : [at]))
  )
  const whole = alongOf(panes, shown)
  const flipped = panes.map((pane) => flips(pane, width))
  const canZoom = panes.every(
    (pane, index) =>
      !flipped[index] && pane.series.every(({ style }) => style !== "cells")
  )
  const along = canZoom && view ? view : whole

  const heights = panes.map((pane, index) =>
    heightOf(pane, index, flipped[index] === true, width)
  )
  // Full screen: every pane grows by its share of the room that is left.
  const gutters = panes.map((pane, index) =>
    gutterOf(pane, flipped[index] === true, {
      width,
      isLast: index === panes.length - 1,
      isShared: panes.every(({ across }) => across === undefined),
    })
  )
  const fixed = gutters.reduce(
    (sum, { bottom }) => sum + TITLE_ROOM + bottom,
    PANE_GAP * (panes.length - 1)
  )
  const wanted = heights.reduce((sum, height) => sum + height, 0)
  const grow =
    options.height === undefined
      ? 1
      : Math.max(0.35, (options.height - fixed) / Math.max(1, wanted))

  const values = panes.map((pane, index) =>
    labelled(
      valuesOf(pane, shown[index] ?? [], along),
      flipped[index] === true,
      width
    )
  )
  // One gutter for all, so that the same moment lies at the same place in each pane.
  const sides = {
    left: Math.max(0, ...gutters.map(({ left }) => left)),
    right: Math.max(
      0,
      ...gutters.map(
        ({ right }, index) => right ?? labelRoom(panes[index], values[index])
      )
    ),
  }
  const marks: Mark[] = []
  const frames: Frame[] = []
  let y = 0
  for (const [index, pane] of panes.entries()) {
    const box = {
      x: sides.left + 1,
      y: y + TITLE_ROOM,
      width: Math.max(20, width - sides.left - sides.right - 2),
      height: (heights[index] ?? 100) * grow,
    }
    const isFlipped = flipped[index] === true
    const range = values[index] ?? [0, 1]
    const rightward = [box.x, box.x + box.width] as const
    const upward = [box.y + box.height, box.y] as const
    const downward = [box.y, box.y + box.height] as const
    const frame: Frame = {
      pane,
      index,
      box,
      ink,
      flipped: isFlipped,
      isNarrow: isFlipped && isNarrow(width),
      isAlone: pane.series.length === 1,
      along: scaleOf([along.from, along.to], isFlipped ? downward : rightward),
      values: scaleOf(range, isFlipped ? rightward : upward),
      shown: shown[index] ?? [],
    }
    frames.push(frame)
    const { under, over } = axisMarks(frame, {
      isLast: index === panes.length - 1,
      isShared: pane.across === undefined,
      top: y,
    })
    marks.push(...under, {
      kind: "clip",
      ...roomyBox(frame),
      marks: [...seriesMarks(frame), ...equalMarks(frame)],
    })
    marks.push(...over)
    y += TITLE_ROOM + box.height + (gutters[index]?.bottom ?? 0) + PANE_GAP
  }
  return {
    scene: { width, height: Math.max(1, y - PANE_GAP), marks },
    frames,
    whole,
    canZoom,
  }
}

/** A loss has its number on the left of its bar. Names are there too, so it needs room of its own. */
function labelled(
  [from, to]: [number, number],
  flipped: boolean,
  width: number
): [number, number] {
  if (!flipped || from >= 0) return [from, to]
  return [from - ((to - from) * LABEL) / Math.max(150, width * 0.6), to]
}

/** Dots and ends of lines at the very edge are whole. Only what was zoomed out of view is cut. */
function roomyBox({ box, flipped }: Frame) {
  const room = flipped ? 0 : 5
  return {
    x: box.x - 1,
    y: box.y - room,
    width: box.width + 2 + (flipped ? 46 : 0),
    height: box.height + room * 2,
  }
}

/** Where both axes say the same: the odds that came true exactly. */
function equalMarks(frame: Frame): Mark[] {
  if (!frame.pane.equal) return []
  const from = Math.max(frame.along.from, frame.values.from)
  const to = Math.min(frame.along.to, frame.values.to)
  return [
    {
      kind: "path",
      d: lineTo(
        [from, to].map((at) => [
          place(frame.along, at),
          place(frame.values, at),
        ])
      ),
      stroke: paletteOf(frame).axis,
      width: 1.25,
      dash: [5, 4],
    },
  ]
}

function labelRoom(
  pane: ChartPane | undefined,
  range: readonly [number, number] | undefined
): number {
  if (!pane || !range) return 0
  const [from, to] = range
  const step = (to - from) / 5
  return (
    Math.ceil(
      Math.max(
        ...[from, to].map((value) =>
          widthOf(onAxis(roundTo(value, step), pane.unit, step), 11)
        )
      )
    ) + 12
  )
}
const roundTo = (value: number, step: number): number =>
  Number((Math.round(value / step) * step).toPrecision(12))

/** Whether the chart goes along time. */
export const isTimed = ({ panes }: Pick<Chart, "panes">): boolean =>
  panes.every(
    ({ across, series }) => across === undefined && series.every(isOverTime)
  )
