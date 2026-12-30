/**
 * A rule that goes by the numbers of each night (`entry.numbers`) gets the odds of
 * these numbers from the engine, and every other rule the usual ones. What those odds
 * are is tested in `packages/core/src/live/engine.test.ts`.
 */
import { CONTRACT } from "@ktrader/core"
import { expect, it } from "vitest"

import { bench, market, OPEN, ruleWith } from "./testing/bench"

const edge = { kind: "edge", minEdge: 5, odds: "blended" } as const
const usual = ruleWith({ entry: edge })
const nightly = ruleWith({ entry: { ...edge, numbers: "nightly" } })

const bitcoin = market({ ticker: "BTC15-1", seriesTicker: "BTC15" })
const ether = market({ ticker: "ETH15-1", seriesTicker: "ETH15" })

/** A bench whose engine puts YES at 90% by the numbers of the night, and at 10% by the usual ones. */
function deskOfBoth() {
  const desk = bench()
  const trader = desk.trader("a", {
    series: { updown: "BTC15", above: "BTCHOUR" },
  })
  desk.list(bitcoin, ether)
  for (const { ticker } of [bitcoin, ether]) {
    desk.setOdds(ticker, 0.1)
    desk.setNight(ticker, { nightTs: OPEN - 60_000, model: 0.9 })
    desk.quote(ticker, 48, 50)
  }
  /** Contracts of YES that the bot holds on each market. Minus means NO. */
  const held = () =>
    [bitcoin, ether].map(
      ({ ticker }) =>
        (trader.state?.account.positions[ticker]?.qty ?? 0) / CONTRACT
    )
  return { desk, held }
}

it.each([
  ["the numbers of the night", nightly, 1],
  ["the usual numbers", usual, -1],
])("buys the side that %s speak for", async (_which, rule, contracts) => {
  const { desk, held } = deskOfBoth()
  await desk.arm(rule)
  await desk.run(5_000)
  expect(held()).toEqual([contracts, 0])
})

it("gives each of several strategies the odds of its own numbers", async () => {
  const { desk, held } = deskOfBoth()
  const on = (series: string) => [{ series, share: 1 }]
  await desk.arm(usual, {
    plan: {
      kind: "set",
      legs: [
        { id: "night", rule: nightly, markets: on("BTC15") },
        { id: "usual", rule: usual, markets: on("ETH15") },
      ],
    },
  })
  await desk.run(5_000)
  expect(held()).toEqual([1, -1])
})
