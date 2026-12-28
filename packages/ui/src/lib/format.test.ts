import { describe, expect, it } from "vitest"

import * as f from "@ktrader/ui/lib/format"

const utc = (text: string) => Date.parse(text)

describe("prices", () => {
  it.each([
    [5500, "55¢"],
    [40, "0.4¢"],
    [9950, "99.5¢"],
    [5555, "55.55¢"],
    [0, "0¢"],
    [10_000, "100¢"],
  ])("%i is %s", (price, text) => expect(f.cents(price)).toBe(text))

  it("rounds an average to the decimals asked for", () => {
    expect(f.cents(5533.3333, 1)).toBe("55.3¢")
    expect(f.cents(5500, 1)).toBe("55.0¢")
  })

  it.each([
    [620, "+6.2¢"],
    [-151, "\u22121.5¢"],
    [0, "0.0¢"],
    [4, "0.0¢"],
    [-4, "0.0¢"],
    [-1210, "\u221212.1¢"],
  ])("an edge of %d is %s", (edge, text) =>
    expect(f.signedCents(edge)).toBe(text)
  )
})

it("gives a bare number the same signs", () => {
  expect(f.decimal(1.96, 1)).toBe("2.0")
  expect(f.decimal(-15.149, 1)).toBe("\u221215.1")
  expect(f.signedDecimal(0.0123, 4)).toBe("+0.0123")
  expect(f.signedDecimal(-0.0123, 4)).toBe("\u22120.0123")
  expect(f.signedDecimal(-0.00004, 4)).toBe("0.0000")
})

describe("odds", () => {
  it.each([
    [0.63, "63%"],
    [0.078, "7.8%"],
    [0.988, "98.8%"],
    [0.0996, "10%"],
    [0.1, "10%"],
    [0.9, "90%"],
    [0.9004, "90%"],
    [0.9006, "90.1%"],
    [0.5049, "50%"],
  ])("%d is %s", (p, text) => expect(f.odds(p)).toBe(text))

  it("never rounds an open question to certainty", () => {
    expect(f.odds(0.0002)).toBe("<0.1%")
    expect(f.odds(0.9998)).toBe(">99.9%")
    expect(f.odds(0)).toBe("0%")
    expect(f.odds(1)).toBe("100%")
  })
})

describe("money", () => {
  it.each([
    [1_234_567_890, "$1,234.57"],
    [-3_000_000, "\u2212$3.00"],
    [0, "$0.00"],
    [-1_000, "$0.00"],
  ])("%d micros is %s", (micros, text) => expect(f.dollars(micros)).toBe(text))

  it("puts the sign before the dollar", () => {
    expect(f.signedDollars(9_910_000)).toBe("+$9.91")
    expect(f.signedDollars(-9_910_000)).toBe("\u2212$9.91")
    expect(f.signedDollars(0)).toBe("$0.00")
  })

  it.each([
    [980, "980"],
    [999.4, "999"],
    [999.6, "1.00K"],
    [6420, "6.42K"],
    [9994, "9.99K"],
    [9996, "10.0K"],
    [53_300, "53.3K"],
    [999_940, "999.9K"],
    [999_960, "1.00M"],
    [1_250_000, "1.25M"],
    [-1480, "\u22121.48K"],
    [0, "0"],
  ])("%d is %s for short", (value, text) => expect(f.compact(value)).toBe(text))

  it("shortens dollars with the sign outside", () => {
    expect(f.compactDollars(53_300_000_000)).toBe("$53.3K")
    expect(f.signedCompactDollars(20_000_000_000)).toBe("+$20.0K")
    expect(f.signedCompactDollars(-1_480_000_000)).toBe("\u2212$1.48K")
    expect(f.signedCompactDollars(0)).toBe("$0")
  })

  it("does not turn a few cents into nothing", () => {
    expect(f.compactDollars(5_000)).toBe("<$1")
    expect(f.compactDollars(499_999)).toBe("<$1")
    expect(f.compactDollars(500_000)).toBe("$1")
    expect(f.compactDollars(0)).toBe("$0")
  })
})

describe("sizes and shares", () => {
  it("counts whole contracts and shows fractions only when there are any", () => {
    expect(f.contracts(16_000)).toBe("160")
    expect(f.contracts(1_200_000)).toBe("12,000")
    expect(f.contracts(50)).toBe("0.5")
    expect(f.contracts(-5400)).toBe("\u221254")
  })

  it.each([
    [1, "<0.1"],
    [10, "0.1"],
    [855, "8.6"],
    [300, "3"],
    [994, "9.9"],
    [996, "10"],
    [2139, "21"],
    [277_777, "2,778"],
  ])("rounds an order of %d hundredths to %s", (qty, text) =>
    expect(f.roughContracts(qty)).toBe(text)
  )

  it("formats shares", () => {
    expect(f.percent(0.8249)).toBe("82%")
    expect(f.percent(0.018, 1)).toBe("1.8%")
  })
})

describe("Bitcoin", () => {
  it("formats the index and its distance", () => {
    expect(f.bitcoin(50_113.42)).toBe("$50,113.42")
    expect(f.signedBitcoin(38.2)).toBe("+$38.20")
    expect(f.signedBitcoin(-0.004)).toBe("$0.00")
  })

  it("names a ladder level the way Kalshi does", () => {
    expect(f.strike(50_299.99)).toBe("$50,300")
    expect(f.strike(50_300)).toBe("$50,300")
    expect(f.strike(50_075.22)).toBe("$50,075.22")
  })
})

describe("time left", () => {
  it.each([
    [402_000, "06:42"],
    [401_001, "06:42"],
    [1, "00:01"],
    [0, "00:00"],
    [-5_000, "00:00"],
    [3_600_000, "1:00:00"],
    [3_599_999, "1:00:00"],
    [3_598_500, "59:59"],
    [90_061_000, "25:01:01"],
  ])("%d ms is %s", (ms, text) => expect(f.countdown(ms)).toBe(text))

  it("says it in words", () => {
    expect(f.spokenDuration(402_000)).toBe("6 minutes 42 seconds")
    expect(f.spokenDuration(60_000)).toBe("1 minute")
    expect(f.spokenDuration(3_661_000)).toBe("1 hour 1 minute 1 second")
    expect(f.spokenDuration(0)).toBe("0 seconds")
  })

  it("rounds ages down and delays to the nearest", () => {
    expect(f.ago(1_900)).toBe("just now")
    expect(f.ago(59_999)).toBe("59 s ago")
    expect(f.ago(60_000)).toBe("1 min ago")
    expect(f.ago(7_300_000)).toBe("2 h ago")
    expect(f.ago(90_000_000)).toBe("1 day ago")
    expect(f.delay(38.4)).toBe("38 ms")
    expect(f.delay(999.7)).toBe("1.0 s")
    expect(f.delay(1_440)).toBe("1.4 s")
    expect(f.delay(12_300)).toBe("12 s")
  })
})

describe("New York time", () => {
  it("follows the wall clock in winter and summer", () => {
    expect(f.timeOfDay(utc("2026-12-27T19:30:00Z"))).toBe("2:30 PM")
    expect(f.timeOfDay(utc("2026-07-01T18:30:00Z"))).toBe("2:30 PM")
    expect(f.timeWithSeconds(utc("2026-12-27T19:23:18Z"))).toBe("2:23:18 PM")
  })

  it("calls midnight and noon twelve", () => {
    expect(f.timeOfDay(utc("2026-12-27T05:05:00Z"))).toBe("12:05 AM")
    expect(f.hourOfDay(utc("2026-12-27T17:00:00Z"))).toBe("12 PM")
    expect(f.hourOfDay(utc("2026-12-27T17:15:00Z"))).toBe("12:15 PM")
  })

  it("names the half of the day once when both ends share it", () => {
    const at = (text: string) => utc(`2026-12-27T${text}Z`)
    expect(f.timeRange(at("19:15:00"), at("19:30:00"))).toBe("2:15 – 2:30 PM")
    expect(f.timeRange(at("16:45:00"), at("17:00:00"))).toBe(
      "11:45 AM – 12:00 PM"
    )
  })

  it("uses the New York date, not the UTC one", () => {
    expect(f.dayOfYear(utc("2026-12-28T03:00:00Z"))).toBe("Dec 27")
  })

  it("takes the year from New York as well", () => {
    expect(f.fullDate(utc("2027-01-01T04:59:00Z"))).toBe("Dec 31, 2026")
    expect(f.fullDate(utc("2027-01-01T05:00:00Z"))).toBe("Jan 1, 2027")
  })
})
