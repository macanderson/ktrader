import { describe, expect, it } from "vitest"

import {
  DAY,
  dayAt,
  dayOf,
  fileName,
  HOUR,
  hourOf,
  hoursOf,
  hourStart,
  manifestName,
  nightlyName,
  parseName,
  readLine,
  REPORT,
  sealedUntil,
  sealedUntilOf,
  tickerOf,
  writeLine,
} from "./format"
import type { Line } from "./format"

const at = (text: string): number => Date.parse(text)

describe("lines", () => {
  it("writes one JSON object per line, with its kind first and both times", () => {
    const line: Line = {
      t: "delta",
      ts: 1_000,
      seenTs: 1_007,
      sentTs: 1_003,
      seq: 5,
      msg: { market_ticker: "KXBTC15M-X", delta_fp: "1.00" },
    }
    const text = writeLine(line)
    expect(text.startsWith('{"t":"delta","ts":1000,"seenTs":1007,')).toBe(true)
    expect(text.endsWith("\n")).toBe(true)
    expect(text.trimEnd()).not.toContain("\n")
    expect(readLine(text)).toEqual(line)
  })

  it("refuses text that is not a recorded line", () => {
    expect(() => readLine('{"seenTs":1}')).toThrow("not a recorded line")
    expect(() => readLine('{"t":"delta"}')).toThrow("not a recorded line")
    expect(() => readLine("null")).toThrow("not a recorded line")
    expect(() => readLine("{")).toThrow()
  })

  it("finds the market of a message under either name", () => {
    expect(tickerOf({ market_ticker: "A" })).toBe("A")
    expect(tickerOf({ ticker: "B" })).toBe("B")
    expect(tickerOf({ ticker: 5 })).toBeNull()
  })
})

describe("hours and days", () => {
  it("cuts time into UTC hours", () => {
    expect(hourOf(at("2026-12-28T15:59:59.999Z"))).toBe("2026-12-28T15")
    expect(hourOf(at("2026-12-28T16:00:00Z"))).toBe("2026-12-28T16")
    expect(hourStart("2026-12-28T15")).toBe(at("2026-12-28T15:00:00Z"))
    expect(dayOf("2026-12-28T15")).toBe("2026-12-28")
    expect(dayAt(at("2026-12-31T23:59:59Z"))).toBe("2026-12-31")
  })

  it("lists the 24 hours of a day in order", () => {
    const hours = hoursOf("2026-12-28")
    expect(hours).toHaveLength(24)
    expect(hours[0]).toBe("2026-12-28T00")
    expect(hours[23]).toBe("2026-12-28T23")
  })
})

describe("stored names", () => {
  it("names one file per stream and hour, inside its day", () => {
    expect(fileName("KXBTC15M", "2026-12-28T15")).toBe(
      "recordings/2026-12-28/2026-12-28T15.KXBTC15M.ndjson.gz"
    )
    expect(() => fileName("kx/..", "2026-12-28T15")).toThrow("not a stream")
    expect(() => fileName("KXBTCD", "2026-12-28")).toThrow("not an hour")
  })

  it("sorts by time when sorted by name", () => {
    const start = at("2026-12-30T21:00:00Z")
    const moments = Array.from({ length: 80 }, (_, i) => start + i * HOUR)
    const names = moments.flatMap((ts) =>
      ["SPOT", "KXBTC15M", "INDEX"].map((stream) => ({
        ts,
        name: fileName(stream, hourOf(ts)),
      }))
    )
    const byName = [...names].sort((a, b) => (a.name < b.name ? -1 : 1))
    expect(byName.map(({ ts }) => ts)).toEqual(
      [...names].sort((a, b) => a.ts - b.ts).map(({ ts }) => ts)
    )
    // Across a change of year as well.
    expect(byName[0]?.name).toContain("2026-12-30T21")
    expect(byName.at(-1)?.name).toContain("2027-01-03T04")
  })

  it("takes its own names apart and refuses all others", () => {
    expect(parseName(fileName("INDEX", "2026-12-28T03"))).toEqual({
      day: "2026-12-28",
      hour: "2026-12-28T03",
      stream: "INDEX",
    })
    expect(parseName(manifestName("2026-12-28"))).toEqual({
      day: "2026-12-28",
      hour: null,
      stream: null,
    })
    expect(
      parseName(nightlyName("2026-12-28", "KXBTCD.candles.ndjson.gz"))
    ).not.toBeNull()
    for (const name of [
      "recordings/2026-12-28/2026-12-29T03.INDEX.ndjson.gz",
      "recordings/2026-13-45/manifest.json",
      "recordings/2026-12-28/../secret",
      "recordings/2026-12-28/nightly/a/b",
      "other/2026-12-28/manifest.json",
    ])
      expect(parseName(name)).toBeNull()
  })
})

describe("the seal", () => {
  it("lasts until 28 days after the hour ended", () => {
    const hour = "2026-12-28T15"
    expect(sealedUntil(hour)).toBe(hourStart(hour) + HOUR + 28 * DAY)
    expect(sealedUntilOf(fileName("KXBTCD", hour))).toBe(sealedUntil(hour))
  })

  it("covers what the nightly check fetched for 28 days after the day", () => {
    expect(
      sealedUntilOf(nightlyName("2026-12-28", "KXBTCD.candles.ndjson.gz"))
    ).toBe(at("2026-12-29T00:00:00Z") + 28 * DAY)
  })

  it("never covers a manifest or the nightly report, which hold counts only", () => {
    expect(sealedUntilOf(manifestName("2026-12-28"))).toBe(0)
    expect(sealedUntilOf(nightlyName("2026-12-28", REPORT))).toBe(0)
  })

  it("knows no seal for a name the recorder did not make", () => {
    expect(sealedUntilOf("recordings/unsealed/1-x.json")).toBeNull()
  })
})
