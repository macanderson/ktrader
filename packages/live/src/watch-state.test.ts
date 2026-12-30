import { startResultSign } from "@ktrader/core/watch/result-sign"
import { memoryStore } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import { gapSignsDocument, startSavedGapSign } from "./gap-signs"
import { resultSignDocuments, streamKey } from "./result-signs"
import type { SavedResultStream } from "./result-signs"
import {
  forgetRun,
  NEWS_KEPT,
  readWatchNews,
  saveWatchState,
  seriesWords,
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

it("names the contracts of every series, also of one that is in no list", () => {
  expect(["KXETH15M", "KXBTCD", "KXHIGHNY"].map(seriesWords)).toEqual([
    "Ethereum's 15-minute windows",
    "Bitcoin's hourly price levels",
    "the contracts KXHIGHNY",
  ])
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

it("forgetRun begins a stream of a deleted run again, and takes its alarm back", async () => {
  const store = memoryStore()
  const stream: SavedResultStream = {
    side: "paper",
    series: "KXETH15M",
    hash: "a".repeat(64),
    version: null,
    has: true,
    state: { ...startResultSign(), lastTs: PLACE * DAY, counted: 4, alarms: 1 },
    rounds: [],
    rang: [PLACE * DAY],
    doubted: [],
    runs: ["gone"],
  }
  const other = { ...stream, series: "KXSOL15M", runs: ["other"] }
  const streams = { [streamKey(stream)]: stream, [streamKey(other)]: other }
  await resultSignDocuments.results.save(store, { read: {}, streams })
  await saveWatchState(store, null)
  await forgetRun(store, "gone")
  const { value } = await resultSignDocuments.results.load(store)
  expect(value?.streams).toEqual({
    ...streams,
    [streamKey(stream)]: {
      ...stream,
      state: { ...startResultSign(), lastTs: PLACE * DAY },
      rang: [],
      runs: [],
    },
  })
  const news = await readWatchNews(store, PLACE * DAY)
  expect(news.map(({ id }) => id)).toEqual([
    expect.stringContaining("KXSOL15M"),
  ])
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
