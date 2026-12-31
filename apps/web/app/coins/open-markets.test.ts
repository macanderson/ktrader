import type { ContractView, Desk } from "@ktrader/core"
import { COINS } from "@ktrader/kalshi/coins"
import { describe, expect, it } from "vitest"

import { openMarkets } from "./open-markets"
import { sampleCoins } from "./samples"

/** A Tuesday, 10:04 in New York. */
const NOW = Date.UTC(2027, 0, 5, 15, 4)
const QUARTER = Date.UTC(2027, 0, 5, 15, 15)
const HOUR = Date.UTC(2027, 0, 5, 16)

const contract = (
  spec: Partial<ContractView["spec"]>,
  odds: number | null,
  quote: { bid: number | null; ask: number | null } | null,
  market: number | null = null
): ContractView =>
  ({
    spec,
    quote,
    score: { market },
    plan:
      odds === null
        ? null
        : {
            finish: odds >= 0.5 ? "yes" : "no",
            finishOdds: Math.max(odds, 1 - odds),
          },
  }) as unknown as ContractView

const level = (floorStrike: number, odds: number) =>
  contract({ kind: "above", floorStrike, capStrike: null }, odds, {
    ...{ bid: 4_000, ask: 4_200 },
  })
const range = (floorStrike: number) =>
  contract({ kind: "range", floorStrike, capStrike: floorStrike + 100 }, 0.3, {
    ...{ bid: 2_900, ask: 3_100 },
  })

const desk = (current: ContractView | null, price: number | null): Desk =>
  ({
    index: price === null ? null : { value: price },
    current,
    hours: [
      {
        closeTs: HOUR,
        above: [level(50_200, 0.2), level(50_100, 0.25), level(50_000, 0.8)],
        ranges: [range(50_200), range(50_100), range(50_000)],
      },
    ],
  }) as unknown as Desk
const bitcoin = (
  ...rest: Parameters<typeof contract> extends [unknown, ...infer R] ? R : never
) => contract({ closeTs: QUARTER }, ...rest)

const asked = {
  ...{ now: NOW, desk: null, coins: null },
  ...{ isOld: false, isPractice: false },
}
const find = (groups: ReturnType<typeof openMarkets>, series: string) =>
  groups.flatMap(({ markets }) => markets).find((one) => one.series === series)

describe("the open markets", () => {
  it("knows by the timetable what is open and until when, before anything was read", () => {
    const groups = openMarkets(asked)
    expect(
      groups.map(({ name, closeTs, markets }) => [
        name,
        closeTs,
        markets.length,
      ])
    ).toEqual([
      ["15-minute up or down", QUARTER, COINS.length],
      ["Hourly levels", HOUR, 1],
      ["Hourly ranges", HOUR, 1],
    ])
    for (const { markets } of groups)
      for (const { state } of markets) expect(state).toBe("asking")
  })

  it("takes the coins from the server, and tells no offer from no answer", () => {
    const groups = openMarkets({ ...asked, coins: sampleCoins(NOW) })
    expect(find(groups, "KXETH15M")).toMatchObject({
      ...{ state: "read", bid: 4_200, ask: 4_400, up: 0.38, price: 1_500 },
    })
    expect(find(groups, "KXXRP15M")).toMatchObject({ state: "read", ask: null })
    expect(find(groups, "KXDOGE15M")).toMatchObject({ state: "unread" })
  })

  it("prefers the prices that the browser reads by itself, and falls back on the server's", () => {
    const quote = { bid: 7_000, ask: 7_200 }
    const both = { ...asked, coins: sampleCoins(NOW) }
    const own = openMarkets({
      ...both,
      desk: desk(bitcoin(0.25, quote), 50_140),
    })
    expect(find(own, "KXBTC15M")).toMatchObject({
      ...{ ask: 7_200, up: 0.25, by: "ktrader", price: 50_140, state: "read" },
    })
    // Kalshi's price stands in where ktrader has no odds, and says so.
    const market = openMarkets({
      ...both,
      desk: desk(bitcoin(null, quote, 0.71), 50_140),
    })
    expect(find(market, "KXBTC15M")).toMatchObject({ up: 0.71, by: "kalshi" })
    const quiet = { ...both, desk: desk(bitcoin(0.25, null), 50_140) }
    expect(find(openMarkets(quiet), "KXBTC15M")).toMatchObject({ ask: 6_300 })
    expect(
      find(openMarkets({ ...quiet, coins: null }), "KXBTC15M")
    ).toMatchObject({ state: "unread", ask: null })
  })

  it("shows of each hourly ladder the contract nearest to the price", () => {
    const groups = openMarkets({ ...asked, desk: desk(null, 50_130) })
    expect(find(groups, "KXBTCD")).toMatchObject({
      ...{ kind: "above", spec: { floorStrike: 50_100 }, up: 0.25 },
    })
    expect(find(groups, "KXBTC")).toMatchObject({
      ...{ kind: "range", spec: { floorStrike: 50_100 } },
    })
    const blind = openMarkets({ ...asked, desk: desk(null, null) })
    expect(find(blind, "KXBTCD")?.spec?.floorStrike).toBe(50_100)
  })

  it("says nothing about a contract by what was read of the one before it", () => {
    const next = { ...asked, now: QUARTER + 1_000, coins: sampleCoins(NOW) }
    const [first] = openMarkets(next)
    expect(first?.closeTs).toBe(QUARTER + 900_000)
    expect(first?.markets[1]).toMatchObject({
      ...{ state: "asking", up: null, ask: null, price: 1_500 },
    })
  })

  it("shows no old prices when the server does not answer", () => {
    const groups = openMarkets({
      ...asked,
      coins: sampleCoins(NOW),
      isOld: true,
    })
    expect(find(groups, "KXETH15M")).toMatchObject({
      ...{ state: "unread", ask: null, up: null, price: null },
    })
  })

  it("has Bitcoin alone in practice mode, and nothing while Kalshi rests", () => {
    const [first] = openMarkets({ ...asked, isPractice: true })
    expect(first?.markets.map(({ name }) => name)).toEqual(["Bitcoin"])
    // Thursday, 3:30 in the morning in New York.
    const rest = Date.UTC(2027, 0, 7, 8, 30)
    expect(openMarkets({ ...asked, now: rest })).toEqual([])
  })
})
