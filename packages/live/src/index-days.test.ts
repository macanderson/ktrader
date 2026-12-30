import { memoryStore } from "@ktrader/db"
import type { Candle } from "@ktrader/feeds/history"
import { createIndexHistory } from "@ktrader/kalshi/chart"
import { COINS } from "@ktrader/kalshi/coins"
import type { Coin } from "@ktrader/kalshi/coins"
import type { KalshiRest } from "@ktrader/kalshi/rest"
import { closeOf } from "@ktrader/kalshi/tickers"
import { describe, expect, it } from "vitest"

import {
  listIndexDays,
  loadIndexDay,
  readIndexDay,
  readIndexMinutes,
  removeIndexDays,
  saveIndexDay,
} from "./index-days"
import type { IndexDay } from "./index-days"
import { fakeCharts } from "./testing/fake-charts"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** The end of a Tuesday. */
const END = Date.UTC(2027, 2, 10)
const NOW = END + 90 * SECOND

const coinOf = (id: string): Coin => {
  const coin = COINS.find((one) => one.id === id)
  if (!coin) throw new Error(`no such coin: ${id}`)
  return coin
}
const ETHER = coinOf("ETH")
const NEAR = coinOf("NEAR")

/** Never still, and never twice the same. */
const price = (ts: number): number => {
  const seconds = ts / SECOND
  return (
    3_000 +
    9 * Math.sin(seconds / 4_001) +
    2 * Math.sin(seconds / 71) +
    0.4 * Math.sin(seconds / 7)
  )
}

type Rest = Pick<KalshiRest, "read">

/** Kalshi's charts, with a note of what was asked for. */
function charts(
  now: number,
  missing: (closeTs: number) => boolean = () => false,
  isHole: (ts: number) => boolean = () => false
): Rest & { asked: number[] } {
  const rest = fakeCharts(now, price, missing)
  const asked: number[] = []
  return {
    asked,
    async read(path, call) {
      asked.push(closeOf(String(call?.params?.event_ticker)) ?? NaN)
      const body = await rest.read(path, call)
      const { details } = body.live_data as {
        details: { timeseries: { t: number }[] }
      }
      details.timeseries = details.timeseries.filter(({ t }) => !isHole(t))
      return body
    },
  }
}

/** Bitstamp's candles, whose price is a little above the index. */
const candlesOf =
  (volume: (ts: number) => number = () => 1) =>
  ({ from, to }: { from: number; to: number }): Promise<Candle[]> =>
    Promise.resolve(
      Array.from({ length: (to - from) / MINUTE + 1 }, (_, i) => {
        const ts = from + i * MINUTE
        return { ts, close: price(ts) + 5, volume: volume(ts) }
      })
    )
const noCandles = (): Promise<Candle[]> => {
  throw new Error("nobody should ask Bitstamp")
}

const load = (
  rest: Rest,
  loadCandles: typeof noCandles = noCandles,
  { to = END, now = NOW, coin = ETHER } = {}
): Promise<IndexDay | null> =>
  loadIndexDay(coin, to, now, {
    readIndex: createIndexHistory(rest, coin),
    loadCandles,
  })

/** What happened in the minute that ended at `ts`, straight from the price. */
const movedIn = (ts: number): number =>
  [45, 30, 15, 0].reduce((sum, ago) => {
    const at = price(ts - ago * SECOND)
    return sum + Math.log(at / price(ts - (ago + 15) * SECOND)) ** 2
  }, 0)

describe("loadIndexDay", () => {
  it("gives every minute of the day as the chart measured it", async () => {
    const day = await load(charts(NOW))
    expect(day?.to).toBe(END)
    expect(day?.filled).toBe(0)
    expect(day?.moved).toHaveLength(1_440)
    expect(day?.closes).toHaveLength(1_440)
    for (const minute of [0, 1, 700, 1_438, 1_439]) {
      const ts = END - DAY + (minute + 1) * MINUTE
      expect(Math.abs((day?.closes[minute] ?? 0) - price(ts))).toBeLessThan(0.3)
      // The chart shows averages of rounded readings, so the moves come back nearly the same.
      expect((day?.moved[minute] ?? 0) / movedIn(ts)).toBeCloseTo(1, 0)
    }
  })

  it("reads eight charts for each day, going back in time", async () => {
    const rest = charts(NOW)
    const readIndex = createIndexHistory(rest, ETHER)
    const sources = { readIndex, loadCandles: noCandles }
    await loadIndexDay(ETHER, END, NOW, sources)
    // One more on the first day: the first minute begins with the last reading of the day before.
    expect(rest.asked).toHaveLength(9)
    rest.asked.length = 0
    await loadIndexDay(ETHER, END - DAY, NOW, sources)
    expect(rest.asked).toHaveLength(8)
    expect(new Set(rest.asked).size).toBe(8)
    expect(Math.max(...rest.asked)).toBe(END - DAY - 3 * HOUR)
  })

  it("reads the hourly charts of a coin that has no others", async () => {
    // The stand-in draws three hours on every chart. An hour of it is all that is needed.
    const rest = charts(NOW)
    const day = await load(rest, noCandles, { coin: NEAR })
    expect(day?.moved).toHaveLength(1_440)
    expect(rest.asked).toHaveLength(25)
  })

  it("fills a hole of the chart with the steps of Bitstamp's prices", async () => {
    /** Kalshi's weekly maintenance. */
    const [began, ended] = [END - 16 * HOUR, END - 14 * HOUR]
    const rest = charts(NOW, undefined, (ts) => ts >= began && ts < ended)
    // Nobody trades in the last half hour of it.
    const quiet = ended - 30 * MINUTE
    const day = await load(
      rest,
      candlesOf((ts) => (ts > quiet && ts <= ended ? 0 : 1))
    )
    expect(day?.moved).toHaveLength(1_440)
    expect(day?.filled).toBeGreaterThanOrEqual(120)
    expect(day?.filled).toBeLessThan(125)
    const at = (ts: number): number => (ts - (END - DAY)) / MINUTE - 1

    const inside = began + 40 * MINUTE
    const step = Math.log((price(inside) + 5) / (price(inside - MINUTE) + 5))
    expect(day?.moved[at(inside)]).toBeCloseTo(step ** 2, 15)
    expect(day?.closes[at(inside)]).toBeCloseTo(price(inside) + 5, 9)
    // Without a trade the last price stands.
    expect(day?.moved[at(quiet + 10 * MINUTE)]).toBe(0)
    expect(day?.closes[at(quiet + 10 * MINUTE)]).toBeCloseTo(
      price(quiet) + 5,
      9
    )
    // What the chart has is taken from the chart.
    const outside = began - 10 * MINUTE
    expect(
      Math.abs((day?.closes[at(outside)] ?? 0) - price(outside))
    ).toBeLessThan(0.3)
  })

  it("waits while the last minutes of the day are still on their way", async () => {
    const isLate = (ts: number): boolean => ts >= END - 10 * MINUTE
    expect(await load(charts(NOW, undefined, isLate))).toBeNull()
    // An hour later nothing more will come.
    const later = await load(
      charts(NOW + HOUR, undefined, isLate),
      candlesOf(),
      { now: NOW + HOUR }
    )
    expect(later?.filled).toBeGreaterThanOrEqual(10)
  })

  it("asks again when a chart does not load, and goes on without it after a day", async () => {
    const isAway = (closeTs: number): boolean => closeTs === END - 6 * HOUR
    await expect(load(charts(NOW, isAway), candlesOf())).rejects.toThrow(
      "Kalshi's chart of the Ethereum index did not load."
    )
    const late = END + DAY + MINUTE
    const day = await load(charts(late, isAway), candlesOf(), { now: late })
    expect(day?.filled).toBeGreaterThanOrEqual(180)
    expect(day?.filled).toBeLessThan(183)
  })

  it("says that Bitstamp did not answer, and takes the hole for quiet minutes after a day", async () => {
    const isHole = (ts: number): boolean =>
      ts >= END - 16 * HOUR && ts < END - 14 * HOUR
    const fails = (): Promise<Candle[]> =>
      Promise.reject(new Error("Answered with HTTP 503."))
    await expect(load(charts(NOW, undefined, isHole), fails)).rejects.toThrow(
      "Bitstamp's prices of Ethereum did not load. Answered with HTTP 503."
    )
    const late = END + DAY + MINUTE
    const day = await load(charts(late, undefined, isHole), fails, {
      now: late,
    })
    expect(day?.moved).toHaveLength(1_440)
    expect(day?.moved.filter((moved) => moved === 0).length).toBe(day?.filled)
    // The price before the hole stands until the chart goes on.
    const at = (ts: number): number => (ts - (END - DAY)) / MINUTE - 1
    const before = day?.closes[at(END - 16 * HOUR)] ?? 0
    expect(Math.abs(before - price(END - 16 * HOUR))).toBeLessThan(0.3)
    expect(day?.closes[at(END - 15 * HOUR)]).toBe(before)
  })

  it("saves nothing for a day that nobody has a price of", async () => {
    await expect(
      load(
        charts(NOW, undefined, () => true),
        () => Promise.resolve([]),
        {
          now: END + 2 * HOUR,
        }
      )
    ).rejects.toThrow(
      "Neither Kalshi nor Bitstamp has a price of Ethereum on 2027-03-09."
    )
  })
})

describe("the days in the store", () => {
  const dayAt = (to: number, moved = 1e-8): IndexDay => ({
    to,
    moved: Array.from({ length: 1_440 }, (_, i) => moved + i * 1e-12),
    closes: Array.from({ length: 1_440 }, (_, i) => 3_000 + i),
    filled: 0,
  })

  it("keeps one document for each coin and day", async () => {
    const store = memoryStore()
    await saveIndexDay(store, "ETH", dayAt(END))
    await saveIndexDay(store, "ETH", dayAt(END - 2 * DAY))
    await saveIndexDay(store, "SOL", dayAt(END - DAY))
    expect(await listIndexDays(store, "ETH")).toEqual([END - 2 * DAY, END])
    expect(await readIndexDay(store, "ETH", END)).toEqual(dayAt(END))
    expect(await readIndexDay(store, "ETH", END - DAY)).toBeNull()
    // The day is named after its own date, though its last minute ends on the next.
    expect(await store.read("index/ETH/2027-03-09.json")).not.toBeNull()
  })

  it("gives the minutes of several days in a row, or nothing when one is missing", async () => {
    const store = memoryStore()
    for (const to of [END - DAY, END])
      await saveIndexDay(store, "ETH", dayAt(to))
    const minutes = await readIndexMinutes(store, "ETH", END - 2 * DAY, END)
    expect(minutes).toHaveLength(2_880)
    expect(minutes?.[0]).toEqual({
      ts: END - 2 * DAY + MINUTE,
      close: 3_000,
      moved: 1e-8,
    })
    expect(minutes?.at(-1)?.ts).toBe(END)
    expect(await readIndexMinutes(store, "ETH", END - 3 * DAY, END)).toBeNull()
  })

  it("takes a damaged day for a missing one", async () => {
    const store = memoryStore()
    await saveIndexDay(store, "ETH", dayAt(END))
    const name = "index/ETH/2027-03-09.json"
    const saved = new TextDecoder().decode((await store.read(name))?.body)
    for (const damaged of [
      "{",
      saved.replace('"moved":[1e-8,', '"moved":['),
      saved.replace('"moved":[1e-8,', '"moved":[-1,'),
      saved.replace('"closes":[3000,', '"closes":[null,'),
    ]) {
      expect(damaged).not.toBe(saved)
      await store.write(name, damaged)
      expect(await readIndexDay(store, "ETH", END)).toBeNull()
    }
  })

  it("removes the days that ended before a moment", async () => {
    const store = memoryStore()
    for (const to of [END - 2 * DAY, END - DAY, END])
      await saveIndexDay(store, "ETH", dayAt(to))
    expect(await removeIndexDays(store, "ETH", END - DAY)).toBe(1)
    expect(await listIndexDays(store, "ETH")).toEqual([END - DAY, END])
  })
})
