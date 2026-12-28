import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { createClock } from "./clock"

const NOW = Date.UTC(2026, 11, 28, 19, 0)

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
})
afterEach(() => {
  vi.useRealTimers()
})

it("trusts this device while the server agrees", () => {
  const clock = createClock()
  expect(clock.now()).toBe(NOW)
  // Whether it is right nobody knows before the server has spoken.
  expect(clock.offset).toBeNull()
  // Three tenths of a second is how long the message took.
  clock.set(NOW - 300)
  expect(clock.now()).toBe(NOW)
  expect(clock.offset).toBe(0)
  clock.heard(NOW - 100)
  expect(clock.now()).toBe(NOW)
})

it("follows the server when this device is wrong", () => {
  const clock = createClock()
  clock.set(NOW + 3_600_000)
  vi.advanceTimersByTime(5_000)
  expect(clock.now()).toBe(NOW + 3_605_000)
  expect(clock.offset).toBe(3_600_000)
  // The device's clock was set right in the meantime.
  clock.set(Date.now() - 100)
  expect(clock.offset).toBe(0)
  clock.set(Date.now() - 20_000)
  expect(clock.offset).toBe(-20_000)
})

it("is never behind something that has already arrived", () => {
  const clock = createClock()
  clock.heard(NOW + 400)
  expect(clock.now()).toBe(NOW + 400)
  clock.heard(NOW + 200)
  expect(clock.now()).toBe(NOW + 400)
  // Nobody sends a price from next year.
  clock.heard(NOW + 366 * 86_400_000)
  expect(clock.now()).toBe(NOW + 400)
})
