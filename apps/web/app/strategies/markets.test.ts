import { COINS } from "@ktrader/kalshi/coins"
import { SERIES } from "@ktrader/kalshi/tickers"
import { describe, expect, it } from "vitest"

import { marketName, nameInSentence } from "./markets"

describe("the name of the contracts of a series", () => {
  it("is the coin", () => {
    expect(marketName("KXBTC15M")).toBe("Bitcoin")
    expect(marketName("KXETH15M")).toBe("Ethereum")
    expect(marketName("KXSOL15M")).toBe("Solana")
    expect(marketName("KXXRP15M")).toBe("XRP")
    expect(marketName("KXDOGE15M")).toBe("Dogecoin")
    expect(marketName("KXNEAR15M")).toBe("NEAR")
  })

  it("says which contracts where the coin alone would mean its 15-minute windows", () => {
    expect(marketName("KXBTCD")).toBe("Bitcoin, hourly levels")
    expect(marketName("KXBTC")).toBe("Bitcoin, hourly ranges")
    for (const market of ["above", "updown"] as const)
      expect(marketName("KXBTCD", { market })).toBe("Bitcoin, hourly levels")
  })

  it("says that a ladder rule trades only the end of the hour, and nothing else about any other series", () => {
    const ladder = { market: "ladder" } as const
    expect(marketName("KXBTCD", ladder)).toBe(
      "Bitcoin, hourly levels, last 15 minutes"
    )
    expect(marketName("KXBTC15M", ladder)).toBe("Bitcoin")
    expect(marketName("KXBTC", ladder)).toBe("Bitcoin, hourly ranges")
    expect(marketName("TEST", ladder)).toBe("TEST")
  })

  it("says it for the hourly levels of every coin", () => {
    expect(marketName("KXETHD")).toBe("Ethereum, hourly levels")
    expect(marketName("KXSOLD")).toBe("Solana, hourly levels")
    expect(nameInSentence(marketName("KXETHD"))).toBe(
      "Ethereum (hourly levels)"
    )
  })

  it("is no ticker for any series that a bot can follow or whose charts are read", () => {
    for (const series of [...SERIES, ...COINS.map(({ chart }) => chart)])
      expect(marketName(series), series).not.toContain(series)
  })

  it("says what is traded and how for what is no coin", () => {
    expect(marketName("KXINXU")).toBe("S&P 500, hourly levels")
  })

  it("stays the ticker of a series that is not followed, so no coin is named for it", () => {
    expect(marketName("KXABC15M")).toBe("KXABC15M")
    expect(marketName("TEST")).toBe("TEST")
  })

  it("has brackets around what follows the coin within a sentence", () => {
    expect(nameInSentence("Bitcoin, hourly levels, last 15 minutes")).toBe(
      "Bitcoin (hourly levels, last 15 minutes)"
    )
    expect(nameInSentence("Ethereum, 5 minutes")).toBe("Ethereum (5 minutes)")
    expect(nameInSentence("Ethereum")).toBe("Ethereum")
    expect(nameInSentence("TEST")).toBe("TEST")
  })
})
