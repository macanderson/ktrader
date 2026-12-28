import { memoryStore } from "@ktrader/db"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { systemClock } from "../clock"
import { abortAt, finishedBy, reportOf } from "./report"
import { blobLike } from "./testing/market"

const NOW = Date.UTC(2026, 11, 28, 17, 5)

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})
afterEach(() => vi.useRealTimers())

describe("finishedBy", () => {
  it("is true as soon as the work is done, and leaves no timer behind", async () => {
    const done = finishedBy(systemClock, NOW + 5_000, Promise.resolve("x"))
    expect(await done).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it("is false when the work fails, without waiting", async () => {
    const failed = Promise.reject(new Error("No."))
    expect(await finishedBy(systemClock, NOW + 5_000, failed)).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it("stops waiting at the given moment", async () => {
    let finish: () => void = () => undefined
    const slow = new Promise<void>((resolve) => (finish = resolve))
    const waiting = finishedBy(systemClock, NOW + 5_000, slow)
    let answer: boolean | null = null
    void waiting.then((value) => (answer = value))
    await vi.advanceTimersByTimeAsync(4_999)
    expect(answer).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    expect(answer).toBe(false)
    // Finishing late changes nothing, and breaks nothing.
    finish()
    expect(await waiting).toBe(false)
  })

  it("does not wait at all for a moment that has passed", async () => {
    const never = new Promise(() => undefined)
    const waiting = finishedBy(systemClock, NOW - 1, never)
    await vi.advanceTimersByTimeAsync(0)
    expect(await waiting).toBe(false)
  })
})

describe("abortAt", () => {
  it("fires at the given moment", async () => {
    const { signal } = abortAt(systemClock, NOW + 1_000)
    await vi.advanceTimersByTimeAsync(999)
    expect(signal.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(signal.aborted).toBe(true)
  })

  it("fires when the request it belongs to is given up", () => {
    const parent = new AbortController()
    const { signal } = abortAt(systemClock, NOW + 1_000, parent.signal)
    parent.abort()
    expect(signal.aborted).toBe(true)

    const gone = abortAt(systemClock, NOW + 1_000, parent.signal)
    expect(gone.signal.aborted).toBe(true)
  })

  it("can be called off, so that nothing fires later", async () => {
    const parent = new AbortController()
    const { signal, cancel } = abortAt(systemClock, NOW + 1_000, parent.signal)
    cancel()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(2_000)
    parent.abort()
    expect(signal.aborted).toBe(false)
  })
})

describe("reportOf", () => {
  it("says how long the job took, and that file storage is missing when it is", () => {
    const clock = systemClock
    vi.advanceTimersByTime(1_250)
    const rest = { did: { rows: 3 }, left: null }
    expect(reportOf("test", { store: blobLike(), clock }, NOW, rest)).toEqual({
      job: "test",
      startedTs: NOW,
      tookMs: 1_250,
      missing: [],
      did: { rows: 3 },
      left: null,
    })
    const without = reportOf("test", { store: memoryStore(), clock }, NOW, {
      ...rest,
      left: "More to do.",
      missing: ["database", "file_storage"],
    })
    expect(without.missing).toEqual(["database", "file_storage"])
    expect(without.left).toBe("More to do.")
  })
})
