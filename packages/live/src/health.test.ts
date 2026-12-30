import { coinOf } from "@ktrader/kalshi/coins"
import { describe, expect, it } from "vitest"

import { indexHealth } from "./health"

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
