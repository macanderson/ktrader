/**
 * The stake of a part that grows (`grows` of `PlanMarket`) on Bitcoin's hourly levels:
 * how it follows the account and what the hours brought in. The numbers are made up:
 * YES at 99 cents costs 99.0693 with its fee, and the odds on 50,000 are 99.5%. So half
 * of the Kelly stake is 0.4307 / 0.9307 / 2 = 23.14% of the account.
 *
 * The same on the 15-minute windows is in `setups.test.ts`, the measure of the edge
 * itself in `edge.test.ts` and `edge-following.test.ts`.
 */
import type { BotMoney } from "@ktrader/core"
import { DEFAULT_MONEY, DOLLAR, PAPER_LIMITS } from "@ktrader/core"
import type { PlanLeg } from "@ktrader/core/plan-legs"
import { describe, expect, it } from "vitest"

import { OPEN } from "./testing/bench"
import type { Bench } from "./testing/bench"
import {
  CLOSE,
  DULL_LADDER,
  heldOn,
  HOUR,
  HOURLY,
  hourAt,
  ladderBot,
  ladderLeg,
  MINUTE,
  ONE,
  QUARTER,
  sentBy,
  settledAt,
  strikeAt,
  TWO,
  until,
  windowAt,
} from "./testing/ladder"

const CENT = DOLLAR / 100
/** What a contract costs with its fee, in dollars. */
const COST = 0.990693
/** A whole stake and the quarter that the part starts with, as parts of the account. */
const WHOLE = 0.2314
const QUARTER_STAKE = WHOLE / 4

/** As the best setup starts `ladder-above-98@1`: at a quarter of a stake that grows. */
const GROWING: PlanLeg = {
  ...ladderLeg(),
  markets: [{ series: HOURLY, share: 0.25, grows: true }],
}

/** The tests of the strategy count as one order, so that one hour moves the stake a long way. */
const MONEY: BotMoney = {
  ...DEFAULT_MONEY,
  edge: { follows: true, priorOrders: 1, halfLifeDays: 30 },
}

const edgeOf = async (desk: Bench) => (await desk.status())?.legs?.[0]?.edge

/** Where an hour ends: YES on 50,000 pays, or it does not. */
const PAYS = 50_050
const LOSES = 49_950

/** One purchase of YES on 50,000 in each hour, held to where the hour ends: what the account was worth before it, what it bought, and the measure after its result. */
async function hoursWith(money: BotMoney, ends: readonly number[]) {
  const { desk, trader } = await ladderBot({
    plan: { kind: "set", legs: [GROWING] },
    money,
    limits: PAPER_LIMITS,
  })
  const hours = []
  for (const [n, end] of ends.entries()) {
    const closeTs = OPEN + (n + 1) * HOUR
    const listed = [windowAt(closeTs), ...hourAt(closeTs)]
    desk.list(...listed)
    await desk.run(closeTs - 14 * MINUTE - 5_000 - desk.now)
    const worth = ((await desk.status())?.worth ?? 0) / DOLLAR
    await until(desk, closeTs - 13 * MINUTE, ONE, closeTs)
    const contracts = heldOn(trader)[strikeAt(50_000, closeTs)] ?? 0
    desk.list(...settledAt(end, listed))
    await desk.run(10_000)
    hours.push({
      contracts,
      worth,
      ofAccount: (contracts * COST) / worth,
      edge: await edgeOf(desk),
    })
  }
  expect(sentBy(desk, trader)).toHaveLength(ends.length)
  return hours
}

describe("a stake of the hour that grows", () => {
  it("goes from its quarter to a whole stake after an hour that paid, and to a hundredth of a contract after one that did not", async () => {
    const [first, second, third] = await hoursWith(MONEY, [PAYS, LOSES, PAYS])
    expect(first?.ofAccount).toBeCloseTo(QUARTER_STAKE, 4)
    expect(first?.edge).toMatchObject({ share: 1, follows: true })
    expect(first?.edge?.orders).toBeCloseTo(1, 2)
    expect(second?.ofAccount).toBeCloseTo(WHOLE, 4)
    expect(second?.edge).toMatchObject({ share: 0, follows: true })
    expect(second?.edge?.orders).toBeCloseTo(2, 2)
    // It goes on measuring.
    expect(third?.contracts).toBe(0.01)
    expect(third?.edge?.orders).toBeCloseTo(3, 2)
  })

  it("is the same part of an account that rose and of one that fell, while the stakes do not follow the edge", async () => {
    const still = { ...MONEY, edge: { ...MONEY.edge!, follows: false } }
    const hours = await hoursWith(still, [PAYS, LOSES, PAYS])
    const [first, second, third] = hours
    expect(second!.worth).toBeGreaterThan(first!.worth)
    expect(second!.contracts).toBeGreaterThan(first!.contracts)
    expect(third!.worth).toBeLessThan(first!.worth)
    expect(third!.contracts).toBeLessThan(first!.contracts)
    for (const { ofAccount } of hours)
      expect(ofAccount).toBeCloseTo(QUARTER_STAKE, 4)
  })
})

describe("a look of the hour whose order a limit keeps from leaving", () => {
  it("counts in the measure as one contract, with the result of the strike that it was about", async () => {
    const { desk, trader } = await ladderBot({
      plan: { kind: "set", legs: [GROWING] },
      money: MONEY,
      // A hundredth of a contract can lose 0.99 cents.
      limits: { ...PAPER_LIMITS, maxMarketLoss: 0.005 * DOLLAR },
    })
    // The best strike is 49,900 at the first look and 50,000 at the second.
    await until(desk, QUARTER + 70_000, TWO)
    await until(desk, QUARTER + 130_000, ONE)
    await until(desk, CLOSE - 1_000, DULL_LADDER)
    desk.list(...settledAt(LOSES, [windowAt(), ...hourAt()]))
    await desk.run(10_000)
    expect(sentBy(desk, trader)).toEqual([])
    const edge = await edgeOf(desk)
    expect(edge?.orders).toBeCloseTo(2, 4)
    expect(edge?.contracts).toBeCloseTo(2, 4)
    // The odds on 49,900 are 99.8%. YES pays there, and not on 50,000.
    expect(edge?.expected).toBeCloseTo((0.7307 + 0.4307) * CENT, 0)
    expect(edge?.made).toBeCloseTo((0.9307 - 99.0693) * CENT, 0)
  })
})
