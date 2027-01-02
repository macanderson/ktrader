import { planProblem } from "@ktrader/core"
import { rulesOf } from "@ktrader/core/plan-legs"
import {
  BEST_SETUPS,
  findVersion,
  type SetupStrategy,
} from "@ktrader/core/strategy/catalog"
import { ENGINE_VERSION } from "@ktrader/core/strategy/version"
import { describe, expect, it } from "vitest"

import { seriesFor } from "./plan-set"
import { commandOfSetup, planOfSetup, setupsWithout } from "./setups"

const NEWEST = { engine: ENGINE_VERSION, sets: true, grows: true }
const LEARNED = "learned-odds@10"

const of = (...strategies: SetupStrategy[]) => ({ strategies })
const bitcoin: SetupStrategy = { versions: [LEARNED], coin: "BTC", share: 1 }

describe("the plan of a setup", () => {
  it.each(BEST_SETUPS.map((setup) => [setup.name, setup] as const))(
    "of %s is one that the bot trades, on series that the editor offers for each rule",
    (_name, setup) => {
      // Null: no bot has reported yet, so none has to read it.
      for (const status of [NEWEST, null]) {
        const found = planOfSetup(setup, status)
        expect(found?.legs).toHaveLength(setup.strategies.length)
        expect(planProblem(found?.plan ?? null)).toBeNull()
        for (const { rule, markets } of found?.legs ?? [])
          expect(seriesFor(rule.market)).toContain(markets[0]?.series)
      }
    }
  )

  it("names each strategy after its coin", () => {
    const found = planOfSetup(
      of(
        bitcoin,
        { versions: ["above-98@1"], coin: "BTC", share: 0.5 },
        { versions: [LEARNED], coin: "XRP", share: 0.25 }
      ),
      NEWEST
    )
    const rule = findVersion(LEARNED)?.rule
    expect(found?.plan).toEqual({
      kind: "set",
      legs: [
        { id: "btc", rule, markets: [{ series: "KXBTC15M", share: 1 }] },
        {
          id: "btc2",
          rule: findVersion("above-98@1")?.rule,
          markets: [{ series: "KXBTC15M", share: 0.5 }],
        },
        { id: "xrp", rule, markets: [{ series: "KXXRP15M", share: 0.25 }] },
      ],
    })
  })

  it("is a plan with one rule for one strategy on Bitcoin with the whole stake, so every bot can read it", () => {
    const one = of({ ...bitcoin, versions: [LEARNED, "learned-odds@5"] })
    expect(planOfSetup(one, NEWEST)?.plan.kind).toBe("rule")
    const old = planOfSetup(one, {})
    expect(old?.plan.kind).toBe("rule")
    expect(rulesOf(old!.plan)).toEqual([findVersion("learned-odds@5")?.rule])
    expect(old?.better.map(({ id }) => id)).toEqual([LEARNED])
  })

  it("is none for a bot that cannot trade it, and for a coin that nobody follows", () => {
    const two = of(bitcoin, { ...bitcoin, coin: "ETH" })
    expect(planOfSetup(two, NEWEST)).not.toBeNull()
    expect(planOfSetup(two, { ...NEWEST, engine: 4 })).toBeNull()
    expect(planOfSetup(two, { engine: ENGINE_VERSION })).toBeNull()
    // Half a stake makes it a set, also with one strategy.
    const half = of({ ...bitcoin, share: 0.5 })
    expect(planOfSetup(half, { engine: ENGINE_VERSION })).toBeNull()
    expect(planOfSetup(of({ ...bitcoin, coin: "NONE" }), NEWEST)).toBeNull()
  })

  it("lets a part below a whole stake grow, and is none for a bot that does not know how", () => {
    const set = of(
      { ...bitcoin, grows: true },
      { ...bitcoin, coin: "ETH", share: 0.25, grows: true }
    )
    expect(
      planOfSetup(set, NEWEST)?.legs.map(({ markets }) => markets[0])
    ).toEqual([
      // A whole stake has nothing to grow to, so it says nothing.
      { series: "KXBTC15M", share: 1 },
      { series: "KXETH15M", share: 0.25, grows: true },
    ])
    expect(planOfSetup(set, { ...NEWEST, grows: undefined })).toBeNull()
    expect(planOfSetup(set, null)).not.toBeNull()
  })
})

describe("the command of a setup", () => {
  const sent = (side: "paper" | "real", ...strategies: SetupStrategy[]) => {
    const found = planOfSetup(of(...strategies), NEWEST)
    if (found === null) throw new Error("This bot cannot trade it.")
    return commandOfSetup(found, side, null)
  }
  const strategy = `version:${LEARNED}`

  it("starts the bot on paper over, and gives the bot with real money the strategies alone", () => {
    const eth = {
      ...{ ...bitcoin, coin: "ETH", share: 0.25 },
      grows: true as const,
    }
    const legs = [
      { id: "btc", strategy, markets: [{ series: "KXBTC15M", share: 1 }] },
      {
        id: "eth",
        strategy,
        markets: [{ series: "KXETH15M", share: 0.25, grows: true }],
      },
    ]
    expect(sent("paper", bitcoin, eth)).toEqual({ kind: "start_over", legs })
    // With real money it also names the plan that it replaces.
    expect(sent("real", bitcoin, eth)).toEqual({
      ...{ kind: "assign_set", legs, onPlan: "none" },
    })
  })

  it("names one strategy with the whole stake on Bitcoin alone, which a bot of any age trades", () => {
    expect(sent("paper", bitcoin)).toEqual({ kind: "start_over", strategy })
    expect(sent("real", bitcoin)).toEqual({
      ...{ kind: "assign", strategy, onPlan: "none" },
    })
    expect(sent("real", { ...bitcoin, share: 0.5 }).kind).toBe("assign_set")
  })
})

it("leaves out every setup that would trade a strategy that the owner deleted", () => {
  const names = (...ids: string[]) =>
    setupsWithout(
      ids.flatMap((id) => findVersion(id)?.hash ?? []),
      NEWEST
    ).map(({ name }) => name)
  expect(names()).toEqual(BEST_SETUPS.map(({ name }) => name))
  // Only the first one trades the hourly levels.
  expect(names("ladder-above-98@1")).toEqual(
    BEST_SETUPS.slice(1).map(({ name }) => name)
  )
  // Every setup trades the favorites on Bitcoin.
  expect(names("learned-odds@12")).toEqual([])
  // No setup gives a bot of today an older version.
  expect(names("learned-odds@5")).toHaveLength(BEST_SETUPS.length)
})
