/**
 * An hour of price levels with more than one order in it, on paper: a ladder rule that
 * may buy twice, two strategies on one hour, and an order that is not over yet. The
 * strategy of the catalog buys once: `ladder-above-98.test.ts`.
 */
import type { BotMoney, Rule } from "@ktrader/core"
import { CONTRACT, DEFAULT_MONEY, DOLLAR, PAPER_LIMITS } from "@ktrader/core"
import { ruleKey } from "@ktrader/core/plan-legs"
import { LADDER_ABOVE_98 } from "@ktrader/core/rules/ladder-above-98"
import { describe, expect, it } from "vitest"

import { heldByLeg } from "./legs"
import type { Bench } from "./testing/bench"
import {
  countsOf,
  DULL_LADDER,
  heldOn,
  ladderBot,
  ladderLeg,
  ONE,
  QUARTER,
  quotesOf,
  sentBy,
  strikeAt,
  TWO,
  until,
} from "./testing/ladder"
import type { Ladder } from "./testing/ladder"
import type { Trader } from "./trader"

/** The rule of the catalog with two orders an hour. */
const TWICE: Rule = { ...LADDER_ABOVE_98, maxEntries: 2 }

const statusOf = ({ state }: Trader, strike: number): string | undefined =>
  Object.values(state?.ledger ?? {}).find(
    ({ order }) => order.ticker === strikeAt(strike)
  )?.order.status

describe("a rule that may buy twice in an hour", () => {
  it("counts its orders on all strikes together, and the hour as one market", async () => {
    const { desk, trader } = await ladderBot({}, { rule: TWICE })
    await until(desk, QUARTER + 70_000, TWO)
    await until(desk, QUARTER + 130_000, ONE)
    // A third one would be good too.
    await until(desk, QUARTER + 190_000, {
      ...DULL_LADDER,
      50_100: { ask: 99, odds: 99.9 },
    })
    expect(sentBy(desk, trader)).toEqual([
      `${strikeAt(49_900)}-1`,
      `${strikeAt(50_000)}-2`,
    ])
    expect((await countsOf(desk))?.run).toEqual({
      early: 1,
      bought: 2,
      ordered: 2,
      filled: 2,
      markets: 1,
      most_buys: 1,
    })
  })

  it("buys on no strike while nobody knows what became of its order on another", async () => {
    const { desk, trader } = await ladderBot({}, { rule: TWICE })
    await until(desk, QUARTER + 30_000, TWO)
    // The order leaves, and no answer and no news ever comes back.
    const asked: string[] = []
    const [gateway] = desk.gateways
    if (gateway)
      gateway.place = ({ ticker }) => {
        asked.push(ticker)
        return new Promise(() => undefined)
      }
    await until(desk, QUARTER + 70_000, TWO)
    // At the next turn another strike is the best one.
    await until(desk, QUARTER + 130_000, ONE)
    expect(statusOf(trader, 49_900)).toBe("unknown")
    expect(asked).toEqual([strikeAt(49_900)])
    expect((await countsOf(desk))?.run).toEqual({
      early: 1,
      bought: 1,
      ordered: 1,
      open_order: 1,
    })
  })

  it("takes back an order that waits on one strike when the bot may not buy, whatever it holds on another", async () => {
    let trouble: string | null = null
    const { desk, trader } = await ladderBot(
      {},
      { rule: TWICE, options: { seriesProblem: () => trouble } }
    )
    const canceled: string[] = []
    // NO on 50,200, one contract.
    const no: Ladder = { ...DULL_LADDER, 50_200: { bid: 1, ask: 2, odds: 0.2 } }
    await until(desk, QUARTER + 70_000, no)
    expect(heldOn(trader)).toEqual({ [strikeAt(50_200)]: -1 })
    const [gateway] = desk.gateways
    if (gateway) {
      const cancel = gateway.cancel.bind(gateway)
      gateway.cancel = (order) => {
        canceled.push(order.ticker)
        return cancel(order)
      }
    }
    // An order for YES on 50,000 leaves, and the price has run away before it arrives.
    await until(desk, QUARTER + 119_500, ONE)
    while (desk.sends.length < 2) await desk.run(500)
    desk.feed(
      quotesOf({ ...no, 50_000: { bid: 99, ask: 100, odds: 99.5 } }, desk.now)
    )
    await desk.run(500)
    expect(statusOf(trader, 50_000)).toBe("resting")
    trouble = "Nobody vouches for the price of Bitcoin."
    await desk.run(500)
    expect(canceled).toEqual([strikeAt(50_000)])
  })
})

/** $10,000 on paper and stakes that go by the edge, as a new account has them. */
const MONEY: BotMoney = {
  ...DEFAULT_MONEY,
  bankroll: 10_000 * DOLLAR,
  sizing: { kind: "kelly", fraction: 0.5 },
  minTrade: 0,
  maxTrade: null,
  edge: { follows: false, priorOrders: 0, halfLifeDays: 30 },
}
/** The same rule, one minute later. */
const LATER: Rule = {
  ...LADDER_ABOVE_98,
  filters: {
    ...LADDER_ABOVE_98.filters,
    secondsLeft: { min: 120, max: 780 },
  },
}

describe("two strategies on one hour", () => {
  /** What each of them bought, in contracts by strike, when both get this share of the stake and another strike is the best one for each. */
  const bought = async (
    share: number
  ): Promise<{ desk: Bench; first: number; later: number }> => {
    const { desk, trader } = await ladderBot({
      plan: {
        kind: "set",
        legs: [
          ladderLeg("first", share),
          { ...ladderLeg("later", share), rule: LATER },
        ],
      },
      money: MONEY,
      limits: PAPER_LIMITS,
    })
    await until(desk, QUARTER + 70_000, TWO)
    const good = { ask: 99, odds: 99.8 }
    await until(desk, QUARTER + 130_000, { ...DULL_LADDER, 50_000: good })
    expect(Object.keys(trader.state?.rules ?? {})).toEqual([
      ruleKey("first", "HOURLY-1"),
      ruleKey("later", "HOURLY-1"),
    ])
    const { parts } = trader.state!
    return {
      desk,
      first: heldByLeg(parts, "first", strikeAt(49_900)).qty / CONTRACT,
      later: heldByLeg(parts, "later", strikeAt(50_000)).qty / CONTRACT,
    }
  }

  it("share one stake, also when they buy on different strikes", async () => {
    const whole = await bought(1)
    expect(whole.first).toBeGreaterThan(0)
    // Only the fee of the first order is not in what it bought, and that much is left.
    expect(whole.later).toBeLessThan(whole.first / 50)
    const half = await bought(0.5)
    expect(half.first).toBeCloseTo(whole.first / 2, 0)
    expect(half.later).toBeGreaterThan(half.first * 0.95)
  })
})
