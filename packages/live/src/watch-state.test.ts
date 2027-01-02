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
  failedSignsDocument,
  readWatchRecords,
  signTests,
  verdictsDocument,
} from "./sign-tests"
import type { MarketVerdict, WatchRecords } from "./sign-tests"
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
const NOW = (PLACE + 2) * DAY
/** Every document of the watch is missing but these. */
const recordsOf = (changes: Partial<WatchRecords>): WatchRecords => ({
  gaps: null,
  falls: null,
  streams: { results: null, odds: null },
  signals: null,
  verdicts: [],
  failed: {},
  ...changes,
})
const newsOf = (
  changes: Partial<WatchRecords>,
  tellsDoubt = false,
  now = NOW
) => watchNews(recordsOf(changes), tellsDoubt, now)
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
    const [news, ...others] = newsOf({ gaps: gaps({ alarms: [PLACE] }) })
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
    expect(newsOf({ gaps: doubted })).toEqual([])
    expect(newsOf({ gaps: doubted }, true)).toMatchObject([
      {
        title: "a sign of the watch is in doubt",
        text: expect.stringContaining("more often than that") as string,
      },
    ])
  })

  it("keeps the newest, oldest first", () => {
    const alarms = Array.from({ length: NEWS_KEPT + 3 }, (_, i) => PLACE + i)
    const news = newsOf({ gaps: gaps({ alarms }) })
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
  const news = newsOf({ streams: { results: record, odds: record } })
  expect(news).toHaveLength(RESULT_SIGNS.length)
  // These keep their number.
  for (const { text } of news) expect(text).not.toContain("more often")
  for (const sign of RESULT_SIGNS)
    expect(news.map(({ text }) => text)).toContainEqual(
      expect.stringContaining(
        `${RESULT_SIGN_SAYS[sign]} (the paper bot, a rule of your own, Ethereum's 15-minute windows)`
      )
    )
})

it("calls an alarm of the odds no lost edge: it also comes while the rule earns", () => {
  const record = {
    ...NO_RESULT_SIGNS,
    streams: { [streamKey(stream)]: { ...stream, doubted: [PLACE * DAY - 1] } },
  }
  const titles = (streams: WatchRecords["streams"]) =>
    newsOf({ streams }, true).map(({ title }) => title)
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
  await saveWatchState(store, null, NOW)
  await forgetRun(store, "gone", NOW)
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

describe("a sign that has failed its test", () => {
  const verdict = (
    place: number,
    changes: Partial<MarketVerdict> = {}
  ): MarketVerdict => ({
    sign: "gap",
    dataset: "eth-15m",
    place,
    verdict: "false",
    why: "The trades went on.",
    ts: (place + 60) * DAY,
    ...changes,
  })
  const twice = gaps({ alarms: [PLACE, PLACE + 30], doubts: [PLACE + 90] })
  const rang = (alarms: number[]) => ({
    signs: {
      "sol-15m": {
        ...{ lastPlace: PLACE + 200, counted: 0, refused: 0, lines: [] },
        alarms,
      },
    },
  })

  it("is silent for every series, its doubts too, and one false alarm is not enough", () => {
    const one = { gaps: twice, verdicts: [verdict(PLACE)] }
    expect(newsOf(one, true)).toHaveLength(3)
    const right = verdict(PLACE + 30, { verdict: "right" })
    expect(newsOf({ ...one, verdicts: [verdict(PLACE), right] })).toHaveLength(
      2
    )
    const both = [verdict(PLACE), verdict(PLACE + 30)]
    const others = gaps({ alarms: [PLACE, PLACE + 30] })
    Object.assign(others.signs, {
      "sol-15m": { ...startSavedGapSign(), alarms: [PLACE + 100] },
    })
    expect(newsOf({ gaps: others, verdicts: both }, true)).toEqual([])
  })

  it("leaves its place to the one on the fall of the gap, from that day on", () => {
    const verdicts = [verdict(PLACE), verdict(PLACE + 30)]
    // The second verdict came on day 90.
    const falls = rang([PLACE + 88, PLACE + 89, PLACE + 120])
    expect(newsOf({ gaps: twice, falls })).toHaveLength(2)
    const news = newsOf({ gaps: twice, falls, verdicts })
    expect(news.map(({ id, ts }) => [id.slice(0, 18), ts])).toEqual([
      ["faded-fall-sol-15m", (PLACE + 90) * DAY],
      ["faded-fall-sol-15m", (PLACE + 121) * DAY],
    ])
    expect(news[0]?.text).toContain("much closer to Kalshi's price")
    expect(news[0]?.text).toContain("Solana's 15-minute windows")
    expect(news[0]?.text).not.toContain("by itself")
    // That one has failed too.
    const fall = { sign: "fall", dataset: "sol-15m" } as const
    const failed = [verdict(PLACE + 88, fall), verdict(PLACE + 89, fall)]
    expect(
      newsOf({ gaps: twice, falls, verdicts: [...verdicts, ...failed] })
    ).toEqual([])
  })

  it("is silent for every bot when it reads the bots, and the other one goes on", () => {
    const early = Date.UTC(2027, 0, 5)
    const wins = { count: 400, sum: 5, weight: 400 }
    const streamOn = (series: string, ts: number) => ({
      ...stream,
      series,
      rang: [ts],
      judged: [{ ts, ...wins }],
    })
    const both = [
      streamOn("KXETH15M", early),
      streamOn("KXSOL15M", early),
      // Nobody has judged this one yet.
      { ...streamOn("KXXRP15M", early + 50 * DAY), hash: "b".repeat(64) },
    ]
    const record = {
      ...NO_RESULT_SIGNS,
      streams: Object.fromEntries(both.map((one) => [streamKey(one), one])),
    }
    const streams = { results: record, odds: record }
    // A round waits a day for its result, so the verdict comes a day after the 56.
    expect(newsOf({ streams }, false, early + 57 * DAY - 1)).toHaveLength(6)
    const news = newsOf({ streams }, false, early + 57 * DAY)
    expect(news.map(({ id }) => id.split("-")[1])).toEqual([
      "odds",
      "odds",
      "odds",
    ])
  })

  it("stays silent when a run that one of its false alarms came from is deleted", async () => {
    const store = memoryStore()
    const early = Date.UTC(2027, 0, 5)
    const now = early + 60 * DAY
    const wins = { count: 400, sum: 5, weight: 400 }
    const streamOn = (
      series: string,
      run: string,
      ts: number,
      isJudged = true
    ): SavedResultStream => ({
      ...{ ...stream, series, rang: [ts], runs: [run] },
      ...(isJudged ? { judged: [{ ts, ...wins }] } : {}),
    })
    const all = [
      streamOn("KXETH15M", "run-1", early),
      streamOn("KXSOL15M", "run-2", early),
      streamOn("KXXRP15M", "run-2", now - DAY, false),
    ]
    await resultSignDocuments.results.save(store, {
      ...NO_RESULT_SIGNS,
      streams: Object.fromEntries(all.map((one) => [streamKey(one), one])),
    })
    const test = async () =>
      signTests(await readWatchRecords(store), now).results
    const before = await test()
    expect(before).toMatchObject({ falseAlarms: 2, failedTs: early + 57 * DAY })
    await forgetRun(store, "run-1", now)
    const { value } = await resultSignDocuments.results.load(store)
    expect(value?.streams[streamKey(all[0]!)]?.rang).toEqual([])
    expect(await test()).toEqual(before)
    expect(watchNews(await readWatchRecords(store), true, now)).toEqual([])
    // The other sign on the bots stands.
    expect((await failedSignsDocument.load(store)).value).toEqual({
      failed: { results: early + 57 * DAY },
    })
  })

  it("leaves the news of watch/state.json with the next run", async () => {
    const store = memoryStore()
    await gapSignsDocument.save(store, twice)
    await saveWatchState(store, null, NOW)
    expect((await watchStateDocument.load(store)).value?.news).toHaveLength(2)
    await verdictsDocument.save(store, {
      verdicts: [verdict(PLACE), verdict(PLACE + 30)],
    })
    await saveWatchState(store, null, NOW)
    expect((await watchStateDocument.load(store)).value?.news).toEqual([])
  })
})

describe("saveWatchState", () => {
  it("writes nothing while nobody has chosen and there is nothing to tell", async () => {
    const store = memoryStore()
    await saveWatchState(store, null, NOW)
    expect((await watchStateDocument.load(store)).etag).toBeNull()
  })

  it("keeps what the last run went by when this one had nothing to feed, and finds news that a run did not write down", async () => {
    const store = memoryStore()
    await saveWatchState(
      store,
      {
        goesBy: { falseAlarmsAYear: 2, tellsDoubt: false, resultDetectors: 8 },
        began: USUAL_WATCH_STATE,
      },
      NOW
    )
    await gapSignsDocument.save(store, gaps({ alarms: [PLACE] }))
    await saveWatchState(store, null, NOW)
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
    await saveWatchState(
      store,
      {
        goesBy: { falseAlarmsAYear: 1, tellsDoubt: false, resultDetectors: 9 },
        began: USUAL_WATCH_STATE,
      },
      NOW
    )
    await saveWatchChoice(store, monthly, NOW)
    const { value } = await watchStateDocument.load(store)
    expect(value).toMatchObject({ ...monthly, resultDetectors: 9 })
    expect(value?.news).toHaveLength(1)
  })

  it("is not undone by a run that had read the choice before it", async () => {
    const store = memoryStore()
    await saveWatchChoice(store, monthly, NOW)
    const goesBy = {
      falseAlarmsAYear: 1,
      tellsDoubt: false,
      resultDetectors: 6,
    }
    await saveWatchState(store, { goesBy, began: USUAL_WATCH_STATE }, NOW)
    expect((await watchStateDocument.load(store)).value).toMatchObject({
      ...monthly,
      resultDetectors: 6,
    })
    // One that began after it read it from the database, or found a newer one there.
    await saveWatchState(store, { goesBy, began: monthly }, NOW)
    expect((await watchStateDocument.load(store)).value).toMatchObject(goesBy)
  })
})
