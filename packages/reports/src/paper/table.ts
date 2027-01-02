/** A table on paper: thin rules, a head that comes again on each page, and rows that never split. */
import type { Mark } from "@ktrader/charts/scene"

import { PAPER } from "../brand"
import { widthOf, wrap } from "./measure"
import { baseline, type Piece, rule, words } from "./piece"

export interface TableData {
  columns: readonly { label: string; isNumber: boolean }[]
  rows: readonly (readonly string[])[]
}

const GAP = 12
/** A column of words may be made this narrow where the page is given. */
const NARROW = 96
/** And this narrow before the page is turned on its side. */
const COMFORTABLE = 150
/** So many lines of a cell. What is longer is cut: a report from a tool can have any text in it. */
const MOST_LINES = 24

const sizeOf = (columns: number): number => (columns > 8 ? 10.5 : 11.5)

interface Needs {
  /** With every cell on one line. */
  natural: number[]
  /** With words on several lines, and numbers whole. */
  least: number[]
}
function needsOf(
  { columns, rows }: TableData,
  size: number,
  narrow = NARROW
): Needs {
  const natural = columns.map(({ label }, at) =>
    Math.max(
      widthOf(label, size, true),
      ...rows.map((row) => widthOf(row[at] ?? "", size))
    )
  )
  return {
    natural,
    least: columns.map(({ label, isNumber }, at) => {
      const whole = natural[at] ?? 0
      if (!isNumber) return Math.min(whole, narrow)
      // The head of a number can take two lines, the number not.
      const word = Math.max(
        ...label.split(" ").map((one) => widthOf(one, size, true))
      )
      return Math.min(
        whole,
        Math.max(word, ...rows.map((row) => widthOf(row[at] ?? "", size)))
      )
    }),
  }
}

const sum = (all: readonly number[]): number =>
  all.reduce((total, one) => total + one, 0)

/** The room that a table needs to be read well. Wider than a page upright, it wants the page on its side. */
export const leastWidth = (table: TableData): number =>
  sum(needsOf(table, sizeOf(table.columns.length), COMFORTABLE).least) +
  GAP * (table.columns.length - 1)

/** Every column its share of the width. All of them and the gaps fill it. */
export function columnWidths(
  { natural, least }: Needs,
  width: number
): number[] {
  const room = width - GAP * (natural.length - 1)
  const wanted = sum(natural)
  // What is left over goes to all, so that numbers do not stand in one corner.
  if (wanted <= room)
    return natural.map((one) => one + (room - wanted) / natural.length)
  const need = sum(least)
  if (need >= room) return least.map((one) => (one * room) / need)
  const over = natural.map((one, at) => one - (least[at] ?? 0))
  return least.map(
    (one, at) => one + ((over[at] ?? 0) * (room - need)) / sum(over)
  )
}

export function tablePieces(
  { columns, rows }: TableData,
  width: number
): Piece[] {
  const size = sizeOf(columns.length)
  const line = Math.round(size * 1.35)
  const pad = 4
  const widths = columnWidths(needsOf({ columns, rows }, size), width)
  const lefts = widths.map((_, at) => sum(widths.slice(0, at)) + GAP * at)
  const cells = (
    texts: readonly string[],
    strong: boolean
  ): { marks: Mark[]; lines: number } => {
    const wrapped = columns.map((_, at) => {
      const lines = wrap(texts[at] ?? "", size, widths[at] ?? 0, strong)
      return lines.length <= MOST_LINES
        ? lines
        : [...lines.slice(0, MOST_LINES - 1), "…"]
    })
    const most = Math.max(1, ...wrapped.map(({ length }) => length))
    return {
      lines: most,
      marks: wrapped.flatMap((lines, at) =>
        lines.map((text, index) => {
          const isNumber = columns[at]?.isNumber === true
          // The words of a head stand on its lower edge, next to their column.
          const down = strong ? most - lines.length + index : index
          return words(
            text,
            (lefts[at] ?? 0) + (isNumber ? (widths[at] ?? 0) : 0),
            pad + down * line + baseline(size, line),
            size,
            {
              anchor: isNumber ? "end" : "start",
              ...(strong && { strong, color: PAPER.soft }),
            }
          )
        })
      ),
    }
  }
  const top = cells(
    columns.map(({ label }) => label),
    true
  )
  const headHeight = top.lines * line + pad * 2
  const head: Piece = {
    height: headHeight,
    gap: 6,
    marks: [
      rule(0, 0, width, PAPER.strongRule, 1),
      ...top.marks,
      rule(0, headHeight, width, PAPER.strongRule),
    ],
    keep: true,
  }
  return [
    head,
    ...rows.map((row, at): Piece => {
      const { marks, lines } = cells(row, false)
      const height = lines * line + pad * 2
      return {
        height,
        gap: 0,
        marks: [...marks, rule(0, height, width)],
        repeat: { height: headHeight, gap: 0, marks: head.marks },
        // The first two rows stay with the head, and the last one with the one before.
        ...((at === 0 || at === rows.length - 2) &&
          at < rows.length - 1 && { keep: true }),
      }
    }),
  ]
}
