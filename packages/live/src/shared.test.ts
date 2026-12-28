import type { LiveEvent } from "@ktrader/core"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import type { Hub, Listener } from "./hub"
import { shareHub } from "./shared"

const tick = (value: number): LiveEvent => ({
  type: "index",
  tick: { ts: value, value, source: "official" },
})

/** Makes hubs that only record what happens to them. */
function factory() {
  const made: { log: string[]; listeners: Set<Listener> }[] = []
  const create = (): Hub => {
    const log: string[] = []
    const listeners = new Set<Listener>()
    made.push({ log, listeners })
    return {
      start: () => void log.push("start"),
      stop: () => void log.push("stop"),
      on(listener) {
        listeners.add(listener)
        return () => void listeners.delete(listener)
      },
      snapshot: () => [tick(0)],
    }
  }
  return { made, create }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it("starts one hub for all listeners and catches each of them up", () => {
  const { made, create } = factory()
  const shared = shareHub(create)
  expect(made).toHaveLength(0)

  const first: LiveEvent[] = []
  const second: LiveEvent[] = []
  shared.join((event) => first.push(event))
  made[0]?.listeners.forEach((listen) => listen(tick(1)))
  shared.join((event) => second.push(event))
  made[0]?.listeners.forEach((listen) => listen(tick(2)))

  expect(made).toHaveLength(1)
  expect(made[0]?.log).toEqual(["start"])
  expect(first).toEqual([tick(0), tick(1), tick(2)])
  expect(second).toEqual([tick(0), tick(2)])
})

it("stops ten seconds after the last listener has left", () => {
  const { made, create } = factory()
  const shared = shareHub(create)
  const leaveFirst = shared.join(() => undefined)
  const leaveSecond = shared.join(() => undefined)
  leaveFirst()
  // Leaving twice must not count as the other one leaving.
  leaveFirst()
  vi.advanceTimersByTime(60_000)
  expect(made[0]?.log).toEqual(["start"])

  leaveSecond()
  vi.advanceTimersByTime(9_999)
  expect(made[0]?.log).toEqual(["start"])
  vi.advanceTimersByTime(1)
  expect(made[0]?.log).toEqual(["start", "stop"])
  expect(vi.getTimerCount()).toBe(0)

  shared.join(() => undefined)
  expect(made).toHaveLength(2)
})

it("keeps running for a page that comes straight back", () => {
  const { made, create } = factory()
  const shared = shareHub(create)
  shared.join(() => undefined)()
  vi.advanceTimersByTime(5_000)
  shared.join(() => undefined)
  vi.advanceTimersByTime(60_000)
  expect(made).toHaveLength(1)
  expect(made[0]?.log).toEqual(["start"])
})

it("does not trust a hub that slept through its own end", () => {
  const { made, create } = factory()
  const shared = shareHub(create)
  shared.join(() => undefined)()
  // The server was frozen: time has passed but no timer has run.
  vi.setSystemTime(Date.now() + 60_000)
  shared.join(() => undefined)
  expect(made.map(({ log }) => log)).toEqual([["start", "stop"], ["start"]])
  vi.advanceTimersByTime(60_000)
  expect(made[1]?.log).toEqual(["start"])
})
