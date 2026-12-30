import { learnFrom, trustAt } from "@ktrader/core/learning/trust"
import { memoryStore } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import type { BarsLoader } from "./bars"
import { fakePast, windowAt } from "./testing/fake-past"
import { advanceTrust, readLearned, readLearning, readTrust } from "./trust"

const MINUTE = 60_000
const WINDOW = 15 * MINUTE
const DAY = 24 * 60 * MINUTE
/** A Monday, a few seconds after a window closed. */
const CLOSE = Date.UTC(2026, 11, 28, 15)
const NOW = CLOSE + 20_000
const SERIES = "KXBTC15M"

type Store = ReturnType<typeof memoryStore>

/** Works until there is nothing left to do. Returns how many calls that took. */
async function catchUp(
  store: Store,
  load: BarsLoader,
  now: number
): Promise<number> {
  let calls = 1
  while (await advanceTrust(store, SERIES, load, now)) calls++
  return calls
}

describe("advanceTrust", () => {
  it("learns from the past month and a half, a day at a time", async () => {
    const store = memoryStore()
    const { load, asked } = fakePast({ ours: 0.7 })
    expect(await readTrust(store, SERIES)).toBeNull()
    expect(await catchUp(store, load, NOW)).toBe(45)
    expect(asked[0]).toEqual({
      series: SERIES,
      from: CLOSE - 45 * DAY + WINDOW,
      to: CLOSE - 44 * DAY,
    })

    const windows = Array.from({ length: 45 * 96 }, (_, i) =>
      windowAt(CLOSE - (45 * 96 - 1 - i) * WINDOW, 0.7)
    )
    const state = await readTrust(store, SERIES)
    expect(state).toEqual({ through: CLOSE, ...learnFrom(null, windows) })
    // Our odds were right and Kalshi's were not.
    for (const { share } of trustAt(state?.learned ?? null, NOW))
      expect(share).toBeGreaterThan(0.7)
  })

  it("adds once what the months before had taught", async () => {
    const old = Array.from({ length: 60 * 96 }, (_, i) =>
      windowAt(Date.UTC(2026, 10, 1) - i * WINDOW, 0.7)
    )
    const earlier = learnFrom(null, old).learned
    const { load } = fakePast({ ours: 0.7 })
    const doubtIn = async (store: Store): Promise<number> =>
      trustAt((await readTrust(store, SERIES))?.learned ?? null, NOW)[1]
        ?.error ?? 9

    // It may be there from the start, or come when the app has watched for weeks.
    const [without, early, late] = [memoryStore(), memoryStore(), memoryStore()]
    const name = `trust/earlier/${SERIES}.json`
    await early.write(name, JSON.stringify(earlier))
    for (const store of [without, early, late]) await catchUp(store, load, NOW)
    expect(await doubtIn(late)).toBe(await doubtIn(without))
    await late.write(name, JSON.stringify(earlier))
    for (const store of [without, early, late])
      for (const windows of [1, 2])
        await catchUp(store, load, NOW + windows * WINDOW)

    expect(await doubtIn(early)).toBeLessThan(await doubtIn(without))
    expect(await doubtIn(late)).toBeCloseTo(await doubtIn(early), 12)
    for (const store of [early, late])
      expect((await readTrust(store, SERIES))?.learned?.first).toBe(
        earlier?.first
      )
  })

  it("adds what has finished since, and saves nothing without news", async () => {
    const store = memoryStore()
    const { load, asked } = fakePast()
    await catchUp(store, load, NOW)
    const version = async () => (await store.read(`trust/${SERIES}.json`))?.etag
    const before = await version()
    asked.length = 0
    expect(await catchUp(store, load, NOW + 14 * MINUTE)).toBe(1)
    expect(asked).toEqual([])
    const late = fakePast({ missing: [CLOSE + WINDOW] })
    expect(await catchUp(store, late.load, NOW + WINDOW)).toBe(1)
    expect(await version()).toBe(before)

    expect(await catchUp(store, load, NOW + WINDOW)).toBe(1)
    expect((await readTrust(store, SERIES))?.through).toBe(CLOSE + WINDOW)
  })

  it("keeps a hundred nights and goes on with what it knew", async () => {
    const store = memoryStore()
    const { load } = fakePast({ ours: 0.7 })
    await catchUp(store, load, NOW)
    await catchUp(store, load, NOW + 70 * DAY)
    const state = await readTrust(store, SERIES)
    expect(state?.nights).toHaveLength(100)
    expect(state?.nights.at(-1)?.ts).toBe(Date.UTC(2027, 2, 8))
    expect(state?.learned?.first).toBe((state?.learned?.day ?? 0) - 115)
  })

  it("starts over when its document is damaged", async () => {
    const store = memoryStore()
    const { load } = fakePast()
    await catchUp(store, load, NOW)
    const name = `trust/${SERIES}.json`
    const saved = new TextDecoder().decode((await store.read(name))?.body)
    for (const damaged of [
      "{",
      saved.replace(/"weight":[\d.e-]+/, '"weight":null'),
      saved.replace(/"today":\[\{[^}]*\},/, '"today":['),
    ]) {
      expect(damaged).not.toBe(saved)
      await store.write(name, new TextEncoder().encode(damaged))
      expect(await readTrust(store, SERIES)).toBeNull()
    }
    expect(await catchUp(store, load, NOW)).toBe(45)
  })

  it("gets past a day on which nothing traded", async () => {
    const store = memoryStore()
    const nothing: BarsLoader = () => Promise.resolve([])
    expect(await advanceTrust(store, SERIES, nothing, NOW)).toBe(true)
    expect(await readTrust(store, SERIES)).toEqual({
      through: CLOSE - 44 * DAY,
      learned: null,
      nights: [],
    })
    expect(await catchUp(store, fakePast().load, NOW)).toBe(44)
  })

  it("throws its work away when another one was quicker", async () => {
    const store = memoryStore()
    const { load } = fakePast()
    const slow: BarsLoader = async (request) => {
      await advanceTrust(store, SERIES, load, NOW)
      await advanceTrust(store, SERIES, load, NOW)
      return load(request)
    }
    expect(await advanceTrust(store, SERIES, slow, NOW)).toBe(false)
    expect((await readTrust(store, SERIES))?.through).toBe(CLOSE - 43 * DAY)
  })

  it("keeps what it knows when Kalshi does not answer", async () => {
    const store = memoryStore()
    await catchUp(store, fakePast().load, NOW)
    const fail = () => Promise.reject(new Error("no answer"))
    await expect(
      advanceTrust(store, SERIES, fail, NOW + WINDOW)
    ).rejects.toThrow("no answer")
    expect((await readTrust(store, SERIES))?.through).toBe(CLOSE)
  })
})

describe("readLearned", () => {
  it("answers with every series that has learned something", async () => {
    const store = memoryStore()
    expect(await readLearned(store)).toEqual({})
    const { load } = fakePast({ ours: 0.7 })
    await catchUp(store, load, NOW)
    const learned = (await readTrust(store, SERIES))?.learned
    expect(learned).toBeTruthy()
    expect(await readLearned(store)).toEqual({ [SERIES]: learned })
    // How far it has come goes with it, for whoever has to notice that learning stopped.
    expect(await readLearning(store)).toEqual({
      learned: { [SERIES]: learned },
      through: { [SERIES]: CLOSE },
    })
    expect(await readLearning(store, ["KXBTCD"])).toEqual({
      learned: {},
      through: {},
    })
    // A day without a trade taught nothing.
    await advanceTrust(store, "KXBTCD", () => Promise.resolve([]), NOW)
    expect(await readLearned(store)).toEqual({ [SERIES]: learned })
  })
})
