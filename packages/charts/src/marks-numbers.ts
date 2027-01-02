/** Draws what lies on an axis of numbers: a histogram and the dots of a scatter. */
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
import { box, dotAt, lineTo, type Mark, type Spot } from "./scene"
import type { SeriesOf } from "./series"

export const binMarks = (frame: Frame, one: SeriesOf<"bins">): Mark[] =>
  one.bins.flatMap(({ from, to, value }) => {
    if (value === 0 || to < frame.along.from || from > frame.along.to) return []
    const at = boxOf(frame, [from, to], [0, value])
    const slab = { ...at, x: at.x + 0.75, width: Math.max(1, at.width - 1.5) }
    const isLoss = (from + to) / 2 < 0 && one.hue === "sign"
    // A bin counts, so it always grows up. Only its colour says which side of zero it is on.
    return frame.ink === "print" && isLoss
      ? barMarks(frame, slab, "sign", -1, { isEnd: false })
      : [
          {
            kind: "path" as const,
            d: box(slab.x, slab.y, slab.width, slab.height),
            fill:
              frame.ink === "print"
                ? "#e2e2e2"
                : colorOf(paletteOf(frame), one.hue, isLoss ? -1 : 1),
            ...(frame.ink === "print" && { stroke: "#1a1a1a", width: 0.9 }),
          },
        ]
  })

export function dotMarks(frame: Frame, one: SeriesOf<"dots">): Mark[] {
  const palette = paletteOf(frame)
  const color = colorOf(palette, one.hue, 1)
  const dots = one.dots.filter(
    ({ x }) => x >= frame.along.from && x <= frame.along.to
  )
  const isMany = dots.length > 400
  const size = isMany ? (dots.length > 1_500 ? 3.5 : 5) : 8
  const spots = dots.map(({ x, y }) => spotOf(frame, x, y))
  const ranges = dots.flatMap(({ x, low, high }) =>
    low === undefined || high === undefined
      ? []
      : lineTo([spotOf(frame, x, low), spotOf(frame, x, high)])
  )
  const bars: Mark[] =
    ranges.length === 0
      ? []
      : [
          {
            kind: "path",
            d: ranges.join(""),
            stroke:
              frame.ink === "print"
                ? color
                : mixed(color, palette.surface, 0.45),
            width: frame.ink === "print" ? 0.9 : 2,
          },
        ]
  if (frame.ink === "print") {
    const style =
      one.hue === "sign" ? "circle" : printStyle(one.hue, frame.isAlone).mark
    const shape = style === "none" ? "circle" : style
    return [
      ...bars,
      {
        kind: "path",
        d: spots
          .map((spot) => shapeOf(shape, spot, isMany ? 1.5 : 2.6))
          .join(""),
        stroke: color,
        width: 0.8,
        fill: one.hue === "main" ? color : "#ffffff",
      },
    ]
  }
  const layer = (
    stroke: string,
    width: number,
    some: readonly Spot[]
  ): Mark => ({
    kind: "path",
    d: some.map(dotAt).join(""),
    stroke,
    width,
    round: true,
  })
  return [
    ...bars,
    ...(isMany
      ? [layer(color, size, spots)]
      : spots.flatMap((spot) => [
          layer(palette.surface, size + 2.5, [spot]),
          layer(color, size, [spot]),
        ])),
  ]
}
