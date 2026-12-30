import {
  BEST_SETUPS,
  findVersion,
  setKey,
  type SetupStrategy,
} from "@ktrader/core/strategy/catalog"
import { describe, expect, it } from "vitest"

import { isOurBest, keyOfParts, partsOfSetup } from "./setup-parts"

const LEARNED = "learned-odds@10"
const OLDER = "learned-odds@5"
const bitcoin: SetupStrategy = { versions: [LEARNED], coin: "BTC", share: 1 }
const quarter: SetupStrategy = {
  versions: [LEARNED],
  coin: "ETH",
  share: 0.25,
  grows: true,
}
const partsOf = (
  strategies: SetupStrategy[],
  status: { engine?: number } | null = null
) => partsOfSetup({ strategies }, status)

describe("the strategies of a setup", () => {
  it("trade the 15-minute contracts of their coins, and only a part below a whole stake grows", () => {
    const found = partsOf([{ ...bitcoin, grows: true }, quarter])
    expect(found?.map(({ version, coin }) => [version.id, coin])).toEqual([
      [LEARNED, "BTC"],
      [LEARNED, "ETH"],
    ])
    expect(found?.map(({ market }) => market)).toEqual([
      { series: "KXBTC15M", share: 1 },
      { series: "KXETH15M", share: 0.25, grows: true },
    ])
  })

  it("trade the hourly levels when their rule is for them, which only Bitcoin has", () => {
    const hourly: SetupStrategy = {
      versions: ["ladder-above-98@1"],
      coin: "BTC",
      share: 0.25,
      grows: true,
    }
    expect(partsOf([bitcoin, hourly])?.map(({ market }) => market)).toEqual([
      { series: "KXBTC15M", share: 1 },
      { series: "KXBTCD", share: 0.25, grows: true },
    ])
    expect(partsOf([bitcoin, { ...hourly, coin: "ETH" }])).toBeNull()
  })

  it("are the newest that the engine of a bot can trade, and none when it can trade one of them not at all", () => {
    const both = { ...bitcoin, versions: [LEARNED, OLDER] }
    expect(partsOf([both])?.[0]).toMatchObject({
      version: { id: LEARNED },
      better: null,
    })
    expect(partsOf([both], {})?.[0]).toMatchObject({
      version: { id: OLDER },
      better: { id: LEARNED },
    })
    expect(partsOf([both, quarter], {})).toBeNull()
    expect(partsOf([{ ...bitcoin, coin: "NONE" }])).toBeNull()
  })

  it("give the setup the name of its test, another one for another engine", () => {
    const both = { ...bitcoin, versions: [LEARNED, OLDER] }
    const keyFor = (status: { engine?: number } | null) =>
      keyOfParts(partsOf([both], status) ?? [])
    const named = (id: string) =>
      setKey([{ hash: findVersion(id)!.hash, series: "KXBTC15M", share: 1 }])
    expect(keyFor(null)).toBe(named(LEARNED))
    expect(keyFor({})).toBe(named(OLDER))
  })

  it("are all there for each of our setups", () => {
    for (const { strategies } of BEST_SETUPS)
      expect(partsOfSetup({ strategies }, null)).toHaveLength(strategies.length)
  })
})

describe("our best strategies", () => {
  const rule = (id: string) => findVersion(id)!.rule
  const NEWEST = { engine: 99 }

  it("are every part of our setups, on its own contracts and at any size", () => {
    for (const { strategies } of BEST_SETUPS)
      for (const { version, market } of partsOf([...strategies], NEWEST) ?? [])
        expect(
          isOurBest(
            { ...version.rule, size: { kind: "contracts", contracts: 7 } },
            market.series,
            NEWEST
          ),
          version.id
        ).toBe(true)
  })

  it("are no other rule, and no part on other contracts", () => {
    expect(isOurBest(rule("learned-odds@1"), "KXBTC15M", NEWEST)).toBe(false)
    expect(isOurBest(rule("learned-odds@13"), "KXETH15M", NEWEST)).toBe(false)
  })

  it("are the best ones that the engine of the bot can trade", () => {
    expect(isOurBest(rule(LEARNED), "KXBTC15M", {})).toBe(false)
    expect(isOurBest(rule(OLDER), "KXBTC15M", {})).toBe(true)
    expect(isOurBest(rule(OLDER), "KXBTC15M", NEWEST)).toBe(false)
  })
})
