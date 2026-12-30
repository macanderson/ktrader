import { planProblem } from "@ktrader/core"
import { rulesOf } from "@ktrader/core/plan-legs"
import {
  BEST_SETUPS,
  findVersion,
  type SetupStrategy,
} from "@ktrader/core/strategy/catalog"
import { ENGINE_VERSION } from "@ktrader/core/strategy/version"
import { TESTED_SERIES } from "@ktrader/kalshi/coins"
import { describe, expect, it } from "vitest"

import { planOfSetup } from "./setups"

const NEWEST = { engine: ENGINE_VERSION, sets: true, grows: true }
const LEARNED = "learned-odds@10"

const of = (...strategies: SetupStrategy[]) => ({ strategies })
const bitcoin: SetupStrategy = { versions: [LEARNED], coin: "BTC", share: 1 }

describe("the plan of a setup", () => {
  it.each(BEST_SETUPS.map((setup) => [setup.name, setup] as const))(
    "of %s is one that the bot trades, on series that a rule was tested on",
    (_name, setup) => {
      // Null: no bot has reported yet, so none has to read it.
      for (const status of [NEWEST, null]) {
        const found = planOfSetup(setup, status)
        expect(found?.legs).toHaveLength(setup.strategies.length)
        expect(planProblem(found?.plan ?? null)).toBeNull()
        const tested = TESTED_SERIES.map(({ series }) => series)
        for (const { markets } of found?.legs ?? [])
          expect(tested).toContain(markets[0]?.series)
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
