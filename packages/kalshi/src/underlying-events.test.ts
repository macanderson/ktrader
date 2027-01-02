import { tradingHoursProblem } from "@ktrader/core/trading-hours"
import { describe, expect, it } from "vitest"

import { COINS } from "./coins"
import { ASSETS, KALSHI_SERIES } from "./series-rows"
import {
  calendarProblem,
  UNDERLYING_CHARTS,
  underlyingChartOf,
} from "./underlying-charts"
import type { UnderlyingChart } from "./underlying-charts"
import {
  chartEventsOf,
  readUnderlyingChart,
  runningEventOf,
} from "./underlying-events"

const HOUR = 3_600_000
const utc = (month: number, day: number, hour = 0, minute = 0): number =>
  Date.UTC(2026, month - 1, day, hour, minute)

function rowOf(id: string): UnderlyingChart {
  const row = underlyingChartOf(id)
  if (!row) throw new Error(`No row ${id}`)
  return row
}

const tickers = (
  id: string,
  day: number,
  draws: "seconds" | "minutes"
): string[] =>
  chartEventsOf(rowOf(id), day)
    .filter((event) => event.draws === draws)
    .map(({ ticker }) => ticker)

describe("the table", () => {
  it("has every underlying once, with hours that can be used and series of its own", () => {
    const ids = UNDERLYING_CHARTS.map(({ id }) => id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const { tradingHours } of UNDERLYING_CHARTS)
      expect(tradingHoursProblem(tradingHours)).toBeNull()
    const series = UNDERLYING_CHARTS.flatMap(({ seconds, minutes }) => [
      ...(seconds === null ? [] : [seconds]),
      minutes.ticker.split("-")[0],
    ])
    expect(new Set(series).size).toBe(series.length)
  })

  it("has a series of seconds for each one but those whose tickers Kalshi does not know", () => {
    // It lists no contract in many of these series and draws their charts all the same.
    // Each was asked for one: these seven answered 404.
    const without = UNDERLYING_CHARTS.filter(({ seconds }) => seconds === null)
    expect(without.map(({ id }) => id)).toEqual([
      "US7Y",
      "TTF",
      "NZDUSD",
      "USDBRL",
      "USDCHF",
      "USDNOK",
      "USDSEK",
    ])
    expect(tickers("USDSGD", utc(12, 29), "seconds")).toContain(
      "KXUSDSGD15M-26DEC291200"
    )
  })

  it("saves the price of everything else that the pages name", () => {
    const saved = UNDERLYING_CHARTS.map(({ seconds }) => seconds)
    for (const { id } of ASSETS) {
      const series = KALSHI_SERIES.find(
        ({ asset, minutes }) => asset === id && minutes === 15
      )
      expect(saved, id).toContain(series?.series)
    }
  })

  it("has no coin: their index is kept elsewhere", () => {
    for (const { id } of COINS) expect(underlyingChartOf(id)).toBeNull()
  })
})

/** Every January: move this on by a year, and the test names each row that needs the new holidays. `calendarNews` in `@ktrader/live` asks the same of today. */
const CHECKED_ON = "2027-01-01"
/** COMEX settles the hours of a holiday two weeks before: no document has them from Labor Day on. Take a row out once its calendar reaches the year's end. */
const NOT_PUBLISHED = ["GOLD", "SILVER", "COPPER", "PLATINUM", "PALLADIUM"]

describe("the holidays", () => {
  const problemsOn = (day: string) => {
    const year = Number(day.slice(0, 4)) + 1
    const last = new Date(Date.parse(`${year.toString()}${day.slice(4)}`) - 1)
    const until = last.toISOString().slice(0, 10)
    return UNDERLYING_CHARTS.flatMap((row) => {
      const problem = calendarProblem(row, until)
      return problem === null ? [] : [{ id: row.id, problem }]
    })
  }

  it("of every row are known twelve months ahead, where an exchange has published them", () => {
    const open = problemsOn(CHECKED_ON)
    expect(
      open.filter(({ id }) => !NOT_PUBLISHED.includes(id)).map((o) => o.problem)
    ).toEqual([])
    expect(open.map(({ id }) => id)).toEqual(NOT_PUBLISHED)
  })

  it("say which row ends too soon and what to do", () => {
    const later = problemsOn("2027-01-02")
    // Only what trades through every holiday needs none.
    expect(later).toHaveLength(UNDERLYING_CHARTS.length - 3)
    expect(later.find(({ id }) => id === "USDCNY")?.problem).toMatch(
      /^US dollar in onshore yuan \(USDCNY\) has its holidays up to 2027-12-31, and not up to 2028-01-01\. Add the later ones to its "days" in packages\/kalshi\/src\/underlying-charts\.ts and move "through"\..*chinamoney/
    )
  })

  it("lie in the time that was looked up, and each changes its day", () => {
    for (const { id, tradingHours } of UNDERLYING_CHARTS)
      for (const [day, open] of Object.entries(tradingHours.days)) {
        expect(day <= (tradingHours.through ?? ""), `${id} ${day}`).toBe(true)
        // An entry on a weekend would be the wrong date.
        const usual = tradingHours.week[new Date(day).getUTCDay()]
        expect(usual?.length, `${id} ${day}`).toBeGreaterThan(0)
        if (!["2026-12-24", "2026-12-31"].includes(day))
          expect(open, `${id} ${day}`).not.toEqual(usual)
      }
  })

  it("of London have a US yield begin at 8 AM, where the US bond market is not shut as well", () => {
    // Every one on a weekday of 2027, from https://www.gov.uk/bank-holidays.json.
    const LONDON = {
      "2027-01-01": "shut",
      "2027-03-26": "shut",
      "2027-03-29": "late",
      "2027-05-03": "late",
      "2027-05-31": "shut",
      "2027-08-30": "late",
      "2027-12-27": "late",
      "2027-12-28": "late",
    }
    const { days } = rowOf("US10Y").tradingHours
    for (const [day, how] of Object.entries(LONDON))
      expect(days[day], day).toEqual(how === "shut" ? [] : [[480, 1_020]])
    const late = Object.keys(days).filter((day) => days[day]?.[0]?.[0] === 480)
    expect(late.filter((day) => day >= "2027")).toEqual(
      Object.keys(LONDON).filter(
        (day) => LONDON[day as keyof typeof LONDON] === "late"
      )
    )
  })

  it("of Christmas are none of the yuan, the baht and the lira, whose price moves on that day", () => {
    const made = UNDERLYING_CHARTS.filter(
      ({ source, id, tradingHours: { days } }) =>
        source === "pyth" &&
        id.startsWith("USD") &&
        days["2026-12-25"]?.length !== 0
    )
    expect(made.map(({ id }) => id)).toEqual(["USDCNY", "USDTHB", "USDTRY"])
    for (const id of ["USDTHB", "USDTRY"])
      expect(rowOf(id).tradingHours.days["2027-01-01"]).toEqual([])
  })

  it("of Shanghai close the evening before here, and no eve of New Year or Christmas", () => {
    const MORNING = [0, 690]
    const EVENING = [1_230, 1_440]
    const { week, days } = rowOf("USDCNY").tradingHours
    const on = (day: string) => days[day] ?? week[new Date(day).getUTCDay()]
    // The eve of 1 January ends as on any day, not at 5 PM.
    expect(on("2026-12-31")).toEqual([MORNING])
    expect(on("2027-01-01")).toEqual([])
    expect(on("2027-01-03")).toEqual([EVENING])
    expect(on("2026-12-24")).toEqual([MORNING, EVENING])
    expect(on("2026-12-25")).toEqual([MORNING])
    // Spring Festival: from Friday the 5th through Friday the 12th.
    expect(on("2027-02-04")).toEqual([MORNING])
    for (const day of [5, 7, 8, 9, 10, 11, 12])
      expect(on(`2027-02-${String(day).padStart(2, "0")}`)).toEqual([])
    expect(on("2027-02-14")).toEqual([EVENING])
    // One day in the middle of a week.
    expect(on("2027-06-08")).toEqual([MORNING])
    expect(on("2027-06-09")).toEqual([EVENING])
  })

  // What the nights, the history job, the odds and every bot read: `tradingHours` of a coin.
  it("decide nothing for a coin: each is made on New Year's Day as on any other", () => {
    for (const { id, tradingHours } of COINS)
      expect(tradingHours, id).toBe("always")
  })
})

describe("the events of a day", () => {
  it("has one chart of seconds for every hour of trading, the last one first", () => {
    // A Tuesday in winter: gold rests from 22:00 to 23:00 UTC.
    const day = tickers("GOLD", utc(12, 29), "seconds")
    expect(day).toHaveLength(23)
    expect(day.slice(0, 3)).toEqual([
      "KXGOLD15M-26DEC291900",
      "KXGOLD15M-26DEC291700",
      "KXGOLD15M-26DEC291600",
    ])
    expect(day.at(-1)).toBe("KXGOLD15M-26DEC282000")
  })

  it("covers a whole hour with each of them", () => {
    for (const { fromTs, closeTs, draws } of chartEventsOf(
      rowOf("GOLD"),
      utc(12, 29)
    ))
      if (draws === "seconds") {
        expect(fromTs % HOUR).toBe(0)
        expect(closeTs - fromTs).toBe(HOUR)
      }
  })

  it("asks twice an hour for charts that show the hour before the request, and once more after the close", () => {
    const day = tickers("NDQ", utc(12, 29), "seconds")
    expect(day).toHaveLength(14)
    expect(day.slice(0, 3)).toEqual([
      "KXNDQ15M-26DEC291615",
      "KXNDQ15M-26DEC291600",
      "KXNDQ15M-26DEC291530",
    ])
    expect(day.at(-1)).toBe("KXNDQ15M-26DEC291000")
    const whenOf = (wanted: string) =>
      chartEventsOf(rowOf("NDQ"), utc(12, 29))
        .filter(({ ticker }) => ticker === wanted)
        .map(({ readyTs, goneTs }) => [readyTs, goneTs])
    // The jobs run at 26 and 56 past.
    expect(whenOf("KXNDQ15M-26DEC291600")).toEqual([
      [utc(12, 29, 20, 50), utc(12, 29, 22)],
    ])
    expect(whenOf("KXNDQ15M-26DEC291615")).toEqual([
      [utc(12, 29, 21, 21), utc(12, 29, 22, 15)],
    ])
    // Stocks close at 1 PM on Christmas Eve.
    expect(tickers("NDQ", utc(12, 24), "seconds")[0]).toBe(
      "KXNDQ15M-26DEC241315"
    )
  })

  it("ends with the last contracts of a day that is cut short", () => {
    // Gold until 1:45 PM on Christmas Eve, stocks until 1 PM.
    expect(tickers("GOLD", utc(12, 24), "seconds")[0]).toBe(
      "KXGOLD15M-26DEC241345"
    )
    expect(tickers("GOLD", utc(12, 24), "minutes")).toEqual([
      "KXGOLDD-26DEC2413",
    ])
    expect(tickers("INX", utc(12, 24), "seconds")).toEqual([
      "KXINX15M-26DEC241300",
      "KXINX15M-26DEC241200",
      "KXINX15M-26DEC241100",
      "KXINX15M-26DEC241000",
    ])
    expect(tickers("INX", utc(12, 24), "minutes")).toEqual([
      "KXINX-26DEC24H1300",
    ])
  })

  it("has none on a day without trading", () => {
    expect(chartEventsOf(rowOf("INX"), utc(12, 25))).toEqual([])
    expect(chartEventsOf(rowOf("GOLD"), utc(12, 26))).toEqual([])
    expect(chartEventsOf(rowOf("US10Y"), utc(11, 11))).toEqual([])
  })

  it("names both charts of minutes that a day of currencies needs", () => {
    // They close at 5 PM in New York, two hours before the UTC day ends.
    expect(tickers("USDCHF", utc(12, 29), "minutes")).toEqual([
      "KXUSDCHFAD-26DEC30",
      "KXUSDCHFAD-26DEC29",
    ])
    // Sunday evening belongs to Monday's, and Friday's is the last of the week.
    expect(tickers("USDCHF", utc(12, 27), "minutes")).toEqual([
      "KXUSDCHFAD-26DEC28",
    ])
    expect(tickers("USDCHF", utc(12, 18), "minutes")).toEqual([
      "KXUSDCHFAD-26DEC18",
    ])
  })

  it("goes by New York's clock in summer too", () => {
    const [last, first] = chartEventsOf(rowOf("USDCHF"), utc(8, 11))
    expect(last?.ticker).toBe("KXUSDCHFAD-26AUG12")
    expect(first).toEqual({
      ticker: "KXUSDCHFAD-26AUG11",
      draws: "minutes",
      fromTs: utc(8, 10, 21),
      closeTs: utc(8, 11, 21),
      readyTs: utc(8, 11, 21, 6),
      goneTs: Infinity,
    })
  })

  it("writes each series' tickers in its own form", () => {
    expect(tickers("US7Y", utc(12, 30), "minutes")).toEqual([
      "KX7YRRATEH-30DEC2617",
      "KX7YRRATEH-30DEC2614",
      "KX7YRRATEH-30DEC2608",
    ])
    expect(tickers("TTF", utc(12, 29), "minutes")).toEqual([
      "KXTTFD-29DEC261659",
    ])
    expect(tickers("TTF", utc(12, 24), "minutes")).toEqual([
      "KXTTFD-24DEC261359",
    ])
    expect(tickers("WTI", utc(12, 30), "minutes")).toEqual([
      "KXWTIH-26DEC3100",
      "KXWTIH-26DEC3017",
      "KXWTIH-26DEC3012",
      "KXWTIH-26DEC3006",
      "KXWTIH-26DEC3000",
    ])
  })

  it("takes the chart of a week from its last trading day", () => {
    for (const day of [13, 14, 16])
      expect(tickers("USDSEK", utc(12, day), "minutes")).toEqual([
        "KXUSDSEKAW-26DEC18",
      ])
    // The week that ends on Christmas Eve reaches back into the Friday before it.
    expect(tickers("USDSEK", utc(12, 18), "minutes")).toEqual([
      "KXUSDSEKAW-26DEC24",
      "KXUSDSEKAW-26DEC18",
    ])
    // Friday is New Year's Day.
    expect(tickers("USDSEK", utc(12, 30), "minutes")).toEqual([
      "KXUSDSEKAW-26DEC31",
    ])
  })
})

describe("the event that runs", () => {
  it("is the one that closes next, and at a close the one that begins then", () => {
    const euro = rowOf("EURUSD")
    const five = utc(12, 29, 22)
    expect(runningEventOf(euro, five - 1)).toBe("KXEURUSD15M-26DEC291700")
    expect(runningEventOf(euro, five)).toBe("KXEURUSD15M-26DEC291715")
    // 23:50 UTC in summer is 19:50 in New York.
    expect(runningEventOf(euro, utc(7, 14, 23, 50))).toBe(
      "KXEURUSD15M-26JUL142000"
    )
  })

  it("is none for a price that Kalshi draws by the minute alone", () => {
    expect(runningEventOf(rowOf("USDCHF"), utc(12, 29, 22))).toBeNull()
  })
})

describe("a chart", () => {
  const drawn = (details: object) => ({
    live_data: { type: "commodity", details },
  })

  it("says what it draws, how often, and each value", () => {
    expect(
      readUnderlyingChart(
        drawn({
          asset: "GOLD",
          interval: "1s",
          timeseries: [
            { t: 1_000, v: 10.5 },
            { t: 2_000, v: 10.25 },
            { t: 3_000, v: null },
          ],
        })
      )
    ).toEqual({
      id: "GOLD",
      everyMs: 1_000,
      points: [
        { ts: 1_000, value: 10.5 },
        { ts: 2_000, value: 10.25 },
      ],
    })
  })

  it("can be empty or missing", () => {
    expect(readUnderlyingChart({})).toBeNull()
    expect(
      readUnderlyingChart(
        drawn({ asset: "GOLD", interval: "1m", timeseries: [] })
      )?.points
    ).toEqual([])
  })

  it("is refused when it is drawn in another way", () => {
    // As that of KXWTI, whose values are a day apart.
    expect(() =>
      readUnderlyingChart(drawn({ asset: "WTI", interval: "1d" }))
    ).toThrow(/every "1d"/)
    expect(() =>
      readUnderlyingChart(
        drawn({
          asset: "GOLD",
          interval: "1m",
          timeseries: [{ t: 61_000, v: 1 }],
        })
      )
    ).toThrow(/61000/)
  })
})
