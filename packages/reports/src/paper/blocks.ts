/** From the blocks of a report to the pieces of its pages. */
import type { Artifact, ArtifactBlock } from "@ktrader/capabilities/artifact"

import { PAPER } from "../brand"
import { partsOf, type Run } from "../text"
import { leftWords, originWords } from "../words"
import { chartPieces } from "./chart"
import { widthOf, wrap, wrapRuns } from "./measure"
import { baseline, type Piece, rule, together, words } from "./piece"
import { tablePieces } from "./table"

const BODY = { size: 13, line: 19 }
const SMALL = { size: 10.5, line: 15 }

const HEADINGS = {
  1: { size: 19, line: 26, gap: 30 },
  2: { size: 15, line: 21, gap: 22 },
} as const

interface TextLook {
  size: number
  line: number
  color?: string
}

/** One line of runs, each where the one before ends. */
function lineMarks(
  runs: readonly Run[],
  x: number,
  { size, line, color = PAPER.ink }: TextLook
) {
  let at = x
  return runs.map(({ text, strong }) => {
    const mark = words(text, at, baseline(size, line), size, { strong, color })
    at += widthOf(text, size, strong)
    return mark
  })
}

/** Lines that may split over two pages, but never with one of them alone. */
function lines(
  runs: readonly Run[],
  width: number,
  look: TextLook & { gap: number; x?: number }
): Piece[] {
  const { gap, x = 0, line } = look
  const wrapped = wrapRuns(runs, look.size, width - x)
  return wrapped.map((one, at) => ({
    height: line,
    gap: at === 0 ? gap : 0,
    marks: lineMarks(one, x, look),
    ...((at === 0 || at === wrapped.length - 2) &&
      at < wrapped.length - 1 && { keep: true }),
  }))
}

const plain = (text: string, strong = false): Run[] => [{ text, strong }]

const small = (text: string, width: number, gap = 5): Piece[] =>
  together(lines(plain(text), width, { ...SMALL, color: PAPER.soft, gap }))

/** The line above a table or key figures. */
const caption = (title: string | null, width: number): Piece[] =>
  title === null
    ? []
    : lines(plain(title, true), width, { size: 13.5, line: 19, gap: 18 }).map(
        (piece) => ({ ...piece, keep: true })
      )

const textPieces = (text: string, width: number): Piece[] =>
  partsOf(text).flatMap(({ kind, runs }, at, all) => {
    if (kind === "paragraph") return lines(runs, width, { ...BODY, gap: 9 })
    const isNext = all[at - 1]?.kind === "entry"
    return lines(runs, width, { ...BODY, x: 16, gap: isNext ? 3 : 8 }).map(
      (piece, line) =>
        line === 0
          ? {
              ...piece,
              marks: [
                words("•", 3, baseline(BODY.size, BODY.line), BODY.size),
                ...piece.marks,
              ],
            }
          : piece
    )
  })

/** A thin line on its left and no box: a filled one costs ink. */
const notePieces = (
  { text, tone }: Extract<ArtifactBlock, { type: "note" }>,
  width: number
): Piece[] =>
  partsOf(
    `**${tone === "caution" ? "Caution." : "Note."}** ${text}`
  )
    .flatMap(({ runs }, at) =>
      lines(runs, width, { ...BODY, x: 14, gap: at === 0 ? 14 : 4 })
    )
    .map((piece, at) => ({
      ...piece,
      marks: [
        {
          kind: "path",
          stroke: PAPER.strongRule,
          width: tone === "caution" ? 2.5 : 0.75,
          // Over the gap to the line before as well, so that it is one line.
          d: `M2 ${at === 0 ? 0 : -piece.gap}L2 ${piece.height}`,
        },
        ...piece.marks,
      ],
    }))

const FIGURE = { value: 20, label: 11, gap: 16 }

function figurePieces(
  items: readonly { label: string; value: string }[],
  width: number
): Piece[] {
  const most = Math.floor((width + FIGURE.gap) / (150 + FIGURE.gap))
  // Three rows of three rather than two of four and one alone.
  const across =
    items.length <= most
      ? Math.max(items.length, 2)
      : items.length % most === 1 && most > 3
        ? most - 1
        : most
  const wide = (width - FIGURE.gap * (across - 1)) / across
  const rows = Array.from(
    { length: Math.ceil(items.length / across) },
    (_, at) => items.slice(at * across, (at + 1) * across)
  )
  return rows.map((row, index) => {
    const labels = row.map(({ label }) => wrap(label, FIGURE.label, wide))
    const most = Math.max(...labels.map(({ length }) => length))
    return {
      gap: index === 0 ? 8 : 12,
      height: 10 + most * 15 + 27,
      marks: row.flatMap(({ value }, at) => {
        const x = at * (wide + FIGURE.gap)
        const size = Math.min(
          FIGURE.value,
          (FIGURE.value * wide) / widthOf(value, FIGURE.value, true)
        )
        return [
          rule(x, 0, wide, PAPER.strongRule),
          ...(labels[at] ?? []).map((text, line) =>
            words(text, x, 18 + line * 15, FIGURE.label, { color: PAPER.soft })
          ),
          words(value, x, 10 + most * 15 + 21, size, { strong: true }),
        ]
      }),
    }
  })
}

const keepAll = (pieces: readonly Piece[]): Piece[] =>
  pieces.map((piece) => ({ ...piece, keep: true }))

/** @param room How high the body of a page is. */
function piecesOf(
  block: ArtifactBlock,
  width: number,
  room: number
): Piece[] {
  switch (block.type) {
    case "heading": {
      const { gap, ...look } = HEADINGS[block.level]
      return wrap(block.text, look.size, width, true).map((text, at) => ({
        height: look.line,
        gap: at === 0 ? gap : 0,
        marks: [
          words(text, 0, baseline(look.size, look.line), look.size, {
            strong: true,
          }),
        ],
        keep: true,
        ...(at === 0 && { entry: { text: block.text, level: block.level } }),
      }))
    }
    case "text":
      return textPieces(block.text, width)
    case "note":
      return notePieces(block, width)
    case "figures":
      return [
        ...caption(block.title, width),
        ...keepAll(figurePieces(block.items, width)),
        ...small(originWords(block.origin), width, 7),
      ]
    case "table": {
      const rows = tablePieces(block, width)
      const last = rows.length - 1
      return [
        ...caption(block.title, width),
        ...rows.map((row, at) => (at === last ? { ...row, keep: true } : row)),
        ...(block.rows.length === 0
          ? keepAll(small("There is nothing in this table.", width))
          : []),
        ...small(
          [
            ...(block.left > 0 ? [leftWords(block.left)] : []),
            originWords(block.origin),
          ].join(" "),
          width
        ),
      ]
    }
    case "chart":
      return chartPieces(block.chart, width, room)
  }
}

/** What a block is called in the contents of a report without any heading. */
const nameOf = (block: ArtifactBlock): string | null =>
  block.type === "chart"
    ? block.chart.title
    : block.type === "figures" || block.type === "table"
      ? block.title
      : null

const LED_TO: ReadonlySet<ArtifactBlock["type"]> = new Set([
  "chart",
  "table",
  "figures",
])

export function bodyPieces(
  { title, blocks }: Pick<Artifact, "title" | "blocks">,
  width: number,
  room: number
): Piece[] {
  const hasHeadings = blocks.some(({ type }) => type === "heading")
  const pieces = blocks.flatMap((block, at) => {
    const plainly = piecesOf(block, width, room)
    // A line or two that lead to a chart or a table stay with it.
    const leads =
      block.type === "text" &&
      plainly.length <= 3 &&
      LED_TO.has(blocks[at + 1]?.type ?? "text")
    const own = leads ? keepAll(plainly) : plainly
    const name = hasHeadings ? null : nameOf(block)
    const [first, ...rest] = own
    return first && name !== null
      ? [{ ...first, entry: { text: name, level: 1 as const } }, ...rest]
      : own
  })
  const [first, ...rest] = pieces
  // A table of contents always says at least where the report begins.
  return first && !pieces.some(({ entry }) => entry)
    ? [{ ...first, entry: { text: title, level: 1 } }, ...rest]
    : pieces
}
