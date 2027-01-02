/** A pane with its place and its two scales, and how a value becomes a place in it. */
import type { ChartPane, Hue } from "@ktrader/capabilities/chart"

import {
  type Ink,
  mixed,
  type Palette,
  PALETTES,
  type PrintStyle,
  printStyle,
} from "./palette"
import { place, type Scale } from "./scale"
import { box, hatch, type Mark, type Spot } from "./scene"

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

export interface Frame {
  pane: ChartPane
  /** Its place in the chart, which also names its series. */
  index: number
  box: Box
  /** Time, names (each is one wide, from its place on) or numbers. */
  along: Scale
  values: Scale
  /** Names from top to bottom and bars to the right, where the names are too long to stand below. */
  flipped: boolean
  /** A flipped one on a phone: each name stands above its bars. */
  isNarrow: boolean
  ink: Ink
  /** Its pane has one series only. */
  isAlone: boolean
  /** Places of the series that are shown. */
  shown: readonly number[]
}

/** Where a value lies, in pixels. */
export const spotOf = (
  { along, values, flipped }: Frame,
  at: number,
  value: number
): Spot =>
  flipped
    ? [place(values, value), place(along, at)]
    : [place(along, at), place(values, value)]

/** The box between two places along the axis and two values. */
export function boxOf(
  frame: Frame,
  [from, to]: readonly [number, number],
  [low, high]: readonly [number, number]
): Box {
  const [a, b] = [spotOf(frame, from, low), spotOf(frame, to, high)]
  return {
    x: Math.min(a[0], b[0]),
    y: Math.min(a[1], b[1]),
    width: Math.abs(a[0] - b[0]),
    height: Math.abs(a[1] - b[1]),
  }
}

/** Pixels from one name to the next. */
export const bandOf = ({ along }: Frame): number =>
  Math.abs((along.end - along.start) / (along.to - along.from))

export const paletteOf = ({ ink }: Pick<Frame, "ink">): Palette => PALETTES[ink]

export const colorOf = (
  palette: Palette,
  hue: Hue,
  value: number | null
): string =>
  hue === "sign"
    ? (value ?? 0) < 0
      ? palette.down
      : palette.up
    : palette.series[hue]

/** On paper a gain is light grey and a loss is hatched. */
const fillOf = (
  hue: Hue,
  value: number,
  isAlone: boolean
): PrintStyle["fill"] =>
  hue === "sign"
    ? value < 0
      ? "rising"
      : "plain"
    : printStyle(hue, isAlone).fill

const CORNER = 3

/** A box whose far end is round. `end` is the side that is away from zero. */
function bar(
  { x, y, width, height }: Box,
  end: "top" | "bottom" | "left" | "right" | null
): string {
  const r = Math.min(CORNER, width / 2, height / 2)
  if (end === null || r < 1) return box(x, y, width, height)
  const [right, bottom] = [x + width, y + height]
  const corner = (
    isRound: boolean,
    a: Spot,
    at: Spot,
    b: Spot,
    first = false
  ): string => {
    const to = first ? "M" : "L"
    return isRound
      ? `${to}${a[0].toFixed(2)} ${a[1].toFixed(2)}Q${at[0].toFixed(2)} ${at[1].toFixed(2)} ${b[0].toFixed(2)} ${b[1].toFixed(2)}`
      : `${to}${at[0].toFixed(2)} ${at[1].toFixed(2)}`
  }
  return `${corner(end === "top" || end === "left", [x, y + r], [x, y], [x + r, y], true)}${corner(end === "top" || end === "right", [right - r, y], [right, y], [right, y + r])}${corner(end === "bottom" || end === "right", [right, bottom - r], [right, bottom], [right - r, bottom])}${corner(end === "bottom" || end === "left", [x + r, bottom], [x, bottom], [x, bottom - r])}Z`
}

/**
 * A bar in the colours of the screen, or with the fills of paper.
 *
 * @param isFew It rests on few trades: only its outline is strong.
 */
export function barMarks(
  frame: Frame,
  at: Box,
  hue: Hue,
  value: number,
  { isFew = false, isEnd = true }: { isFew?: boolean; isEnd?: boolean } = {}
): Mark[] {
  const palette = paletteOf(frame)
  const color = colorOf(palette, hue, value)
  const end = !isEnd
    ? null
    : frame.flipped
      ? value < 0
        ? "left"
        : "right"
      : value < 0
        ? "bottom"
        : "top"
  const d = bar(at, end)
  if (frame.ink !== "print") {
    if (!isFew) return [{ kind: "path", d, fill: color }]
    return [
      {
        kind: "path",
        d,
        fill: mixed(color, palette.surface, 0.24),
        stroke: color,
        width: 1.25,
      },
    ]
  }
  const outline: Mark = {
    kind: "path",
    d,
    fill: "#ffffff",
    stroke: color,
    width: 0.9,
    ...(isFew && { dash: [2, 2] }),
  }
  const { x, y, width, height } = at
  const lines = (path: string): Mark => ({
    kind: "path",
    d: path,
    stroke: color,
    width: 0.5,
  })
  switch (fillOf(hue, value, frame.isAlone)) {
    case "plain":
      return [{ ...outline, fill: isFew ? "#ffffff" : "#e2e2e2" }]
    case "empty":
      return [outline]
    case "rising":
      return [outline, lines(hatch(x, y, width, height, 1))]
    case "falling":
      return [outline, lines(hatch(x, y, width, height, -1))]
    case "level":
      return [outline, lines(hatch(x, y, width, height, 0, 3.5))]
    case "crossed":
      return [
        outline,
        lines(
          hatch(x, y, width, height, 1, 6) + hatch(x, y, width, height, -1, 6)
        ),
      ]
  }
}

/** The little shape by which a line is known on paper. */
export function shapeOf(
  mark: PrintStyle["mark"],
  [x, y]: Spot,
  size = 3
): string {
  switch (mark) {
    case "none":
      return ""
    case "square":
      return box(x - size, y - size, size * 2, size * 2)
    case "triangle":
      return `M${x} ${y - size * 1.2}L${x + size * 1.15} ${y + size}L${x - size * 1.15} ${y + size}Z`
    case "diamond":
      return `M${x} ${y - size * 1.35}L${x + size * 1.35} ${y}L${x} ${y + size * 1.35}L${x - size * 1.35} ${y}Z`
    case "cross":
      return `M${x - size} ${y - size}L${x + size} ${y + size}M${x - size} ${y + size}L${x + size} ${y - size}`
    case "circle":
      return `M${x - size} ${y}A${size} ${size} 0 1 0 ${x + size} ${y}A${size} ${size} 0 1 0 ${x - size} ${y}Z`
  }
}
