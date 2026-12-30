import { memoryStore } from "@ktrader/db"
import type { Candle } from "@ktrader/feeds/history"
import { COINS } from "@ktrader/kalshi/coins"
import type { Coin } from "@ktrader/kalshi/coins"
import { KalshiError } from "@ktrader/kalshi/rest"
import type { KalshiRest } from "@ktrader/kalshi/rest"
import { closeOf } from "@ktrader/kalshi/tickers"
import { describe, expect, it } from "vitest"

import {
  createIndexDays,
  listIndexDays,
  minutesOf,
  readIndexDay,
  readIndexDays,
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
  loadCandles: Parameters<typeof createIndexDays>[2] = noCandles,
  { now = NOW, coin = ETHER, isPatient = true } = {}
): Promise<IndexDay | null> =>
  createIndexDays(rest, coin, loadCandles)(END, now, isPatient)

/** How many minutes of the day the index does not have. */
const holesOf = (day: IndexDay | null): number =>
  day?.closes.filter((close) => close === null).length ?? NaN

/** What happened in the minute that ended at `ts`, straight from the price. */
const movedIn = (ts: number): number =>
  [45, 30, 15, 0].reduce((sum, ago) => {
    const at = price(ts - ago * SECOND)
    return sum + Math.log(at / price(ts - (ago + 15) * SECOND)) ** 2
  }, 0)

describe("createIndexDays", () => {
  it("gives every minute of the day as the chart measured it", async () => {
    const day = await load(charts(NOW))
    expect(day?.to).toBe(END)
    expect(holesOf(day)).toBe(0)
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
    const readDay = createIndexDays(rest, ETHER, noCandles)
    await readDay(END, NOW, true)
    // One more on the first day: the first minute begins with the last reading of the day before.
    expect(rest.asked).toHaveLength(9)
    rest.asked.length = 0
    await readDay(END - DAY, NOW, true)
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
    expect(holesOf(day)).toBeGreaterThanOrEqual(120)
    expect(holesOf(day)).toBeLessThan(125)
    const at = (ts: number): number => (ts - (END - DAY)) / MINUTE - 1

    const inside = began + 40 * MINUTE
    const step = Math.log((price(inside) + 5) / (price(inside - MINUTE) + 5))
    expect(day?.moved[at(inside)]).toBeCloseTo(step ** 2, 15)
    // Contracts settle on the index, so another price never stands for it.
    expect(day?.closes[at(inside)]).toBeNull()
    // Without a trade the last price stands, and nothing moved.
    expect(day?.moved[at(quiet + 10 * MINUTE)]).toBe(0)
    // What the chart has is taken from the chart.
    const outside = began - 10 * MINUTE
    expect(
      Math.abs((day?.closes[at(outside)] ?? 0) - price(outside))
    ).toBeLessThan(0.3)
  })

  it("asks no exchange about what has no pair there", async () => {
    const [from, to] = [END - 10 * HOUR, END - 10 * HOUR + 5 * MINUTE]
    const rest = charts(NOW, undefined, (ts) => ts >= from && ts < to)
    const read = createIndexDays(rest, { ...ETHER, pair: null }, () =>
      Promise.reject(new Error("Nobody is asked."))
    )
    const day = await read(END, NOW, true)
    expect(
      day?.closes.filter((close) => close === null).length
    ).toBeGreaterThan(0)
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
    expect(holesOf(later)).toBeGreaterThanOrEqual(10)
  })

  it("fails when a chart does not load, and goes on without it once patience is over", async () => {
    const rest = charts(NOW, (closeTs) => closeTs === END - 6 * HOUR)
    await expect(load(rest, candlesOf())).rejects.toThrow(
      "Kalshi's chart of the Ethereum index did not load."
    )
    const day = await load(rest, candlesOf(), { isPatient: false })
    expect(holesOf(day)).toBeGreaterThanOrEqual(180)
    expect(holesOf(day)).toBeLessThan(183)
  })

  it("takes an event that Kalshi never had for a hole", async () => {
    const rest = charts(NOW)
    const day = await load(
      {
        read: (path, call) =>
          closeOf(String(call?.params?.event_ticker)) === END - 6 * HOUR
            ? Promise.reject(new KalshiError("not found", 404, "not_found"))
            : rest.read(path, call),
      },
      candlesOf()
    )
    expect(holesOf(day)).toBeGreaterThanOrEqual(180)
    expect(holesOf(day)).toBeLessThan(183)
  })

  it("fails when Bitstamp does not answer, and takes the hole for quiet minutes once patience is over", async () => {
    const rest = charts(
      NOW,
      undefined,
      (ts) => ts >= END - 16 * HOUR && ts < END - 14 * HOUR
    )
    const fails = (): Promise<Candle[]> =>
      Promise.reject(new Error("Answered with HTTP 503."))
    await expect(load(rest, fails)).rejects.toThrow(
      "Bitstamp's prices of Ethereum did not load. Answered with HTTP 503."
    )
    const day = await load(rest, fails, { isPatient: false })
    expect(day?.moved).toHaveLength(1_440)
    expect(day?.moved.filter((moved) => moved === 0).length).toBe(holesOf(day))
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
    // The index has no reading in the second minute.
    closes: Array.from({ length: 1_440 }, (_, i) =>
      i === 1 ? null : 3_000 + i
    ),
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

  it("gives several days in a row, or nothing when one is missing", async () => {
    const store = memoryStore()
    for (const to of [END - DAY, END])
      await saveIndexDay(store, "ETH", dayAt(to))
    const days = await readIndexDays(store, "ETH", END - 2 * DAY, END)
    expect(days).toEqual([dayAt(END - DAY), dayAt(END)])
    expect(await readIndexDays(store, "ETH", END - 3 * DAY, END)).toBeNull()
  })

  it("gives the minutes that the index has", () => {
    const minutes = minutesOf([dayAt(END - DAY), dayAt(END)])
    expect(minutes).toHaveLength(2 * 1_439)
    expect(minutes.slice(0, 2)).toEqual([
      { ts: END - 2 * DAY + MINUTE, close: 3_000, moved: 1e-8 },
      { ts: END - 2 * DAY + 3 * MINUTE, close: 3_002, moved: 1e-8 + 2e-12 },
    ])
    expect(minutes.at(-1)?.ts).toBe(END)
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
      saved.replace('"closes":[3000,', '"closes":[0,'),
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
