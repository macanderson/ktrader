import { DOLLAR } from "@ktrader/core"
import { createEngine } from "@ktrader/core/live/engine"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { systemClock } from "../clock"
import { readDesk } from "./desk"
import { fakeMarket } from "./testing/market"

const SECOND = 1_000
const MINUTE = 60 * SECOND
/** A Monday in winter, five minutes after noon in New York. */
const START = Date.UTC(2026, 11, 28, 17, 5)
const WINDOW = "KXBTC15M-26DEC281215-15"

const newEngine = () =>
  createEngine({
    closes: [],
    learned: {},
    events: [],
    settings: { bankroll: 1_000 * DOLLAR, risk: "standard" },
  })

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(START)
})
afterEach(() => vi.useRealTimers())

describe("readDesk", () => {
  it("reads once the picture is whole, and leaves nothing running", async () => {
    const market = fakeMarket()
    const reading = readDesk({
      openHub: market.openHub,
      engine: newEngine(),
      clock: systemClock,
      listenMs: 11 * SECOND,
      needsIndex: true,
      until: START + MINUTE,
    })
    await vi.advanceTimersByTimeAsync(5 * SECOND)
    expect(market.hubsRunning()).toBe(1)
    await vi.advanceTimersByTimeAsync(10 * SECOND)
    const { desk, isWhole, ts } = await reading
    expect(isWhole).toBe(true)
    // Eleven seconds of Bitcoin prices, and not much more.
    expect(ts - START).toBeGreaterThanOrEqual(11 * SECOND)
    expect(ts - START).toBeLessThan(13 * SECOND)
    expect(desk.current?.spec.ticker).toBe(WINDOW)
    expect(desk.current?.quote?.bid).toBe(4_900)
    expect(desk.index).toMatchObject({ source: "estimate", value: 50_010 })
    expect(desk.hours.length).toBeGreaterThan(0)
    expect(market.hubsRunning()).toBe(0)
  })

  it("does not wait for Bitcoin when only Kalshi's prices are needed", async () => {
    const market = fakeMarket()
    const reading = readDesk({
      openHub: market.openHub,
      engine: newEngine(),
      clock: systemClock,
      listenMs: 0,
      needsIndex: false,
      until: START + MINUTE,
    })
    await vi.advanceTimersByTimeAsync(2 * SECOND)
    const { desk, isWhole, ts } = await reading
    expect(isWhole).toBe(true)
    expect(ts - START).toBeLessThan(2 * SECOND)
    expect(desk.current?.spec.ticker).toBe(WINDOW)
  })

  it("takes what is there when time runs out", async () => {
    const market = fakeMarket()
    market.kalshi.failure = new Error("Kalshi is away.")
    let asked = 0
    const reading = readDesk({
      openHub: market.openHub,
      engine: newEngine(),
      clock: systemClock,
      listenMs: 11 * SECOND,
      needsIndex: true,
      until: START + 20 * SECOND,
      beforeRead: () => {
        asked += 1
        return Promise.resolve()
      },
    })
    await vi.advanceTimersByTimeAsync(21 * SECOND)
    const { desk, isWhole, ts } = await reading
    expect(isWhole).toBe(false)
    expect(ts).toBe(START + 20 * SECOND)
    expect(desk.current).toBeNull()
    expect(asked).toBe(1)
    expect(market.hubsRunning()).toBe(0)
  })

  it("waits for the trades of the contract that trades now, and says so when they never came", async () => {
    const market = fakeMarket()
    market.kalshi.refused.add("trades")
    const reading = readDesk({
      openHub: market.openHub,
      engine: newEngine(),
      clock: systemClock,
      listenMs: 11 * SECOND,
      needsIndex: true,
      until: START + 20 * SECOND,
    })
    await vi.advanceTimersByTimeAsync(21 * SECOND)
    const { desk, isWhole, ts } = await reading
    expect(desk.current?.quote?.bid).toBe(4_900)
    expect(isWhole).toBe(false)
    expect(ts).toBe(START + 20 * SECOND)
  })

  it("stops the hub when reading fails", async () => {
    const market = fakeMarket()
    const reading = readDesk({
      openHub: market.openHub,
      engine: newEngine(),
      clock: systemClock,
      listenMs: 0,
      needsIndex: false,
      until: START + MINUTE,
      beforeRead: () => Promise.reject(new Error("No luck.")),
    })
    const failed = expect(reading).rejects.toThrow("No luck.")
    await vi.advanceTimersByTimeAsync(2 * SECOND)
    await failed
    expect(market.hubsRunning()).toBe(0)
  })

  it("gives up at once when the request was cancelled", async () => {
    const market = fakeMarket()
    const controller = new AbortController()
    const reading = readDesk({
      openHub: market.openHub,
      engine: newEngine(),
      clock: systemClock,
      listenMs: 11 * SECOND,
      needsIndex: true,
      until: START + MINUTE,
      signal: controller.signal,
    })
    await vi.advanceTimersByTimeAsync(3 * SECOND)
    controller.abort()
    await vi.advanceTimersByTimeAsync(SECOND)
    expect((await reading).isWhole).toBe(false)
    expect(market.hubsRunning()).toBe(0)
  })
})
