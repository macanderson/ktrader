import { CLOSES_AT_NIGHT } from "@ktrader/core/testing/trading-hours"
import { coinOf, COINS } from "@ktrader/kalshi/coins"
import type { Coin } from "@ktrader/kalshi/coins"
import { describe, expect, it } from "vitest"

import { indexesSent, indexHealth } from "./health"

const HOUR = 3_600_000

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
      "The price of Ethereum is not made now. It is made again on Monday at 9:30 AM New York time. Without the official index, Ethereum's price is an estimate from Kraken and Bitstamp."
    )
    expect(indexHealth(null, evening - 1, { ...night, pair: null }).note).toBe(
      "Without the official index there is no price of Ethereum."
    )
  })

  it("finds no fault with a price that is closed on schedule, and one with a key that may not read it or without a feed", () => {
    const night: Coin = { ...ether, tradingHours: CLOSES_AT_NIGHT }
    const said = (
      now: number,
      lastTs: number | null,
      problem: string | null = null,
      coin = night,
      canArrive = problem !== refusal
    ) => {
      const { state, note } = indexHealth(
        { canArrive, lastTs, delayMs: null, problem },
        now,
        coin
      )
      return { state, note }
    }
    const refusal = "This API key may not read the official index."
    const without =
      "Without the official index, Ethereum's price is an estimate from Kraken and Bitstamp."
    const closed = {
      state: "live",
      note: "The price of Ethereum is not made now. It is made again on Monday at 9:30 AM New York time.",
    }
    const silence = "The official index has stopped arriving."
    // A Saturday, 18 hours after the last reading.
    const now = Date.UTC(2026, 10, 14, 15)
    const evening = now - 18 * HOUR
    expect(said(now, evening)).toEqual(closed)
    expect(said(now, evening, silence)).toEqual(closed)
    // The app was started during the night.
    expect(said(now, null)).toEqual(closed)
    // A refusal is no silence, whether or not a reading had arrived before it.
    for (const lastTs of [null, evening])
      expect(said(now, lastTs, refusal)).toEqual({
        state: "down",
        note: `${refusal} ${closed.note} ${without}`,
      })
    // Nor is a line on which Kalshi is no longer heard, or not yet.
    expect(said(now, evening, silence, night, false)).toEqual({
      state: "down",
      note: `${silence} ${closed.note} ${without}`,
    })
    expect(said(now, null, null, night, false).state).toBe("connecting")
    // Without a feed nothing comes in the morning, so it is as bad as by day.
    expect(indexHealth(null, evening - HOUR, night).state).toBe("down")
    expect(indexHealth(null, now, night)).toMatchObject({
      state: "down",
      note: `${closed.note} ${without}`,
    })
    // A coin that is silent for so long is a fault, on a Saturday too.
    expect(said(now, evening, silence, ether).state).toBe("down")
    expect(said(now, evening, null, ether).state).toBe("connecting")

    // In the morning it gets the same five seconds as any silence.
    const morning = Date.UTC(2026, 10, 16, 14, 30)
    const before = Date.UTC(2026, 10, 13, 21)
    expect(said(morning + 4_000, before, silence)).toEqual({
      state: "live",
      note: null,
    })
    expect(said(morning + 4_000, before, refusal).state).toBe("down")
    const late = said(morning + 5_000, before, silence)
    expect(late.state).toBe("down")
    expect(late.note).toMatch(
      /^The official index has stopped arriving\. Without/
    )
  })

  it("puts the feed's own reason first, and says nothing while the index arrives", () => {
    const problem = "This API key may not read the official index."
    const arriving = { canArrive: true, delayMs: 40, problem: null }
    expect(
      indexHealth(
        { canArrive: false, lastTs: null, delayMs: null, problem },
        10_000,
        ether
      )
    ).toMatchObject({
      state: "down",
      note: `${problem} Without the official index, Ethereum's price is an estimate from Kraken and Bitstamp.`,
    })
    expect(
      indexHealth({ ...arriving, lastTs: 9_000 }, 10_000, ether)
    ).toMatchObject({ state: "live", note: null, delayMs: 40 })
    // Five seconds without a reading, and it is away.
    expect(
      indexHealth({ ...arriving, lastTs: 5_000 }, 10_000, ether).state
    ).toBe("connecting")
  })
})
