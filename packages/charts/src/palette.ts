/**
 * The colours of a chart. They are the brand's (`docs/brand/tokens/tokens.json`), written
 * out, because a chart also stands where the app's stylesheet does not reach: in an isolated
 * report, in a saved picture and on paper. `palette.test.ts` holds them against the tokens.
 *
 * Paper has no colour at all: white, thin dark lines, and dashes, marks and hatches that
 * tell series apart. A fill costs ink, so there is next to none.
 */
import type { Hue } from "@ktrader/capabilities/chart"

export type Ink = "light" | "dark" | "print"

export interface Palette {
  text: string
  strong: string
  grid: string
  /** The zero line and the line under the pointer. */
  axis: string
  /** What lies behind the chart: rings and gaps between marks have it. */
  surface: string
  up: string
  down: string
  series: Record<Exclude<Hue, "sign">, string>
}

const LIGHT: Palette = {
  text: "#4e606b",
  strong: "#05080b",
  grid: "#e4ecef",
  axis: "#7c8f9a",
  surface: "#ffffff",
  up: "#008f6e",
  down: "#c0233c",
  series: {
    main: "#05080b",
    kalshi: "#5f727e",
    "line-1": "#257de0",
    "line-2": "#e0641f",
    "line-3": "#6a4ce2",
    "line-4": "#d6478a",
  },
}

const DARK: Palette = {
  text: "#8497a2",
  strong: "#f1f7f7",
  grid: "#1d2a33",
  axis: "#5f727e",
  surface: "#080d11",
  up: "#3dffc9",
  down: "#ff6b7d",
  series: {
    main: "#f1f7f7",
    kalshi: "#8497a2",
    "line-1": "#338ced",
    "line-2": "#e76624",
    "line-3": "#9887ef",
    "line-4": "#e24d8b",
  },
}

const DARK_LINE = "#1a1a1a"
const PRINT: Palette = {
  text: "#333333",
  strong: "#000000",
  grid: "#d9d9d9",
  axis: "#666666",
  surface: "#ffffff",
  up: DARK_LINE,
  down: DARK_LINE,
  series: {
    main: DARK_LINE,
    kalshi: DARK_LINE,
    "line-1": DARK_LINE,
    "line-2": DARK_LINE,
    "line-3": DARK_LINE,
    "line-4": DARK_LINE,
  },
}

export const PALETTES: Readonly<Record<Ink, Palette>> = {
  light: LIGHT,
  dark: DARK,
  print: PRINT,
}

/** How a series looks on paper, where every line has one colour. */
export interface PrintStyle {
  dash: readonly number[]
  mark: "circle" | "square" | "triangle" | "diamond" | "cross" | "none"
  /** What fills its bars. `plain` is a light grey, `empty` only an outline. */
  fill: "plain" | "rising" | "empty" | "falling" | "level" | "crossed"
}

export const PRINT_STYLES: Readonly<Record<Exclude<Hue, "sign">, PrintStyle>> =
  {
    main: { dash: [], mark: "none", fill: "plain" },
    "line-1": { dash: [], mark: "circle", fill: "rising" },
    "line-2": { dash: [2, 2.5], mark: "square", fill: "empty" },
    "line-3": { dash: [9, 3, 2, 3], mark: "triangle", fill: "falling" },
    "line-4": { dash: [13, 4], mark: "diamond", fill: "level" },
    kalshi: { dash: [4, 2], mark: "cross", fill: "crossed" },
  }

/** A chart with one line or one kind of bar needs nothing to tell it apart. */
export const printStyle = (
  hue: Exclude<Hue, "sign">,
  isAlone: boolean
): PrintStyle => PRINT_STYLES[isAlone ? "main" : hue]

/** One colour mixed into another, as "#rrggbb": half see-through without see-through, so that a print and a picture have it too. */
export function mixed(color: string, into: string, share: number): string {
  const part = (hex: string, at: number): number =>
    Number.parseInt(hex.slice(at, at + 2), 16)
  return `#${[1, 3, 5]
    .map((at) =>
      Math.round(part(color, at) * share + part(into, at) * (1 - share))
        .toString(16)
        .padStart(2, "0")
    )
    .join("")}`
}
