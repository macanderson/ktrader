import { memoryStore } from "@ktrader/db"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { systemClock } from "../clock"
import {
  LEASE_PATIENCE_MS,
  SERVER_PLACE,
  takeLease,
  takeTurns,
  TURN_MS,
  TurnLost,
  waitForLease,
} from "./lease"
import type { Queued } from "./lease"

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

  it("waits until the moment that it was told, and with its head start before one that came a little earlier", async () => {
    const store = memoryStore()
    const held = await takeLease(store, "kalshi", NOW, NOW + 20 * MINUTE)
    const tools = { store, job: "kalshi", clock: systemClock }
    const until = NOW + 20 * MINUTE
    const short = waitForLease({ ...tools, until, waitUntil: NOW + MINUTE })
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(await short).toBeNull()

    const archive = wait(store)
    await vi.advanceTimersByTimeAsync(MINUTE)
    const server = waitForLease({ ...tools, until, ...SERVER_PLACE })
    await vi.advanceTimersByTimeAsync(SECOND)
    await held?.release()
    await vi.advanceTimersByTimeAsync(10 * SECOND)
    const lease = await server
    expect(lease).not.toBeNull()
    await lease?.release()
    await vi.advanceTimersByTimeAsync(5 * SECOND)
    expect(await archive).not.toBeNull()
  })

  it("serves those who wait in the order in which they came", async () => {
    const store = memoryStore()
    const held = await take(store)
    const served: string[] = []
    const comes = async (name: string) => {
      const lease = await wait(store)
      served.push(name)
      await vi.advanceTimersByTimeAsync(0)
      await lease?.release()
    }
    const first = comes("first")
    await vi.advanceTimersByTimeAsync(2 * SECOND)
    // This one looks more often than the first one, and still comes second.
    const second = comes("second")
    await vi.advanceTimersByTimeAsync(4 * SECOND)
    await held?.release()
    await vi.advanceTimersByTimeAsync(20 * SECOND)
    await Promise.all([first, second])
    expect(served).toEqual(["first", "second"])
  })

  it("waits for one that a version without a line has put down as waiting", async () => {
    const store = memoryStore()
    const old = (wantedUntil: number) =>
      store.write(
        "jobs/leases/kalshi.json",
        JSON.stringify({ holder: "old", until: 0, wantedUntil })
      )
    await old(NOW + 15 * SECOND)
    expect(await take(store)).toBeNull()
    const waiting = wait(store)
    await vi.advanceTimersByTimeAsync(10 * SECOND)
    // The old one is still there and says so once more.
    await old(NOW + 25 * SECOND)
    await vi.advanceTimersByTimeAsync(10 * SECOND)
    let hasLease = false
    void waiting.then(() => (hasLease = true))
    await vi.advanceTimersByTimeAsync(0)
    expect(hasLease).toBe(false)
    await vi.advanceTimersByTimeAsync(10 * SECOND)
    expect(await waiting).not.toBeNull()
  })
})

describe("a place in line", () => {
  const SECOND = 1_000
  const PLACE: Queued = { name: "learning", forMs: 90 * SECOND }
  const ask = (
    store: ReturnType<typeof memoryStore>,
    now: number,
    queued?: Queued
  ) => takeLease(store, "kalshi", now, now + 5 * MINUTE, queued)

  it("is kept for a job that asks again within the time it gave", async () => {
    const store = memoryStore()
    const held = await ask(store, NOW)
    expect(await ask(store, NOW + SECOND, PLACE)).toBeNull()
    await held?.release()
    expect(await ask(store, NOW + 30 * SECOND)).toBeNull()
    expect(await ask(store, NOW + MINUTE, PLACE)).not.toBeNull()
  })

  it("holds nobody up once the job stays away", async () => {
    const store = memoryStore()
    const held = await ask(store, NOW)
    await ask(store, NOW + SECOND, PLACE)
    await held?.release()
    expect(await ask(store, NOW + 92 * SECOND)).not.toBeNull()
  })

  it("comes before one that has waited for less than the head start, and after one that has waited longer", async () => {
    for (const [waited, isFirst] of [
      [2 * MINUTE, true],
      [4 * MINUTE, false],
    ] as const) {
      const store = memoryStore()
      const held = await ask(store, NOW)
      const other = { name: "archive", forMs: 10 * MINUTE }
      await ask(store, NOW, other)
      await held?.release()
      const early = { ...PLACE, headStartMs: 3 * MINUTE }
      const lease = await ask(store, NOW + waited, early)
      expect(lease !== null).toBe(isFirst)
    }
  })

  it("counts the time that a job waited in its last run", async () => {
    const store = memoryStore()
    const held = await takeLease(store, "kalshi", NOW, NOW + 20 * MINUTE)
    const archive = { name: "archive", forMs: 15 * SECOND }
    await ask(store, NOW, archive)
    await ask(store, NOW + 10 * MINUTE, PLACE)
    await held?.release()
    // It was gone in between and held nobody up. Now that it is back it was here first.
    expect(await ask(store, NOW + 11 * MINUTE, archive)).not.toBeNull()
  })
})

describe("takeTurns", () => {
  const SECOND = 1_000
  beforeEach(() => void vi.useFakeTimers({ now: NOW }))
  afterEach(() => void vi.useRealTimers())
  const turns = (store: ReturnType<typeof memoryStore>, name = "history") =>
    takeTurns({
      store,
      job: "kalshi",
      name,
      clock: systemClock,
      until: NOW + 30 * MINUTE,
    })

  it("lets one that waits in between, but not before the turn is over", async () => {
    const store = memoryStore()
    const history = await turns(store)
    const archive = turns(store, "archive")
    await vi.advanceTimersByTimeAsync(TURN_MS - SECOND)
    await history?.next()
    let hasTurn = false
    void archive.then(() => (hasTurn = true))
    await vi.advanceTimersByTimeAsync(0)
    expect(hasTurn).toBe(false)

    await vi.advanceTimersByTimeAsync(SECOND)
    const again = history?.next()
    await vi.advanceTimersByTimeAsync(5 * SECOND)
    expect(hasTurn).toBe(true)
    let isBack = false
    void again?.then(() => (isBack = true))
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(isBack).toBe(false)
    await (await archive)?.release()
    await vi.advanceTimersByTimeAsync(5 * SECOND)
    expect(isBack).toBe(true)
  })

  it("goes on when nobody waits, and does not write anything for it", async () => {
    const store = memoryStore()
    const history = await turns(store)
    const version = (await store.read("jobs/leases/kalshi.json"))?.etag
    await vi.advanceTimersByTimeAsync(3 * TURN_MS)
    await history?.next()
    expect((await store.read("jobs/leases/kalshi.json"))?.etag).toBe(version)
  })

  it("ends the run when the turn does not come back in time", async () => {
    const store = memoryStore()
    const history = await turns(store)
    void turns(store, "archive")
    await vi.advanceTimersByTimeAsync(TURN_MS)
    const lost = expect(history?.next()).rejects.toBeInstanceOf(TurnLost)
    await vi.advanceTimersByTimeAsync(LEASE_PATIENCE_MS + SECOND)
    await lost
  })

  it("keeps a second run of the same job out while the first one is between two turns", async () => {
    const store = memoryStore()
    const history = await turns(store)
    const archive = turns(store, "archive")
    await vi.advanceTimersByTimeAsync(TURN_MS)
    void history?.next()
    await vi.advanceTimersByTimeAsync(5 * SECOND)
    expect(await archive).not.toBeNull()
    expect(await turns(store)).toBeNull()
  })
})
