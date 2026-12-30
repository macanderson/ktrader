import type { MinuteHistory } from "@ktrader/feeds/history"
import { coinOf } from "@ktrader/kalshi/coins"
import { describe, expect, it } from "vitest"

import { createMinuteHistories, createMinuteHistory } from "./history"
import { fakeCharts } from "./testing/fake-charts"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const NOW = Date.UTC(2026, 11, 28, 14, 20)

/** Two days of prices from the exchanges. */
const exchanges: MinuteHistory = {
  closes: Array.from({ length: 2 * 24 * 60 }, (_, i) => ({
    ts: NOW - (2 * 24 * 60 - 1 - i) * MINUTE,
    close: 49_990,
    traded: true,
  })),
  statuses: [
    { id: "bitstamp-history", label: "Bitstamp", okTs: NOW, error: null },
  ],
}

const load = (missing: (closeTs: number) => boolean) =>
  createMinuteHistory(
    fakeCharts(NOW, () => 50_000, missing),
    () => Promise.resolve(exchanges)
  )(NOW)

describe("createMinuteHistory", () => {
  it("takes the last day from the official index and the day before from the exchanges", async () => {
    const { closes, statuses } = await load(() => false)
    expect(closes.map(({ ts }) => ts)).toEqual(
      exchanges.closes.map(({ ts }) => ts)
    )
    expect(closes[0]).toEqual({ ts: closes[0]?.ts, close: 49_990 })
    const official = closes.filter(({ moved }) => moved !== undefined)
    expect(official.length).toBeGreaterThanOrEqual(26 * 60)
    expect(official).toEqual(closes.slice(-official.length))
    expect(official.every(({ close }) => close === 50_000)).toBe(true)
    expect(statuses).toEqual([
      ...exchanges.statuses,
      {
        id: "index-history",
        label: "Official index, last 26 hours",
        okTs: NOW,
        error: null,
      },
    ])
  })

  it("lets the exchanges stand in for the hours without a chart", async () => {
    const { closes, statuses } = await load(
      (closeTs) => closeTs > NOW - 6 * HOUR && closeTs < NOW
    )
    expect(closes).toHaveLength(exchanges.closes.length)
    const before = closes.find(({ ts }) => ts === NOW - 5 * HOUR)
    expect(before).toEqual({ ts: NOW - 5 * HOUR, close: 49_990 })
    expect(closes.at(-1)?.close).toBe(50_000)
    expect(statuses.at(-1)).toMatchObject({
      okTs: NOW,
      error: expect.stringContaining("missing") as string,
    })
  })

  it("reads another coin from that coin's own index and its own pair on the exchanges", async () => {
    const xrp = coinOf("XRP")
    if (!xrp) throw new Error("XRP is not listed")
    const asked: { symbol?: string }[] = []
    const charts: string[] = []
    const official = fakeCharts(NOW, () => 0.75141, undefined, 5)
    const read = createMinuteHistory(
      {
        read: (path, options) => {
          charts.push(options?.params?.event_ticker ?? "")
          return official.read(path, options)
        },
      },
      (options) => {
        asked.push(options)
        return Promise.resolve({
          closes: exchanges.closes.map((one) => ({ ...one, close: 0.75 })),
          statuses: exchanges.statuses,
        })
      },
      xrp
    )
    const { closes } = await read(NOW)
    expect(asked).toEqual([{ now: NOW, symbol: "XRP" }])
    expect(charts.length).toBeGreaterThan(0)
    expect(charts.every((event) => event.startsWith("KXXRPD-"))).toBe(true)
    // The index has five decimals. Nothing of it is lost on the way.
    expect(closes.at(-1)?.close).toBeCloseTo(0.75141, 7)
    expect(closes[0]?.close).toBe(0.75)
  })

  it("asks the exchanges for Bitcoin as it always did", async () => {
    const asked: object[] = []
    await createMinuteHistory(
      fakeCharts(NOW, () => 50_000),
      (options) => {
        asked.push(options)
        return Promise.resolve(exchanges)
      }
    )(NOW)
    expect(asked).toEqual([{ now: NOW }])
  })

  it("keeps one reader for each coin, which remembers that coin's charts", async () => {
    const xrp = coinOf("XRP")
    if (!xrp) throw new Error("XRP is not listed")
    const charts: string[] = []
    const official = fakeCharts(NOW, () => 0.75141, undefined, 5)
    const read = createMinuteHistories(
      {
        read: (path, options) => {
          charts.push(options?.params?.event_ticker ?? "")
          return official.read(path, options)
        },
      },
      () => Promise.resolve(exchanges)
    )
    const seriesAsked = () =>
      new Set(charts.map((event) => event.split("-")[0]))
    await read(NOW, xrp)
    const first = charts.length
    expect(seriesAsked()).toEqual(new Set(["KXXRPD"]))
    // Bitcoin's when no coin is named.
    await read(NOW)
    expect(seriesAsked()).toEqual(new Set(["KXXRPD", "KXBTCD"]))
    // The hours that are over are not read a second time.
    const before = charts.length
    await read(NOW, xrp)
    expect(charts.length - before).toBeLessThan(first)
    expect(
      charts.slice(before).every((event) => event.startsWith("KXXRPD-"))
    ).toBe(true)
  })

  it("does without Kalshi", async () => {
    const { closes, statuses } = await load(() => true)
    expect(closes).toEqual(
      exchanges.closes.map(({ ts, close }) => ({ ts, close }))
    )
    expect(statuses.at(-1)?.okTs).toBeNull()
  })
})
