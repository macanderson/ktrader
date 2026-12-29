import { memoryStore } from "@ktrader/db"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { systemClock } from "../clock"
import { LEASE_PATIENCE_MS, takeLease, waitForLease } from "./lease"

const NOW = Date.UTC(2026, 11, 28, 15)
const MINUTE = 60_000

describe("takeLease", () => {
  it("gives a job to one run at a time", async () => {
    const store = memoryStore()
    const first = await takeLease(store, "history", NOW, NOW + 5 * MINUTE)
    expect(first).not.toBeNull()
    expect(await takeLease(store, "history", NOW + 1, NOW + MINUTE)).toBeNull()
    // Another job is nobody's business.
    expect(await takeLease(store, "archive", NOW, NOW + MINUTE)).not.toBeNull()
  })

  it("is free again after a release", async () => {
    const store = memoryStore()
    const first = await takeLease(store, "history", NOW, NOW + 5 * MINUTE)
    await first?.release()
    expect(
      await takeLease(store, "history", NOW + 1, NOW + MINUTE)
    ).not.toBeNull()
  })

  it("runs out by itself when a run never came back", async () => {
    const store = memoryStore()
    await takeLease(store, "history", NOW, NOW + 5 * MINUTE)
    const late = NOW + 5 * MINUTE
    expect(
      await takeLease(store, "history", late - 1, late + MINUTE)
    ).toBeNull()
    expect(
      await takeLease(store, "history", late, late + MINUTE)
    ).not.toBeNull()
  })

  it("leaves a lease alone that somebody else took in the meantime", async () => {
    const store = memoryStore()
    const first = await takeLease(store, "history", NOW, NOW + MINUTE)
    const second = await takeLease(
      store,
      "history",
      NOW + MINUTE,
      NOW + 9 * MINUTE
    )
    await first?.release()
    expect(
      await takeLease(store, "history", NOW + 2 * MINUTE, NOW + 3 * MINUTE)
    ).toBeNull()
    await second?.release()
  })

  it("lets only one of two runs that start together through", async () => {
    const store = memoryStore()
    const both = await Promise.all([
      takeLease(store, "history", NOW, NOW + MINUTE),
      takeLease(store, "history", NOW, NOW + MINUTE),
    ])
    expect(both.filter((lease) => lease !== null)).toHaveLength(1)
  })
})

describe("waitForLease", () => {
  const SECOND = 1_000
  beforeEach(() => void vi.useFakeTimers({ now: NOW }))
  afterEach(() => void vi.useRealTimers())
  const wait = (store: ReturnType<typeof memoryStore>, signal?: AbortSignal) =>
    waitForLease({
      store,
      job: "kalshi",
      clock: systemClock,
      until: NOW + 10 * MINUTE,
      signal,
    })
  const take = (store: ReturnType<typeof memoryStore>) =>
    takeLease(store, "kalshi", Date.now(), Date.now() + MINUTE)

  it("gets the lease before a job that asks for it every minute", async () => {
    const store = memoryStore()
    const learning = await take(store)
    const waiting = wait(store)
    await vi.advanceTimersByTimeAsync(12 * SECOND)
    await learning?.release()
    // Learning is quicker, but somebody was here first.
    expect(await take(store)).toBeNull()
    await vi.advanceTimersByTimeAsync(5 * SECOND)
    const lease = await waiting
    expect(lease).not.toBeNull()
    expect(await take(store)).toBeNull()
    await lease?.release()
    expect(await take(store)).not.toBeNull()
  })

  it("does not lose the word of the waiting one when the lease is given back at that moment", async () => {
    const store = memoryStore()
    const learning = await take(store)
    const waiting = wait(store)
    await Promise.all([
      learning?.release(),
      vi.advanceTimersByTimeAsync(5 * SECOND),
    ])
    expect(await waiting).not.toBeNull()
  })

  it("holds nobody up after it is gone", async () => {
    const store = memoryStore()
    const learning = await take(store)
    void wait(store)
    await vi.advanceTimersByTimeAsync(SECOND)
    await learning?.release()
    // The function with the waiting job died here: its timers never fire.
    vi.setSystemTime(NOW + 20 * SECOND)
    expect(await take(store)).not.toBeNull()
  })

  it("gives up in time, and when it is told to", async () => {
    const store = memoryStore()
    await takeLease(store, "kalshi", NOW, NOW + 20 * MINUTE)
    const waiting = wait(store)
    await vi.advanceTimersByTimeAsync(LEASE_PATIENCE_MS + SECOND)
    expect(await waiting).toBeNull()

    const stop = new AbortController()
    const stopped = wait(store, stop.signal)
    stop.abort()
    await vi.advanceTimersByTimeAsync(5 * SECOND)
    expect(await stopped).toBeNull()
  })
})
