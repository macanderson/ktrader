import { EVERY_MINUTE } from "@ktrader/core/rules/learned-odds"
import type { PlanLeg } from "@ktrader/core/plan-legs"
import { STRATEGY_VERSIONS, versionName } from "@ktrader/core/strategy/catalog"
import { describe, expect, it } from "vitest"

import { coinsOf, legName, seriesName, setName, shareWords } from "./plan-words"

const [VERSION] = STRATEGY_VERSIONS
if (VERSION === undefined) throw new Error("The catalog is empty.")

const leg = (id: string, ...series: string[]): PlanLeg => ({
  id,
  rule: VERSION.rule,
  markets: series.map((one) => ({ series: one, share: 1 })),
})

describe("the words for a plan of several strategies", () => {
  it("names a version of the catalog and a rule of the owner's own", () => {
    expect(legName(VERSION.rule)).toBe(versionName(VERSION))
    const own = { ...EVERY_MINUTE, maxEntries: 7 }
    expect(legName(own)).toBe("A rule of your own")
  })

  it("names a series by its coin, and any other by its ticker", () => {
    expect(seriesName("KXBTC15M")).toBe("Bitcoin")
    expect(seriesName("KXETH15M")).toBe("Ethereum")
    expect(seriesName("KXBTCD")).toBe("Bitcoin")
    expect(seriesName("SOMETHING")).toBe("SOMETHING")
  })

  it("writes a share in percent", () => {
    expect(shareWords(1)).toBe("100%")
    expect(shareWords(0.5)).toBe("50%")
    expect(shareWords(0.125)).toBe("12.5%")
    expect(shareWords(1 / 3)).toBe("33.3%")
    expect(shareWords(2)).toBe("200%")
  })

  it("lists the coins of a strategy", () => {
    expect(coinsOf(leg("s1", "KXBTC15M").markets)).toBe("Bitcoin")
    expect(coinsOf(leg("s1", "KXBTC15M", "KXETH15M").markets)).toBe(
      "Bitcoin and Ethereum"
    )
    expect(coinsOf(leg("s1", "KXBTC15M", "KXETH15M", "KXSOL15M").markets)).toBe(
      "Bitcoin, Ethereum, and Solana"
    )
  })

  it("says in one line what the whole plan trades", () => {
    expect(setName([])).toBe("No strategy")
    expect(setName([leg("s1", "KXBTC15M", "KXETH15M")])).toBe(
      `${versionName(VERSION)} on Bitcoin and Ethereum`
    )
    expect(setName([leg("s1", "KXBTC15M"), leg("s2", "KXETH15M")])).toBe(
      "2 strategies"
    )
  })
})
