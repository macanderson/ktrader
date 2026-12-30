/**
 * Which orders the limits make smaller and which they refuse whole: "Size and limits" in
 * `docs/strategies.md`. A strategy asks for 5 contracts at 50 cents.
 */
import type { BotControl, Rule } from "@ktrader/core"
import { DEFAULT_MONEY, DOLLAR, PAPER_LIMITS } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { bench, frozen, market, ruleWith } from "./testing/bench"

const TICKER = "TEST-1"
const FIVE = { kind: "contracts", contracts: 5 } as const
const TAKE = ruleWith({ size: FIVE })
/** Leaves an order for YES and one for NO, both at once. */
const BOTH_SIDES = ruleWith({
  size: FIVE,
  entry: { kind: "always", side: "both" },
  order: { kind: "wait", offset: 0, cancelAfter: 600, cancelOnMove: null },
})
/** The owner's settings ask for the 5 contracts. Without them the size in the rule does. */
const SETTINGS: Partial<BotControl> = {
  money: { ...DEFAULT_MONEY, sizing: FIVE },
}

/** The sizes of what was sent, in hundredths of a contract, and why the rest was not. */
async function ordersOf(
  rule: Rule,
  changes: Partial<BotControl>,
  { cash = 1_000 }: { cash?: number } = {}
): Promise<{ sent: number[]; refused: string[] }> {
  const desk = bench()
  desk.trader("a", { paperCash: cash * DOLLAR })
  desk.list(market())
  desk.quote(TICKER, 48, 50)
  await desk.arm(rule, { limits: PAPER_LIMITS, ...changes })
  await desk.run(2_000)
  const signals = (await desk.signals()).flatMap(({ line }) =>
    line.kind === "signal" ? [line] : []
  )
  return {
    sent: signals.flatMap(({ order }) => (order ? [order.qty] : [])),
    refused: signals.flatMap(({ refused }) => (refused ? [refused] : [])),
  }
}

describe("a largest order of 2 contracts", () => {
  const limits = { ...PAPER_LIMITS, maxOrderContracts: 2 }
  const TOO_LARGE = "The order is for 5 contracts. The limit is 2."

  it("makes an order smaller that the money settings size", async () => {
    expect(await ordersOf(TAKE, { ...SETTINGS, limits })).toEqual({
      sent: [200],
      refused: [],
    })
  })

  it.each([
    ["of a plan that counts as proof", { ...SETTINGS, plan: frozen(TAKE) }],
    ["of a bot without money settings", { money: null }],
  ])("refuses the size in the rule: %s", async (_, changes) => {
    expect(await ordersOf(TAKE, { ...changes, limits })).toEqual({
      sent: [],
      refused: [TOO_LARGE],
    })
  })

  it("refuses both orders of a strategy that quotes both sides", async () => {
    expect(await ordersOf(BOTH_SIDES, SETTINGS)).toEqual({
      sent: [500, 500],
      refused: [],
    })
    expect(await ordersOf(BOTH_SIDES, { ...SETTINGS, limits })).toEqual({
      sent: [],
      refused: [TOO_LARGE, TOO_LARGE],
    })
  })
})

describe("cash for a part of 5 contracts", () => {
  /** A dollar less the cent for rounding buys 1.91 contracts at 50 cents and a fee of 1.75 cents. */
  const cash = { cash: 1 }

  it.each([
    ["the money settings", SETTINGS],
    ["the size in the rule", { ...SETTINGS, plan: frozen(TAKE) }],
  ])("makes an order smaller that goes by %s", async (_, changes) => {
    expect((await ordersOf(TAKE, changes, cash)).sent).toEqual([191])
  })

  it("buys nothing for a strategy that quotes both sides", async () => {
    const { sent, refused } = await ordersOf(BOTH_SIDES, SETTINGS, cash)
    expect(sent).toEqual([])
    expect(refused).toHaveLength(2)
  })
})
