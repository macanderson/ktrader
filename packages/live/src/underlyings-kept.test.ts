import type { UnderlyingChart } from "@ktrader/kalshi/underlying-charts"
import {
  UNDERLYING_CHARTS,
  underlyingChartOf,
} from "@ktrader/kalshi/underlying-charts"
import { describe, expect, it } from "vitest"

import { blobLike } from "./jobs/testing/market"
import {
  firstDayOf,
  hasAllOf,
  calendarNews,
  lateUnderlyings,
  readUnderlyingsKept,
  saveUnderlyingsKept,
} from "./underlyings-kept"
import type { KeptUnderlying, WayBack } from "./underlyings-kept"

const HOUR = 3_600_000
const utc = (month: number, day: number, hour = 0, minute = 0): number =>
  Date.UTC(2026, month - 1, day, hour, minute)

const rowOf = (id: string): UnderlyingChart => {
  const row = underlyingChartOf(id)
  if (!row) throw new Error(`No row ${id}`)
  return row
}

const wayBack = (from: string, isOver = false): WayBack => ({
  from,
  missed: isOver ? [from] : [],
  isOver,
})
const keptWith = (changes: Partial<KeptUnderlying>): KeptUnderlying => ({
  to: "2026-12-29",
  open: {},
  again: {},
  failed: {},
  empty: [],
  seconds: wayBack("2026-12-14"),
  minutes: wayBack("2026-12-14"),
  firstTs: utc(12, 14),
  newestTs: utc(12, 29),
  ...changes,
})

it("comes back as it was saved, and is empty before", async () => {
  const store = blobLike()
  expect(await readUnderlyingsKept(store)).toEqual({ pausedUntil: 0, kept: {} })
  const state = {
    pausedUntil: 5,
    kept: { GOLD: keptWith({ again: { "KXGOLDD-26DEC2917": 7 } }) },
  }
  await saveUnderlyingsKept(store, state)
  expect(await readUnderlyingsKept(store)).toEqual(state)
})

describe("how far it has come", () => {
  const GOLD = rowOf("GOLD")

  it("goes by the older one of the two kinds of charts", () => {
    const own = keptWith({
      seconds: wayBack("2026-10-01"),
      minutes: wayBack("2026-08-03"),
    })
    expect(firstDayOf(GOLD, own)).toBe("2026-08-03")
  })

  it("has all once both are over and the days without a chart were asked for a second time", () => {
    const over = keptWith({
      seconds: wayBack("2026-10-01", true),
      minutes: wayBack("2026-08-03", true),
    })
    expect(hasAllOf(GOLD, over)).toBe(true)
    expect(hasAllOf(GOLD, { ...over, open: { "2026-10-01": 5 } })).toBe(false)
    expect(hasAllOf(GOLD, { ...over, seconds: wayBack("2026-10-01") })).toBe(
      false
    )
  })

  it("does not wait for seconds that Kalshi does not draw", () => {
    const own = keptWith({
      seconds: wayBack("2026-12-29"),
      minutes: wayBack("2026-08-03", true),
    })
    expect(hasAllOf(rowOf("USDCHF"), own)).toBe(true)
    expect(firstDayOf(rowOf("USDCHF"), own)).toBe("2026-08-03")
  })
})

describe("lateUnderlyings", () => {
  const isLate = (
    id: string,
    now: number,
    changes: Partial<KeptUnderlying>
  ): boolean =>
    lateUnderlyings(
      { pausedUntil: 0, kept: { [id]: keptWith(changes) } },
      [rowOf(id)],
      now
    ).length === 1

  it("names one whose newest value is more than five hours old while it trades", () => {
    const newestTs = utc(12, 29, 10)
    expect(isLate("GOLD", newestTs + 5 * HOUR, { newestTs })).toBe(false)
    expect(isLate("GOLD", newestTs + 5 * HOUR + 1, { newestTs })).toBe(true)
  })

  it("does not count the night, the weekend and a holiday", () => {
    // Christmas Eve, 1 PM in New York, to the Monday after at 2 PM.
    const newestTs = utc(12, 24, 18)
    expect(isLate("INX", utc(12, 28, 19), { newestTs })).toBe(false)
    expect(isLate("INX", utc(12, 28, 20), { newestTs })).toBe(true)
  })

  // What the live app said on that day: the yuan counted as open up to 5 PM in New York on
  // the eve, as if it kept the hours of the other currencies.
  it("names nothing on New Year's Day whose market is shut, and what is missing once it is open again", () => {
    const at2027 = (day: number, hour: number, minute = 0): number =>
      Date.UTC(2027, 0, day, hour, minute)
    const newestTs = utc(12, 31, 15, 30)
    expect(isLate("USDCNY", at2027(1, 3, 25), { newestTs })).toBe(false)
    // Shanghai opens on Monday the 4th at 9:30 AM, which is 1:30 in UTC.
    expect(isLate("USDCNY", at2027(4, 1, 30), { newestTs })).toBe(false)
    expect(isLate("USDCNY", at2027(4, 6), { newestTs })).toBe(true)

    // Everything that closed on the eve, with the last price it made then.
    const closes: [id: string, newestTs: number, open: number][] = [
      ["GOLD", utc(12, 31, 22), at2027(4, 5)],
      ["US10Y", utc(12, 31, 19), at2027(4, 13)],
      ["INX", utc(12, 31, 21), at2027(4, 20)],
      ["EURUSD", utc(12, 31, 22), at2027(4, 4)],
      ["USDBRL", utc(12, 30, 22), at2027(5, 20)],
      ["TTF", utc(12, 31, 20), at2027(5, 23)],
    ]
    for (const [id, last, open] of closes) {
      for (const hour of [3, 12, 23])
        expect(isLate(id, at2027(1, hour), { newestTs: last }), id).toBe(false)
      expect(isLate(id, open, { newestTs: last }), id).toBe(true)
    }
    // Oil trades through the holiday, so there a price is missing on the day itself.
    expect(isLate("WTI", at2027(1, 12), { newestTs: utc(12, 31, 22) })).toBe(
      true
    )
  })

  it("gives charts of a day or a week the time that they cover on top", () => {
    const newestTs = utc(12, 28, 22)
    // Just before the next chart comes it is a day old.
    expect(isLate("USDCHF", utc(12, 29, 22), { newestTs })).toBe(false)
    expect(isLate("USDCHF", utc(12, 30, 4), { newestTs })).toBe(true)
    const friday = utc(12, 18, 22)
    expect(isLate("USDSEK", utc(12, 24, 21), { newestTs: friday })).toBe(false)
  })

  it("names one of which nothing is saved only once Kalshi has nothing older", () => {
    const now = utc(12, 29, 20)
    const nothing = {
      newestTs: null,
      firstTs: null,
      seconds: wayBack("2026-12-14", true),
      minutes: wayBack("2026-12-14", true),
    }
    expect(isLate("GOLD", now, nothing)).toBe(true)
    // The first charts are on their way, or one of the last days is asked for once more.
    const seconds = wayBack("2026-12-29")
    expect(isLate("GOLD", now, { ...nothing, seconds })).toBe(false)
    const open = { "2026-12-14": now + HOUR }
    expect(isLate("GOLD", now, { ...nothing, open })).toBe(false)
  })

  it("names one without a value when Kalshi has an error for two of its events", () => {
    const now = utc(12, 29, 20)
    const nothing = {
      newestTs: null,
      firstTs: null,
      seconds: wayBack("2026-12-29"),
      minutes: wayBack("2026-12-29"),
    }
    const one = { "KXGOLD15M-26DEC291100": now + HOUR }
    const two = { ...one, "KXGOLD15M-26DEC291000": now + HOUR }
    expect(isLate("GOLD", now, { ...nothing, failed: one })).toBe(false)
    expect(isLate("GOLD", now, { ...nothing, failed: two })).toBe(true)
    // With a value it goes by the age of that.
    expect(isLate("GOLD", now, { newestTs: now, failed: two })).toBe(false)
  })

  it("names every one while the job has saved no state, as when it never got its turn", () => {
    expect(
      lateUnderlyings(
        { pausedUntil: 0, kept: {} },
        UNDERLYING_CHARTS,
        utc(12, 29, 20)
      )
    ).toEqual(UNDERLYING_CHARTS.map((row) => ({ row, newestTs: null })))
  })
})

describe("calendarNews", () => {
  const rows = [rowOf("GOLD"), rowOf("INX"), rowOf("NDQ"), rowOf("WTI")]
  const idsOn = (month: number, day: number): string[] =>
    calendarNews(rows, Date.UTC(2027, month - 1, day, 12)).map(({ id }) => id)

  it("names prices whose holidays are not known for the next two weeks, once for each day on which they end", () => {
    // Two weeks before Labor Day, when COMEX has settled its hours.
    expect(idsOn(8, 22)).toEqual([])
    expect(idsOn(8, 23)).toEqual(["underlying-calendar-2027-09-05-1"])
    const both = calendarNews(rows.slice(1), Date.UTC(2027, 11, 18))
    expect(both).toHaveLength(1)
    expect(both[0]?.text).toContain("S&P 500 (INX)")
    expect(both[0]?.text).toContain("Nasdaq 100 (NDQ)")
  })

  it("has another id each week until the dates are there, as one id is mailed once", () => {
    expect(idsOn(8, 29)).toEqual(idsOn(8, 23))
    expect(idsOn(8, 30)).toEqual(["underlying-calendar-2027-09-05-2"])
    // Also after the calendar has ended.
    expect(idsOn(9, 6)).toEqual(["underlying-calendar-2027-09-05-3"])
  })
})

describe("lateUnderlyings on the days that London takes off alone", () => {
  it("does not call a US yield late before its charts begin at 8 AM, and does when they stay away", () => {
    const ids = ["US2Y", "US5Y", "US7Y", "US10Y", "US30Y"]
    // 7:35 AM in New York, and the newest price is the last one of the trading day before.
    const mornings: [now: number, newestTs: number][] = [
      [Date.UTC(2026, 11, 28, 12, 35), utc(12, 24, 19)],
      [Date.UTC(2027, 11, 27, 12, 35), Date.UTC(2027, 11, 23, 19)],
      [Date.UTC(2027, 11, 28, 12, 35), Date.UTC(2027, 11, 27, 22)],
    ]
    const late = (now: number, newestTs: number): string[] =>
      lateUnderlyings(
        {
          pausedUntil: 0,
          kept: Object.fromEntries(
            ids.map((id) => [id, keptWith({ newestTs })])
          ),
        },
        ids.map(rowOf),
        now
      ).map(({ row }) => row.id)
    for (const [now, newestTs] of mornings) {
      expect(late(now, newestTs)).toEqual([])
      expect(late(now + 12 * HOUR, newestTs)).toContain("US10Y")
    }
  })
})
