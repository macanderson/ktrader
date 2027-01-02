/** Draws what goes along time: lines, areas, candles and columns. Only what is in view, and never more than a screen can show. */
import type { ChartPoint, Hue } from "@ktrader/capabilities/chart"

import {
  barMarks,
  boxOf,
  colorOf,
  type Frame,
  paletteOf,
  shapeOf,
  spotOf,
} from "./frame"
import { mixed, printStyle } from "./palette"
import { place } from "./scale"
import { box, closed, dotAt, lineTo, type Mark, type Spot } from "./scene"
import {
  lastAt,
  longestGap,
  pointsOf,
  type SeriesOf,
  stepOf,
  type TimeSeries,
} from "./series"

/** The points in view, with the one before and the one after, so that a line goes on to the edge. */
function inView(points: readonly ChartPoint[], { along }: Frame) {
  const from = Math.max(0, lastAt(points, along.from))
  return points.slice(from, lastAt(points, along.to) + 2)
}

/** The lowest and the highest of each pixel, the first and the last. Every spike stays, and ten thousand points are as fast as a thousand. */
function perPixel(spots: readonly Spot[], most: number): readonly Spot[] {
  if (spots.length <= most * 2) return spots
  const kept: Spot[] = []
  let column: Spot[] = []
  const flush = () => {
    const [first] = column
    const last = column.at(-1)
    if (!first || !last) return
    let [low, high] = [first, first]
    for (const spot of column) {
      if (spot[1] < low[1]) low = spot
      if (spot[1] > high[1]) high = spot
    }
    const order =
      low[0] <= high[0] ? [first, low, high, last] : [first, high, low, last]
    for (const spot of order) if (kept.at(-1) !== spot) kept.push(spot)
  }
  for (const spot of spots) {
    const before = column[0]
    if (before && Math.floor(before[0]) !== Math.floor(spot[0])) {
      flush()
      column = []
    }
    column.push(spot)
  }
  flush()
  return kept
}

/** Where a line runs without a gap. A value that holds goes level and then up or down. */
function runsOf(frame: Frame, one: TimeSeries): Spot[][] {
  const runs: Spot[][] = []
  const most = longestGap(one)
  let run: Spot[] = []
  let before: ChartPoint | null = null
  const end = () => {
    if (run.length > 0) runs.push(run)
    run = []
  }
  const isStepped =
    one.style === "steps" || (one.style === "area" && one.stepped === true)
  for (const point of inView(pointsOf(one), frame)) {
    if (point.value === null) {
      end()
      before = null
      continue
    }
    if (before && point.ts - before.ts > most) end()
    const spot = spotOf(frame, point.ts, point.value)
    const last = run.at(-1)
    if (isStepped && last) run.push([spot[0], last[1]])
    run.push(spot)
    before = point
  }
  end()
  return runs
}

export function lineMarks(
  frame: Frame,
  one: TimeSeries,
  place_: number
): Mark[] {
  const palette = paletteOf(frame)
  const runs = runsOf(frame, one).map((run) => perPixel(run, frame.box.width))
  return [
    ...(one.style === "area" ? areaMarks(frame, one.hue, runs) : []),
    ...strokes(frame, one.hue, runs, place_),
    // A value with nothing known around it is a dot: a line of one point cannot be seen.
    ...runs.flatMap((run): Mark[] =>
      run.length === 1 && run[0]
        ? [
            {
              kind: "path",
              d: dotAt(run[0]),
              stroke: colorOf(palette, one.hue, 1),
              width: 4,
              round: true,
            },
          ]
        : []
    ),
  ]
}

function areaMarks(
  frame: Frame,
  hue: Hue,
  runs: readonly (readonly Spot[])[]
): Mark[] {
  const palette = paletteOf(frame)
  const { from, to } = frame.values
  const base = place(frame.values, Math.min(to, Math.max(from, 0)))
  const d = runs
    .map((run) => {
      const [first] = run
      const last = run.at(-1)
      return first && last && run.length > 1
        ? closed([[first[0], base], ...run, [last[0], base]])
        : ""
    })
    .join("")
  return [
    {
      kind: "path",
      d,
      fill:
        frame.ink === "print"
          ? "#f0f0f0"
          : mixed(colorOf(palette, hue, 1), palette.surface, 0.13),
    },
  ]
}

/** Lines in their colour, and on paper with their dashes and a mark now and then. */
export function strokes(
  frame: Frame,
  hue: Hue,
  runs: readonly (readonly Spot[])[],
  place_: number
): Mark[] {
  const color = colorOf(paletteOf(frame), hue, 1)
  const d = runs.map(lineTo).join("")
  if (frame.ink !== "print" || hue === "sign")
    return [{ kind: "path", d, stroke: color, width: 2, round: true }]
  const style = printStyle(hue, frame.isAlone)
  const marks: string[] = []
  // Lines that lie on each other have their marks at different places.
  let next = frame.box.x + 24 + place_ * 17
  for (const spot of runs.flat()) {
    if (spot[0] < next) continue
    marks.push(shapeOf(style.mark, spot, 2.6))
    next = spot[0] + 84
  }
  return [
    { kind: "path", d, stroke: color, width: 1.1, dash: style.dash },
    {
      kind: "path",
      d: marks.join(""),
      stroke: color,
      width: 0.9,
      fill: "#ffffff",
    },
  ]
}

export function candleMarks(frame: Frame, one: SeriesOf<"candles">): Mark[] {
  const palette = paletteOf(frame)
  const { from, to } = frame.along
  const step = stepOf(one)
  const pixels = Number.isFinite(step)
    ? (step / (to - from)) * frame.box.width
    : 12
  const body = Math.min(16, Math.max(1, pixels * 0.68))
  const paths = { up: { wick: "", body: "" }, down: { wick: "", body: "" } }
  for (const { ts, open, high, low, close } of one.bars) {
    if (ts < from - step || ts > to + step) continue
    const [x, top] = spotOf(frame, ts, Math.max(open, close))
    const [, bottom] = spotOf(frame, ts, Math.min(open, close))
    const path = close < open ? paths.down : paths.up
    path.wick += `${lineTo([spotOf(frame, ts, high), [x, top]])}${lineTo([[x, bottom], spotOf(frame, ts, low)])}`
    path.body += box(x - body / 2, top, body, Math.max(0.5, bottom - top))
  }
  const width = frame.ink === "print" ? 0.8 : 1
  // Up is hollow and down is full, so that no one needs the colours.
  return [
    { kind: "path", d: paths.up.wick, stroke: palette.up, width },
    { kind: "path", d: paths.down.wick, stroke: palette.down, width },
    {
      kind: "path",
      d: paths.up.body,
      stroke: palette.up,
      width,
      fill: palette.surface,
    },
    {
      kind: "path",
      d: paths.down.body,
      stroke: palette.down,
      width,
      fill: frame.ink === "print" ? "#555555" : palette.down,
    },
  ]
}

export function columnMarks(frame: Frame, one: SeriesOf<"columns">): Mark[] {
  const { from, to } = frame.along
  const step = stepOf(one)
  const pixels = Number.isFinite(step)
    ? (step / (to - from)) * frame.box.width
    : 24
  const width = Math.min(24, Math.max(1, pixels * 0.72))
  const shown = pointsOf(one).filter(
    ({ ts, value }) =>
      value !== null && value !== 0 && ts >= from - step && ts <= to + step
  )
  const boxes = shown.map(({ ts, value }) => {
    const at = boxOf(frame, [ts, ts], [0, value ?? 0])
    return { at: { ...at, x: at.x - width / 2, width }, value: value ?? 0 }
  })
  if (width >= 4)
    return boxes.flatMap(({ at, value }) => barMarks(frame, at, one.hue, value))
  const palette = paletteOf(frame)
  return [false, true].map((isDown) => ({
    kind: "path",
    d: boxes
      .filter(({ value }) => value < 0 === isDown)
      .map(({ at }) => box(at.x, at.y, at.width, at.height))
      .join(""),
    // So many black lines would be most of the ink of a page.
    fill:
      frame.ink === "print"
        ? "#8c8c8c"
        : colorOf(palette, one.hue, isDown ? -1 : 1),
  }))
}
