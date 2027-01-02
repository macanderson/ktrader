import { expect, it } from "vitest"

import { paginate } from "./paginate"
import type { Piece } from "./piece"

const piece = (height: number, more: Partial<Piece> = {}): Piece => ({
  ...{ height, gap: 0, marks: [], ...more },
})
const heights = (pieces: readonly Piece[]) =>
  paginate(pieces, 100).map((page) => page.map(({ piece: one }) => one.height))

it("makes a chart as high as a page lower, so that its heading is not alone", () => {
  const heading = piece(10, { keep: true })
  const chart = piece(100, { lower: piece(78) })
  expect(heights([piece(60), heading, chart])).toEqual([[60], [10, 78]])
  expect(heights([heading, chart])).toEqual([[10, 78]])
  // Alone it has the page for itself.
  expect(heights([piece(60), chart])).toEqual([[60], [100]])
  expect(heights([piece(20), chart])).toEqual([[20, 78]])
})
