import type { ProjectedMonths } from "@ktrader/core/strategy/projected-months"
import { DOLLAR } from "@ktrader/core/units"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"

import { MonthsAgainstTests } from "./projected-months"

const ends = { low: -20 * DOLLAR, middle: 5 * DOLLAR, high: 60 * DOLLAR }
const months: ProjectedMonths = {
  basis: { from: "2026-10-01", through: "2026-11-30", trades: 1240 },
  months: [
    {
      ...{ month: "2026-12", days: 20, trades: 9, made: 12 * DOLLAR },
      projected: {
        ...{ whole: ends, half: ends, none: ends },
        ...{ low: -20 * DOLLAR, high: 60 * DOLLAR, tellsEdge: false },
      },
      verdict: "within",
    },
    {
      ...{ month: "2027-01", days: 1, trades: 0, made: 0 },
      ...{ projected: null, verdict: "too_early" },
    },
  ],
}

it("shows no projected sum without its range, its verdict and its source", () => {
  const html = renderToStaticMarkup(<MonthsAgainstTests months={months} />)
  for (const words of [
    ...["Dec 2026", "+$12.00", "$20 to $60", "In the range"],
    ...["Cannot tell the edge from none", "Jan 2027", "Too early to tell"],
    "Projected from 1,240 trades of the tests",
  ])
    expect(html).toContain(words)
})

it("says why nothing was projected", () => {
  expect(renderToStaticMarkup(<MonthsAgainstTests months={null} />)).toContain(
    "Nothing was projected for this run"
  )
})
