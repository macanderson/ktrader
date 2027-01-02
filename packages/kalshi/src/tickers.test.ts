import { describe, expect, it } from "vitest"

import { upDownOf } from "./coins"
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
