import { underlyingChartOf } from "@ktrader/kalshi/underlying-charts"
import type { UnderlyingChart } from "@ktrader/kalshi/underlying-charts"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { systemClock } from "./clock"
import { fakeCharts, priceAt } from "./testing/underlying-charts"
import type { FakeChartsRequest } from "./testing/underlying-charts"
import { startUnderlyingRates } from "./underlying-rate"
import type { UnderlyingRates, UnderlyingRatesOptions } from "./underlying-rate"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const utc = (day: number, hour: number, minute = 0, second = 0): number =>
  Date.UTC(2027, 1, day, hour, minute, second)
/** A Wednesday, 16:59:30 in New York. */
const NOW = utc(3, 21, 59, 30)

const rowOf = (id: string): UnderlyingChart => {
  const row = underlyingChartOf(id)
  if (!row) throw new Error(`No row ${id}`)
  return row
}
const EURO = rowOf("EURUSD")
const YEN = rowOf("USDJPY")
const GOLD = rowOf("GOLD")

let rates: UnderlyingRates | null = null
beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  rates?.stop()
  rates = null
  vi.useRealTimers()
})

/** Starts at `from` and lets the first answers come. */
async function start(
  from: number,
  options: Partial<UnderlyingRatesOptions> = {},
  charts: Partial<FakeChartsRequest> = {}
) {
  vi.setSystemTime(from)
  const fake = fakeCharts({ now: () => Date.now(), since: 0, ...charts })
  rates = startUnderlyingRates({
    rest: fake.rest,
    clock: systemClock,
    rows: [EURO],
    ...options,
  })
  await vi.advanceTimersByTimeAsync(0)
  return { rates, asked: fake.asked }
}

describe("a reading", () => {
  it("is the newest second that was over, under the time it ended", async () => {
    const { rates } = await start(NOW + 400)
    expect(rates.reading("EURUSD", NOW + 400, 10 * SECOND)).toEqual({
      ts: NOW,
      value: priceAt(NOW - SECOND),
    })
    expect(rates.state("EURUSD")).toEqual({
      askedTs: NOW + 400,
      answeredTs: NOW + 400,
      newestTs: NOW,
      failures: 0,
      problem: null,
    })
  })

  it("never comes from after the moment that it is asked about", async () => {
    const { rates } = await start(NOW)
    for (const before of [3, 63, 600]) {
      const at = NOW - before * SECOND
      const own = { ts: at, value: priceAt(at - SECOND) }
      expect(rates.reading("EURUSD", at, 0)).toEqual(own)
      expect(rates.reading("EURUSD", at + 999, 999)).toEqual(own)
    }
  })

  it("is none when the newest value is older than allowed", async () => {
    const { rates } = await start(NOW, {}, { lacks: () => 45 * SECOND })
    const newest = NOW - 15 * SECOND
    expect(rates.reading("EURUSD", NOW, 14 * SECOND)).toBeNull()
    expect(rates.reading("EURUSD", NOW, 15 * SECOND)?.ts).toBe(newest)
    expect(rates.reading("EURUSD", NOW - 2 * HOUR, HOUR)).toBeNull()
  })

  it("is none before the first answer, and fails for a price that nobody asks for", async () => {
    const { rates } = await start(
      NOW,
      {},
      { instead: () => new Promise(() => undefined) }
    )
    expect(rates.reading("EURUSD", NOW, HOUR)).toBeNull()
    expect(() => rates.reading("USDJPY", NOW, HOUR)).toThrow("USDJPY")
  })
})

describe("the requests", () => {
  it("go out at once and then when each minute ends, for the event that runs", async () => {
    const { rates, asked } = await start(NOW, { rows: [EURO, YEN] })
    await vi.advanceTimersByTimeAsync(90 * SECOND)
    expect(asked).toEqual([
      "KXEURUSD15M-27FEB031700",
      "KXUSDJPY15M-27FEB031700",
      "KXEURUSD15M-27FEB031715",
      "KXUSDJPY15M-27FEB031715",
      "KXEURUSD15M-27FEB031715",
      "KXUSDJPY15M-27FEB031715",
    ])
    // The event that began at 17:00 also draws what came before it.
    const before = utc(3, 21, 59)
    expect(rates.reading("USDJPY", before, 0)?.ts).toBe(before)
    const values = rates.values("USDJPY")
    expect(values).toHaveLength(46 * 60)
    expect(values.at(-1)?.ts).toBe(utc(3, 22, 1))
  })

  it("stop over the weekend after one at the close, and begin again with it", async () => {
    const close = utc(5, 22)
    const { rates, asked } = await start(close - 90 * SECOND)
    await vi.advanceTimersByTimeAsync(90 * SECOND)
    expect(rates.reading("EURUSD", close, 0)?.ts).toBe(close)
    const until = asked.length
    await vi.advanceTimersByTimeAsync(48 * HOUR)
    expect(asked).toHaveLength(until)
    expect(rates.reading("EURUSD", Date.now(), MINUTE)).toBeNull()
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(asked.slice(until)).toEqual(["KXEURUSD15M-27FEB071715"])
    expect(rates.state("EURUSD").problem).toBeNull()
    expect(rates.reading("EURUSD", Date.now(), 0)?.ts).toBe(Date.now())
  })

  it("leave out the price that Kalshi repeats in the pause of a market", async () => {
    // Gold pauses from 17:00 to 18:00. Kalshi goes on drawing.
    const { rates } = await start(utc(3, 23, 5), { rows: [GOLD] })
    const opens = utc(3, 23)
    expect(rates.reading("GOLD", opens, HOUR)).toBeNull()
    expect(rates.reading("GOLD", opens + SECOND, HOUR)?.ts).toBe(opens + SECOND)
  })

  it("go out once more when an answer at a whole minute lacks the second that ended then", async () => {
    const turn = NOW + 30 * SECOND
    const charts: Partial<FakeChartsRequest> = {
      // A second behind at the turn itself.
      lacks: () => (Date.now() === turn ? HOUR : 0),
    }
    const { rates, asked } = await start(NOW, { againMs: 1_500 }, charts)
    await vi.advanceTimersByTimeAsync(31 * SECOND)
    expect(rates.state("EURUSD").newestTs).toBeLessThan(turn)
    expect(asked).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(SECOND)
    expect(rates.values("EURUSD").map(({ ts }) => ts)).toContain(turn)
    expect(asked).toHaveLength(3)
    // Nothing is missing at the next one.
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(asked).toHaveLength(4)
  })

  it("asks once more for a second that stays away, and then waits for its next turn", async () => {
    const { asked } = await start(
      NOW,
      { againMs: 1_500 },
      { lacks: () => HOUR }
    )
    await vi.advanceTimersByTimeAsync(10 * SECOND)
    asked.length = 0
    // Up to right before the turn at 17:01.
    await vi.advanceTimersByTimeAsync(75 * SECOND)
    expect(asked).toHaveLength(2)
  })

  it("end with stop", async () => {
    const { rates, asked } = await start(NOW)
    rates.stop()
    await vi.advanceTimersByTimeAsync(HOUR)
    expect(asked).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it("are refused for a price without a chart of seconds", () => {
    expect(() =>
      startUnderlyingRates({
        rest: { read: () => Promise.reject(new Error()) },
        clock: systemClock,
        rows: [rowOf("USDCHF")],
      })
    ).toThrow("USDCHF")
  })
})

describe("a request that brings nothing", () => {
  it("leaves the values before it, counts, and is over with the next good one", async () => {
    let answer: unknown
    const onRead = vi.fn()
    const { rates } = await start(NOW, { onRead }, { instead: () => answer })
    answer = new Error("The connection to Kalshi failed.")
    await vi.advanceTimersByTimeAsync(90 * SECOND)
    expect(rates.state("EURUSD")).toMatchObject({
      askedTs: NOW,
      newestTs: NOW,
      failures: 2,
      problem: "The connection to Kalshi failed.",
    })
    expect(rates.reading("EURUSD", NOW, 0)?.ts).toBe(NOW)
    expect(rates.reading("EURUSD", Date.now(), MINUTE)).toBeNull()
    answer = undefined
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(rates.state("EURUSD")).toMatchObject({ failures: 0, problem: null })
    expect(onRead).toHaveBeenCalledTimes(4)
    expect(onRead).toHaveBeenLastCalledWith("EURUSD", rates.state("EURUSD"))
  })

  it("is given up when the next one is due", async () => {
    vi.setSystemTime(NOW)
    const ended: unknown[] = []
    rates = startUnderlyingRates({
      rest: {
        read: (_path, { signal } = {}) =>
          new Promise((_, reject) =>
            signal?.addEventListener("abort", () => {
              ended.push(signal.reason)
              reject(signal.reason as Error)
            })
          ),
      },
      clock: systemClock,
      rows: [EURO],
    })
    await vi.advanceTimersByTimeAsync(30 * SECOND)
    expect(ended).toHaveLength(1)
    expect(rates.state("EURUSD")).toMatchObject({ failures: 1 })
    expect(rates.state("EURUSD").problem).toContain("did not answer")
  })

  it.each([
    ["no chart", {}],
    ["another price", details("GBPUSD", "1s")],
    ["minutes", details("EURUSD", "1m")],
    ["no second", details("EURUSD", "1s")],
  ])("says so for %s", async (_what, body) => {
    const { rates } = await start(NOW, {}, { instead: () => body })
    expect(rates.state("EURUSD").problem).toMatch(/^Kalshi (has no|drew)/)
  })
})

function details(asset: string, interval: string) {
  return { live_data: { details: { asset, interval, timeseries: [] } } }
}
