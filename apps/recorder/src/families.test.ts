import { describe, expect, it } from "vitest"

import {
  BITSTAMP_PAIRS,
  COINS,
  FAMILIES,
  familyOf,
  FIRST_FAMILIES,
  INDEX_IDS,
  inMaintenance,
  KRAKEN_SYMBOLS,
  maintenanceBetween,
} from "./families"

describe("what is recorded", () => {
  it("is every short market that a bot may trade one day", () => {
    expect(FAMILIES).toEqual([
      "KXBTC15M",
      "KXBTCD",
      "KXETH15M",
      "KXSOL15M",
      "KXXRP15M",
      "KXCRYPTOLEAD15M",
      "KXBTC5M",
      "KXDOGE15M",
      "KXHYPE15M",
      "KXZEC15M",
      "KXBNB15M",
      "KXNEAR15M",
      "KXGOLD15M",
      "KXSILVER15M",
      "KXWTI15M",
      "KXBRENT15M",
    ])
  })

  it("is only the six families of the brief in a shift on Vercel, where each one costs", () => {
    expect(FIRST_FAMILIES).toEqual(FAMILIES.slice(0, 6))
    expect(FIRST_FAMILIES.at(-1)).toBe("KXCRYPTOLEAD15M")
  })

  it("has an index name and a pair on both exchanges for every coin", () => {
    for (const coin of COINS) {
      expect(INDEX_IDS[coin]).toMatch(/^[A-Z_]+$/)
      expect(KRAKEN_SYMBOLS[coin]).toBe(`${coin}/USD`)
      expect(BITSTAMP_PAIRS[coin]).toBe(`${coin.toLowerCase()}usd`)
    }
    expect(INDEX_IDS.BTC).toBe("BRTI")
  })

  it("takes the family from a market or event ticker", () => {
    expect(familyOf("KXBTC15M-27JAN051215-15")).toBe("KXBTC15M")
    expect(familyOf("KXBTCD-27JAN0517-T104999.99")).toBe("KXBTCD")
    expect(familyOf("KXCRYPTOLEAD15M-27JAN051215")).toBe("KXCRYPTOLEAD15M")
    expect(familyOf("")).toBe("")
  })
})

describe("Kalshi's weekly maintenance", () => {
  // 7 January 2027 is a Thursday. New York is five hours behind UTC then.
  const thursday = (time: string): number =>
    Date.parse(`2027-01-07T${time}:00Z`)

  it("is Thursday from 3 to 5 in the morning in New York, with five minutes on each side", () => {
    expect(inMaintenance(thursday("07:54"))).toBe(false)
    expect(inMaintenance(thursday("07:56"))).toBe(true)
    expect(inMaintenance(thursday("08:00"))).toBe(true)
    expect(inMaintenance(thursday("09:59"))).toBe(true)
    expect(inMaintenance(thursday("10:04"))).toBe(true)
    expect(inMaintenance(thursday("10:06"))).toBe(false)
  })

  it("is on no other day", () => {
    expect(inMaintenance(Date.parse("2027-01-06T08:30:00Z"))).toBe(false)
    expect(inMaintenance(Date.parse("2027-01-08T08:30:00Z"))).toBe(false)
  })

  it("is the same as stretches, in winter and in summer", () => {
    for (const [day, start, end] of [
      ["2027-01-07", "07:55", "10:05"],
      ["2027-07-08", "06:55", "09:05"],
    ] as const) {
      const at = (time: string): number => Date.parse(`${day}T${time}:00Z`)
      const midnight = at("00:00")
      const windows = maintenanceBetween(midnight, midnight + 86_400_000)
      expect(windows).toEqual([{ start: at(start), end: at(end) }])
      for (let ts = midnight; ts < midnight + 86_400_000; ts += 60_000)
        expect(inMaintenance(ts)).toBe(ts >= at(start) && ts < at(end))
    }
    const tuesday = Date.parse("2027-01-05T00:00:00Z")
    expect(maintenanceBetween(tuesday, tuesday + 86_400_000)).toEqual([])
  })

  it("follows New York through the change of the clocks", () => {
    // 8 July 2027 is a Thursday. New York is four hours behind UTC then.
    expect(inMaintenance(Date.parse("2027-07-08T07:30:00Z"))).toBe(true)
    expect(inMaintenance(Date.parse("2027-07-08T09:30:00Z"))).toBe(false)
  })
})
