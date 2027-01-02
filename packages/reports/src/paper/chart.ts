/** A chart on paper, in the black and white of `@ktrader/charts`: one piece, which never splits. */
import type { Chart } from "@ktrader/capabilities/chart"
import { layoutChart } from "@ktrader/charts/layout"
import { hintsOf, legendOf, swatch } from "@ktrader/charts/legend"
import type { Mark, Scene } from "@ktrader/charts/scene"
import { isEmptyChart } from "@ktrader/charts/series"
import { readable, tablesOf } from "@ktrader/charts/table"
import { EMPTY_WORDS, GIVEN_WORDS, MONEY_WORDS } from "@ktrader/charts/words"

import { PAPER } from "../brand"
import { readWords } from "../words"
import { widthOf, wrap } from "./measure"
import { baseline, type Piece, together, words } from "./piece"
import { tablePieces } from "./table"

const GAP = 18
/** A chart loses this much of its height at most before it goes on to the next page. */
const LOWER = 0.78

/** Lines of words as marks, and where the next thing goes. */
function column(width: number) {
  const marks: Mark[] = []
  let y = 0
  return {
    marks,
    get height() {
      return y
    },
    skip: (by: number): void => void (y += by),
    write(text: string, size: number, color: string, strong = false): void {
      const line = Math.round(size * 1.4)
      for (const one of wrap(text, size, width, strong)) {
        marks.push(
          words(one, 0, y + baseline(size, line), size, { color, strong })
        )
        y += line
      }
    },
  }
}

function around(chart: Chart, width: number) {
  const above = column(width)
  above.write(chart.title, 13.5, PAPER.ink, true)
  if (chart.note !== null) above.write(chart.note, 11.5, PAPER.soft)
  const money = (chart.money ?? []).map((one) => MONEY_WORDS[one])
  if (money.length > 0) above.write(money.join(" and "), 11.5, PAPER.ink, true)
  above.skip(4)
  let x = 0
  const items = legendOf(chart, "print")
  for (const item of items) {
    const wide = 26 + widthOf(item.label, 11.5) + 16
    if (x > 0 && x + wide > width) {
      x = 0
      above.skip(18)
    }
    above.marks.push(
      {
        kind: "group",
        by: [x, above.height + 2],
        marks: [...swatch(item, "print").marks],
      },
      words(item.label, x + 26, above.height + 12.5, 11.5)
    )
    x += wide
  }
  if (items.length > 0) above.skip(24)
  const below = column(width)
  below.write(
    [
      ...hintsOf(chart, "print"),
      ...(chart.given ? [GIVEN_WORDS] : []),
      ...chart.sources,
      `Read ${readWords(chart.ts)}.`,
    ].join(" "),
    10.5,
    PAPER.soft
  )
  return { above, below }
}

/** @param room How high the body of a page is. */
export function chartPieces(
  chart: Chart,
  width: number,
  room: number
): Piece[] {
  const { above, below } = around(chart, width)
  if (isEmptyChart(chart)) {
    above.write(EMPTY_WORDS, 11.5, PAPER.soft)
    return [{ height: above.height, gap: GAP, marks: above.marks }]
  }
  const left = room - above.height - below.height - 6
  const whole = layoutChart(chart, { width, ink: "print" }).scene
  const scene =
    whole.height <= left
      ? whole
      : layoutChart(chart, { width, ink: "print", height: left }).scene
  if (scene.height > left) return asTable(chart, width)
  const pieceOf = ({ height, marks }: Scene): Piece => ({
    gap: GAP,
    height: above.height + height + 6 + below.height,
    marks: [
      ...above.marks,
      { kind: "group", by: [0, above.height], marks },
      { kind: "group", by: [0, above.height + height + 6], marks: below.marks },
    ],
  })
  const lower = layoutChart(chart, {
    ...{ width, ink: "print" },
    height: Math.round(scene.height * LOWER),
  }).scene
  return [
    {
      ...pieceOf(scene),
      ...(lower.height < scene.height && { lower: pieceOf(lower) }),
    },
  ]
}

/** Hundreds of bars beside each other fit on no page. Their numbers do. */
function asTable(chart: Chart, width: number): Piece[] {
  const { above, below } = around(chart, width)
  return [
    ...together([
      { height: above.height, gap: GAP, marks: above.marks, keep: true },
    ]),
    ...tablesOf(chart).flatMap((table) => {
      const { head, rows } = readable(table)
      return tablePieces(
        {
          columns: head.map((label, at) => ({
            label,
            isNumber: table.columns[at]?.unit !== "words",
          })),
          rows,
        },
        width
      )
    }),
    { height: below.height, gap: 6, marks: below.marks },
  ]
}
