/**
 * A large account trades the way a small one does. Nothing of our own ends an order:
 * only the cash does, or what the book offers at prices that the rule still buys at.
 * The numbers are made up: YES is on offer at 50 cents, and a contract costs 51.75
 * cents with its fee.
 */
import { CONTRACT, DEFAULT_MONEY, DOLLAR, PAPER_LIMITS } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { bench, market, ruleWith, TICK_MS } from "./testing/bench"

const TICKER = "TEST-1"

/** A bot that puts all of a million dollars on one trade, with `offered` contracts of YES on offer at 50 cents. */
const afterItsOrder = async (offered: number) => {
  const desk = bench()
  desk.trader("a", { paperCash: 1_000_000 * DOLLAR })
  desk.list(market())
  await desk.arm(ruleWith(), {
    money: { ...DEFAULT_MONEY, sizing: { kind: "percent", percent: 100 } },
    limits: PAPER_LIMITS,
  })
  desk.quote(TICKER, 48, 50, offered)
  for (let looks = 0; desk.sends.length === 0 && looks < 20; looks++)
    await desk.run(TICK_MS)
  await desk.run(4 * TICK_MS)
  const { cash, positions } = (await desk.status())!
  return { cash, contracts: (positions[0]?.qty ?? 0) / CONTRACT }
}

describe("an order of a large account", () => {
  it("buys what all of a million dollars pay for", async () => {
    // The million less a cent for rounding, by 51.75 cents. They cost $966,183.565 and a fee of $33,816.4248.
    expect(await afterItsOrder(5_000_000)).toEqual({
      contracts: 1_932_367.13,
      cash: 10_200,
    })
  })

  it("buys all that the book offers when that is less", async () => {
    // $400,000 and a fee of $14,000.
    expect(await afterItsOrder(800_000)).toEqual({
      contracts: 800_000,
      cash: 586_000 * DOLLAR,
    })
  })
})
