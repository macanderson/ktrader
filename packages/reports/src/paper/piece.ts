/**
 * What a page is made of: pieces that never split, from top to bottom. `paginate.ts` puts them
 * on pages. Lengths are CSS pixels, 96 to the inch, as the charts have them.
 */
import type { Mark, TextMark } from "@ktrader/charts/scene"

import { PAPER } from "../brand"

export interface Piece {
  height: number
  /** Room above it. None at the top of a page. */
  gap: number
  /** From the upper left corner of the piece. */
  marks: readonly Mark[]
  /** It may not be the last one on a page: what follows comes along. */
  keep?: boolean
  /** Comes again above this piece when it begins a page: the head of a table. */
  repeat?: Omit<Piece, "repeat">
  /** The same a little lower, for a page where it only just does not fit: a chart. */
  lower?: Omit<Piece, "lower">
  /** A line in the table of contents. */
  entry?: { text: string; level: 1 | 2 }
}

export const words = (
  text: string,
  x: number,
  y: number,
  size: number,
  look: Partial<Pick<TextMark, "anchor" | "strong" | "color">> = {}
): TextMark => ({
  ...{ kind: "text", text, x, y, size },
  ...{ anchor: "start", color: PAPER.ink, ...look },
})

export const rule = (
  x: number,
  y: number,
  width: number,
  color: string = PAPER.rule,
  thick = 0.75
): Mark => ({
  ...{ kind: "path", stroke: color, width: thick },
  d: `M${x} ${y}L${x + width} ${y}`,
})

/** The line that letters stand on, for lines of this height. */
export const baseline = (size: number, line: number): number =>
  (line + size * 0.72) / 2

/** Each but the last one brings the next along. */
export const together = (pieces: readonly Piece[]): Piece[] =>
  pieces.map((piece, at) =>
    at < pieces.length - 1 ? { ...piece, keep: true } : piece
  )
