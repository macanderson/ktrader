/**
 * A process that has just started, with the real clients on a stand-in for Kalshi on this
 * computer: its answers over REST say whether the first connection has the right time.
 */
import { NOON, testClock } from "@ktrader/kalshi/testing/markets"
import { MockExchange } from "@ktrader/kalshi/testing/mock-exchange"
import { systemClock } from "@ktrader/live/clock"
import { openHub } from "@ktrader/live/open-hub"
import { afterEach, describe, expect, it, vi } from "vitest"

import { kalshiClock } from "./clock"

const MINUTE = 60_000
/** These wait for real sockets in real time, which takes longer on a busy machine. */
const SLOW = { timeout: 30_000 }

describe("the first connection of a process", SLOW, () => {
  const cleanups: (() => unknown)[] = []
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  })

  /** @param offMs How far the computer's clock is ahead of the true time, which is Kalshi's. */
  async function setUp(offMs: number, socketAheadMs: number) {
    const { now } = testClock(NOON)
    const exchange = await MockExchange.start({ now })
    cleanups.push(() => exchange.stop())
    exchange.transitMs = -socketAheadMs
    const clock = kalshiClock({ ...systemClock, now: () => now() + offMs })
    const witness = vi.spyOn(clock.measure, "witness")
    const set = vi.spyOn(clock.measure, "set")
    const hub = openHub({
      credentials: exchange.credentials,
      hosts: exchange.hosts,
      clock,
      measure: clock.measure,
    })
    cleanups.push(() => hub.stop())
    hub.start()
    await vi.waitFor(
      () => {
        // Three messages have to agree on the time.
        exchange.index(60_000.5)
        expect(witness).toHaveBeenCalled()
        expect(set).toHaveBeenCalled()
      },
      { timeout: 20_000, interval: 20 }
    )
    return { clock, offBy: () => Math.abs(clock.now() - now()) }
  }

  it("does not move the bot's time by an hour when its server alone has the wrong time", async () => {
    const { clock, offBy } = await setUp(0, 60 * MINUTE)
    expect(Math.abs(clock.measure.ahead() ?? Infinity)).toBeLessThan(1_000)
    expect(offBy()).toBeLessThan(1_000)
  })

  it("puts a computer right that is ten minutes ahead, because REST says the same", async () => {
    const { clock, offBy } = await setUp(10 * MINUTE, 0)
    expect(clock.measure.ahead()).not.toBeNull()
    expect(offBy()).toBeLessThan(MINUTE)
  })
})
