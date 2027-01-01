import { readFileSync } from "node:fs"

import { UPDOWN_SERIES } from "@ktrader/kalshi/coins"
import { describe, expect, it } from "vitest"

import {
  BITSTAMP_PAIRS,
  COINS,
  FAMILIES,
  familyOf,
  FIRST_FAMILIES,
  hasLonger,
  horizonOf,
  INDEX_COINS,
  INDEX_IDS,
  inMaintenance,
  isLadder,
  KRAKEN_SYMBOLS,
  maintenanceBetween,
  MORE_FAMILIES,
  recordedFrom,
  rests,
} from "./families"

const ALL = [...FAMILIES, ...MORE_FAMILIES]

describe("what is recorded", () => {
  it("is these sixteen without a setting: a merge that adds one starts it at the server by itself", () => {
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

  it("is more only when the server's settings name it, with the line that the README has", () => {
    expect(MORE_FAMILIES).toEqual([
      "KXETHD",
      "KXSOLD",
      "KXNATGAS15M",
      "KXCOPPER15M",
      "KXPLATINUM15M",
      "KXPALLADIUM15M",
      "KXEURUSD15M",
      "KXUSDJPY15M",
      "KXGBPUSD15M",
      "KXUSDCAD15M",
      "KXAUDUSD15M",
      "KXUSDMXN15M",
      "KXINX15M",
      "KX2YRRATE15M",
      "KX5YRRATE15M",
      "KX10YRRATE15M",
      "KX30YRRATE15M",
      "KXGOLDH",
      "KXINXU",
    ])
    expect(new Set(ALL).size).toBe(35)
    // The setting replaces the list, so a line with fewer names ends the recording of the others.
    const readme = readFileSync(
      new URL("../README.md", import.meta.url),
      "utf8"
    )
    expect(
      [...readme.matchAll(/RECORDER_FAMILIES=([A-Z0-9,]*)/g)].map(
        ([, names = ""]) => names.split(",")
      )
    ).toEqual([ALL])
  })

  it("is only the six families of the brief in a shift on Vercel, where each one costs", () => {
    expect(FIRST_FAMILIES).toEqual(FAMILIES.slice(0, 6))
    expect(FIRST_FAMILIES.at(-1)).toBe("KXCRYPTOLEAD15M")
  })

  it("rests at times, unless it is on a coin", () => {
    const open = ALL.filter((family) => !rests(family))
    expect(open.slice(0, 6)).toEqual(FIRST_FAMILIES)
    expect(open.at(-1)).toBe("KXSOLD")
    expect(open).toHaveLength(14)
    expect(rests("KXGOLD15M")).toBe(true)
    expect(rests("KXINXU")).toBe(true)
    // A name that nobody listed gets no excuse.
    expect(rests("KXWRONG")).toBe(false)
  })

  it("has the order books and the index of every series that a bot may trade", () => {
    // A new row in packages/kalshi/src/series-rows.ts fails here until it is recorded: past books cannot be had.
    const recorded: readonly string[] = FAMILIES
    expect(
      UPDOWN_SERIES.filter(({ series }) => !recorded.includes(series))
    ).toEqual([])
    expect(INDEX_IDS).toEqual(
      Object.fromEntries(UPDOWN_SERIES.map(({ coin }) => [coin.id, coin.index]))
    )
    expect(Object.keys(INDEX_IDS)).toEqual([...INDEX_COINS])
  })

  it("has a pair on both exchanges for every coin whose prices there are recorded", () => {
    for (const coin of COINS) {
      expect(KRAKEN_SYMBOLS[coin]).toBe(`${coin}/USD`)
      expect(BITSTAMP_PAIRS[coin]).toBe(`${coin.toLowerCase()}usd`)
    }
  })

  it("takes the family from a market or event ticker", () => {
    expect(familyOf("KXBTC15M-27JAN051215-15")).toBe("KXBTC15M")
    expect(familyOf("KXBTCD-27JAN0517-T104999.99")).toBe("KXBTCD")
    expect(familyOf("KXCRYPTOLEAD15M-27JAN051215")).toBe("KXCRYPTOLEAD15M")
    expect(familyOf("")).toBe("")
  })
})

describe("how far ahead a family is listed", () => {
  const HOUR = 3_600_000

  it("is eight days, and three hours for a ladder with new prices every hour", () => {
    const short = ["KXETHD", "KXSOLD", "KXGOLDH"]
    expect(ALL.filter((family) => horizonOf(family) !== 192 * HOUR)).toEqual(
      short
    )
    expect(ALL.filter(hasLonger)).toEqual(short)
    expect(horizonOf("KXETHD")).toBe(3 * HOUR)
  })

  it("records a contract of a day or a week in such a ladder in its last hour, and any other from its opening", () => {
    const T = Date.parse("2027-01-05T17:00:00Z")
    expect(recordedFrom("KXETHD", T, T + 2 * HOUR)).toBe(T)
    expect(recordedFrom("KXETHD", T, T + 25 * HOUR)).toBe(T + 24 * HOUR)
    expect(recordedFrom("KXSOLD", T, T + 169 * HOUR)).toBe(T + 168 * HOUR)
    expect(recordedFrom("KXETHD", null, T)).toBeNull()
    expect(recordedFrom("KXETHD", T, null)).toBe(T)
    expect(recordedFrom("KXBTCD", T, T + 169 * HOUR)).toBe(T)
    expect(recordedFrom("KXBTCD", T, T + 720 * HOUR)).toBe(T)
    // Monday's contracts on a stock index open on Friday.
    expect(recordedFrom("KXINXU", T, T + 87 * HOUR)).toBe(T)
  })

  it("does not take the Bitcoin ladder, which is recorded whole, for one that hardly trades", () => {
    expect(isLadder("KXETHD")).toBe(true)
    expect(isLadder("KXINXU")).toBe(true)
    expect(isLadder("KXBTCD")).toBe(false)
    expect(isLadder("KXGOLD15M")).toBe(false)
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
