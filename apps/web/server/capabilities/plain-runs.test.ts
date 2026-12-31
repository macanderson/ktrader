import { expect, it } from "vitest"

import { sampleLedger } from "@/app/kit/sample-ledger"

import { plainLedger } from "./plain-runs"

it("tells the agent the count, the range and the verdict of a month apart, with what each leaves out", () => {
  const now = Date.UTC(2026, 11, 20, 15)
  const { run } = plainLedger(sampleLedger({ now, side: "paper" }), 5)
  const read = run?.monthsAgainstTheProjection
  expect(read?.restsOn).toMatch(/^Projected from [\d,]+ trades of the tests/)
  expect(read?.range).toContain("leaves out what a large order costs")
  expect(read?.howFarToTrustAVerdict).toContain("a low month by luck is common")
  expect(read?.months).toEqual([
    expect.objectContaining({
      ...{ month: "2026-12", isWholeMonth: false, tradesOver: 40 },
      markets: { found: 40, projected: 40 },
      // The run goes on, so the month has no verdict and no words about the edge.
      verdictOnTheEdge: "not_over",
    }),
  ])
  const [month] = read?.months ?? []
  expect(month).not.toHaveProperty("verdictInWords")
  expect(month?.projectedAtTheseMarkets?.lowDollars).toBe(
    month?.projectedAtTheseMarkets?.withNoEdge.lowDollars
  )
  // The same middle for one contract as the test had: 3.5 cents.
  expect(month?.forOneContract?.withAllOfTheEdge.middleCents).toBe(3.5)
})
