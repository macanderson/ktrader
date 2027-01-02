/** The past that a package makes its memory from, with made-up charts, contracts and clock. */
import type { MarketSpec } from "@ktrader/core"
import { memoryStore } from "@ktrader/db"
import type { DocumentStore } from "@ktrader/db"
import type { Candle } from "@ktrader/kalshi/normalize"
import type { KalshiRest } from "@ktrader/kalshi/rest"
import { underlyingChartOf } from "@ktrader/kalshi/underlying-charts"
import { beforeEach, describe, expect, it } from "vitest"

import { memorySource } from "./memory-source"
import { fakeCharts, priceAt } from "./testing/underlying-charts"
import type { FakeChartsRequest } from "./testing/underlying-charts"
import {
  dayStartOf,
  emptyUnderlyingDay,
  saveUnderlyingDay,
  withUnderlyingValues,
} from "./underlying-values"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const utc = (day: number, hour: number, minute = 0, second = 0): number =>
  Date.UTC(2027, 1, day, hour, minute, second)
/** A Wednesday, 5 seconds after 17:00 in New York. */
const NOW = utc(3, 22, 0, 5)
const PAIR = "EURUSD"
const row = underlyingChartOf(PAIR)!

let store: DocumentStore
let now = NOW
beforeEach(() => {
  store = memoryStore()
  now = NOW
})

/** Saves what the job would have of a day by `to`. */
async function save(day: number, to: number, without: readonly number[] = []) {
  const start = dayStartOf(day)
  const count = (Math.min(to, start + DAY) - start) / SECOND
  const points = Array.from({ length: count }, (_, i) => start + i * SECOND)
    .filter((ts) => !without.includes(ts + SECOND))
    .map((ts) => ({ ts, value: priceAt(ts) }))
  await saveUnderlyingDay(store, {
    ...withUnderlyingValues(emptyUnderlyingDay(row, start), [
      { event: "A", everyMs: SECOND, points },
    ]),
    events: ["A"],
  })
}

const nobody = () => Promise.reject(new Error("Nobody should ask."))
function sourceOf(
  charts: Partial<FakeChartsRequest> = {},
  rest: Partial<KalshiRest> = {}
) {
  const fake = fakeCharts({ now: () => now, since: 0, ...charts })
  const source = memorySource({
    store,
    clock: { now: () => now },
    rest: {
      ...fake.rest,
      ...{ markets: nobody, candles: nobody, cutoff: nobody },
      ...rest,
    },
  })
  return { source, asked: fake.asked }
}
const ends = (from: number, to: number): number[] =>
  Array.from(
    { length: (to - from) / MINUTE },
    (_, i) => from + (i + 1) * MINUTE
  )

describe("the minutes", () => {
  it("are those that the job has saved, and Kalshi is asked for the rest alone", async () => {
    await save(NOW, utc(3, 21, 0))
    const { source, asked } = sourceOf()
    const from = utc(3, 19)
    const minutes = await source.minutes(PAIR, from, NOW)
    expect(minutes.map(({ ts }) => ts)).toEqual(ends(from, utc(3, 22)))
    for (const { ts, value } of minutes)
      expect(value).toBe(priceAt(ts - SECOND))
    // The one that runs has the last three quarters of an hour, and the one before it the rest.
    expect(asked).toEqual([
      "KXEURUSD15M-27FEB031715",
      "KXEURUSD15M-27FEB031700",
    ])
    await source.minutes(PAIR, from, NOW)
    expect(asked).toHaveLength(2)
  })

  it("ask for a day that nobody has saved with the chart of the minutes, and never for what is saved whole", async () => {
    await save(NOW - DAY, NOW)
    const { source, asked } = sourceOf()
    const from = utc(2, 3)
    expect(await source.minutes(PAIR, from, utc(2, 21))).toHaveLength(18 * 60)
    expect(asked).toEqual([])
    const gold = await source.minutes("GOLD", from, utc(2, 21))
    expect(gold).toHaveLength(18 * 60)
    expect(asked).toHaveLength(1)
  })

  it("leave out what nobody has, and the time in which the market was closed", async () => {
    const hole = utc(3, 20, 30)
    await save(NOW, utc(3, 22), [hole])
    const { source, asked } = sourceOf({ since: NOW })
    const minutes = await source.minutes(PAIR, hole - MINUTE, hole + MINUTE)
    expect(minutes.map(({ ts }) => ts)).toEqual([hole + MINUTE])
    // The Saturday before.
    const saturday = utc(6, 12) - 7 * DAY
    asked.length = 0
    expect(await source.minutes(PAIR, saturday, saturday + 2 * HOUR)).toEqual(
      []
    )
    expect(asked).toEqual([])
  })

  it("are never from after now", async () => {
    await save(NOW, utc(4, 0))
    const { source } = sourceOf()
    const minutes = await source.minutes(PAIR, NOW - 3 * MINUTE, NOW + HOUR)
    expect(minutes.at(-1)?.ts).toBe(utc(3, 22))
  })

  it("never have the value of a second that was not over when its chart was drawn", async () => {
    const turn = utc(3, 22, 1)
    now = turn - 400
    // Kalshi draws the running second with what it has so far.
    const drawn = (ts: number) =>
      ts === turn - SECOND && now < turn ? 7 : undefined
    const { source } = sourceOf({ drawn })
    await source.readings(PAIR, turn - HOUR)
    now = turn + 5 * SECOND
    const heard = await source.readings(PAIR, turn - HOUR)
    expect(heard.map(({ tick }) => tick.value)).not.toContain(7)
    const minutes = await source.minutes(PAIR, turn - MINUTE, now)
    expect(minutes).toEqual([{ ts: turn, value: priceAt(turn - SECOND) }])
  })

  it("come from a chart that is asked for again when it has grown since, and never again once it was whole", async () => {
    // Nobody ever gets this one. Only the chart of the event that closed at 17:00 reaches it.
    const hole = utc(3, 21, 5)
    const { source, asked } = sourceOf({
      drawn: (ts) => (ts === hole - SECOND ? null : undefined),
    })
    const from = utc(3, 21)
    const first = await source.minutes(PAIR, from, now)
    expect(first).toHaveLength(59)
    expect(asked).toEqual([
      "KXEURUSD15M-27FEB031715",
      "KXEURUSD15M-27FEB031700",
      "KXEURUSDAW-27FEB05",
    ])
    now += 5 * MINUTE
    const second = await source.minutes(PAIR, from, now)
    expect(second.map(({ ts }) => ts)).toEqual(
      ends(from, utc(3, 22, 5)).filter((ts) => ts !== hole)
    )
    expect(asked.slice(3)).toEqual([
      "KXEURUSD15M-27FEB031715",
      "KXEURUSDAW-27FEB05",
    ])
  })

  it("come from the chart of a week that still runs when the charts of seconds lack them", async () => {
    const hole = utc(3, 21, 5)
    const { source, asked } = sourceOf({
      drawn: (ts, everyMs) =>
        ts === hole - SECOND && everyMs === SECOND ? null : undefined,
    })
    const from = utc(3, 21)
    const minutes = await source.minutes(PAIR, from, now)
    expect(minutes.map(({ ts }) => ts)).toEqual(ends(from, utc(3, 22)))
    expect(minutes[4]).toEqual({ ts: hole, value: priceAt(hole - SECOND) })
    expect(asked.at(-1)).toBe("KXEURUSDAW-27FEB05")
  })

  it("fail when Kalshi does, and when nobody saves that price", async () => {
    const { source } = sourceOf({ instead: () => new Error("It is down.") })
    await expect(source.minutes(PAIR, NOW - HOUR, NOW)).rejects.toThrow("down")
    await expect(source.minutes("BTC", NOW - HOUR, NOW)).rejects.toThrow("BTC")
  })
})

it("the readings are every second of the last two hours, and the last of each minute before", async () => {
  await save(NOW, utc(3, 21, 26))
  const { source } = sourceOf()
  const heard = await source.readings(PAIR, utc(3, 18))
  const times = heard.map(({ tick }) => tick.ts)
  const since = NOW - 2 * HOUR
  expect(times.filter((ts) => ts <= since)).toEqual(
    ends(utc(3, 18), utc(3, 20))
  )
  // The market goes on after 17:00, so they come up to now.
  expect(times.filter((ts) => ts > since)).toEqual(
    Array.from({ length: 2 * 3_600 }, (_, i) => since + (i + 1) * SECOND)
  )
  expect(heard.at(-1)).toEqual({
    ...{ type: "index", coin: PAIR },
    tick: { ts: NOW, value: priceAt(NOW - SECOND), source: "official" },
  })
  expect(await source.readings("BTC", 0)).toEqual([])
})

describe("the contracts", () => {
  const closes = Array.from({ length: 60 }, (_, i) => NOW - i * 15 * MINUTE)
  const specOf = (closeTs: number): MarketSpec =>
    ({
      ...{ ticker: `A-${String(closeTs)}`, closeTs },
      ...{ openTs: closeTs - 15 * MINUTE },
      // The newest has none yet.
      result: closeTs === NOW ? null : "yes",
    }) as MarketSpec
  const candle = (endTs: number): Candle => ({
    ...{ endTs, price: null, qty: 0 },
    bid: { open: 1, high: 1, low: 1, close: 4_000 },
    ask: null,
  })

  it("come with their result and the prices of each minute, from the archive too", async () => {
    const cutoff = NOW - 10 * 15 * MINUTE
    const groups: { count: number; minutes: number; archive?: boolean }[] = []
    const { source } = sourceOf(
      {},
      {
        cutoff: () => Promise.resolve({ marketsTs: cutoff, tradesTs: 0 }),
        markets: ({ archive, closesFrom = 0, closesTo = 0 }) =>
          Promise.resolve(
            closes
              .filter((ts) => ts < cutoff === (archive === true))
              .filter((ts) => ts >= closesFrom && ts <= closesTo)
              .map((ts) => ({ spec: specOf(ts) }) as never)
          ),
        candles: (tickers, { fromTs, toTs, archive }) => {
          const minutes = (toTs - fromTs) / MINUTE + 1
          groups.push({ count: tickers.length, minutes, archive })
          return Promise.resolve(
            new Map(tickers.map((one) => [one, [candle(toTs), candle(fromTs)]]))
          )
        },
      }
    )
    const found = await source.contracts("A", closes.at(-1)! - 1, NOW)
    expect(found.map(({ spec }) => spec.closeTs)).toEqual(
      closes.slice(1).toReversed()
    )
    expect(found[0]?.minutes.map(({ bid, ask }) => [bid, ask])).toEqual([
      [4_000, null],
      [4_000, null],
    ])
    const [first, second] = found[0]!.minutes
    expect(first!.ts).toBeLessThan(second!.ts)
    for (const { count, minutes } of groups)
      expect(count * minutes).toBeLessThanOrEqual(10_000)
    expect(groups.map(({ archive }) => archive)).toEqual([true, true, false])
  })
})
