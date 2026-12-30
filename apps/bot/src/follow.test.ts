import { UPDOWN_SERIES } from "@ktrader/kalshi/coins"
import { describe, expect, it } from "vitest"

import { seriesFollower } from "./follow"

/** A desk that follows Bitcoin's 15-minute series always, and knows the up-or-down series and Bitcoin's hourly ones. */
function fakeDesk() {
  const [home] = UPDOWN_SERIES
  if (!home) throw new Error("No series is listed")
  let followed = [home]
  const calls: string[][] = []
  return {
    calls,
    names: () => followed.map(({ series }) => series),
    follow(series: readonly string[]): string[] {
      calls.push([...series])
      const known = UPDOWN_SERIES.filter(
        (of) => of === home || series.includes(of.series)
      )
      followed = known
      return series.filter(
        (name) =>
          !UPDOWN_SERIES.some((of) => of.series === name) &&
          !["KXBTCD", "KXBTC"].includes(name)
      )
    },
    followed: () => followed,
  }
}

function setup() {
  const desk = fakeDesk()
  const lines: string[] = []
  let read = 0
  const follow = seriesFollower(
    desk,
    (_level, message) => lines.push(message),
    () => (read += 1)
  )
  return { desk, lines, follow, reads: () => read }
}

describe("seriesFollower", () => {
  it("leaves the desk alone while the runs trade what it follows anyway", () => {
    const { desk, follow, reads, lines } = setup()
    follow([])
    expect(desk.calls).toEqual([])
    // A plan of one rule names Bitcoin's series. The desk hears it once, and nothing is new.
    follow(["KXBTC15M"])
    follow(["KXBTC15M", "KXBTC15M"])
    expect(desk.calls).toEqual([["KXBTC15M"]])
    expect(desk.names()).toEqual(["KXBTC15M"])
    expect(reads()).toBe(0)
    expect(lines).toEqual([])
  })

  it("follows a coin as soon as a run names its series, and reads what its odds need", () => {
    const { desk, follow, reads } = setup()
    follow(["KXBTC15M", "KXETH15M"])
    expect(desk.names()).toEqual(["KXBTC15M", "KXETH15M"])
    expect(reads()).toBe(1)
    // The same series in another order is the same list.
    follow(["KXETH15M", "KXBTC15M"])
    expect(desk.calls).toHaveLength(1)
    expect(reads()).toBe(1)

    // Another coin joins: one more read. A coin that leaves needs none.
    follow(["KXETH15M", "KXSOL15M"])
    expect(desk.names()).toEqual(["KXBTC15M", "KXETH15M", "KXSOL15M"])
    expect(reads()).toBe(2)
    follow(["KXSOL15M"])
    expect(desk.names()).toEqual(["KXBTC15M", "KXSOL15M"])
    expect(reads()).toBe(2)
    // When the run is over, Bitcoin's series alone is left.
    follow([])
    expect(desk.names()).toEqual(["KXBTC15M"])
  })

  it("says that a coin has no numbers in the price model when its series is first followed", () => {
    const { follow, lines, reads } = setup()
    follow(["KXETH15M"])
    expect(lines).toEqual([])
    follow(["KXETH15M", "KXZEC15M"])
    expect(lines).toEqual([
      "The price model has no numbers for ZEC yet, so ZEC gets no odds of our own. Fit them with research/model/export_coins.py.",
    ])
    // Once for a coin: the same list again, and a list that keeps the coin, say nothing more.
    follow(["KXZEC15M", "KXETH15M"])
    follow(["KXZEC15M"])
    expect(lines).toHaveLength(1)
    expect(reads()).toBe(2)
  })

  it("says once which series nothing delivers, and what to do", () => {
    const { follow, lines, reads } = setup()
    follow(["KXBTCD", "KXETHD"])
    follow(["KXETHD", "KXBTCD"])
    expect(lines).toEqual([
      "The bot cannot follow KXETHD: it follows the up-or-down series of the coins and Bitcoin's hourly contracts. It opens nothing there. Name another series in the plan.",
    ])
    expect(reads()).toBe(0)
  })
})
