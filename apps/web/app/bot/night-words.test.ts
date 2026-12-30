import { describe, expect, it } from "vitest"

import { nightFacts, withoutNightWords } from "./night-words"

const DAY = 24 * 3_600_000
const TONIGHT = Date.UTC(2026, 11, 30)
/** Shortly after noon. */
const NOW = TONIGHT + 12.2 * 3_600_000

describe("the words about the nightly numbers behind a bot's odds", () => {
  it("are none for a bot whose strategies go by the usual numbers", () => {
    for (const status of [{}, { nights: {} }]) {
      expect(nightFacts(status, NOW)).toEqual([])
      expect(withoutNightWords(status)).toBeNull()
    }
  })

  it("name the night, and its age once there should be a newer one", () => {
    const of = (ts: number) => nightFacts({ nights: { KXBTC15M: ts } }, NOW)
    expect(of(TONIGHT)).toEqual(["Nightly numbers of Dec 30, 2026"])
    expect(of(TONIGHT - DAY)).toEqual([
      "Nightly numbers of Dec 29, 2026, one night old",
    ])
    expect(of(TONIGHT - 6 * DAY)).toEqual([
      "Nightly numbers of Dec 24, 2026, 6 nights old",
    ])
  })

  it("tell the coins apart where their nights differ", () => {
    const nights = {
      KXBTC15M: TONIGHT,
      KXSOL15M: TONIGHT - 2 * DAY,
      KXETH15M: TONIGHT,
      KXXRP15M: null,
      KXDOGE15M: null,
    }
    expect(nightFacts({ nights }, NOW)).toEqual([
      "Nightly numbers of Dec 30, 2026 for Bitcoin and Ethereum",
      "Nightly numbers of Dec 28, 2026 for Solana, 2 nights old",
    ])
    expect(withoutNightWords({ nights })).toBe(
      "There are no nightly numbers for XRP and Dogecoin yet, so a strategy that goes by them buys nothing there."
    )
  })

  it("name a coin once, whichever of its series are traded", () => {
    const nights = { KXBTC15M: TONIGHT, KXBTCD: TONIGHT, KXETH15M: null }
    expect(nightFacts({ nights }, NOW)).toEqual([
      "Nightly numbers of Dec 30, 2026 for Bitcoin",
    ])
  })

  it("name the series of a coin that is not on the night of the other one", () => {
    const nights = { KXBTC15M: null, KXBTCD: TONIGHT }
    expect(nightFacts({ nights }, NOW)).toEqual([
      "Nightly numbers of Dec 30, 2026 for Bitcoin (hourly levels)",
    ])
    expect(withoutNightWords({ nights })).toBe(
      "There are no nightly numbers for Bitcoin yet, so a strategy that goes by them buys nothing there."
    )
  })
})
