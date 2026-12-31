import { expect, it } from "vitest"
import { DOLLAR } from "@ktrader/core/units"

import { sampleLedger } from "@/app/kit/sample-ledger"

import { plainLedger } from "./plain-runs"

it("tells the agent the count, the range and the verdict of a month apart, with what each leaves out", () => {
  const now = Date.UTC(2026, 11, 20, 15)
  const { run } = plainLedger(sampleLedger({ now, side: "paper" }), 5)
  const read = run?.monthsAgainstTheProjection
  if (!read || !("months" in read)) throw new Error("Nothing projected.")
  expect(read.restsOn).toMatch(/^Projected from [\d,]+ trades of the tests/)
  expect(read.range).toContain("leaves out what a large order costs")
  expect(read.howFarToTrustAVerdict).toContain("a low month by luck is common")
  expect(read.months).toEqual([
    expect.objectContaining({
      ...{ month: "2026-12", isWholeMonth: false, tradesOver: 40 },
      markets: { found: 40, projected: 40 },
      // The run goes on, so the month has no verdict and no words about the edge.
      verdictOnTheEdge: "not_over",
    }),
  ])
  const [month] = read.months
  expect(month).not.toHaveProperty("verdictInWords")
  expect(month).not.toHaveProperty("leftOutBecauseNoTestProjectedThem")
  expect(month?.projectedAtTheseMarkets?.lowDollars).toBe(
    month?.projectedAtTheseMarkets?.withNoEdge.lowDollars
  )
  // The same middle for one contract as the test had: 3.5 cents.
  expect(month?.forOneContract?.withAllOfTheEdge.middleCents).toBe(3.5)
})

it("tells the agent what no test projected, and why a run has no projection", () => {
  const sample = sampleLedger({
    now: Date.UTC(2026, 11, 20, 15),
    side: "paper",
  })
  const { run } = sample
  if (!run?.months || typeof run.months === "string")
    throw new Error("The sample has months.")
  const monthsOf = (
    months: typeof run.months | "short_test" | "never_traded"
  ) =>
    plainLedger({ ...sample, run: { ...run, months } }, 0).run
      ?.monthsAgainstTheProjection
  const withRest = {
    ...run.months,
    months: run.months.months.map((month) => ({
      ...month,
      rest: { trades: 20, made: -100 * DOLLAR },
    })),
  }
  expect(monthsOf(withRest)).toMatchObject({
    months: [
      {
        tradesOver: 40,
        leftOutBecauseNoTestProjectedThem: {
          ...{ tradesOver: 20, madeDollars: -100 },
        },
      },
    ],
  })
  for (const [why, words] of [
    ["short_test", "had no test of at least five days"],
    ["never_traded", "never traded in their tests"],
  ] as const)
    expect(monthsOf(why)).toEqual({
      nothingProjected: expect.stringContaining(words) as string,
    })
})
