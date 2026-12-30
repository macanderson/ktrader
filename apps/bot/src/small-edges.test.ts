/**
 * `learned-odds@13` in the bot, as a part of a set: after the main rule, with a quarter of a
 * stake that grows. `packages/core/src/rules/small-edges.test.ts` has the rule itself.
 *
 * YES is offered at 80 cents and costs 81.12 with its fee. The account has $100.
 */
import type { PlanLeg } from "@ktrader/core/plan-legs"
import { DEFAULT_MONEY } from "@ktrader/core"
import { findVersion } from "@ktrader/core/strategy/catalog"
import { expect, it } from "vitest"

import { partOf } from "./legs"
import { bench, market, OPEN } from "./testing/bench"

const BITCOIN = market({ ticker: "BTC15-1", seriesTicker: "BTC15" })
const { ticker } = BITCOIN

const leg = (id: string, version: string, share: number): PlanLeg => {
  const rule = findVersion(version)?.rule
  if (!rule) throw new Error(`There is no ${version} in the catalog.`)
  const grows = share < 1 && { grows: true as const }
  return { id, rule, markets: [{ series: "BTC15", share, ...grows }] }
}
const MAIN = leg("main", "learned-odds@12", 1)
const SMALL = leg("small", "learned-odds@13", 0.25)

/** What each strategy bought in the first turn at this edge, in hundredths of a contract. */
async function bought(edge: number, ...legs: [PlanLeg, ...PlanLeg[]]) {
  const desk = bench()
  const trader = desk.trader("a", { series: { updown: "BTC15" } })
  desk.list(BITCOIN)
  desk.setNight(ticker, {
    nightTs: OPEN - 60_000,
    model: (81.12 + edge) / 100,
  })
  desk.quote(ticker, 78, 80, 50_000)
  await desk.arm(legs[0].rule, {
    plan: { kind: "set", legs },
    money: { ...DEFAULT_MONEY, openedTs: desk.now },
  })
  while (desk.now < OPEN + 72_000) {
    desk.quote(ticker, 78, 80, 50_000)
    await desk.run(1_000)
  }
  const run = trader.state?.run?.id ?? ""
  const parts = trader.state?.parts ?? {}
  return legs.map(({ id }) => partOf(parts, run, id, ticker).qty)
}

it("buys a quarter of the stake where only it sees an edge", async () => {
  const [whole] = await bought(0.6, { ...SMALL, markets: MAIN.markets })
  expect(whole).toBe(195)
  expect(await bought(0.6, MAIN, SMALL)).toEqual([0, 48])
  expect(await bought(0.4, MAIN, SMALL)).toEqual([0, 0])
})

it("buys nothing from 1 cent on, though the main rule leaves a rest of the stake", async () => {
  // As in the account of a test. The bid of the main rule is on order at 79 cents without a fee.
  expect(await bought(2, MAIN, SMALL)).toEqual([652, 0])
  expect(await bought(2, SMALL)).toEqual([0])
})
