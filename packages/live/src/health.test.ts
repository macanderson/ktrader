import { CLOSES_AT_NIGHT } from "@ktrader/core/testing/trading-hours"
import { coinOf, COINS } from "@ktrader/kalshi/coins"
import { describe, expect, it } from "vitest"

import { indexesSent, indexHealth } from "./health"

describe("indexesSent", () => {
  const all = COINS.map(({ index }) => index)
  const without = (...coins: string[]): string[] =>
    COINS.flatMap(({ id, index }) => (coins.includes(id) ? [] : [index]))

  it("names the coins whose index Kalshi lists, in our order, and those that it does not list", () => {
    expect(indexesSent(["ETHUSD_RTI", "BRTI"])).toMatch(
      /^Kalshi sends the official index of: Bitcoin and Ethereum\. It does not list that of Solana, .*, and NEAR\.$/
    )
    expect(indexesSent(without("ZEC"))).toMatch(
      /^Kalshi sends the official index of: Bitcoin, .*\. It does not list that of Zcash\.$/
    )
  })

  it("says nothing of the others when all are there, and ignores indexes that are not of our coins", () => {
    const words = indexesSent([...all, "LTCUSD_RTI"])
    expect(words).toMatch(/^Kalshi sends the official index of: Bitcoin, /)
    expect(words).not.toContain("does not list")
    expect(words).not.toContain("LTC")
    expect(indexesSent(["LTCUSD_RTI"])).toBe(
      "Kalshi lists no official index of a coin that is followed here."
    )
    expect(indexesSent([])).toBe(
      "Kalshi lists no official index of a coin that is followed here."
    )
  })

  it("knows nothing when Kalshi did not say", () => {
    expect(indexesSent(null)).toBeNull()
  })
})

describe("indexHealth", () => {
  const ether = coinOf("ETH")
  if (!ether) throw new Error("Ether is not listed")
  const note = (exchanges?: readonly string[]) =>
    indexHealth(null, 0, { ...ether, ...(exchanges && { exchanges }) }).note

  it("names the exchanges that stand in for the coin's index, and no other", () => {
    expect(note()).toBe(
      "Without the official index, Ethereum's price is an estimate from Kraken and Bitstamp."
    )
    expect(note(["kraken"])).toBe(
      "Without the official index, Ethereum's price is an estimate from Kraken."
    )
    expect(note(["bitstamp"])).toBe(
      "Without the official index, Ethereum's price is an estimate from Bitstamp."
    )
    expect(note([])).toBe(
      "Without the official index there is no price of Ethereum."
    )
  })

  it("says when a price that is not made around the clock comes back, and names no exchange for one that has no pair", () => {
    const night = { ...ether, tradingHours: CLOSES_AT_NIGHT }
    const evening = Date.parse("2027-01-08T16:00:00-05:00")
    expect(indexHealth(null, evening, night).note).toBe(
      "The price of Ethereum is not made now. It is made again on Monday at 9:30 AM New York time."
    )
    expect(indexHealth(null, evening - 1, { ...night, pair: null }).note).toBe(
      "Without the official index there is no price of Ethereum."
    )
  })

  it("puts the feed's own reason first, and says nothing while the index arrives", () => {
    const problem = "This API key may not read the official index."
    expect(
      indexHealth({ lastTs: null, delayMs: null, problem }, 10_000, ether)
    ).toMatchObject({
      state: "down",
      note: `${problem} Without the official index, Ethereum's price is an estimate from Kraken and Bitstamp.`,
    })
    expect(
      indexHealth({ lastTs: 9_000, delayMs: 40, problem: null }, 10_000, ether)
    ).toMatchObject({ state: "live", note: null, delayMs: 40 })
    // Five seconds without a reading, and it is away.
    expect(
      indexHealth({ lastTs: 5_000, delayMs: 40, problem: null }, 10_000, ether)
        .state
    ).toBe("connecting")
  })
})
