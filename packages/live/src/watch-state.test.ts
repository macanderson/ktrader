import { memoryStore } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import { gapSignsDocument, startSavedGapSign } from "./gap-signs"
import {
  NEWS_KEPT,
  readWatchNews,
  saveWatchState,
  USUAL_WATCH_STATE,
  watchNews,
  watchStateDocument,
  watchYears,
} from "./watch-state"

const DAY = 86_400_000
const PLACE = Date.UTC(2027, 0, 20) / DAY
const none = { results: null, odds: null }
const gaps = (changes: { alarms?: number[]; doubts?: number[] }) => ({
  signs: { "eth-15m": { ...startSavedGapSign(), ...changes } },
})

describe("watchNews", () => {
  it("tells of a gap sign that rang, at the end of its day", () => {
    const [news, ...others] = watchNews(gaps({ alarms: [PLACE] }), none, false)
    expect(others).toEqual([])
    expect(news).toMatchObject({
      id: `faded-gap-eth-15m-${String((PLACE + 1) * DAY)}`,
      ts: (PLACE + 1) * DAY,
      title: "an edge may have faded",
    })
    expect(news?.text).toContain("Ethereum's 15-minute windows")
    expect(news?.text).toContain("it stops nothing")
  })

  it("tells of a doubt only when the owner wants it", () => {
    const doubted = gaps({ doubts: [PLACE] })
    expect(watchNews(doubted, none, false)).toEqual([])
    expect(watchNews(doubted, none, true)).toMatchObject([
      { title: "a sign of the watch is in doubt" },
    ])
  })

  it("keeps the newest, oldest first", () => {
    const alarms = Array.from({ length: NEWS_KEPT + 3 }, (_, i) => PLACE + i)
    const news = watchNews(gaps({ alarms }), none, false)
    expect(news.map(({ ts }) => ts / DAY - 1)).toEqual(alarms.slice(3))
  })
})

describe("saveWatchState", () => {
  it("writes nothing while nobody has chosen and there is nothing to tell", async () => {
    const store = memoryStore()
    await saveWatchState(store, null)
    expect((await watchStateDocument.load(store)).etag).toBeNull()
  })

  it("keeps what the last run went by when this one had nothing to feed, and finds news that a run did not write down", async () => {
    const store = memoryStore()
    await saveWatchState(store, {
      falseAlarmsAYear: 2,
      tellsDoubt: false,
      detectors: 8,
    })
    await gapSignsDocument.save(store, gaps({ alarms: [PLACE] }))
    await saveWatchState(store, null)
    const { value } = await watchStateDocument.load(store)
    expect(value).toMatchObject({ falseAlarmsAYear: 2, detectors: 8 })
    expect(value && watchYears(value)).toBe(4)
    const end = (PLACE + 1) * DAY
    expect(await readWatchNews(store, end + 7 * DAY - 1)).toHaveLength(1)
    expect(await readWatchNews(store, end + 7 * DAY)).toEqual([])
  })

  it("goes by the usual number before there is a document", () => {
    expect(watchYears(USUAL_WATCH_STATE)).toBe(4)
  })
})
