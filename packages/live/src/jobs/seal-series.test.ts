/** Which series the seal covers, on names that are made up where no row of `series-rows.ts` is meant. */
import { describe, expect, it } from "vitest"

import { COVERED_ROWS, isShortMarket, saysOf } from "./seal-series"

const MINUTE = 60_000

describe("the series that the seal covers", () => {
  it("are those of the app on Bitcoin for 15 minutes or less, and no others of it", () => {
    expect(COVERED_ROWS).toEqual(["KXBTC15M"])
    for (const open of ["KXBTCD", "KXBTC", "KXETH15M", "KXINX15M"])
      expect(saysOf(open), open).toBe("not")
  })

  it.each([
    ["KXBTC3M", "Bitcoin, shorter"],
    ["KXBTC1MIN", "another way to write the length"],
    ["KXBTCJUMP7M", "a word in between"],
    ["KXSOLVSBTC10M", "Bitcoin in second place"],
    ["KXCRYPTORACE15M", "several coins"],
    ["KXBESTCOIN12M", "several coins"],
    ["KXRACE15M", "short, and it does not say whose price"],
    ["KXETHSOL15M", "short, and no single price that is known"],
    ["KXBTCJUMP", "Bitcoin, and it does not say how long"],
    ["KXBTC15MRANGE", "Bitcoin, and the length cannot be read"],
  ])("have %s: %s", (series) => {
    expect(saysOf(series)).toBe("covered")
  })

  it.each([
    ["KXBTC30M", "Bitcoin, longer"],
    ["KXCRYPTORACE60M", "several coins, longer"],
    ["KXETH5M", "another coin"],
    ["KXCOPPER15M", "no coin"],
  ])("do not have %s: %s", (series) => {
    expect(saysOf(series)).toBe("not")
  })

  it("leave a name that says neither to the market itself", () => {
    for (const name of ["KXELECTION", "KXTOP10MOVIES", "KXQUICKPICK"])
      expect(saysOf(name), name).toBe("unsaid")
    const openTs = Date.UTC(2026, 11, 20)
    const closing = (minutes: number) => ({
      openTs,
      closeTs: openTs + minutes * MINUTE,
    })
    expect(isShortMarket(closing(15))).toBe(true)
    expect(isShortMarket(closing(16))).toBe(false)
  })
})
