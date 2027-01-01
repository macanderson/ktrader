import { learnFrom, trustAt } from "@ktrader/core/learning/trust"
import { memoryStore } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import type { BarsLoader } from "./bars"
import { fakePast, windowAt } from "./testing/fake-past"
import {
  addEarlierDay,
  advanceTrust,
  beginNightlyTrust,
  keptTrustOn,
  nightlyTrustFrom,
  readLearned,
  readLearning,
  readTrust,
} from "./trust"
import type { Lessons } from "./trust"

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

describe("the trust in the odds of the nightly numbers", () => {
  /** The midnight that ended the last saved day. */
  const MIDNIGHT = Date.UTC(2026, 11, 28)
  const NAME = `trust/nightly/${SERIES}.json`

  /** Saved days, of which the first `without` have no such odds. */
  async function* days(count: number, without = 0): AsyncGenerator<Lessons> {
    for (let i = 0; i < count; i++) {
      const through = MIDNIGHT - (count - 1 - i) * DAY
      const bars = Array.from({ length: 96 }, (_, at) =>
        windowAt(
          through - (95 - at) * WINDOW,
          0.3,
          i < without ? undefined : 0.7
        )
      )
      yield await Promise.resolve({ bars, through })
    }
  }
  const windows = (from: number, to: number, ours: number) =>
    Array.from({ length: (to - from) / WINDOW }, (_, i) =>
      windowAt(from + (i + 1) * WINDOW, ours)
    )
  const nightly = (store: Store) => readTrust(store, SERIES, "nightly")

  it("begins with the saved days and goes on with what has finished since", async () => {
    const store = memoryStore()
    const { load, asked } = fakePast({ ours: 0.3, nightly: 0.7 })
    const go = (now: number) =>
      advanceTrust(store, SERIES, load, now, undefined, "nightly")
    // Reading those weeks from Kalshi would take hours, so nobody does.
    expect(await go(NOW)).toBe(false)
    expect(asked).toEqual([])
    expect(await nightly(store)).toBeNull()

    expect(await beginNightlyTrust(store, SERIES, days(30), NOW)).toBe(true)
    const from = MIDNIGHT - 30 * DAY
    expect(await nightly(store)).toEqual({
      begunTs: NOW,
      through: MIDNIGHT,
      ...learnFrom(null, windows(from, MIDNIGHT, 0.7)),
    })
    // It has begun, and is not begun again.
    expect(await beginNightlyTrust(store, SERIES, days(30), NOW)).toBe(false)

    expect(await go(NOW)).toBe(false)
    const wanted = { series: SERIES, from: MIDNIGHT + WINDOW, to: CLOSE }
    expect(asked).toEqual([{ ...wanted, numbers: "nightly" }])
    expect(await nightly(store)).toEqual({
      begunTs: NOW,
      through: CLOSE,
      ...learnFrom(null, windows(from, CLOSE, 0.7)),
    })
  })

  it("never touches the trust in the usual odds, and learns nothing from them", async () => {
    const [alone, both] = [memoryStore(), memoryStore()]
    const usual = fakePast({ ours: 0.3 })
    const { load } = fakePast({ ours: 0.3, nightly: 0.7 })
    await catchUp(alone, usual.load, NOW)
    await catchUp(both, load, NOW)
    await beginNightlyTrust(both, SERIES, days(30), NOW)
    await advanceTrust(both, SERIES, load, NOW, undefined, "nightly")
    const bytes = async (store: Store) =>
      new TextDecoder().decode((await store.read(`trust/${SERIES}.json`))?.body)
    expect(await bytes(both)).toBe(await bytes(alone))
    expect(await readLearned(both)).toEqual(await readLearned(alone))

    // The results were on the side of the nightly odds, and not on that of the usual ones.
    const shareIn = (learned: Parameters<typeof trustAt>[0] | undefined) =>
      trustAt(learned ?? null, NOW)[1]?.share ?? 0
    const learning = await readLearning(both, [SERIES], "nightly")
    expect(shareIn(learning.learned[SERIES])).toBeGreaterThan(0.5)
    expect(learning.through).toEqual({ [SERIES]: CLOSE })
    expect(shareIn((await readLearned(both))[SERIES])).toBeLessThan(0)
  })

  it("leaves out the days from before there were such odds", async () => {
    const store = memoryStore()
    expect(await beginNightlyTrust(store, SERIES, days(5, 5), NOW)).toBe(false)
    expect(await nightly(store)).toBeNull()
    expect(await beginNightlyTrust(store, SERIES, days(30, 10), NOW)).toBe(true)
    const from = MIDNIGHT - 20 * DAY
    expect(await nightly(store)).toEqual({
      begunTs: NOW,
      through: MIDNIGHT,
      ...learnFrom(null, windows(from, MIDNIGHT, 0.7)),
    })
  })

  it("waits for markets whose night is not there yet", async () => {
    const store = memoryStore()
    await beginNightlyTrust(store, SERIES, days(20), NOW)
    const before = await store.read(NAME)
    const { load } = fakePast({ ours: 0.3 })
    expect(
      await advanceTrust(store, SERIES, load, NOW, undefined, "nightly")
    ).toBe(false)
    expect((await store.read(NAME))?.etag).toBe(before?.etag)
  })

  it("adds once what the months before had taught", async () => {
    const old = windows(Date.UTC(2026, 8, 1), Date.UTC(2026, 10, 1), 0.7)
    const earlier = JSON.stringify(learnFrom(null, old).learned)
    const name = `trust/nightly/earlier/${SERIES}.json`
    const { load } = fakePast({ nightly: 0.7 })
    const doubtIn = async (store: Store): Promise<number> =>
      trustAt((await nightly(store))?.learned ?? null, NOW)[1]?.error ?? 9
    const [without, early, late] = [memoryStore(), memoryStore(), memoryStore()]
    await early.write(name, earlier)
    for (const store of [without, early, late])
      await beginNightlyTrust(store, SERIES, days(20), NOW)
    await late.write(name, earlier)
    for (const store of [without, early, late])
      await advanceTrust(store, SERIES, load, NOW, undefined, "nightly")
    expect(await doubtIn(early)).toBeLessThan(await doubtIn(without))
    expect(await doubtIn(late)).toBeCloseTo(await doubtIn(early), 12)
  })
})

describe("a day from before the trust in the odds of the nightly numbers began", () => {
  const NAME = `trust/nightly/${SERIES}.json`
  const EARLIER = `trust/nightly/earlier/${SERIES}.json`
  /** The first day that the app has by itself, and the end of the last one. */
  const FIRST = Date.UTC(2026, 11, 8)
  const LAST = Date.UTC(2026, 11, 28)

  /** The windows of whole days with the odds of the nightly numbers, or with those in the place of the usual ones. */
  const windows = (from: number, to: number, isInPlace = false) =>
    Array.from({ length: (to - from) / WINDOW }, (_, i) => {
      const closeTs = from + (i + 1) * WINDOW
      return isInPlace ? windowAt(closeTs, 0.7) : windowAt(closeTs, 0.3, 0.7)
    })
  const dayBefore = (midnight: number) => windows(midnight - DAY, midnight)
  async function* own(): AsyncGenerator<Lessons> {
    yield await Promise.resolve({ bars: windows(FIRST, LAST), through: LAST })
  }
  async function begun(): Promise<Store> {
    const store = memoryStore()
    await beginNightlyTrust(store, SERIES, own(), NOW)
    return store
  }
  /** Without the last digits: the same numbers were added up in another order. */
  const rounded = (learned: unknown): unknown =>
    JSON.parse(
      JSON.stringify(learned, (_, value: unknown) =>
        typeof value === "number" ? Number(value.toPrecision(9)) : value
      )
    )
  const known = async (store: Store) =>
    rounded((await readTrust(store, SERIES, "nightly"))?.learned)
  /** What is known when every day from `from` on was learned in a row. */
  const inARow = (from: number, to = LAST) =>
    rounded(learnFrom(null, windows(from, to, true)).learned)
  const earlierIn = async (store: Store): Promise<unknown> => {
    const body = (await store.read(EARLIER))?.body
    return body && rounded(JSON.parse(new TextDecoder().decode(body)))
  }

  it("counts as if every day had been learned in a row", async () => {
    const store = await begun()
    const nights = (await readTrust(store, SERIES, "nightly"))?.nights
    expect(await nightlyTrustFrom(store, SERIES)).toBe(FIRST)
    for (const midnight of [FIRST, FIRST - DAY, FIRST - 2 * DAY]) {
      expect(await addEarlierDay(store, SERIES, dayBefore(midnight))).toBe(true)
      expect(await nightlyTrustFrom(store, SERIES)).toBe(midnight - DAY)
      expect(await known(store)).toEqual(inARow(midnight - DAY))
      expect(await earlierIn(store)).toEqual(inARow(midnight - DAY, FIRST))
    }
    // They say what was trusted at the time.
    expect((await readTrust(store, SERIES, "nightly"))?.nights).toEqual(nights)

    // Learning goes on, and the earlier document does not come in a second time.
    const { load } = fakePast({ ours: 0.3, nightly: 0.7 })
    await advanceTrust(store, SERIES, load, NOW, undefined, "nightly")
    expect(await known(store)).toEqual(inARow(FIRST - 3 * DAY, CLOSE))
  })

  it("leaves the word that the bot's server has learned last", async () => {
    // The earlier days are a job's work too. They say nothing about who learns the new ones.
    const store = memoryStore()
    await beginNightlyTrust(store, SERIES, own(), NOW, true)
    await addEarlierDay(store, SERIES, dayBefore(FIRST))
    const standInFrom = async () =>
      (await readLearning(store, [SERIES], "nightly")).standInFrom
    expect(await standInFrom()).toEqual({ [SERIES]: LAST })
    const { load } = fakePast({ ours: 0.3, nightly: 0.7 })
    await advanceTrust(store, SERIES, load, NOW, undefined, "nightly")
    expect(await standInFrom()).toEqual({})
  })

  it("counts once, also when a run stopped between the two documents", async () => {
    const midnights = [FIRST, FIRST - DAY]
    const add = (store: Store, midnight: number) =>
      addEarlierDay(store, SERIES, dayBefore(midnight))
    const whole = await begun()
    for (const midnight of midnights) await add(whole, midnight)

    for (const stopsAt of midnights) {
      const store = await begun()
      for (const midnight of midnights) {
        const before = await store.read(NAME)
        await add(store, midnight)
        if (midnight !== stopsAt || !before) continue
        await store.write(NAME, before.body)
        await add(store, midnight)
      }
      await add(store, FIRST)
      expect(await known(store)).toEqual(await known(whole))
      expect(await earlierIn(store)).toEqual(await earlierIn(whole))
    }
  })

  it("goes in front of the days that somebody left, whenever that was", async () => {
    const left = FIRST - 5 * DAY
    const { learned } = learnFrom(null, windows(left, FIRST, true))
    const leave = (store: Store) =>
      store.write(EARLIER, JSON.stringify(learned))

    // It is there before the trust has taken it in.
    const early = await begun()
    await leave(early)
    expect(await nightlyTrustFrom(early, SERIES)).toBe(left)
    await addEarlierDay(early, SERIES, dayBefore(left))
    expect(await known(early)).toEqual(inARow(left - DAY))
    expect(await earlierIn(early)).toEqual(inARow(left - DAY, FIRST))

    // It comes when two of its days are in. The others follow one by one, and none counts twice.
    const late = await begun()
    for (const midnight of [FIRST, FIRST - DAY])
      await addEarlierDay(late, SERIES, dayBefore(midnight))
    await leave(late)
    for (let day = 2; day <= 5; day++) {
      expect(await nightlyTrustFrom(late, SERIES)).toBe(FIRST - day * DAY)
      await addEarlierDay(late, SERIES, dayBefore(FIRST - day * DAY))
    }
    expect(await known(late)).toEqual(inARow(left - DAY))
    expect(await earlierIn(late)).toEqual(inARow(left - DAY, FIRST))
  })

  it("changes nothing without a market that has such odds", async () => {
    const store = await begun()
    const usual = windows(FIRST - DAY, FIRST, true)
    for (const bars of [[], usual])
      expect(await addEarlierDay(store, SERIES, bars)).toBe(false)
    expect(await known(store)).toEqual(inARow(FIRST))
    expect(await earlierIn(store)).toBeUndefined()
  })

  it("has nothing to stand in front of until the trust itself has begun", async () => {
    const store = memoryStore()
    expect(await nightlyTrustFrom(store, SERIES)).toBeNull()
    await addEarlierDay(store, SERIES, dayBefore(FIRST))
    expect(await nightlyTrustFrom(store, SERIES)).toBeNull()
    expect(await readTrust(store, SERIES, "nightly")).toBeNull()
    // It is not lost: the trust takes it in when it begins.
    await beginNightlyTrust(store, SERIES, own(), NOW)
    expect(await known(store)).toEqual(inARow(FIRST - DAY))
  })
})

describe("keptTrustOn", () => {
  const night = (day: number, share: number) => ({
    ts: day * DAY,
    trust: [{ share, error: 0.1 }],
  })
  const nights = [night(100, 0.2), night(101, 0.3), night(103, 0.4)]

  it("answers with the night that a market opened in", () => {
    expect(keptTrustOn({ nights }, 100 * DAY)).toEqual(night(100, 0.2).trust)
    expect(keptTrustOn({ nights }, 101 * DAY - 1)).toEqual(
      night(100, 0.2).trust
    )
    expect(keptTrustOn({ nights }, 101 * DAY)).toEqual(night(101, 0.3).trust)
    // A day without a night of its own goes by the night before it.
    expect(keptTrustOn({ nights }, 102 * DAY + 5)).toEqual(
      night(101, 0.3).trust
    )
    expect(keptTrustOn({ nights }, 200 * DAY)).toEqual(night(103, 0.4).trust)
  })

  it("does not answer for a moment before its first night, and not without a night", () => {
    expect(keptTrustOn({ nights }, 100 * DAY - 1)).toBeNull()
    expect(keptTrustOn({ nights }, 0)).toBeNull()
    expect(keptTrustOn({ nights: [] }, 100 * DAY)).toBeNull()
  })

  it("keeps a night in which nothing was trusted yet apart from a night that it does not have", () => {
    const early = [{ ts: 100 * DAY, trust: [] }, ...nights.slice(1)]
    expect(keptTrustOn({ nights: early }, 100 * DAY + 1)).toEqual([])
    expect(keptTrustOn({ nights: early }, 100 * DAY - 1)).toBeNull()
  })

  it("no longer answers for the nights that the document has let go", async () => {
    const store = memoryStore()
    const { load } = fakePast({ ours: 0.7 })
    await catchUp(store, load, NOW)
    const young = await readTrust(store, SERIES)
    const first = young?.nights[0]?.ts ?? 0
    expect(young && keptTrustOn(young, first)).not.toBeNull()

    await catchUp(store, load, NOW + 70 * DAY)
    const old = await readTrust(store, SERIES)
    expect(old?.nights).toHaveLength(100)
    expect(old?.nights[0]?.ts).toBeGreaterThan(first)
    expect(old && keptTrustOn(old, first)).toBeNull()
    expect(old && keptTrustOn(old, old.nights[0]?.ts ?? 0)).not.toBeNull()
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
      taughtDay: { [SERIES]: Math.floor(CLOSE / DAY) },
      standInFrom: {},
    })
    expect(await readLearning(store, ["KXBTCD"])).toEqual({
      learned: {},
      through: {},
      taughtDay: {},
      standInFrom: {},
    })
    // A day without a trade taught nothing.
    await advanceTrust(store, "KXBTCD", () => Promise.resolve([]), NOW)
    expect(await readLearned(store)).toEqual({ [SERIES]: learned })
  })

  it("says by which day a market taught last, while learning goes on without one", async () => {
    const store = memoryStore()
    await catchUp(store, fakePast().load, NOW)
    // Kalshi answers for none of the markets any more.
    await catchUp(store, () => Promise.resolve([]), NOW + 2 * DAY)
    const { through, taughtDay } = await readLearning(store, [SERIES])
    expect(through[SERIES]).toBeGreaterThan(CLOSE + DAY)
    expect(taughtDay[SERIES]).toBe(Math.floor(CLOSE / DAY))
  })
})
