import { newYork } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { heardOf, PACKAGE_SERIES, UPDOWN_SERIES, upDownOf } from "./coins"
import { ASSETS, KALSHI_SERIES } from "./series-rows"
import {
  closeOf,
  currentWindow,
  formatEvent,
  formatMarket,
  nextEvents,
  nextWindow,
  parseEvent,
  parseMarket,
  strikeInTicker,
  windowsAround,
} from "./tickers"

const at = (iso: string): number => Date.parse(iso)
const MINUTE = 60_000
const UP = { kind: "updown" } as const

describe("reading and writing tickers", () => {
  it.each([
    [
      "KXBTC15M-27JAN051530-30",
      "2027-01-05T20:30:00Z",
      { kind: "updown" },
      "KXBTC15M-27JAN051530",
    ],
    [
      "KXBTC15M-27JAN050000-00",
      "2027-01-05T05:00:00Z",
      { kind: "updown" },
      "KXBTC15M-27JAN050000",
    ],
    [
      "KXETH15M-27JAN051530-30",
      "2027-01-05T20:30:00Z",
      { kind: "updown" },
      "KXETH15M-27JAN051530",
    ],
    [
      "KXSOL15M-27JUL050945-45",
      "2027-07-05T13:45:00Z",
      { kind: "updown" },
      "KXSOL15M-27JUL050945",
    ],
    [
      "KXXRP15M-27JAN050000-00",
      "2027-01-05T05:00:00Z",
      { kind: "updown" },
      "KXXRP15M-27JAN050000",
    ],
    [
      "KXBTCD-27JUL0517-T60499.99",
      "2027-07-05T21:00:00Z",
      { kind: "above", floor: 60_499.99 },
      "KXBTCD-27JUL0517",
    ],
    [
      "KXBTC-27JAN0515-B50150",
      "2027-01-05T20:00:00Z",
      { kind: "range", middle: 50_150 },
      "KXBTC-27JAN0515",
    ],
    [
      "KXBTC-27JAN0515-T39200",
      "2027-01-05T20:00:00Z",
      { kind: "tail", edge: 39_200, end: "lower" },
      "KXBTC-27JAN0515",
    ],
    [
      "KXBTC-27JAN0515-T57799.99",
      "2027-01-05T20:00:00Z",
      { kind: "tail", edge: 57_799.99, end: "upper" },
      "KXBTC-27JAN0515",
    ],
  ])("understands %s", (ticker, close, strike, eventTicker) => {
    const market = parseMarket(ticker)
    expect(market).toMatchObject({ closeTs: at(close), strike, eventTicker })
    expect(market && formatMarket(market)).toBe(ticker)
  })

  it.each([
    ["a series that is not followed", "KXGOLD15M-27JAN051530-30"],
    ["another coin's hourly ladder", "KXETHD-27JAN0515-T3000"],
    ["an event without a contract", "KXBTC15M-27JAN051530"],
    ["a suffix that contradicts the time", "KXBTC15M-27JAN051530-45"],
    ["a time off the quarter hour", "KXBTC15M-27JAN051520-20"],
    ["another coin's time off the quarter hour", "KXSOL15M-27JAN051520-20"],
    ["another coin's contract without its minute", "KXETH15M-27JAN0515-00"],
    ["minutes on an hourly contract", "KXBTCD-27JAN051530-T50000"],
    ["an H before the hour of Bitcoin's ladder", "KXBTCD-27JAN05H15-T50000"],
    ["an H before the time of a window", "KXBTC15M-27JAN05H1530-30"],
    ["a missing strike", "KXBTCD-27JAN0515-T"],
    ["a bucket in the wrong series", "KXBTCD-27JAN0515-B50150"],
    ["a day that does not exist", "KXBTC-27FEB3015-B50150"],
    ["a month that does not exist", "KXBTC-27XXX0515-B50150"],
    ["an hour that does not exist", "KXBTC-27JAN0524-B50150"],
    ["lower case", "kxbtc-27jan0515-b50150"],
    ["nothing", ""],
  ])("refuses %s", (_, ticker) => {
    expect(parseMarket(ticker)).toBeNull()
  })

  it("tells the two passes through 1 AM apart when the clocks go back", () => {
    const first = at("2027-11-07T05:30:00Z")
    const second = at("2027-11-07T06:30:00Z")
    expect(formatEvent("KXBTC15M", first)).toBe("KXBTC15M-27NOV070130")
    expect(formatEvent("KXBTC15M", second)).toBe("KXBTC15M-27NOV070130EST")
    expect(parseEvent("KXBTC15M-27NOV070130")?.closeTs).toBe(first)
    expect(parseEvent("KXBTC15M-27NOV070130EST")?.closeTs).toBe(second)
    // The suffix means nothing on any other day.
    expect(parseEvent("KXBTC15M-27NOV080130EST")).toBeNull()
  })

  it("has no contract in the hour that is skipped in spring", () => {
    expect(parseEvent("KXBTC15M-27MAR140215")).toBeNull()
    expect(formatEvent("KXBTC15M", at("2027-03-14T07:15:00Z"))).toBe(
      "KXBTC15M-27MAR140315"
    )
  })

  it("gives every quarter hour of a year its own ticker and reads it back", () => {
    const seen = new Set<string>()
    const from = at("2027-01-01T00:00:00Z")
    const quarters = 365 * 24 * 4
    for (let i = 0; i < quarters; i++) {
      const closeTs = from + i * 15 * MINUTE
      const event = formatEvent("KXBTC15M", closeTs)
      seen.add(event)
      if (parseEvent(event)?.closeTs !== closeTs)
        throw new Error(`${event} does not lead back to ${closeTs}`)
    }
    expect(seen.size).toBe(quarters)
  })

  it("will not name a contract that closes at an odd moment", () => {
    expect(() => formatEvent("KXBTC15M", at("2027-01-05T20:31:00Z"))).toThrow(
      RangeError
    )
    expect(() => formatEvent("KXBTCD", at("2027-01-05T20:30:00Z"))).toThrow(
      RangeError
    )
    expect(() => formatEvent("KXXRP15M", at("2027-01-05T20:40:00Z"))).toThrow(
      RangeError
    )
  })

  it("names the hourly event of a series it does not follow, for the chart of a coin's index", () => {
    expect(formatEvent("KXETHD", at("2027-01-05T20:00:00Z"))).toBe(
      "KXETHD-27JAN0515"
    )
    expect(() => formatEvent("KXETHD", at("2027-01-05T20:15:00Z"))).toThrow(
      RangeError
    )
  })
})

/** The names that Kalshi gave these markets, and when they closed: read from `GET /markets`. */
const EURO_HOUR = [
  ["KXEURUSD15M-26DEC021215-30", "2026-12-02T17:15:00Z"],
  ["KXEURUSD15M-26DEC021230-30", "2026-12-02T17:30:00Z"],
  ["KXEURUSD15M-26DEC021245-30", "2026-12-02T17:45:00Z"],
  ["KXEURUSD15M-26DEC021300-30", "2026-12-02T18:00:00Z"],
] as const

describe("a currency, whose tickers all end in -30", () => {
  const euro = heardOf("KXEURUSD15M")
  if (!euro) throw new Error("KXEURUSD15M is not followed")

  it.each(EURO_HOUR)("understands and names %s", (ticker, close) => {
    const market = parseMarket(ticker)
    expect(market).toEqual({
      ...{ series: "KXEURUSD15M", ticker, closeTs: at(close) },
      ...{ eventTicker: ticker.slice(0, -3), strike: { kind: "updown" } },
    })
    expect(market && formatMarket(market)).toBe(ticker)
  })

  it("has all four contracts of an hour in its timetable", () => {
    for (const [ticker, close] of EURO_HOUR) {
      const closeTs = at(close)
      expect(currentWindow(closeTs - 1, euro)?.ticker).toBe(ticker)
      expect(nextWindow(closeTs - 16 * MINUTE, euro).ticker).toBe(ticker)
    }
    const from = at(EURO_HOUR[0][1]) - 15 * MINUTE
    const around = windowsAround(from, 46 * MINUTE, 0, euro)
    expect(around.map(({ ticker }) => ticker)).toEqual(
      EURO_HOUR.map(([ticker]) => ticker)
    )
  })

  it("is so for every pair that a bot can follow", () => {
    for (const { series } of PACKAGE_SERIES)
      for (const [euroTicker, close] of EURO_HOUR) {
        const ticker = euroTicker.replace("KXEURUSD15M", series)
        const name = { series, closeTs: at(close), strike: UP }
        expect(formatMarket(name)).toBe(ticker)
        expect(parseMarket(ticker)).toMatchObject(name)
      }
  })

  it("is read by the time in its event, whatever two digits follow", () => {
    expect(parseMarket("KXEURUSD15M-26DEC021245-45")?.closeTs).toBe(
      at("2026-12-02T17:45:00Z")
    )
    for (const wrong of ["1245-3", "1245-300", "1245-T1", "1245-", "1250-30"])
      expect(parseMarket(`KXEURUSD15M-26DEC02${wrong}`)).toBeNull()
  })
})

/**
 * What a running bot trades keeps its names. `nameBefore` is how every up-or-down ticker was
 * made and read before currencies got an end of their own.
 */
describe("every series but the currencies", () => {
  const two = (value: number): string => String(value).padStart(2, "0")
  const nameBefore = (series: string, closeTs: number): string => {
    const { year, month, day, hour, minute } = newYork(closeTs)
    const name = "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split(" ")
    const date = `${year % 100}${name[month - 1] ?? ""}${two(day)}`
    return `${series}-${date}${two(hour)}${two(minute)}-${two(minute)}`
  }
  /** Every close of Wednesday, 2 December 2026, in New York. */
  const CLOSES = Array.from(
    { length: 96 },
    (_, n) => at("2026-12-02T05:15:00Z") + n * 15 * MINUTE
  )

  it.each(UPDOWN_SERIES.map(({ series }) => series))(
    "names and reads %s as before, over a day",
    (series) => {
      for (const closeTs of CLOSES) {
        const ticker = nameBefore(series, closeTs)
        expect(formatMarket({ series, closeTs, strike: UP })).toBe(ticker)
        expect(parseMarket(ticker)).toMatchObject({ ticker, closeTs })
        const of = upDownOf(series) ?? undefined
        expect(currentWindow(closeTs - 1, of)?.ticker).toBe(ticker)
        const read = ["00", "15", "30", "45"].filter(
          (end) => parseMarket(ticker.slice(0, -2) + end) !== null
        )
        expect(read).toEqual([ticker.slice(-2)])
      }
    }
  )

  it.each([
    ["KXBTCD", { kind: "above", floor: 50_199.99 }, "T50199.99"],
    ["KXBTC", { kind: "range", middle: 50_150 }, "B50150"],
  ] as const)(
    "names and reads %s as before, over a day",
    (series, strike, end) => {
      for (const closeTs of CLOSES.filter((ts) => ts % (60 * MINUTE) === 0)) {
        const ticker = `${nameBefore(series, closeTs).slice(0, -5)}-${end}`
        expect(formatMarket({ series, closeTs, strike })).toBe(ticker)
        expect(parseMarket(ticker)).toMatchObject({ ticker, closeTs, strike })
      }
    }
  )

  it("reads of a metal, an index, oil and a rate the close alone, as before", () => {
    const assets = new Set(ASSETS.map(({ id }) => id))
    const rows = KALSHI_SERIES.filter(
      ({ asset, kind }) => assets.has(asset) && kind === "updown"
    )
    expect(rows.length).toBeGreaterThan(0)
    for (const { series } of rows)
      for (const closeTs of CLOSES) {
        const ticker = nameBefore(series, closeTs)
        expect(closeOf(ticker)).toBe(closeTs)
        expect(parseMarket(ticker)).toBeNull()
      }
  })
})

describe("strikeInTicker", () => {
  it("is the level of an hourly contract, which pays only above it", () => {
    expect(strikeInTicker("KXBTCD-26DEC2715-T50199.99")).toEqual({
      floor: 50_199.99,
      cap: null,
      floorInclusive: false,
    })
  })

  it("is nothing where the ticker names no edge", () => {
    expect(strikeInTicker("KXBTC15M-26DEC271530-30")).toBeNull()
    expect(strikeInTicker("KXBTC-26DEC2715-B50150")).toBeNull()
    expect(strikeInTicker("KXBTC-26DEC2715-T39200")).toBeNull()
    expect(strikeInTicker("SOMETHING-ELSE")).toBeNull()
  })
})

describe("closeOf", () => {
  it.each([
    ["a followed contract", "KXSOL15M-27JAN051530-30", "2027-01-05T20:30:00Z"],
    ["an hourly rung", "KXBTCD-27JAN0515-T50199.99", "2027-01-05T20:00:00Z"],
    ["an event", "KXBTC15M-27JAN051530", "2027-01-05T20:30:00Z"],
    // None of the others is followed here. Whoever holds an order there still has to know when it is over.
    [
      "a series that is not followed",
      "KXLTC15M-27JAN051530-30",
      "2027-01-05T20:30:00Z",
    ],
    [
      "a five-minute contract",
      "KXBTC5M-27JAN051510-10",
      "2027-01-05T20:10:00Z",
    ],
    [
      "another coin's hourly rung",
      "KXETHD-27JUL0517-T3000",
      "2027-07-05T21:00:00Z",
    ],
    ["the second 1 AM", "KXLTC15M-27NOV070130EST-30", "2027-11-07T06:30:00Z"],
    [
      "an H before the hour",
      "KXINXU-27JAN05H1600-T6899.9999",
      "2027-01-05T21:00:00Z",
    ],
    ["an event with that H", "KXINXU-27JUL06H1000", "2027-07-06T14:00:00Z"],
  ])("reads the close of %s off its ticker", (_, ticker, close) => {
    expect(closeOf(ticker)).toBe(at(close))
  })

  it.each([
    ["a ticker with a day and no time", "KXHIGHNY-27JAN05-B53.5"],
    ["a day that does not exist", "KXLTC15M-27FEB301530-30"],
    ["an hour that does not exist", "KXLTC15M-27JAN052430-30"],
    ["a series alone", "KXBTC15M"],
    ["nothing", ""],
  ])("knows no close for %s", (_, ticker) => {
    expect(closeOf(ticker)).toBeNull()
  })
})

describe("the 15-minute timetable", () => {
  it("changes over exactly on the quarter hour", () => {
    const change = at("2027-01-05T20:30:00Z")
    expect(currentWindow(change - 1)?.ticker).toBe("KXBTC15M-27JAN051530-30")
    expect(currentWindow(change)).toEqual({
      ticker: "KXBTC15M-27JAN051545-45",
      eventTicker: "KXBTC15M-27JAN051545",
      openTs: change,
      closeTs: change + 15 * MINUTE,
    })
    expect(nextWindow(change - 1).openTs).toBe(change)
  })

  // Thursday, January 7, 2027. 3 AM in New York is 8 AM UTC.
  it("knows nothing trades during the weekly maintenance", () => {
    const start = at("2027-01-07T08:00:00Z")
    const end = at("2027-01-07T10:00:00Z")
    expect(currentWindow(start - 1)?.ticker).toBe("KXBTC15M-27JAN070300-00")
    expect(currentWindow(start)).toBeNull()
    expect(currentWindow(end - 1)).toBeNull()
    expect(currentWindow(end)?.ticker).toBe("KXBTC15M-27JAN070515-15")
    expect(nextWindow(start - 1).openTs).toBe(end)
    expect(nextWindow(end - 1).openTs).toBe(end)
    const middle = (start + end) / 2
    expect(windowsAround(middle, 60_000, 60_000)).toEqual([])
    expect(
      windowsAround(end - 1, 60_000, 60_000).map(({ openTs }) => openTs)
    ).toEqual([end])
    // Only on Thursdays.
    expect(currentWindow(start + 24 * 60 * MINUTE)).not.toBeNull()
  })

  it("follows the next contract before it opens and the last one after it closed", () => {
    const change = at("2027-01-05T20:30:00Z")
    const tickers = (now: number): string[] =>
      windowsAround(now, 60_000, 30_000).map((window) =>
        window.ticker.slice(-2)
      )
    expect(tickers(change - 60_001)).toEqual(["30"])
    expect(tickers(change - 60_000)).toEqual(["30", "45"])
    expect(tickers(change)).toEqual(["30", "45"])
    expect(tickers(change + 29_999)).toEqual(["30", "45"])
    expect(tickers(change + 30_000)).toEqual(["45"])
  })

  it("keeps the same timetable for the contracts of another coin", () => {
    const ether = upDownOf("KXETH15M")
    if (!ether) throw new Error("KXETH15M is not followed")
    const change = at("2027-01-05T20:30:00Z")
    expect(currentWindow(change, ether)).toEqual({
      ticker: "KXETH15M-27JAN051545-45",
      eventTicker: "KXETH15M-27JAN051545",
      openTs: change,
      closeTs: change + 15 * MINUTE,
    })
    expect(nextWindow(change - 1, ether).ticker).toBe("KXETH15M-27JAN051545-45")
    expect(
      windowsAround(change, 60_000, 30_000, ether).map(({ ticker }) => ticker)
    ).toEqual(["KXETH15M-27JAN051530-30", "KXETH15M-27JAN051545-45"])
    // Thursday, January 7, 2027: the weekly maintenance.
    expect(currentWindow(at("2027-01-07T09:00:00Z"), ether)).toBeNull()
  })
})

describe("the hourly timetable", () => {
  /** What trades at this moment. The longest events trade for a week and an hour, so eight days of them are enough. */
  const trading = (series: "KXBTCD" | "KXBTC", now: number) =>
    nextEvents(series, now, 8 * 24).filter((event) => event.openTs <= now)

  it("lists the hour, the day and the week that are open together", () => {
    // Tuesday, January 5, 2027, 3:20 PM in New York.
    const now = at("2027-01-05T20:20:00Z")
    expect(trading("KXBTCD", now)).toEqual([
      {
        series: "KXBTCD",
        eventTicker: "KXBTCD-27JAN0516",
        length: "hour",
        openTs: at("2027-01-05T20:00:00Z"),
        closeTs: at("2027-01-05T21:00:00Z"),
        spacing: 100,
      },
      {
        series: "KXBTCD",
        eventTicker: "KXBTCD-27JAN0517",
        length: "day",
        openTs: at("2027-01-04T21:00:00Z"),
        closeTs: at("2027-01-05T22:00:00Z"),
        spacing: 250,
      },
      {
        series: "KXBTCD",
        eventTicker: "KXBTCD-27JAN0817",
        length: "week",
        openTs: at("2027-01-01T21:00:00Z"),
        closeTs: at("2027-01-08T22:00:00Z"),
        spacing: 500,
      },
    ])
  })

  it("opens on the hour", () => {
    const opening = at("2027-01-05T19:00:00Z")
    const tickers = (now: number): string[] =>
      trading("KXBTC", now).map((event) => event.eventTicker)
    expect(tickers(opening - 1)[0]).toBe("KXBTC-27JAN0514")
    expect(tickers(opening)[0]).toBe("KXBTC-27JAN0515")
  })

  it("names what closes next, open or not", () => {
    const now = at("2027-01-05T20:20:00Z")
    expect(
      nextEvents("KXBTC", now, 3).map((event) => [
        event.eventTicker,
        event.openTs <= now,
      ])
    ).toEqual([
      ["KXBTC-27JAN0516", true],
      ["KXBTC-27JAN0517", true],
      ["KXBTC-27JAN0518", false],
    ])
    // On the hour, the event that just closed is gone.
    expect(
      nextEvents("KXBTC", at("2027-01-05T21:00:00Z"), 1)[0]?.eventTicker
    ).toBe("KXBTC-27JAN0517")
  })

  it("skips the four closes around the weekly maintenance", () => {
    // Thursday, January 7, 2027, 12:30 AM in New York.
    const events = nextEvents("KXBTCD", at("2027-01-07T05:30:00Z"), 3)
    expect(events.map((event) => event.eventTicker)).toEqual([
      "KXBTCD-27JAN0701",
      "KXBTCD-27JAN0706",
      "KXBTCD-27JAN0707",
    ])
  })

  it("opens the day's event at 4 PM on the clock even when the clocks change", () => {
    // The clocks go back in the night to Sunday, November 7, 2027.
    const sunday = nextEvents("KXBTCD", at("2027-11-07T21:30:00Z"), 1)[0]
    expect(sunday).toMatchObject({
      eventTicker: "KXBTCD-27NOV0717",
      length: "day",
      openTs: at("2027-11-06T20:00:00Z"),
      closeTs: at("2027-11-07T22:00:00Z"),
    })
  })
})
