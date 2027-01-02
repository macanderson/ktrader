/**
 * A report on paper: every page with its marks at their place, before anybody writes it down.
 * `pdf.ts` makes the file of it and `preview.ts` the picture in the export dialog, so both
 * show the same pages. Lengths are CSS pixels.
 *
 * The page after the cover has the number 2, as in the reader that opens the file.
 */
import { type Artifact } from "@ktrader/capabilities/artifact"
import { ARTIFACT_KIND_WORDS } from "@ktrader/capabilities/artifact-kind"
import type { Mark } from "@ktrader/charts/scene"

import { logomark, MARK_HEIGHT, MARK_WIDTH, PAPER } from "../brand"
import { aboutWords, madeWords, readWords } from "../words"
import { bodyPieces } from "./blocks"
import { evenly, fitted, widthOf, wrap } from "./measure"
import { marksOf, paginate } from "./paginate"
import { baseline, type Piece, rule, words } from "./piece"
import { leastWidth } from "./table"

/** A report this long gets a cover page with a table of contents when nobody said otherwise. */
export const COVER_FROM_PAGES = 3

/** Portrait, in points of 1/72 inch. */
const SHEETS = {
  letter: { width: 612, height: 792 },
  a4: { width: 595.28, height: 841.89 },
} as const
export type Paper = keyof typeof SHEETS
export type Turn = "auto" | "portrait" | "landscape"

export interface PaperChoice {
  paper?: Paper
  /** `auto`: on its side when a table does not fit upright. */
  turn?: Turn
  /** With a cover page and a table of contents. Null leaves it to the report and its length. */
  cover?: boolean | null
}

export interface Page {
  kind: "cover" | "contents" | "report"
  marks: Mark[]
  /** Where a click leads: to the page with this number, counted from 1. */
  links: { x: number; y: number; width: number; height: number; to: number }[]
}
export interface PaperReport {
  title: string
  madeTs: number
  width: number
  height: number
  isLandscape: boolean
  pages: Page[]
  /** How many pages the report itself has, without the cover and the contents. */
  ownPages: number
  hasCover: boolean
}

const SIDE = 68
const TOP = 60
const FOOT = { line: 52, text: 34 }
const MARK_LINE = 34
const BOTTOM = 72

const isWide = ({ blocks }: Artifact, width: number): boolean =>
  blocks.some((block) => block.type === "table" && leastWidth(block) > width)

const marksAt = (x: number, y: number, height: number): Mark[] =>
  logomark(x, y, height).map(({ d, isMint }) => ({
    ...{ kind: "path", d },
    fill: isMint ? PAPER.mint : PAPER.ink,
  }))
const markWide = (height: number) => (height * MARK_WIDTH) / MARK_HEIGHT

/** The mark with the name beside it. */
const logo = (x: number, y: number, height: number): Mark[] => [
  ...marksAt(x, y, height),
  words(
    "ktrader",
    x + markWide(height) + height * 0.38,
    y + height * 0.79,
    height * 0.86,
    {
      strong: true,
    }
  ),
]

/** The top of a report without a cover: whose it is, its name and what it is about. */
function letterhead(report: Artifact, width: number): Piece {
  const marks: Mark[] = [
    ...logo(0, 0, 18),
    words(ARTIFACT_KIND_WORDS[report.kind], width, 14, 12, {
      anchor: "end",
      color: PAPER.soft,
    }),
  ]
  let y = 30
  marks.push(rule(0, y, width, PAPER.strongRule, 1))
  y += 14
  for (const line of evenly(report.title, 24, width, true)) {
    marks.push(words(line, 0, y + baseline(24, 31), 24, { strong: true }))
    y += 31
  }
  y += 2
  for (const line of wrap(aboutWords(report), 11.5, width)) {
    marks.push(
      words(line, 0, y + baseline(11.5, 17), 11.5, { color: PAPER.soft })
    )
    y += 17
  }
  return { height: y + 6, gap: 0, marks, keep: true }
}

function coverPage(report: Artifact, width: number, height: number): Page {
  const inner = width - 2 * SIDE
  const marks: Mark[] = [...logo(SIDE, TOP + 8, 34)]
  let y = height * 0.34
  const write = (
    text: string,
    size: number,
    strong: boolean,
    color: string
  ): void => {
    const line = Math.round(size * 1.3)
    for (const one of evenly(text, size, inner, strong)) {
      marks.push(
        words(one, SIDE, y + baseline(size, line), size, { strong, color })
      )
      y += line
    }
  }
  write(ARTIFACT_KIND_WORDS[report.kind], 15, false, PAPER.soft)
  y += 6
  write(report.title, 36, true, PAPER.ink)
  y += 22
  marks.push(rule(SIDE, y, inner, PAPER.strongRule, 1))
  y += 16
  const facts: [string, string | null][] = [
    ["Period", report.period],
    ["Account", report.account],
    ["Made", readWords(report.madeTs)],
  ]
  for (const [name, value] of facts) {
    if (value === null) continue
    const line = 21
    marks.push(
      words(name, SIDE, y + baseline(13, line), 13, { color: PAPER.soft })
    )
    for (const one of wrap(value, 13, inner - 90)) {
      marks.push(words(one, SIDE + 90, y + baseline(13, line), 13))
      y += line
    }
  }
  return { kind: "cover", marks, links: [] }
}

interface Entry {
  text: string
  level: 1 | 2
  /** The page of the report itself, from 0. */
  page: number
}

const ENTRY = { size: 13, line: 21 }

/** @param first The number of the first page of the report. */
function contentsPages(
  entries: readonly Entry[],
  inner: number,
  room: number
): (first: (own: number) => number) => Page[] {
  const pieces = entries.map(({ text, level, page }, at) => {
    const indent = level === 2 ? 18 : 0
    const lines = wrap(text, ENTRY.size, inner - indent - 60, level === 1)
    return {
      ...{ lines, indent, level, page },
      height: lines.length * ENTRY.line,
      gap: at > 0 && level === 1 ? 7 : 0,
      marks: [],
    }
  })
  const head: Piece = {
    ...{ height: 40, gap: 0, keep: true },
    marks: [words("Contents", 0, baseline(22, 29), 22, { strong: true })],
  }
  const filled = paginate([head, ...pieces], room)
  return (numberOf) =>
    filled.map((page) => {
      const marks: Mark[] = []
      const links: Page["links"] = []
      for (const { piece, y } of page) {
        const entry = pieces.find((one) => one === piece)
        if (!entry) {
          marks.push({
            kind: "group",
            by: [SIDE, TOP + y],
            marks: [...piece.marks],
          })
          continue
        }
        const { lines, indent, level, page: own } = entry
        const strong = level === 1
        const number = numberOf(own)
        lines.forEach((text, at) =>
          marks.push(
            words(
              text,
              SIDE + indent,
              TOP + y + at * ENTRY.line + baseline(ENTRY.size, ENTRY.line),
              ENTRY.size,
              { strong }
            )
          )
        )
        const foot =
          TOP +
          y +
          (lines.length - 1) * ENTRY.line +
          baseline(ENTRY.size, ENTRY.line)
        const from =
          SIDE + indent + widthOf(lines.at(-1) ?? "", ENTRY.size, strong) + 8
        const to = SIDE + inner - widthOf(String(number), ENTRY.size) - 8
        if (to > from)
          marks.push({
            ...{ kind: "path", stroke: PAPER.soft, width: 1 },
            ...{ dash: [1, 4], d: `M${from} ${foot}L${to} ${foot}` },
          })
        marks.push(
          words(String(number), SIDE + inner, foot, ENTRY.size, {
            anchor: "end",
          })
        )
        links.push({
          ...{ x: SIDE, y: TOP + y, width: inner },
          ...{ height: entry.height, to: number },
        })
      }
      return { kind: "contents", marks, links }
    })
}

/** What every page of this report says, at its very top. */
const markLine = ({ mark }: Artifact, width: number): Mark[] =>
  mark === undefined
    ? []
    : [
        words(mark, width - SIDE, MARK_LINE, 11, {
          ...{ anchor: "end", strong: true },
        }),
      ]

/** The mark, name, date and number on a page. */
function footer(
  report: Artifact,
  { width, height }: { width: number; height: number },
  number: number,
  of: number
): Mark[] {
  const inner = width - 2 * SIDE
  const y = height - FOOT.text
  const count = `Page ${number} of ${of}`
  const made = madeWords(report)
  const size = 10
  const right = `${made}  ·  ${count}`
  return [
    ...markLine(report, width),
    rule(SIDE, height - FOOT.line, inner),
    words(
      fitted(report.title, size, inner - widthOf(right, size) - 20),
      ...([SIDE, y, size, { color: PAPER.soft }] as const)
    ),
    words(right, SIDE + inner, y, size, { anchor: "end", color: PAPER.soft }),
  ]
}

export function paperOf(
  report: Artifact,
  { paper = "letter", turn = "auto", cover = null }: PaperChoice = {}
): PaperReport {
  const pixels = (points: number) => (points * 96) / 72
  const sheet = SHEETS[paper]
  const isLandscape =
    turn === "landscape" ||
    (turn === "auto" && isWide(report, pixels(sheet.width) - 2 * SIDE))
  const width = pixels(isLandscape ? sheet.height : sheet.width)
  const height = pixels(isLandscape ? sheet.width : sheet.height)
  const inner = width - 2 * SIDE
  const room = height - TOP - BOTTOM

  const body = bodyPieces(report, inner, room)
  // Its length is that without a cover, so that the cover itself never changes the answer.
  const upright = paginate([letterhead(report, inner), ...body], room)
  const ownPages = upright.length
  const hasCover = cover ?? report.cover ?? ownPages >= COVER_FROM_PAGES
  const filled = hasCover ? paginate(body, room) : upright

  const entries = filled.flatMap((page, at) =>
    page.flatMap(({ piece }) =>
      piece.entry ? [{ ...piece.entry, page: at }] : []
    )
  )
  const contents = hasCover ? contentsPages(entries, inner, room) : null
  const before = contents ? 1 + contents(() => 1).length : 0
  const pages: Page[] = [
    ...(hasCover ? [coverPage(report, width, height)] : []),
    ...(contents?.((own) => before + own + 1) ?? []),
    ...filled.map((page): Page => ({
      kind: "report",
      marks: marksOf(page, SIDE, TOP),
      links: [],
    })),
  ]
  return {
    ...{ title: report.title, madeTs: report.madeTs, width, height },
    ...{ isLandscape, ownPages, hasCover },
    pages: pages.map((page, at) =>
      page.kind === "cover"
        ? { ...page, marks: [...page.marks, ...markLine(report, width)] }
        : {
            ...page,
            marks: [
              ...page.marks,
              ...footer(report, { width, height }, at + 1, pages.length),
            ],
          }
    ),
  }
}
