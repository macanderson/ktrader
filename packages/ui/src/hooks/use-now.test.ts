import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createClock } from "@ktrader/ui/hooks/use-now"

const SECOND = 1000
/** What this device believes. */
const DEVICE = Date.UTC(2026, 11, 9, 19, 21, 30)

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(DEVICE + 250)
})
afterEach(() => {
  vi.useRealTimers()
})

describe("the clock behind the countdowns", () => {
  it("reads the device's clock in whole seconds", () => {
    expect(createClock().read()).toBe(DEVICE)
  })

  it("moves forward when the device is slow", () => {
    const clock = createClock()
    clock.heard(DEVICE + 250 + 40 * SECOND)
    expect(clock.read()).toBe(DEVICE + 40 * SECOND)
  })

  it("moves back when the device is fast, once two messages agree", () => {
    const clock = createClock()
    clock.heard(DEVICE + 250 - 40 * SECOND)
    expect(clock.read()).toBe(DEVICE)
    clock.heard(DEVICE + 250 - 40 * SECOND)
    expect(clock.read()).toBe(DEVICE - 40 * SECOND)
  })

  it("does not mind messages that take a moment", () => {
    const clock = createClock()
    clock.heard(DEVICE + 250 - 900)
    clock.heard(DEVICE + 250 - 900)
    expect(clock.read()).toBe(DEVICE)
  })

  it("forgets a late message when the next one is on time", () => {
    const clock = createClock()
    for (const late of [60 * SECOND, 0, 60 * SECOND])
      clock.heard(DEVICE + 250 - late)
    expect(clock.read()).toBe(DEVICE)
  })

  it("ticks just after each full second of the corrected time, until it is stopped", () => {
    const clock = createClock()
    clock.heard(DEVICE + 850)
    const seen: number[] = []
    const stop = clock.subscribe(() => seen.push(clock.read() - DEVICE))
    vi.advanceTimersByTime(149)
    expect(seen).toEqual([])
    vi.advanceTimersByTime(2 * SECOND + 20)
    expect(seen).toEqual([SECOND, 2 * SECOND, 3 * SECOND])
    stop()
    vi.advanceTimersByTime(5 * SECOND)
    expect(seen).toHaveLength(3)
  })
})
