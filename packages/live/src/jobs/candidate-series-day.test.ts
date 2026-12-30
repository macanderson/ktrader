/**
 * The tests of `readCandidateSeriesDay`, in these parts:
 *
 * 1. the saved day: which markets it gives, and when a day waits or is gone for good
 * 2. a series that the watch waits with: nothing of it is read
 * 3. the odds of the nightly numbers: asked only for a rule that goes by them
 * 4. the trust in our odds: asked only for a rule that reads it, and which night it gives
 * 5. the times around news: what the judge hands over, and a day whose calendar nobody kept
 * 6. several parts at once: their order, and what `SeriesDay.leftOut` says
 *
 * The made-up days are in `../testing/candidate-days.ts` and `../testing/gap-days.ts`.
 */
import type { MarketBars } from "@ktrader/core"
import type { DocumentStore } from "@ktrader/db"
import { loadDataset, publishDataset, saveShard } from "@ktrader/db"
import { BITCOIN_15M } from "@ktrader/kalshi/coins"
import { describe, expect, it } from "vitest"

import { PAST_SERIES } from "../bars"
import type { LackingPart } from "../candidate-gaps"
import { rememberNights } from "../nights"
import {
  FULL_TRUST,
  HALF_TRUST,
  leaveTrust,
  momentOf,
  NO_NIGHTS,
  ONE,
  sayNightlyThrough,
  WINDOW,
  windowsOf,
} from "../testing/candidate-days"
import { windowAt } from "../testing/fake-past"
import { placeAt, saveDays, sayThrough } from "../testing/gap-days"
import { readCandidateSeriesDay } from "./candidate-series-day"
import type { CandidateWants } from "./candidate-series-day"
import { DATASETS, readHistoryState } from "./history"
import { blobLike } from "./testing/market"

const MINUTE = 60_000
const SERIES = ONE.series
const BITCOIN = BITCOIN_15M.series

const tickersOf = (markets: readonly MarketBars[]): string[] =>
  markets.map(({ ticker }) => ticker)

/** The store, and the names of everything that is read from it or listed in it. */
function listening(store: DocumentStore): {
  store: DocumentStore
  asked: string[]
} {
  const asked: string[] = []
  return {
    asked,
    store: {
      ...store,
      read(name) {
        asked.push(name)
        return store.read(name)
      },
      list(prefix, next) {
        asked.push(prefix)
        return store.list(prefix, next)
      },
    },
  }
}

/**
 * What the reader gives of a series on the made-up day `day`, for rules that read these
 * parts. `upstreamFrom`: the store that the state of the history job is read from before
 * the reader is asked, as the job does it. Give the plain store when `store` listens.
 */
async function read(
  store: DocumentStore,
  day: number,
  wants: Partial<CandidateWants> = {},
  {
    series = SERIES,
    waitsUntil,
    upstreamFrom = store,
  }: {
    series?: string
    waitsUntil?: (series: string) => number | null
    upstreamFrom?: DocumentStore
  } = {}
) {
  return readCandidateSeriesDay(
    store,
    await readHistoryState(upstreamFrom),
    series,
    placeAt(day),
    { nightly: false, fixedTrust: false, nightlyTrust: false, ...wants },
    waitsUntil
  )
}

const lacks = (
  who: LackingPart["who"],
  why: LackingPart["why"],
  canCome: boolean,
  series = SERIES
): LackingPart => ({ series, who, why, canCome })

/** The last close of the made-up day `day` as `windowsOf` makes it. */
const lastCloseOf = (day: number, count = 8): number =>
  momentOf(day, count * WINDOW)

describe("readCandidateSeriesDay: the saved day", () => {
  it("gives the markets that were saved for the day, and reads no other day", async () => {
    const plain = blobLike()
    const days = [windowsOf(0), windowsOf(1, 4), windowsOf(2)]
    await saveDays(plain, ONE.id, days)
    const { store, asked } = listening(plain)

    const { day, lacking } = await read(store, 1)

    expect(tickersOf(day.markets)).toEqual(tickersOf(days[1] ?? []))
    expect(day.series).toBe(SERIES)
    expect(day.leftOut).toEqual([])
    expect(lacking).toEqual([])
    const shards = (await loadDataset(plain, ONE.id))?.shards ?? []
    expect(asked.filter((name) => name.includes("/shards/"))).toEqual([
      `datasets/shards/${ONE.id}/${shards[1]?.name ?? ""}`,
    ])
  })

  it("gives a market back as it was saved", async () => {
    const store = blobLike()
    const [saved] = windowsOf(0, 1, {}, 0.6)
    await saveDays(store, ONE.id, [saved ? [saved] : []])

    const { day } = await read(store, 0)

    expect(day.markets).toEqual([saved])
  })

  it("takes the market that closes at the midnight which ends the day as one of that day", async () => {
    const store = blobLike()
    // As the history job saves them: the windows that open on a day, the last of which closes at the next midnight.
    const last = (day: number): MarketBars => windowAt(momentOf(day + 1))
    await saveDays(store, ONE.id, [
      [...windowsOf(0, 2), last(0)],
      [...windowsOf(1, 2), last(1)],
    ])

    expect(tickersOf((await read(store, 0)).day.markets)).toEqual(
      tickersOf([...windowsOf(0, 2), last(0)])
    )
    expect(tickersOf((await read(store, 1)).day.markets)).toEqual(
      tickersOf([...windowsOf(1, 2), last(1)])
    )
  })

  it("takes the day that the history job has just passed, and waits for the next", async () => {
    const plain = blobLike()
    // The history job is past the made-up days 0 and 1: it stands at the midnight that ends day 1.
    await saveDays(plain, ONE.id, [windowsOf(0), windowsOf(1)])

    expect(tickersOf((await read(plain, 1)).day.markets)).toHaveLength(8)

    const { store, asked } = listening(plain)
    const { day, lacking } = await read(store, 2, {}, { upstreamFrom: plain })

    expect(lacking).toEqual([lacks("every", "no_days", true)])
    expect(day.markets).toEqual([])
    expect(day.leftOut).toEqual(["every"])
    // Not even the list of saved days: the history job may be writing the day right now.
    expect(asked).toEqual([])
  })

  it("waits for a day while the history job is a moment short of its end", async () => {
    const store = blobLike()
    await saveDays(store, ONE.id, [windowsOf(0), windowsOf(1)])
    const history = await readHistoryState(store)
    const short = {
      ...history,
      through: { ...history.through, [ONE.id]: momentOf(2) - 1 },
    }
    const wants = { nightly: false, fixedTrust: false, nightlyTrust: false }

    const { lacking } = await readCandidateSeriesDay(
      store,
      short,
      SERIES,
      placeAt(1),
      wants
    )

    expect(lacking).toEqual([lacks("every", "no_days", true)])
  })

  it("takes a day that the list names as empty as a day without markets", async () => {
    const store = blobLike()
    await saveDays(store, ONE.id, [windowsOf(0), [], windowsOf(2)])

    const { day, lacking } = await read(store, 1, {
      nightly: true,
      fixedTrust: true,
      nightlyTrust: true,
    })

    expect(day.markets).toEqual([])
    expect(day.leftOut).toEqual([])
    // Nothing of a day without markets can be missing.
    expect(lacking).toEqual([])
  })

  it("reads no trust on a day without markets", async () => {
    const plain = blobLike()
    await saveDays(plain, ONE.id, [windowsOf(0), []])
    const { store, asked } = listening(plain)

    await read(store, 1, { fixedTrust: true, nightlyTrust: true })

    expect(asked.filter((name) => name.startsWith("trust/"))).toEqual([])
  })

  it("waits for a day that the history job is past and that the list does not name, whatever became of the list", async () => {
    const LIST = `datasets/manifests/${ONE.id}.json`
    const days = [windowsOf(0), windowsOf(1), [], windowsOf(3)]
    const lost = [lacks("every", "lost_days", true)]
    const lackingOn = async (store: DocumentStore, day: number) =>
      (await read(store, day)).lacking
    const saved = async (): Promise<DocumentStore> => {
      const store = blobLike()
      await saveDays(store, ONE.id, days)
      for (const day of days.keys())
        expect(await lackingOn(store, day)).toEqual([])
      return store
    }

    // The list was removed.
    const removed = await saved()
    await removed.remove([LIST])
    for (const day of days.keys())
      expect(await lackingOn(removed, day)).toEqual(lost)

    // The list cannot be read.
    const broken = await saved()
    await broken.write(LIST, "{")
    for (const day of days.keys())
      expect(await lackingOn(broken, day)).toEqual(lost)

    // The history job began a new list with the next day that it saved.
    const anew = await saved()
    await anew.remove([LIST])
    await saveDays(anew, ONE.id, [windowsOf(4)], { from: 4 })
    for (const day of days.keys())
      expect(await lackingOn(anew, day)).toEqual(lost)
    expect(await lackingOn(anew, 4)).toEqual([])
    expect((await read(anew, 1)).day).toMatchObject({
      markets: [],
      leftOut: ["every"],
    })
  })

  it("uses no market of a day of which one saved part cannot be read, and waits for it", async () => {
    const store = blobLike()
    const [early, late] = [windowsOf(0, 4), windowsOf(0, 8).slice(4)]
    const shards = [
      await saveShard(store, ONE.id, early),
      await saveShard(store, ONE.id, late),
    ]
    await publishDataset(
      store,
      {
        id: ONE.id,
        title: ONE.id,
        kind: "updown",
        stepMs: MINUTE,
        lockedFrom: momentOf(1),
        source: "Made up for a test.",
      },
      shards
    )
    await sayThrough(store, ONE.id, 1)
    // Both parts of the day are there: all eight markets.
    expect(tickersOf((await read(store, 0)).day.markets)).toEqual(
      tickersOf([...early, ...late])
    )

    await store.remove([`datasets/shards/${ONE.id}/${shards[1]?.name ?? ""}`])
    const { day, lacking } = await read(store, 0)

    expect(lacking).toEqual([lacks("every", "lost_days", true)])
    // Not the four of the part that can be read: a round of half a day's markets is another test.
    expect(day.markets).toEqual([])
    expect(day.leftOut).toEqual(["every"])
  })

  it("uses no market of a damaged day, and waits for it", async () => {
    const lost = [lacks("every", "lost_days", true)]
    const lackingOf = async (markets: MarketBars[]): Promise<LackingPart[]> => {
      const store = blobLike()
      await saveDays(store, ONE.id, [markets])
      const { day, lacking } = await read(store, 0)
      // Never a part of it: a candidate would have a round of some of its markets.
      if (lacking.length > 0)
        expect(day).toMatchObject({ markets: [], leftOut: ["every"] })
      return lacking
    }
    const whole = windowsOf(0)
    expect(await lackingOf(whole)).toEqual([])

    // Two markets that close together (`seriesDayProblem`).
    const twin = { ...windowAt(momentOf(0, 3 * WINDOW)), ticker: "TWIN" }
    expect(await lackingOf([...whole, twin])).toEqual(lost)
    // Half an hour, in a series of a quarter of one.
    const long = { ...windowAt(momentOf(0, 10 * WINDOW)), ticker: "LONG" }
    long.openTs -= WINDOW
    expect(await lackingOf([...whole, long])).toEqual(lost)
    // A market of the day before, which that day has as well.
    expect(await lackingOf([...windowsOf(-1, 1), ...whole])).toEqual(lost)
  })

  it("says how long the markets of the series trade", async () => {
    const store = blobLike()
    await saveDays(store, ONE.id, [windowsOf(0)])
    expect((await read(store, 0)).day.lengthMs).toBe(WINDOW)
    expect((await read(store, 5)).day.lengthMs).toBe(WINDOW)
  })

  it("has no saved day of a series without a dataset, and never will", async () => {
    const plain = blobLike()
    await saveDays(plain, ONE.id, [windowsOf(0)])
    const { store, asked } = listening(plain)

    const { day, lacking } = await read(
      store,
      0,
      {},
      { series: "NO-SUCH-SERIES", upstreamFrom: plain }
    )

    expect(lacking).toEqual([
      lacks("every", "no_days", false, "NO-SUCH-SERIES"),
    ])
    expect(day.markets).toEqual([])
    expect(asked).toEqual([])
  })

  it("counts on a learner that follows every series with saved days", () => {
    // The reader waits for a trust that is not there yet. It would wait in vain for a
    // series that `jobs/learn.ts` does not go through.
    expect(
      DATASETS.filter(({ series }) => !PAST_SERIES.includes(series))
    ).toEqual([])
  })
})

describe("readCandidateSeriesDay: a series that the watch waits with", () => {
  it("reads nothing of Bitcoin's 15-minute series on the made-up days", async () => {
    const plain = blobLike()
    const bitcoin = DATASETS.find(({ series }) => series === BITCOIN)
    await saveDays(plain, bitcoin?.id ?? "", [windowsOf(0)])
    const { store, asked } = listening(plain)

    const { day, lacking } = await read(
      store,
      0,
      { nightly: true, fixedTrust: true, nightlyTrust: true },
      { series: BITCOIN, upstreamFrom: plain }
    )

    expect(lacking).toEqual([lacks("every", "watch_waits", false, BITCOIN)])
    expect(day.markets).toEqual([])
    expect(day.leftOut).toEqual(["every"])
    expect(asked).toEqual([])
  })

  it("reads a day only when it begins at the end of the wait or later", async () => {
    const store = blobLike()
    await saveDays(store, ONE.id, [windowsOf(0), windowsOf(1)])
    const marketsWhen = async (day: number, until: number | null) =>
      (await read(store, day, {}, { waitsUntil: () => until })).day.markets
        .length
    const lackingWhen = async (day: number, until: number | null) =>
      (await read(store, day, {}, { waitsUntil: () => until })).lacking

    // The wait ends at the midnight that begins the made-up day 1.
    expect(await lackingWhen(0, momentOf(1))).toEqual([
      lacks("every", "watch_waits", false),
    ])
    expect(await marketsWhen(0, momentOf(1))).toBe(0)
    expect(await lackingWhen(1, momentOf(1))).toEqual([])
    expect(await marketsWhen(1, momentOf(1))).toBe(8)
    // It ends a moment into the day: a market of that day opened during the wait.
    expect(await lackingWhen(1, momentOf(1, 1))).toEqual([
      lacks("every", "watch_waits", false),
    ])
    // No end is set.
    expect(await lackingWhen(1, null)).toEqual([
      lacks("every", "watch_waits", false),
    ])
    // The watch never waited with the series.
    expect(await marketsWhen(1, 0)).toBe(8)
  })

  it("asks the wait of the series that it reads", async () => {
    const store = blobLike()
    await saveDays(store, ONE.id, [windowsOf(0)])
    const asked: string[] = []

    await read(
      store,
      0,
      {},
      {
        waitsUntil: (series) => {
          asked.push(series)
          return 0
        },
      }
    )

    expect(asked).toEqual([SERIES])
  })
})

describe("readCandidateSeriesDay: the odds of the nightly numbers", () => {
  const NIGHTLY = { nightly: true }
  /** A day of which the third market has no odds of the nightly numbers. */
  const holed = (): MarketBars[] => {
    const markets = windowsOf(0, 8, {}, 0.6)
    const [bare] = windowsOf(0, 3).slice(2)
    return markets.map((market, at) => (at === 2 && bare ? bare : market))
  }

  it("lacks nothing when every market of the day has them", async () => {
    const store = blobLike()
    await saveDays(store, ONE.id, [windowsOf(0, 8, {}, 0.6)])

    const { day, lacking } = await read(store, 0, NIGHTLY)

    expect(lacking).toEqual([])
    expect(day.markets.every(({ nightly }) => nightly !== undefined)).toBe(true)
  })

  it("asks for them only for a rule that goes by them", async () => {
    const store = blobLike()
    await saveDays(store, ONE.id, [holed()])

    expect((await read(store, 0)).lacking).toEqual([])
    expect((await read(store, 0, NIGHTLY)).lacking).toEqual([
      lacks("nightly", "no_nightly_odds", true),
    ])
  })

  it("leaves the markets in the day: only the rules that go by the nightly numbers are left out", async () => {
    const store = blobLike()
    await saveDays(store, ONE.id, [holed()])

    const { day } = await read(store, 0, NIGHTLY)

    expect(day.markets).toHaveLength(8)
    expect(day.leftOut).toEqual(["nightly"])
  })

  it("waits for them until the history job has been through the day with the coin's nights", async () => {
    const store = blobLike()
    await saveDays(store, ONE.id, [holed(), windowsOf(1)])
    const canCome = async (): Promise<boolean[]> =>
      (await read(store, 0, NIGHTLY)).lacking.map((part) => part.canCome)

    // The history job has not said how far it is with the nightly odds.
    expect(await canCome()).toEqual([true])
    // It is a moment short of the end of the day.
    await sayNightlyThrough(store, ONE.id, 0)
    expect(await canCome()).toEqual([true])
    // It is past the day: what the markets have now is what they keep.
    await sayNightlyThrough(store, ONE.id, 1)
    expect(await canCome()).toEqual([false])
  })

  it("waits also when the state of the job that learns the nights is gone or cannot be read", async () => {
    const store = blobLike()
    await saveDays(store, ONE.id, [holed()])
    const lacking = [lacks("nightly", "no_nightly_odds", true)]

    // No "jobs/nights.json" at all, then one that names no coin, then a broken one.
    expect((await read(store, 0, NIGHTLY)).lacking).toEqual(lacking)
    await rememberNights(store, { nights: {} })
    expect((await read(store, 0, NIGHTLY)).lacking).toEqual(lacking)
    await store.write("jobs/nights.json", "{")
    expect((await read(store, 0, NIGHTLY)).lacking).toEqual(lacking)
  })

  it("does not wait for a coin that never gets nightly numbers", async () => {
    const store = blobLike()
    await saveDays(store, NO_NIGHTS.id, [holed()])
    const { series } = NO_NIGHTS

    expect((await read(store, 0, NIGHTLY, { series })).lacking).toEqual([
      lacks("nightly", "no_nightly_odds", false, series),
    ])
  })
})

describe("readCandidateSeriesDay: the trust in our odds", () => {
  const FIXED = { fixedTrust: true }
  const night = (day: number, trust = FULL_TRUST, ms = 0) => ({
    ts: momentOf(day, ms),
    trust,
  })
  /** A store with the made-up day 0 saved, eight windows. */
  const withDay = async (): Promise<DocumentStore> => {
    const store = blobLike()
    await saveDays(store, ONE.id, [windowsOf(0)])
    return store
  }

  it("asks for no trust that no rule of the day reads", async () => {
    const { store, asked } = listening(await withDay())

    const { lacking } = await read(store, 0)

    expect(lacking).toEqual([])
    expect(asked.filter((name) => name.startsWith("trust/"))).toEqual([])
  })

  it("waits for a trust that is not there yet", async () => {
    const store = await withDay()

    const { day, lacking } = await read(store, 0, FIXED)

    expect(lacking).toEqual([lacks("fixed_trust", "no_trust", true)])
    expect(day.markets).toHaveLength(8)
    expect(day.leftOut).toEqual(["fixed_trust"])
  })

  it("waits until the trust has counted the last market of the day", async () => {
    const store = await withDay()
    const lackingAt = async (through: number) => {
      await leaveTrust(store, SERIES, through, [night(0)])
      return (await read(store, 0, FIXED)).lacking
    }

    expect(await lackingAt(lastCloseOf(0) - 1)).toEqual([
      lacks("fixed_trust", "no_trust", true),
    ])
    expect(await lackingAt(lastCloseOf(0))).toEqual([])
    expect(await lackingAt(lastCloseOf(0) + 5 * 86_400_000)).toEqual([])
  })

  it("hands out what our odds were trusted with when a market opened", async () => {
    const store = await withDay()
    // Trusted by half until the third window of the day opened, and fully from then on.
    const turn = 2 * WINDOW
    await leaveTrust(store, SERIES, lastCloseOf(0), [
      night(-1, HALF_TRUST),
      night(0, FULL_TRUST, turn),
    ])

    const { day, lacking } = await read(store, 0, FIXED)

    expect(lacking).toEqual([])
    expect(day.trustIn(undefined, momentOf(0))).toEqual(HALF_TRUST)
    expect(day.trustIn(undefined, momentOf(0, turn - 1))).toEqual(HALF_TRUST)
    expect(day.trustIn(undefined, momentOf(0, turn))).toEqual(FULL_TRUST)
    expect(day.trustIn(undefined, momentOf(0, 7 * WINDOW))).toEqual(FULL_TRUST)
  })

  it("does not wait for a night that the trust no longer keeps", async () => {
    const store = await withDay()
    // The trust is past the day, and its oldest night begins after the day's first market opened.
    await leaveTrust(store, SERIES, lastCloseOf(0), [night(0, FULL_TRUST, 1)])

    expect((await read(store, 0, FIXED)).lacking).toEqual([
      lacks("fixed_trust", "no_trust", false),
    ])

    // It keeps no night at all.
    await leaveTrust(store, SERIES, lastCloseOf(0), [])
    expect((await read(store, 0, FIXED)).lacking).toEqual([
      lacks("fixed_trust", "no_trust", false),
    ])

    // Its oldest night begins with the day's first market.
    await leaveTrust(store, SERIES, lastCloseOf(0), [night(0)])
    expect((await read(store, 0, FIXED)).lacking).toEqual([])
  })

  it("waits for a trust that cannot be read, as for one that is not there", async () => {
    const store = await withDay()
    await store.write(`trust/${SERIES}.json`, "{")

    expect((await read(store, 0, FIXED)).lacking).toEqual([
      lacks("fixed_trust", "no_trust", true),
    ])
  })

  it("keeps the trust in the odds of the nightly numbers apart", async () => {
    const store = await withDay()
    await leaveTrust(store, SERIES, lastCloseOf(0), [night(0, HALF_TRUST)])
    const both = { fixedTrust: true, nightlyTrust: true }

    const before = await read(store, 0, both)

    expect(before.lacking).toEqual([lacks("nightly_trust", "no_trust", true)])
    expect(before.day.leftOut).toEqual(["nightly_trust"])
    expect(before.day.trustIn(undefined, momentOf(0))).toEqual(HALF_TRUST)

    await leaveTrust(
      store,
      SERIES,
      lastCloseOf(0),
      [night(0, FULL_TRUST)],
      "nightly"
    )
    const after = await read(store, 0, both)

    expect(after.lacking).toEqual([])
    expect(after.day.trustIn(undefined, momentOf(0))).toEqual(HALF_TRUST)
    expect(after.day.trustIn("nightly", momentOf(0))).toEqual(FULL_TRUST)
  })

  it("does not wait for the trust in nightly odds of a coin that never gets nightly numbers", async () => {
    const store = blobLike()
    await saveDays(store, NO_NIGHTS.id, [windowsOf(0)])
    const { series } = NO_NIGHTS

    expect(
      (await read(store, 0, { nightlyTrust: true }, { series })).lacking
    ).toEqual([lacks("nightly_trust", "no_trust", false, series)])
    // The trust in the odds of the fixed numbers is learned for every coin.
    expect((await read(store, 0, FIXED, { series })).lacking).toEqual([
      lacks("fixed_trust", "no_trust", true, series),
    ])
  })

  it("throws when it is asked for a trust that it found missing", async () => {
    const store = await withDay()
    await leaveTrust(store, SERIES, lastCloseOf(0), [night(0)])

    const { day } = await read(store, 0, { fixedTrust: true })

    // Nobody asked for it, so it was not read.
    expect(() => day.trustIn("nightly", momentOf(0))).toThrow(
      `The judge of the candidates was asked for a trust of ${SERIES} that it had found missing.`
    )
    // A moment before the oldest kept night.
    expect(() => day.trustIn(undefined, momentOf(0) - 1)).toThrow(
      "that it had found missing"
    )
  })
})

describe("readCandidateSeriesDay: the times around news", () => {
  const withDay = async () => {
    const store = blobLike()
    await saveDays(store, ONE.id, [windowsOf(0)])
    return store
  }

  it("hands on the quiet times that it was given", async () => {
    const quietTimes = (ts: number): boolean => ts === momentOf(0)

    const { day, lacking } = await read(await withDay(), 0, { quietTimes })

    expect(lacking).toEqual([])
    expect(day.leftOut).toEqual([])
    expect(day.isQuiet(momentOf(0))).toBe(true)
    expect(day.isQuiet(momentOf(0) + 1)).toBe(false)
  })

  it("leaves out the rules that stay out around news when nobody kept the calendar, and does not wait", async () => {
    const { day, lacking } = await read(await withDay(), 0, {
      quietTimes: null,
    })

    expect(lacking).toEqual([lacks("skips_news", "no_calendar", false)])
    expect(day.leftOut).toEqual(["skips_news"])
    expect(day.markets).toHaveLength(8)
    expect(() => day.isQuiet(momentOf(0))).toThrow(
      "The judge of the candidates was asked for the news of a day that it had found missing."
    )
  })

  it("throws when nobody had asked for them", async () => {
    const { day, lacking } = await read(await withDay(), 0)

    expect(lacking).toEqual([])
    expect(() => day.isQuiet(momentOf(0))).toThrow("the news of a day")
  })
})

describe("readCandidateSeriesDay: several parts at once", () => {
  it("names them in the order of `LeftOutFor`, and each kind of rule once", async () => {
    const store = blobLike()
    await saveDays(store, ONE.id, [windowsOf(0)])

    const { day, lacking } = await read(store, 0, {
      nightly: true,
      fixedTrust: true,
      nightlyTrust: true,
      quietTimes: null,
    })

    expect(lacking).toEqual([
      lacks("nightly", "no_nightly_odds", true),
      lacks("skips_news", "no_calendar", false),
      lacks("fixed_trust", "no_trust", true),
      lacks("nightly_trust", "no_trust", true),
    ])
    expect(day.leftOut).toEqual([
      "nightly",
      "skips_news",
      "fixed_trust",
      "nightly_trust",
    ])
    expect(day.markets).toHaveLength(8)
  })
})
