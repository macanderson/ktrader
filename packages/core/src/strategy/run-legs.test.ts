import { describe, expect, it } from "vitest"

import { planFor } from "../bot"
import type { SetPlan } from "../plan-legs"
import { tradeOf, type TradeTally } from "../records/bot-trades"
import { EVERY_MINUTE, LEARNED_ODDS } from "../rules/learned-odds"
import { CENT, CONTRACT } from "../units"
import { bodyHash } from "./catalog"
import { runsByStrategy } from "./results"
import { legRunId, legRuns, type LegTally, runAndLeg } from "./run-legs"

const BITCOIN = "KXBTC15M-26DEC281215-15"
const ETHER = "KXETH15M-26DEC281215-15"

/** Bitcoin by one rule and Ether by another. */
const SET: SetPlan = {
  kind: "set",
  legs: [
    {
      id: "btc",
      rule: LEARNED_ODDS,
      markets: [{ series: "KXBTC15M", share: 1 }],
    },
    {
      id: "eth",
      rule: EVERY_MINUTE,
      markets: [{ series: "KXETH15M", share: 1 }],
    },
  ],
}
const run = (id: string, startedTs = 1, plan: SetPlan = SET) => ({
  id,
  mode: "paper" as const,
  plan,
  startedTs,
})

/** Contracts of YES that were bought at a price, and sold at one. Every contract cost a cent of fees. */
const tally = (
  runId: string,
  leg: string | null,
  ticker: string,
  {
    bought = [0, 0],
    sold = [0, 0],
    ts = 1_000,
  }: { bought?: [number, number]; sold?: [number, number]; ts?: number }
): LegTally => ({
  runId,
  leg,
  ticker,
  ts,
  result: "yes",
  yesQty: bought[0] * CONTRACT,
  yesValue: bought[0] * CONTRACT * bought[1] * CENT,
  noQty: sold[0] * CONTRACT,
  noValue: sold[0] * CONTRACT * sold[1] * CENT,
  fees: (bought[0] + sold[0]) * CONTRACT * CENT,
})

/** What each strategy holds and paid on each market, in contracts and cents a contract. */
const told = (tallies: ReturnType<typeof legRuns>["tallies"]) =>
  Object.fromEntries(
    tallies.map(({ runId, ticker, yesQty, yesValue, noQty, noValue, fees }) => [
      `${runId} ${ticker.slice(2, 5)}`,
      {
        bought: [yesQty / CONTRACT, yesValue / (yesQty || 1) / CENT],
        sold: [noQty / CONTRACT, noValue / (noQty || 1) / CENT],
        fees: fees / CONTRACT / CENT,
      },
    ])
  )

describe("the strategies of a run", () => {
  it("stand as runs of their own, each with the trades that its orders made", () => {
    const { runs, tallies } = legRuns(
      [run("r1", 7)],
      [
        tally("r1", "btc", BITCOIN, { bought: [3, 60] }),
        tally("r1", "eth", ETHER, { bought: [5, 70] }),
        // A strategy that the set does not have, and a run that nobody knows.
        tally("r1", "sol", ETHER, { bought: [9, 10] }),
        tally("r2", "btc", BITCOIN, { bought: [9, 10] }),
      ]
    )
    expect(runs).toEqual([
      {
        id: "r1/btc",
        rule: LEARNED_ODDS,
        startedTs: 7,
        account: "paper paper",
      },
      {
        id: "r1/eth",
        rule: EVERY_MINUTE,
        startedTs: 7,
        account: "paper paper",
      },
    ])
    expect(told(tallies)).toEqual({
      "r1/btc BTC": { bought: [3, 60], sold: [0, 0], fees: 3 },
      "r1/eth ETH": { bought: [5, 70], sold: [0, 0], fees: 5 },
    })
    // The page groups them by the rule: each has its own trade and no other.
    const byHash = new Map(
      runsByStrategy(runs, tallies).map((one) => [one.hash, one.stats])
    )
    expect(byHash.get(bodyHash(LEARNED_ODDS))).toMatchObject({
      settled: 1,
      net: (100 - 60 - 1) * 3 * CONTRACT * CENT,
    })
    expect(byHash.get(bodyHash(EVERY_MINUTE))).toMatchObject({
      settled: 1,
      net: (100 - 70 - 1) * 5 * CONTRACT * CENT,
    })
  })

  it("are the run itself where it trades one rule, with every trade of the run", () => {
    const single = {
      ...{ id: "m1", mode: "live" as const },
      ...{ plan: planFor(EVERY_MINUTE), startedTs: 3 },
    }
    const { runs, tallies } = legRuns(
      [single],
      [
        tally("m1", null, BITCOIN, { bought: [3, 60], sold: [3, 80] }),
        tally("m1", null, ETHER, { bought: [1, 50] }),
      ]
    )
    expect(runs).toEqual([
      { id: "m1", rule: EVERY_MINUTE, startedTs: 3, account: "live real" },
    ])
    expect(told(tallies)).toEqual({
      "m1 BTC": { bought: [3, 60], sold: [3, 80], fees: 6 },
      "m1 ETH": { bought: [1, 50], sold: [0, 0], fees: 1 },
    })
  })

  it("are named by the run and the strategy, and read back from that", () => {
    expect(legRunId("r1", null)).toBe("r1")
    expect(runAndLeg("r1")).toEqual({ runId: "r1", leg: null })
    expect(legRunId("run-1", "eth")).toBe("run-1/eth")
    expect(runAndLeg("run-1/eth")).toEqual({ runId: "run-1", leg: "eth" })
  })
})

describe("a sale after a stop, which one order makes for the whole run", () => {
  /** The same rule for both, on one market. */
  const both: SetPlan = {
    kind: "set",
    legs: SET.legs.map((leg) => ({
      ...leg,
      markets: [{ series: "KXBTC15M", share: 1 }],
    })),
  }
  const total = (
    tallies: readonly TradeTally[],
    key: "noQty" | "noValue" | "fees"
  ): number => tallies.reduce((sum, one) => sum + one[key], 0)

  it("goes to the strategy that held the contracts", () => {
    const { tallies } = legRuns(
      [run("r1")],
      [
        tally("r1", "btc", BITCOIN, { bought: [3, 60] }),
        tally("r1", "eth", ETHER, { bought: [5, 70] }),
        tally("r1", null, ETHER, { sold: [5, 40], ts: 2_000 }),
      ]
    )
    expect(told(tallies)).toEqual({
      "r1/btc BTC": { bought: [3, 60], sold: [0, 0], fees: 3 },
      "r1/eth ETH": { bought: [5, 70], sold: [5, 40], fees: 10 },
    })
    // Sold at 40¢ what cost 70¢, and paid a cent of fees each time: the yes that came later is nobody's win.
    const sold = tallies.find(({ ticker }) => ticker === ETHER)
    expect(sold?.ts).toBe(2_000)
    expect(sold && tradeOf(sold).pnl).toBe(-32 * 5 * CONTRACT * CENT)
    // Its share of the sale is told from what it bought.
    expect(sold?.closed).toEqual({
      ...{ yesQty: 0, yesValue: 0 },
      ...{ noQty: 5 * CONTRACT, noValue: 5 * CONTRACT * 40 * CENT },
    })
  })

  it("is shared out in the order of the set, each up to what it held", () => {
    const { tallies } = legRuns(
      [run("r1", 1, both)],
      [
        tally("r1", "eth", BITCOIN, { bought: [5, 70] }),
        tally("r1", "btc", BITCOIN, { bought: [3, 60], sold: [1, 65] }),
        tally("r1", null, BITCOIN, { sold: [4, 40] }),
      ]
    )
    // Two contracts were left of the first strategy's three.
    const now = told(tallies)
    expect(now["r1/btc BTC"]?.sold[0]).toBe(3)
    expect(now["r1/eth BTC"]?.sold).toEqual([2, 40])
  })

  it("goes first to the strategy that the set names first, whatever it is called", () => {
    const turned: SetPlan = { kind: "set", legs: [...both.legs].reverse() }
    const { tallies } = legRuns(
      [run("r1", 1, turned)],
      [
        tally("r1", "btc", BITCOIN, { bought: [3, 60] }),
        tally("r1", "eth", BITCOIN, { bought: [3, 60] }),
        tally("r1", null, BITCOIN, { sold: [4, 40] }),
      ]
    )
    const now = told(tallies)
    expect(now["r1/eth BTC"]?.sold[0]).toBe(3)
    expect(now["r1/btc BTC"]?.sold[0]).toBe(1)
  })

  it("takes what this run bought before what an earlier one did", () => {
    const { tallies } = legRuns(
      [run("r2", 20), run("r1", 10)],
      [
        tally("r2", "eth", ETHER, { bought: [2, 50] }),
        tally("r1", "eth", ETHER, { bought: [2, 50] }),
        tally("r2", null, ETHER, { sold: [3, 40] }),
      ]
    )
    const now = told(tallies)
    expect(now["r2/eth ETH"]?.sold[0]).toBe(2)
    expect(now["r1/eth ETH"]?.sold[0]).toBe(1)
  })

  it("loses nothing to rounding", () => {
    const odd: LegTally = {
      ...tally("r1", null, BITCOIN, {}),
      // A third of a cent here and there: 700 contracts' worth of hundredths.
      noQty: 703,
      noValue: 2_811_301,
      fees: 1_237,
    }
    const before = [
      { ...tally("r1", "btc", BITCOIN, {}), yesQty: 301, yesValue: 1_806_000 },
      { ...tally("r1", "eth", BITCOIN, {}), yesQty: 402, yesValue: 2_412_000 },
    ]
    const { tallies } = legRuns([run("r1", 1, both)], [...before, odd])
    expect(total(tallies, "noQty")).toBe(703)
    expect(total(tallies, "noValue")).toBe(2_811_301)
    expect(total(tallies, "fees")).toBe(1_237)
    expect(tallies.map(({ noQty }) => noQty).sort()).toEqual([301, 402])
    for (const { noQty, noValue, fees } of tallies) {
      expect(Number.isInteger(noValue) && Number.isInteger(fees)).toBe(true)
      expect(Math.abs(noValue - (2_811_301 * noQty) / 703)).toBeLessThan(1)
    }
  })

  it("closes contracts of NO with a purchase of YES", () => {
    const { tallies } = legRuns(
      [run("r1", 1, both)],
      [
        // Sold at 40¢ is a NO bought at 60¢.
        tally("r1", "btc", BITCOIN, { sold: [2, 40] }),
        tally("r1", "eth", BITCOIN, { bought: [1, 45] }),
        tally("r1", null, BITCOIN, { bought: [2, 70] }),
      ]
    )
    expect(told(tallies)).toEqual({
      "r1/btc BTC": { bought: [2, 70], sold: [2, 40], fees: 4 },
      "r1/eth BTC": { bought: [1, 45], sold: [0, 0], fees: 1 },
    })
  })

  it("also sells what an earlier run bought, after what this one did", () => {
    const { tallies } = legRuns(
      [
        run("r3", 30, both),
        run("r2", 20, both),
        run("r1", 10, both),
        {
          ...{ id: "r0", mode: "paper" as const },
          ...{ plan: planFor(EVERY_MINUTE), startedTs: 5 },
        },
      ],
      [
        // The run after the stop: this sale cannot have been of its contracts.
        tally("r3", "btc", BITCOIN, { bought: [9, 50] }),
        tally("r2", null, BITCOIN, { sold: [10, 40] }),
        tally("r2", "eth", BITCOIN, { bought: [1, 50] }),
        tally("r2", "btc", BITCOIN, { bought: [2, 50] }),
        tally("r1", "btc", BITCOIN, { bought: [3, 50] }),
        tally("r1", "eth", BITCOIN, { bought: [1, 50] }),
        // A run of one rule that left something there comes last. Two contracts were nobody's.
        tally("r0", null, BITCOIN, { bought: [1, 50] }),
      ]
    )
    const sold = Object.fromEntries(
      Object.entries(told(tallies)).map(([key, one]) => [key, one.sold[0]])
    )
    expect(sold).toEqual({
      "r3/btc BTC": 0,
      "r2/btc BTC": 2,
      "r1/btc BTC": 3,
      "r2/eth BTC": 1,
      "r1/eth BTC": 1,
      "r0 BTC": 1,
    })
  })

  it("closes nothing that another bot holds", () => {
    // The ids of two runs of two bots on the list, with the same strategies.
    const [first, second] = ["r00000001b0000a", "r00000002b0000b"]
    const { tallies } = legRuns(
      [run(first, 10, both), run(second, 20, both)],
      [
        ...[first, second].flatMap((id) => [
          tally(id, "btc", BITCOIN, { bought: [1, 60] }),
          tally(id, "eth", BITCOIN, { bought: [1, 60] }),
        ]),
        tally(second, null, BITCOIN, { sold: [2, 40], ts: 2_000 }),
      ]
    )
    const sold = Object.fromEntries(
      Object.entries(told(tallies)).map(([key, one]) => [key, one.sold[0]])
    )
    expect(sold).toEqual({
      [`${first}/btc BTC`]: 0,
      [`${first}/eth BTC`]: 0,
      [`${second}/btc BTC`]: 1,
      [`${second}/eth BTC`]: 1,
    })
  })

  it("is in no strategy's record when none of them held anything", () => {
    const { tallies } = legRuns(
      [run("r1")],
      [tally("r1", null, ETHER, { sold: [5, 40] })]
    )
    expect(tallies).toEqual([])
  })
})
