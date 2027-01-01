import type {
  NothingProjected,
  ProjectedMonths,
} from "@ktrader/core/strategy/projected-months"
import { DOLLAR } from "@ktrader/core/units"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"

import { breaksLines } from "@/lib/testing/breaks-lines"

import { MonthsAgainstTests } from "./projected-months"

const ends = { low: -20 * DOLLAR, middle: 5 * DOLLAR, high: 60 * DOLLAR }
const each = { low: 120, middle: 300, high: 290 }
const months: ProjectedMonths = {
  basis: { from: "2026-10-01", through: "2026-11-30", trades: 1240 },
  months: [
    {
      ...{ month: "2026-12", days: 20, isWhole: false },
      ...{
        trades: 9,
        made: 12 * DOLLAR,
        markets: { found: 42, projected: 58 },
        rest: { trades: 20, made: -100 * DOLLAR },
      },
      projected: {
        ...{ whole: ends, half: ends, none: ends },
        ...{ low: -20 * DOLLAR, high: 60 * DOLLAR },
      },
      edge: { made: 110, whole: each, half: each, none: each },
      verdict: "low",
    },
    {
      ...{ month: "2027-01", days: 1, isWhole: false, trades: 0, made: 0 },
      ...{ markets: { found: 0, projected: 3 }, projected: null, edge: null },
      rest: { trades: 0, made: 0 },
      verdict: "not_over",
    },
  ],
}

it("shows no projected sum without its range, its count, its verdict and its source", () => {
  const html = renderToStaticMarkup(<MonthsAgainstTests months={months} />)
  for (const words of [
    ...["Dec 2026", "20 days of it", "+$12.00", "$20 to $60", "42 of 58"],
    ...["$0.011", "All of the edge from $0.012, none up to $0.029"],
    "$100.00 from 20 trades that no test projected",
    "Low for all of the edge",
    "About 1 month in 20 is this low with all of the edge",
    ...["Jan 2027", "Not over yet"],
    "Projected from 1,240 trades of the tests",
  ])
    expect(html).toContain(words)
  // January has no such trade, so it says nothing of them.
  expect(html.split("that no test projected")).toHaveLength(2)
})

it("says why nothing was projected", () => {
  const said = (why: NothingProjected) =>
    renderToStaticMarkup(<MonthsAgainstTests months={why} />)
  expect(said("short_test")).toContain("had no test of at least five days")
  expect(said("never_traded")).toContain("never traded in their tests")
  expect(said("never_traded")).not.toContain("five days")
})

it("lets the sentences below its numbers break, so that they do not widen the table", () => {
  const html = renderToStaticMarkup(<MonthsAgainstTests months={months} />)
  for (const sentence of [
    "About 1 month in 20 is this low with all of the edge",
    "$100.00 from 20 trades that no test projected",
    "All of the edge from $0.012, none up to $0.029",
  ])
    expect(breaksLines(html, sentence), sentence).toBe(true)
  // The numbers themselves stay in one line.
  expect(breaksLines(html, "42 of 58")).toBe(false)
})
