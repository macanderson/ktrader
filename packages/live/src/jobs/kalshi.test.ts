import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  BULK_PACE,
  BULK_PATIENCE,
  bulkRest,
  countAnswers,
  noAnswers,
  QUICK_PACE,
  quickRest,
} from "./kalshi"

/** Kalshi allows 200 tokens a second. The project stays below 40 (docs/jobs.md). */
const MOST_A_SECOND = 40
/** Tokens for one list of markets. */
const LIST_COST = 100
/** What Kalshi gives an address to start with. */
const START = 600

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
  it("stay below 40 tokens a second together", () => {
    expect(BULK_PACE.perSecond + QUICK_PACE.perSecond).toBeLessThan(
      MOST_A_SECOND
    )
    expect(BULK_PACE.capacity + QUICK_PACE.capacity).toBeLessThanOrEqual(START)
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

  it("lets the bulk reading through at its own pace and no faster", async () => {
    const fetch = empty()
    vi.stubGlobal("fetch", fetch)
    const bulk = bulkRest()
    const day = Array.from({ length: 40 }, () =>
      bulk.markets({ seriesTicker: "KXBTCD" })
    )
    await vi.advanceTimersByTimeAsync(0)
    const atOnce = fetch.mock.calls.length
    await vi.advanceTimersByTimeAsync(10_000)
    const inTenSeconds = fetch.mock.calls.length - atOnce
    // Ten seconds refill 200 tokens, which pay for two lists.
    expect(inTenSeconds).toBe((BULK_PACE.perSecond * 10) / LIST_COST)
    await vi.runAllTimersAsync()
    await Promise.all(day)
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
