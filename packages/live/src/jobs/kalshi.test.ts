import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  BULK_MOST,
  BULK_PACE,
  BULK_PATIENCE,
  bulkRest,
  KALSHI_ADDRESS,
  learnedPace,
  countAnswers,
  noAnswers,
  QUICK_PACE,
  quickRest,
} from "./kalshi"

/** Tokens for one list of markets. */
const LIST_COST = 100

/** Kalshi, with no markets at all. It counts what it is asked. */
const empty = () =>
  vi.fn(() =>
    Promise.resolve(
      new Response(JSON.stringify({ markets: [], cursor: "" }), {
        headers: { "content-type": "application/json" },
      })
    )
  )

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe("the jobs' two ways to Kalshi", () => {
  it("fit into what Kalshi gives an address, at the fastest that bulk reading can learn", () => {
    expect(BULK_MOST).toBeGreaterThan(BULK_PACE.perSecond)
    expect(BULK_MOST + QUICK_PACE.perSecond).toBeLessThan(
      KALSHI_ADDRESS.perSecond
    )
    expect(BULK_PACE.capacity + QUICK_PACE.capacity).toBeLessThanOrEqual(
      KALSHI_ADDRESS.capacity
    )
  })

  it("do not make a quick read wait behind a day of bulk reading", async () => {
    const fetch = empty()
    vi.stubGlobal("fetch", fetch)
    const [bulk, quick] = [bulkRest(), quickRest()]

    // Far more than the bulk allowance holds: most of these stand in line.
    const day = Array.from({ length: 40 }, () =>
      bulk.markets({ seriesTicker: "KXBTCD" })
    )
    await vi.advanceTimersByTimeAsync(0)
    const asked = fetch.mock.calls.length
    expect(asked).toBeLessThan(day.length)

    let answered = false
    void quick.markets({ seriesTicker: "KXBTC15M" }).then(() => {
      answered = true
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(answered).toBe(true)
    expect(fetch.mock.calls.length).toBe(asked + 1)

    await vi.runAllTimersAsync()
    await Promise.all(day)
    expect(fetch.mock.calls.length).toBe(day.length + 1)
  })

  it("reads in bulk faster with every answer, up to what the others leave, and at the first pace again once Kalshi refuses", async () => {
    vi.resetModules()
    // A process of its own, which has learned nothing yet.
    const fresh = await import("./kalshi")
    let isRefusing = false
    const fetch = vi.fn(() =>
      isRefusing
        ? Promise.resolve(new Response("{}", { status: 429 }))
        : empty()()
    )
    vi.stubGlobal("fetch", fetch)
    const bulk = fresh.bulkRest()
    void Promise.allSettled(
      Array.from({ length: 400 }, () =>
        bulk.markets({ seriesTicker: "KXBTCD" })
      )
    )
    /** Tokens a second that were asked for in the next 100 seconds. */
    const rate = async (): Promise<number> => {
      const before = fetch.mock.calls.length
      await vi.advanceTimersByTimeAsync(100_000)
      return ((fetch.mock.calls.length - before) * LIST_COST) / 100
    }
    const first = await rate()
    expect(first).toBeGreaterThanOrEqual(BULK_PACE.perSecond)
    await rate()
    await rate()
    const fastest = await rate()
    expect(fastest).toBeGreaterThan(BULK_MOST - 2)
    expect(fastest).toBeLessThanOrEqual(BULK_MOST + 1)

    isRefusing = true
    await rate()
    expect(await rate()).toBeLessThanOrEqual(BULK_PACE.perSecond + 1)
  })

  it("tells the requests of two jobs apart that share a client at the same time", async () => {
    // Every other request is refused once.
    let asked = 0
    const answer = empty()
    vi.stubGlobal("fetch", () =>
      ++asked % 2 === 1
        ? Promise.resolve(new Response("{}", { status: 429 }))
        : answer()
    )
    const bulk = bulkRest()
    const lists = async (count: number): Promise<void> => {
      for (let i = 0; i < count; i++)
        await bulk.markets({ seriesTicker: "KXBTCD" })
    }
    const [archive, history] = [noAnswers(), noAnswers()]
    const both = Promise.all([
      countAnswers(archive, () => lists(3)),
      countAnswers(history, () => lists(1)),
    ])
    await vi.runAllTimersAsync()
    await both
    expect(archive.bulk.asked - archive.bulk.refused).toBe(3)
    expect(history.bulk.asked - history.bulk.refused).toBe(1)
    expect(archive.bulk.asked + history.bulk.asked).toBe(asked)
    expect(archive.quick).toEqual({ asked: 0, refused: 0 })
  })

  it("keeps asking in bulk while strangers use up what Kalshi gives the address, but not longer than a run, and not when Kalshi is down", async () => {
    for (const [status, asked] of [
      [429, BULK_PATIENCE + 4],
      [503, 4],
    ] as const) {
      const fetch = vi.fn(() => Promise.resolve(new Response("{}", { status })))
      vi.stubGlobal("fetch", fetch)
      const began = Date.now()
      const reading = bulkRest().markets({ seriesTicker: "KXBTCD" })
      const refused = expect(reading).rejects.toMatchObject({ status })
      await vi.runAllTimersAsync()
      await refused
      expect(fetch).toHaveBeenCalledTimes(asked)
      expect(Date.now() - began).toBeLessThan(800_000)
      // Never less than a second for each refusal, which is what a stay away without a time means.
      if (status === 429)
        expect(Date.now() - began).toBeGreaterThan((asked - 1) * 1_000)
    }
  })
})

describe("the pace that Kalshi's answers set", () => {
  const times = (count: number, what: () => void): void => {
    for (let i = 0; i < count; i++) what()
  }

  it("starts at the least, goes up with each answer, and never past the most", () => {
    const pace = learnedPace(20, 90)
    expect(pace.now()).toBe(20)
    times(5, pace.answered)
    expect(pace.now()).toBe(25)
    times(500, pace.answered)
    expect(pace.now()).toBe(90)
  })

  it("halves at a refusal, comes back, and stays for a day below the pace that was refused", () => {
    let ts = 0
    const pace = learnedPace(20, 90, () => ts)
    times(40, pace.answered)
    pace.refused()
    expect(pace.now()).toBe(30)
    times(500, pace.answered)
    expect(pace.now()).toBe(59)
    ts += 86_400_000 - 1
    pace.answered()
    expect(pace.now()).toBe(59)
    ts += 1
    pace.answered()
    expect(pace.now()).toBe(60)
  })

  it("never goes below the least, however often Kalshi refuses", () => {
    const pace = learnedPace(20, 90)
    times(50, pace.refused)
    expect(pace.now()).toBe(20)
    times(50, pace.answered)
    expect(pace.now()).toBe(20)
  })

  it("gives way when a quick read is refused, not only when its own are", async () => {
    vi.resetModules()
    const fresh = await import("./kalshi")
    let status = 200
    const fetch = vi.fn(() =>
      status === 200
        ? empty()()
        : Promise.resolve(new Response("{}", { status }))
    )
    vi.stubGlobal("fetch", fetch)
    const bulk = fresh.bulkRest()
    const learn = Promise.all(
      Array.from({ length: 60 }, () => bulk.markets({ seriesTicker: "KXBTCD" }))
    )
    await vi.runAllTimersAsync()
    await learn
    const before = fresh.bulkPaceNow()
    expect(before).toBeGreaterThan(2 * BULK_PACE.perSecond)
    status = 429
    const quick = fresh
      .quickRest()
      .markets({ seriesTicker: "KXBTC15M" })
      .catch(() => null)
    await vi.advanceTimersByTimeAsync(0)
    expect(fresh.bulkPaceNow()).toBe(before / 2)
    await vi.runAllTimersAsync()
    await quick
  })

  it("gives way at every refusal of the address, and at none of the account's own allowance", async () => {
    vi.resetModules()
    const fresh = await import("./kalshi")
    let status = 200
    vi.stubGlobal("fetch", () =>
      Promise.resolve(new Response("{}", { status }))
    )
    const ask = (kind: Parameters<typeof fresh.countedFetch>[0]) =>
      fresh.countedFetch(kind)("https://kalshi.test")
    for (let i = 0; i < 70; i++) await ask("bulk")
    expect(fresh.bulkPaceNow()).toBe(BULK_MOST)
    status = 429
    await ask("account")
    expect(fresh.bulkPaceNow()).toBe(BULK_MOST)
    for (const kind of ["shift", "capabilities"] as const) {
      const before = fresh.bulkPaceNow()
      await ask(kind)
      expect(fresh.bulkPaceNow(), kind).toBe(Math.max(20, before / 2))
    }
  })
})
