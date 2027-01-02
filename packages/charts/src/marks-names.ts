/** Draws what stands on an axis of names: bars, a line that joins them, and the cells of a heatmap. */
import {
  bandOf,
  barMarks,
  type Box,
  boxOf,
  colorOf,
  type Frame,
  paletteOf,
  spotOf,
} from "./frame"
import { NAME_ROOM } from "./axes"
import { strokes } from "./marks-time"
import { mixed, printStyle } from "./palette"
import { place } from "./scale"
import { box, dotAt, lineTo, type Mark, type Spot, widthOf } from "./scene"
import type { SeriesOf } from "./series"
import { FEW_TRADES, inUnit, onAxis } from "./words"

const SIZE = 11

/** The bars of every series of the pane: one pane has one way of putting them. */
export function allBars(frame: Frame): Mark[] {
  const { pane, along, shown } = frame
  const palette = paletteOf(frame)
  const bars = shown.flatMap((at) => {
    const one = pane.series[at]
    return one?.style === "bars" ? [one] : []
  })
  if (bars.length === 0) return []
  // On a phone the name of a bar stands above it, and takes its part of the band.
  const above = frame.isNarrow ? NAME_ROOM : 0
  const band = bandOf(frame) - above
  const room = Math.min(0.78, 1 - 2 / band)
  const isStacked = pane.stacked === true
  const count = isStacked ? 1 : bars.length
  const thick = Math.max(1, Math.min(30, (band * room) / count - 1))
  const marks: Mark[] = []
  const first = Math.max(0, Math.floor(along.from))
  const end = Math.ceil(along.to)
  for (let name = first; name < end; name++) {
    const sums = { up: 0, down: 0 }
    for (const [number, one] of bars.entries()) {
      const value = one.values[name] ?? null
      if (value === null) continue
      const side = value < 0 ? "down" : "up"
      const from = isStacked ? sums[side] : 0
      const to = from + value
      sums[side] = to
      const shift =
        above / 2 +
        (isStacked
          ? 0
          : (number - (count - 1) / 2) * (thick + Math.min(2, thick / 4)))
      const at = boxOf(frame, [name + 0.5, name + 0.5], [from, to])
      const size = frame.flipped ? "height" : "width"
      const edge = frame.flipped ? "y" : "x"
      const slab: Box = {
        ...at,
        [edge]: at[edge] + shift - thick / 2,
        [size]: thick,
      }
      if (isStacked) {
        // A gap between the parts, and never so much that a small one is gone.
        const long = frame.flipped ? "width" : "height"
        slab[long] = Math.max(0.5, slab[long] - Math.min(1.5, slab[long] / 3))
        if (!frame.flipped && value > 0) slab.y += 1
      }
      const trades = one.trades?.[name] ?? null
      marks.push(
        ...barMarks(frame, slab, one.hue, value, {
          isFew: !isStacked && trades !== null && trades < FEW_TRADES,
          isEnd:
            !isStacked ||
            bars
              .slice(number + 1)
              .every((other) => !((other.values[name] ?? 0) * value > 0)),
        })
      )
      const margin = one.margins?.[name] ?? null
      const middle = name + 0.5
      if (margin !== null) {
        const ends = [value - margin, value + margin].map((reach): Spot => {
          const [x, y] = spotOf(frame, middle, reach)
          return frame.flipped ? [x, y + shift] : [x + shift, y]
        })
        marks.push({
          kind: "path",
          d: lineTo(ends),
          stroke: palette.strong,
          width: 1.25,
        })
      }
      // The number stands at the end of its bar, where there is room.
      if (isStacked) continue
      const text = inUnit(value, pane.unit)
      const reach = value + (value < 0 ? -1 : 1) * (margin ?? 0)
      const [x, y] = spotOf(frame, middle, reach)
      if (frame.flipped) {
        if (thick >= 9)
          marks.push({
            ...{ kind: "text", text, color: palette.strong, size: SIZE },
            x: x + (value < 0 ? -5 : 5),
            y: y + shift + 4,
            anchor: value < 0 ? "end" : "start",
          })
      } else if (widthOf(text, SIZE) <= (band * room) / count + 6)
        marks.push({
          ...{ kind: "text", text, color: palette.strong, size: SIZE },
          x: x + shift,
          y: y + (value < 0 ? 13 : -5),
          anchor: "middle",
        })
    }
  }
  return marks
}

export function joinedMarks(
  frame: Frame,
  one: SeriesOf<"joined">,
  place_: number
): Mark[] {
  const runs: Spot[][] = [[]]
  for (const [name, value] of one.values.entries())
    if (value === null) runs.push([])
    else runs.at(-1)?.push(spotOf(frame, name + 0.5, value))
  const dots = runs.flat()
  const style = one.hue === "sign" ? null : printStyle(one.hue, frame.isAlone)
  return [
    ...strokes(frame, one.hue, runs, place_),
    ...(frame.ink === "print" && style?.mark !== "none"
      ? []
      : [
          {
            kind: "path" as const,
            d: dots.map(dotAt).join(""),
            stroke: colorOf(paletteOf(frame), one.hue, 1),
            width: dots.length > 60 ? 4 : 7,
            round: true,
          },
        ]),
  ]
}

const luminance = (color: string): number => {
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map(
    (at) => Number.parseInt(color.slice(at, at + 2), 16) / 255
  )
  return 0.2126 * red ** 2.2 + 0.7152 * green ** 2.2 + 0.0722 * blue ** 2.2
}

export function cellMarks(frame: Frame, one: SeriesOf<"cells">): Mark[] {
  const palette = paletteOf(frame)
  const { pane, box: at } = frame
  const all = one.values.flat().flatMap((value) => value ?? [])
  const most = Math.max(...all.map(Math.abs), 0)
  const isSigned =
    pane.unit === "profit" ||
    pane.unit === "edge" ||
    all.some((value) => value < 0)
  const width = bandOf(frame)
  const height = at.height / one.rows.length
  const marks: Mark[] = []
  // All with the same decimals, or none of them: the largest ones must not be those without a number.
  const step = [0.1, 1].find((one) =>
    all.every(
      (value) => widthOf(onAxis(value, pane.unit, one), 10) <= width - 3
    )
  )
  for (const [row, values] of one.values.entries())
    for (const [name, value] of values.entries()) {
      const x = place(frame.along, name)
      if (x + width < at.x || x > at.x + at.width) continue
      const y = at.y + row * height
      const cell = { x: x + 1, y: y + 1, width: width - 2, height: height - 2 }
      const d = box(cell.x, cell.y, cell.width, cell.height)
      // Nothing was traded there: an empty frame, and not a zero.
      if (value === null) {
        marks.push({ kind: "path", d, stroke: palette.grid, width: 0.75 })
        continue
      }
      const share = most === 0 ? 0 : Math.abs(value) / most
      const color = colorOf(palette, isSigned ? "sign" : "line-1", value)
      const text = onAxis(value, pane.unit, step ?? 1)
      const isReadable = step !== undefined && cell.height >= 14
      if (frame.ink === "print") {
        // Ink goes by the size of a square: full for a gain, empty for a loss.
        const side =
          Math.sqrt(share) *
          Math.min(cell.width, isReadable ? cell.height - 14 : cell.height) *
          0.9
        const middle =
          cell.y + (isReadable ? (cell.height - 12) / 2 : cell.height / 2)
        marks.push(
          { kind: "path", d, stroke: palette.grid, width: 0.5 },
          {
            kind: "path",
            d: box(x + width / 2 - side / 2, middle - side / 2, side, side),
            fill: value < 0 ? "#ffffff" : "#8c8c8c",
            stroke: palette.up,
            width: 0.75,
          }
        )
      } else
        marks.push({
          kind: "path",
          d,
          fill: mixed(color, palette.surface, 0.1 + 0.85 * share),
        })
      if (!isReadable) continue
      const fill = mixed(color, palette.surface, 0.1 + 0.85 * share)
      marks.push({
        ...{ kind: "text", text, size: 10, anchor: "middle" },
        x: x + width / 2,
        y:
          frame.ink === "print"
            ? cell.y + cell.height - 4
            : cell.y + cell.height / 2 + 3.5,
        color:
          frame.ink === "print"
            ? palette.strong
            : luminance(fill) > 0.25
              ? "#05080b"
              : "#ffffff",
      })
    }
  return marks
}
