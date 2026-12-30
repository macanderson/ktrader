/**
 * A market that takes whole contracts only. Kalshi's page of order errors speaks of
 * such markets, and nothing in the market itself says that it is one. So the bot
 * learns it from the refusal of its first order there.
 *
 * Real-money mode against the stand-in exchange on this computer. No order of
 * these tests leaves it.
 */
import type { BotControl, Rule } from "@ktrader/core"
import { CONTRACT } from "@ktrader/core"
import { ruleWith } from "@ktrader/core/sim/testing"
import { afterEach, describe, expect, it } from "vitest"

import { A, positionOf, stopAll } from "./testing/exchange-desk"
import {
  BID_FIRST,
  contracts,
  dollars,
  FAVORITE,
  PLENTY,
  seconds,
  settled,
  started,
  tried,
  turn,
  turnedDown,
} from "./testing/shared-account"
import type { Desk } from "./testing/shared-account"
import type { Trader } from "./trader"

afterEach(stopAll)

/** An account of `cash` dollars that puts half of what it is worth into every trade, on a market that takes whole contracts only. */
async function onWholeOnly(
  cash: number,
  changes: Partial<BotControl> = {}
): Promise<{ desk: Desk; trader: Trader }> {
  const all = await started(dollars(cash), changes)
  all.desk.exchange.floor.wholeOnly.add(A)
  return all
}
const plan = (rule: Rule) => ({
  plan: { kind: "rule", rule, counted: false, checksum: null } as const,
})
const holds = (desk: Desk, trader: Trader, whole: number): Promise<void> =>
  desk.until(() => {
    expect(positionOf(trader, A)).toBe(whole * CONTRACT)
  })

describe("a market that takes whole contracts only", () => {
  it("gets the order again in the same turn without the part of a contract", async () => {
    const { desk, trader } = await onWholeOnly(100)
    // 50 dollars at 88 cents with a fee of 0.7392 cents buy 56.34 contracts.
    await turn(desk, 13, 86, 88)
    await holds(desk, trader, 56)
    await settled(desk, trader)
    expect(tried(trader)).toEqual([
      { contracts: 56.34, status: "rejected" },
      { contracts: 56, status: "filled" },
    ])
    // It is one turn that bought, with two orders.
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        state: "running",
        stopReason: null,
        counts: { run: { bought: 1, ordered: 2, rejected: 1, filled: 1 } },
      })
    })
  })

  it("gets whole contracts from then on, also when the money cuts the order", async () => {
    const { desk, trader } = await onWholeOnly(100)
    await turn(desk, 13, 86, 88)
    await holds(desk, trader, 56)
    await settled(desk, trader)
    // About 50.30 dollars are left. Half of the account would be 56 again, and an order may cost 98.14 cents a contract: 51 fit.
    await turn(desk, 12, 86, 88)
    await holds(desk, trader, 56 + 51)
    await settled(desk, trader)
    expect(tried(trader).slice(2)).toEqual([
      { contracts: 51, status: "filled" },
    ])
    expect(turnedDown(desk)).toEqual(["invalid_order_size"])
  })

  it("gets the bid of a turn in whole contracts, and what the bid left", async () => {
    const { desk, trader } = await onWholeOnly(100, plan(BID_FIRST))
    await turn(desk, 13, 86, 88)
    await desk.until(() => {
      expect(desk.exchange.floor.resting(A)).toMatchObject([
        { price: 8_600, qty: 56 * CONTRACT },
      ])
    })
    // The others who bid there go first, and then 20 of ours.
    desk.exchange.floor.trade(A, "no", 8_600, (PLENTY + 20) * CONTRACT)
    await holds(desk, trader, 20)
    await seconds(desk, 5)
    await holds(desk, trader, 56)
    await settled(desk, trader)
    expect(tried(trader)).toEqual([
      { contracts: 56.34, status: "rejected" },
      { contracts: 56, status: "canceled" },
      { contracts: 36, status: "filled" },
    ])
  })

  it("gets no order when the stake does not pay for a whole contract, and the bot goes on", async () => {
    // Half of 1.50 dollars buys 0.84 contracts.
    const { desk, trader } = await onWholeOnly(1.5)
    await turn(desk, 13, 86, 88)
    await desk.until(() => {
      expect(tried(trader)).toEqual([{ contracts: 0.84, status: "rejected" }])
    })
    await turn(desk, 12, 86, 88)
    await desk.pass(500)
    expect(tried(trader)).toHaveLength(1)
    expect(await desk.status()).toMatchObject({
      state: "running",
      stopReason: null,
    })
  })

  it("says what one contract costs once the money does not pay for it", async () => {
    // At 98.14 cents, the most that a contract of this order can cost, 5.14 dollars pay for 5.23. A cent stays for rounding.
    const { desk, trader } = await onWholeOnly(5.15, { money: contracts(10) })
    await turn(desk, 13, 86, 88)
    await holds(desk, trader, 5)
    await settled(desk, trader)
    expect(tried(trader)).toEqual([
      { contracts: 5.23, status: "rejected" },
      { contracts: 5, status: "filled" },
    ])
    // 5 contracts cost 4.40 dollars and 3.7 cents.
    await turn(desk, 12, 86, 88)
    await desk.until(async () => {
      const turns = (await desk.status())?.turns
      expect(turns?.at(-1)?.refused).toBe(
        "$0.71 is there. The smallest order, one contract, costs $0.99 with its fee."
      )
    })
    expect(tried(trader)).toHaveLength(2)
  })

  it("gets whole contracts after the pause from a rule that does not buy in turns", async () => {
    const { desk, trader } = await onWholeOnly(
      100,
      plan(ruleWith({ filters: FAVORITE.filters, order: FAVORITE.order }))
    )
    desk.show(A, 86, 88, PLENTY)
    await holds(desk, trader, 56)
    expect(tried(trader)).toEqual([
      { contracts: 56.34, status: "rejected" },
      { contracts: 56, status: "filled" },
    ])
  })

  it("is one market: every other one still gets parts of a contract", async () => {
    const { desk, trader } = await started(dollars(100))
    desk.exchange.floor.wholeOnly.add("SOME-OTHER-MARKET")
    await turn(desk, 13, 86, 88)
    await holds(desk, trader, 56.34)
    expect(tried(trader)).toEqual([{ contracts: 56.34, status: "filled" }])
  })
})
