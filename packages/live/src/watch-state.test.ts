import {
  RESULT_SIGN_SAYS,
  RESULT_SIGNS,
  startResultSign,
} from "@ktrader/core/watch/result-sign"
import { memoryStore } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import { gapSignsDocument, startSavedGapSign } from "./gap-signs"
import { NO_RESULT_SIGNS, resultSignDocuments, streamKey } from "./result-signs"
import type { SavedResultStream } from "./result-signs"
import {
  forgetRun,
  NEWS_KEPT,
  readWatchNews,
  saveWatchChoice,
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
    expect(news?.text).toContain("does not say that the edge is gone")
    expect(news?.text).toContain("how many a year all signs together aim at")
    expect(news?.text).toContain("can ring by chance more often than that")
  })

  it("tells of a doubt only when the owner wants it", () => {
    const doubted = gaps({ doubts: [PLACE] })
    expect(watchNews(doubted, none, false)).toEqual([])
    expect(watchNews(doubted, none, true)).toMatchObject([
      {
        title: "a sign of the watch is in doubt",
        text: expect.stringContaining("more often than that") as string,
      },
    ])
  })

  it("keeps the newest, oldest first", () => {
    const alarms = Array.from({ length: NEWS_KEPT + 3 }, (_, i) => PLACE + i)
    const news = watchNews(gaps({ alarms }), none, false)
    expect(news.map(({ ts }) => ts / DAY - 1)).toEqual(alarms.slice(3))
  })
})

const stream: SavedResultStream = {
  side: "paper",
  series: "KXETH15M",
  hash: "a".repeat(64),
  version: null,
  has: true,
  seenTs: PLACE * DAY,
  state: { ...startResultSign(), lastTs: PLACE * DAY, counted: 4, alarms: 1 },
  rounds: [],
  rang: [PLACE * DAY],
  doubted: [],
  runs: ["gone"],
}

it("tells of a sign that read a bot in the words of the sign, and names the bot, the rule and the contracts", () => {
  const record = {
    ...NO_RESULT_SIGNS,
    streams: { [streamKey(stream)]: stream },
  }
  const news = watchNews(null, { results: record, odds: record }, false)
  expect(news).toHaveLength(RESULT_SIGNS.length)
  for (const sign of RESULT_SIGNS)
    expect(news.map(({ text }) => text)).toContainEqual(
      expect.stringContaining(
        `${RESULT_SIGN_SAYS[sign]} (the paper bot, a rule of your own, Ethereum's 15-minute windows)`
      )
    )
  // These keep their number.
  for (const { text } of news) expect(text).not.toContain("more often")
})

it("calls an alarm of the odds no lost edge: it also comes while the rule earns", () => {
  const record = {
    ...NO_RESULT_SIGNS,
    streams: { [streamKey(stream)]: { ...stream, doubted: [PLACE * DAY - 1] } },
  }
  const titles = (records: Parameters<typeof watchNews>[1]) =>
    watchNews(null, records, true).map(({ title }) => title)
  const doubt = "a sign of the watch is in doubt"
  expect(titles({ results: null, odds: record })).toEqual([
    doubt,
    "a strategy's odds may lie too far from the price",
  ])
  expect(titles({ results: record, odds: null })).toEqual([
    doubt,
    "an edge may have faded",
  ])
})

it("forgetRun begins a stream of a deleted run again, and takes its alarm back", async () => {
  const store = memoryStore()
  const other = { ...stream, series: "KXSOL15M", runs: ["other"] }
  const streams = { [streamKey(stream)]: stream, [streamKey(other)]: other }
  await resultSignDocuments.results.save(store, {
    ...NO_RESULT_SIGNS,
    streams,
  })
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
      goesBy: { falseAlarmsAYear: 2, tellsDoubt: false, resultDetectors: 8 },
      began: USUAL_WATCH_STATE,
    })
    await gapSignsDocument.save(store, gaps({ alarms: [PLACE] }))
    await saveWatchState(store, null)
    const { value } = await watchStateDocument.load(store)
    expect(value).toMatchObject({ falseAlarmsAYear: 2, resultDetectors: 8 })
    expect(value && watchYears(value, "results")).toBe(8)
    const end = (PLACE + 1) * DAY
    expect(await readWatchNews(store, end + 7 * DAY - 1)).toHaveLength(1)
    expect(await readWatchNews(store, end + 7 * DAY)).toEqual([])
  })

  it("goes by the usual number before there is a document", () => {
    expect(watchYears(USUAL_WATCH_STATE, "gaps")).toBe(8)
    expect(watchYears(USUAL_WATCH_STATE, "results")).toBe(2)
  })
})

describe("saveWatchChoice", () => {
  const monthly = { falseAlarmsAYear: 12, tellsDoubt: true }

  it("has the watch go by it at once, with the detectors that there are, and tells of the doubts of this week", async () => {
    const store = memoryStore()
    await gapSignsDocument.save(store, gaps({ doubts: [PLACE] }))
    await saveWatchState(store, {
      goesBy: { falseAlarmsAYear: 1, tellsDoubt: false, resultDetectors: 9 },
      began: USUAL_WATCH_STATE,
    })
    await saveWatchChoice(store, monthly)
    const { value } = await watchStateDocument.load(store)
    expect(value).toMatchObject({ ...monthly, resultDetectors: 9 })
    expect(value?.news).toHaveLength(1)
  })

  it("is not undone by a run that had read the choice before it", async () => {
    const store = memoryStore()
    await saveWatchChoice(store, monthly)
    const goesBy = {
      falseAlarmsAYear: 1,
      tellsDoubt: false,
      resultDetectors: 6,
    }
    await saveWatchState(store, { goesBy, began: USUAL_WATCH_STATE })
    expect((await watchStateDocument.load(store)).value).toMatchObject({
      ...monthly,
      resultDetectors: 6,
    })
    // One that began after it read it from the database, or found a newer one there.
    await saveWatchState(store, { goesBy, began: monthly })
    expect((await watchStateDocument.load(store)).value).toMatchObject(goesBy)
  })
})
