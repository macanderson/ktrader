import type { MarketBars, Rule } from "@ktrader/core"
import { BOT_REACTION } from "@ktrader/core"
import { learnFrom, trustOn } from "@ktrader/core/learning/trust"
import { LADDER_ABOVE_98 } from "@ktrader/core/rules/ladder-above-98"
import {
  LEARNED_ODDS,
  PATIENT_FAVORITE,
} from "@ktrader/core/rules/learned-odds"
import { replayRun } from "@ktrader/core/sim/backtest"
import { withWindowStrikes } from "@ktrader/core/sim/ladder-hour"
import { ruleWith } from "@ktrader/core/sim/testing"
import { summarizeDays, tallyDays } from "@ktrader/core/sim/stats"
import {
  bodyHash,
  findVersion,
  STRATEGY_VERSIONS,
} from "@ktrader/core/strategy/catalog"
import { playWindow } from "@ktrader/core/strategy/window"
import { bitcoinDays } from "@ktrader/core/testing/bitcoin-days"
import type { DocumentStore, Viewer } from "@ktrader/db"
import { memoryStore } from "@ktrader/db"
import { UPDOWN_SERIES } from "@ktrader/kalshi/coins"
import { describe, expect, it } from "vitest"

import type { BarsLoader } from "./bars"
import { NIGHTLY_COINS } from "./jobs/nights"
import { keepNewsDays } from "./news-days"
import type { FollowedVersion } from "./strategies"
import {
  advanceStrategies,
  documentOf,
  isVersionFollowed,
  neverFollowedProblem,
  readStrategies,
  seriesOfMarket,
} from "./strategies"
import { newsAt } from "./testing/calendar"
import { fakePast, windowAt } from "./testing/fake-past"
import { advanceTrust, beginNightlyTrust, readTrust } from "./trust"

const MINUTE = 60_000
const WINDOW = 15 * MINUTE
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** A Monday, a few seconds after a window closed. */
const CLOSE = Date.UTC(2026, 11, 28, 15)
const NOW = CLOSE + 20_000
const ME: Viewer = { userId: "me", role: "owner" }
const DOCUMENT = "strategies/me/KXBTC15M.json"

const versionOf = (rule: Rule): FollowedVersion => ({
  hash: bodyHash(rule),
  rule,
})
/** Buys one side early on and holds it to the result. */
const always = (side: "yes" | "no"): FollowedVersion =>
  versionOf(ruleWith({ entry: { kind: "always", side } }))
const [UP, DOWN, LEARNED] = [
  always("yes"),
  always("no"),
  versionOf(LEARNED_ODDS),
]

/** Works until there is nothing left to do. Returns how many calls that took. */
async function catchUp(
  store: DocumentStore,
  load: BarsLoader,
  now: number,
  catalog = [UP, DOWN]
): Promise<number> {
  while (await advanceTrust(store, "KXBTC15M", load, now));
  let calls = 1
  while (
    await advanceStrategies(
      store,
      ME,
      "KXBTC15M",
      load,
      now,
      undefined,
      catalog
    )
  )
    calls++
  return calls
}

const read = (store: DocumentStore) =>
  readStrategies(store, ME, "KXBTC15M", "person")

async function statsOf(store: DocumentStore, { hash }: FollowedVersion) {
  const record = await read(store)
  const found = record?.versions.find((one) => one.hash === hash)
  return found && { ...summarizeDays(found.days), from: found.from }
}

describe("isVersionFollowed", () => {
  const on = (id: string, ...series: string[]) => {
    const version = findVersion(id)
    if (!version) throw new Error(`No version ${id} in the catalog.`)
    return series.map((one) => isVersionFollowed(version, one))
  }

  it("is true where a version gets a test", () => {
    expect(on("learned-odds@4", "KXBTC15M", "KXETH15M", "KXZEC15M")).toEqual([
      true,
      true,
      true,
    ])
    expect(on("learned-odds@12", "KXBTC15M", "KXETH15M")).toEqual([true, true])
    expect(on("pace-test@1", "KXETH15M")).toEqual([true])
    expect(on("patient-favorite@1", "KXBTCD")).toEqual([true])
  })

  it("is false where none ever comes", () => {
    // One price a minute cannot answer it.
    expect(on("pace-test@2", "KXETH15M")).toEqual([false])
    // Nothing follows these contracts, or not with such a rule.
    expect(
      on("learned-odds@12", "KXINX15M", "KXGOLD15M", "KXINXU", "KXBTCD")
    ).toEqual([false, false, false, false])
    // No coin without numbers of its own gets a night.
    expect(on("learned-odds@12", "KXZEC15M", "KXNEAR15M")).toEqual([
      false,
      false,
    ])
    expect(NIGHTLY_COINS.map(({ id }) => id)).not.toContain("ZEC")
  })
})

describe("neverFollowedProblem", () => {
  const why = (id: string) => {
    const version = findVersion(id)
    if (!version) throw new Error(`No version ${id} in the catalog.`)
    return neverFollowedProblem(version)
  }

  it("says why nothing ever follows a version", () => {
    expect(why("pace-test@2")).toContain("It decides at every change")
    expect(why("big-orders@1")).toContain("do not say how large orders were")
    const range = ruleWith({ market: "range" })
    expect(neverFollowedProblem(versionOf(range))).toBe(
      "Nobody saves the days of this kind of contract."
    )
  })

  it("is null for a version that is followed somewhere, also where some series never have it", () => {
    for (const id of ["learned-odds@4", "learned-odds@12", "above-98@1"])
      expect(why(id)).toBeNull()
  })
})

describe("advanceStrategies", () => {
  it("follows a rule for up-or-down contracts on every coin, each coin by itself", async () => {
    const upDown = seriesOfMarket("updown")
    expect(upDown).toEqual(UPDOWN_SERIES.map(({ series }) => series))
    expect(upDown[0]).toBe("KXBTC15M")
    expect(upDown).toEqual(
      expect.arrayContaining(["KXETH15M", "KXSOL15M", "KXXRP15M"])
    )
    expect(seriesOfMarket("above")).toEqual(["KXBTCD"])
    expect(seriesOfMarket("range")).toEqual([])

    const store = memoryStore()
    const { load, asked } = fakePast()
    const ether = "KXETH15M"
    const follow = (catalog: FollowedVersion[]) =>
      advanceStrategies(store, ME, ether, load, NOW, undefined, catalog)
    while (await advanceTrust(store, ether, load, NOW));
    while (await follow([UP]));
    // Only Ether's contracts were read, and what the rule did there is filed under Ether.
    expect(asked.every(({ series }) => series === ether)).toBe(true)
    const record = await readStrategies(store, ME, ether, "person")
    expect(record?.through).toBe(CLOSE)
    expect(record?.versions.map(({ hash }) => hash)).toEqual([UP.hash])
    const [version] = record?.versions ?? []
    expect(summarizeDays(version?.days ?? []).trades).toBe(45 * 96)
    expect(await read(store)).toBeNull()
    expect(await readTrust(store, "KXBTC15M")).toBeNull()

    // A rule for hourly levels has nothing to do on a coin's contracts.
    const hourly = versionOf(ruleWith({ market: "above" }))
    asked.length = 0
    expect(await follow([hourly])).toBe(false)
    expect(asked).toEqual([])
  })

  it("follows every version over the past month and a half", async () => {
    const store = memoryStore()
    const { load } = fakePast()
    expect(await read(store)).toBeNull()
    expect(await catchUp(store, load, NOW)).toBe(45)
    expect((await read(store))?.through).toBe(CLOSE)
    const [up, down] = [await statsOf(store, UP), await statsOf(store, DOWN)]
    // Up wins seven times out of ten, and both sides cost 50 or 51 cents and a fee.
    expect(up).toMatchObject({
      trades: 45 * 96,
      from: CLOSE - 45 * DAY,
    })
    expect(up?.net).toBeGreaterThan(1_500)
    expect(up?.net).toBeGreaterThan(up?.margin ?? Infinity)
    expect(down?.net).toBeLessThan(-1_500)
  })

  it("follows no version that one price a minute cannot answer", async () => {
    const versions = ["follow-bitcoin@1", "both-sides@1", "big-orders@1"].map(
      (id) => {
        const version = findVersion(id)
        if (!version) throw new Error(`The catalog lost ${id}.`)
        return version
      }
    )
    const store = memoryStore()
    await catchUp(store, fakePast().load, NOW, [UP, ...versions])
    expect((await read(store))?.versions.map(({ hash }) => hash)).toEqual([
      UP.hash,
    ])

    // What an older version of the code saved of them is not shown either.
    const document = documentOf(ME, "KXBTC15M")
    const { value, etag } = await document.load(store)
    if (!value) throw new Error("Nothing was saved.")
    await document.replace(
      store,
      {
        ...value,
        versions: [
          ...value.versions,
          ...versions.map(({ hash }) => ({ hash, from: CLOSE, days: [] })),
        ],
      },
      etag
    )
    expect((await read(store))?.versions.map(({ hash }) => hash)).toEqual([
      UP.hash,
    ])
  })

  it("counts what a replay of the same windows does, with the trust of each night", async () => {
    const store = memoryStore()
    await catchUp(store, fakePast({ ours: 0.7 }).load, NOW, [LEARNED])
    const bars = Array.from({ length: 45 * 96 }, (_, i) =>
      windowAt(CLOSE - (45 * 96 - 1 - i) * WINDOW, 0.7)
    )
    const { nights } = learnFrom(null, bars)
    const trades = bars.flatMap(
      (one) =>
        playWindow(one, [{ id: "it", rule: LEARNED_ODDS }], () =>
          trustOn(nights, one.openTs)
        ).trades.get("it") ?? []
    )
    // It needs odds that have earned some trust, which takes them two weeks.
    expect(trades.length).toBeGreaterThan(2_000)
    expect(trades.length).toBeLessThan(32 * 96)
    const record = await read(store)
    expect(record?.versions[0]?.days).toEqual(tallyDays(trades))
  })

  it("rates a version with nightly numbers by their odds and their own trust, in a record of its own", async () => {
    const store = memoryStore()
    // The usual odds are worthless here, and the nightly ones are right.
    const { load, asked } = fakePast({ ours: 0.5, nightly: 0.7 })
    const { entry } = LEARNED_ODDS
    if (entry.kind !== "edge") return
    const nightly = versionOf({
      ...LEARNED_ODDS,
      entry: { ...entry, numbers: "nightly" },
    })
    const catalog = [UP, nightly]
    const follow = async () => {
      while (
        await advanceStrategies(
          store,
          ME,
          "KXBTC15M",
          load,
          NOW,
          undefined,
          catalog,
          "nightly"
        )
      );
    }
    await catchUp(store, load, NOW, catalog)
    asked.length = 0
    await follow()
    // Nobody has learned yet how far those odds can be trusted.
    expect(asked).toEqual([])
    const ofNightly = () =>
      readStrategies(store, ME, "KXBTC15M", "person", "nightly")
    expect(await ofNightly()).toBeNull()

    const days = async function* () {
      for (let closeTs = CLOSE - 45 * DAY; closeTs < CLOSE; closeTs += DAY) {
        const request = { series: "KXBTC15M", from: closeTs + WINDOW }
        const through = closeTs + DAY
        yield { bars: await load({ ...request, to: through }), through }
      }
    }
    await beginNightlyTrust(store, "KXBTC15M", days(), NOW)
    await follow()
    // Neither record has the other's versions, and the usual one is as it would be alone.
    const usual = await read(store)
    expect(usual?.versions.map(({ hash }) => hash)).toEqual([UP.hash])
    const alone = memoryStore()
    await catchUp(alone, load, NOW, [UP])
    expect(usual).toEqual(await read(alone))

    const record = await ofNightly()
    expect(record?.through).toBe(CLOSE)
    expect(record?.versions.map(({ hash }) => hash)).toEqual([nightly.hash])
    const [version] = record?.versions ?? []
    const { nights } = (await readTrust(store, "KXBTC15M", "nightly")) ?? {}
    // Two weeks pass before any odds are trusted. They do not count as quiet ones.
    expect(version?.from).toBe(
      nights?.find(({ trust }) => trust.some(({ share }) => share > 0))?.ts
    )
    expect(version?.from).toBeGreaterThan(CLOSE - 32 * DAY)
    // From then on it is what the same rule makes where those odds are the usual ones.
    const bars = Array.from({ length: 45 * 96 }, (_, i) =>
      windowAt(CLOSE - (45 * 96 - 1 - i) * WINDOW, 0.7)
    ).filter(({ closeTs }) => closeTs > (version?.from ?? Infinity))
    const trades = bars.flatMap(
      (one) =>
        playWindow(one, [{ id: "it", rule: LEARNED_ODDS }], () =>
          trustOn(nights ?? [], one.openTs)
        ).trades.get("it") ?? []
    )
    expect(trades.length).toBeGreaterThan(2_000)
    expect(version?.days).toEqual(tallyDays(trades))
  })

  it("stays out around news on the days whose calendar was kept, as the bot did", async () => {
    const careful = versionOf(ruleWith({ filters: { skipNews: true } }))
    const store = memoryStore()
    const midnight = Date.UTC(2026, 11, 20)
    await keepNewsDays(store, midnight - HOUR, [
      newsAt("cpi", midnight + 10 * HOUR),
    ])
    // The calendar got the second one late, so the bot was still in the market before that.
    await keepNewsDays(store, midnight + 15 * HOUR, [
      newsAt("speech", midnight + 15 * HOUR),
    ])
    const { load } = fakePast()
    await catchUp(store, load, NOW, [UP, careful])
    expect((await statsOf(store, UP))?.trades).toBe(45 * 96)
    expect((await statsOf(store, careful))?.trades).toBe(45 * 96 - 8 - 4)

    // Where nobody kept a day it trades as it always did.
    const unknown = memoryStore()
    await catchUp(unknown, load, NOW, [UP, careful])
    const [up, same] = (await read(unknown))?.versions ?? []
    expect(same?.days).toEqual(up?.days)
  })

  it("does not get ahead of what is known about our odds", async () => {
    const store = memoryStore()
    const { load, asked } = fakePast()
    const step = () => advanceStrategies(store, ME, "KXBTC15M", load, NOW)
    expect(await step()).toBe(false)
    expect(asked).toEqual([])
    await advanceTrust(store, "KXBTC15M", load, NOW)
    expect(await step()).toBe(false)
    const through = CLOSE - 44 * DAY
    expect((await readTrust(store, "KXBTC15M"))?.through).toBe(through)
    expect((await read(store))?.through).toBe(through)
  })

  it("adds one window at a time from then on", async () => {
    const store = memoryStore()
    const { load, asked } = fakePast()
    await catchUp(store, load, NOW)
    asked.length = 0
    // Nothing has closed since, so nothing is asked and nothing is saved.
    const version = async () => (await store.read(DOCUMENT))?.etag
    const before = await version()
    expect(await catchUp(store, load, NOW + 14 * MINUTE)).toBe(1)
    expect(asked).toEqual([])
    expect(await version()).toBe(before)
    expect(await catchUp(store, load, NOW + WINDOW)).toBe(1)
    const window = CLOSE + WINDOW
    // Once for our odds and once for the strategies.
    const request = { series: "KXBTC15M", from: window, to: window }
    expect(asked).toEqual([request, request])
    expect((await read(store))?.through).toBe(window)
    expect((await statsOf(store, UP))?.trades).toBe(45 * 96 + 1)
  })

  it("gives a new version the past weeks, and keeps what the others did before them", async () => {
    const store = memoryStore()
    const { load } = fakePast()
    await catchUp(store, load, NOW, [UP])
    const first = await statsOf(store, UP)
    const later = NOW + 20 * DAY
    await catchUp(store, load, later, [UP])
    await catchUp(store, load, later, [UP, DOWN])
    // The day on which the weeks begin that are read again counts from there on only.
    const up = await statsOf(store, UP)
    expect(up?.from).toBe(first?.from)
    expect(up?.trades).toBeGreaterThan(64 * 96)
    expect(up?.trades).toBeLessThanOrEqual(65 * 96)
    expect(await statsOf(store, DOWN)).toMatchObject({
      from: CLOSE - 25 * DAY,
      trades: 45 * 96,
    })
    // One that is gone from the catalog is gone from the record.
    await catchUp(store, load, later + WINDOW, [DOWN])
    expect(await statsOf(store, UP)).toBeUndefined()
    expect((await statsOf(store, DOWN))?.trades).toBe(45 * 96 + 1)
  })

  it("starts over when its document is damaged", async () => {
    const store = memoryStore()
    const { load } = fakePast()
    await catchUp(store, load, NOW)
    const before = await read(store)
    await store.write(DOCUMENT, new TextEncoder().encode("{"))
    expect(await read(store)).toBeNull()
    expect(await catchUp(store, load, NOW)).toBe(45)
    expect(await read(store)).toEqual(before)
  })

  it("throws its work away when another one was quicker", async () => {
    const store = memoryStore()
    const { load } = fakePast()
    while (await advanceTrust(store, "KXBTC15M", load, NOW));
    const step = (by: BarsLoader) =>
      advanceStrategies(store, ME, "KXBTC15M", by, NOW, undefined, [UP])
    const slow: BarsLoader = async (request) => {
      await step(load)
      await step(load)
      return load(request)
    }
    expect(await step(slow)).toBe(false)
    expect((await statsOf(store, UP))?.trades).toBe(2 * 96)
  })

  it("keeps what it knows when Kalshi does not answer", async () => {
    const store = memoryStore()
    const { load } = fakePast()
    await catchUp(store, load, NOW)
    await advanceTrust(store, "KXBTC15M", load, NOW + WINDOW)
    const fail = () => Promise.reject(new Error("no answer"))
    await expect(
      advanceStrategies(store, ME, "KXBTC15M", fail, NOW + WINDOW, undefined, [
        UP,
        DOWN,
      ])
    ).rejects.toThrow("no answer")
    expect((await read(store))?.through).toBe(CLOSE)
  })

  it("keeps the hourly versions in a record of their own", async () => {
    /** Two price levels that trade through the bid and win. */
    const load: BarsLoader = ({ from, to }) => {
      const bars: MarketBars[] = []
      for (let closeTs = from; closeTs <= to; closeTs += HOUR)
        for (const floorStrike of [50_000, 50_100]) {
          const column = (value: number) => new Uint16Array(60).fill(value)
          bars.push({
            ...windowAt(closeTs),
            ticker: `ABOVE-${closeTs}-${floorStrike}`,
            kind: "above",
            openTs: closeTs - HOUR,
            floorStrike,
            result: "yes",
            bid: column(7_900),
            ask: column(8_000),
            low: column(7_800),
            high: column(8_000),
            odds: column(8_000),
            bigNet: new Float32Array(60),
            index: new Float64Array(60).fill(50_000),
          })
        }
      return Promise.resolve(bars)
    }
    const store = memoryStore()
    while (await advanceTrust(store, "KXBTCD", load, NOW));
    // The catalog has one for the hour, and the others do not trade it.
    while (await advanceStrategies(store, ME, "KXBTCD", load, NOW));
    const record = await readStrategies(store, ME, "KXBTCD", "person")
    expect(record?.through).toBe(CLOSE)
    const hourly = STRATEGY_VERSIONS.filter(
      ({ rule }) => rule.market === "above"
    )
    expect(hourly.map(({ hash }) => hash)).toContain(bodyHash(PATIENT_FAVORITE))
    expect(record?.versions.map(({ hash }) => hash)).toEqual(
      hourly.map(({ hash }) => hash)
    )
    const stats = summarizeDays(record?.versions[0]?.days ?? [])
    expect(stats).toMatchObject({ trades: 2 * 45 * 24, avgPaid: 7_900 })
    expect(await store.read(DOCUMENT)).toBeNull()
  })
})

describe("advanceStrategies for a ladder rule", () => {
  const LADDER = versionOf(LADDER_ABOVE_98)
  /** The first of the days that a job goes back, and one more until now. */
  const FIRST = CLOSE - (CLOSE % DAY) - 45 * DAY
  const days = bitcoinDays({ seed: 5, days: 46, firstDay: FIRST })
  const windows = days.flatMap((day) => day.windows)
  const levels = days.flatMap((day) => day.hourly)

  /** Kalshi's past, without the windows that closed at `missing`. */
  const past =
    (...missing: number[]): BarsLoader =>
    ({ series, from, to }) =>
      Promise.resolve(
        (series === "KXBTCD" ? levels : windows).filter(
          ({ kind, closeTs }) =>
            closeTs >= from &&
            closeTs <= to &&
            !(kind === "updown" && missing.includes(closeTs))
        )
      )

  /** A store in which the nightly odds of the levels have earned some trust until `now`. */
  async function trustedStore(now: number): Promise<DocumentStore> {
    const store = memoryStore()
    await beginNightlyTrust(
      store,
      "KXBTCD",
      (async function* () {
        for (const { hourly } of days) {
          const bars = hourly.filter(({ closeTs }) => closeTs <= now)
          const through = bars.at(-1)?.closeTs
          if (through !== undefined)
            yield await Promise.resolve({ bars, through })
        }
      })(),
      now
    )
    return store
  }
  const follow = (store: DocumentStore, load: BarsLoader, now: number) =>
    advanceStrategies(
      ...([store, ME, "KXBTCD", load, now, undefined] as const),
      [LADDER],
      "nightly"
    )
  const recordOf = (store: DocumentStore) =>
    readStrategies(store, ME, "KXBTCD", "person", "nightly")

  it("counts an hour once, with the trades of a backtest of the same days", async () => {
    const store = await trustedStore(CLOSE)
    while (await follow(store, past(), NOW));
    const record = await recordOf(store)
    expect(record?.through).toBe(CLOSE)
    const [version] = record?.versions ?? []
    const from = version?.from ?? Infinity
    const { trades } = replayRun({
      rule: LADDER_ABOVE_98,
      markets: withWindowStrikes(levels, windows).filter(
        ({ closeTs }) => closeTs > from && closeTs <= CLOSE
      ),
      reaction: BOT_REACTION,
      dataset: { id: "btc-hourly", version: "1", lockedFrom: Infinity },
      ...{ locked: false, tried: 1 },
    })
    expect(trades.length).toBeGreaterThan(100)
    expect(version?.days).toEqual(tallyDays(trades))
    const stats = summarizeDays(version?.days ?? [])
    expect(stats.markets).toBe(stats.trades)
  })

  it("takes the windows of its hours from the saved days, and asks Kalshi only when one is missing", async () => {
    const whole = await trustedStore(CLOSE)
    while (await follow(whole, past(), NOW));
    /** The windows are saved until `end`, and the hours are not. */
    const recordWith = async (end: number) => {
      const asked: string[] = []
      const kalshi: BarsLoader = (request) => {
        asked.push(request.series)
        return past()(request)
      }
      const saved: BarsLoader["saved"] = async (request) =>
        request.series === "KXBTCD" || request.from > end
          ? null
          : {
              bars: await past()({ ...request, to: Math.min(request.to, end) }),
              to: Math.min(request.to, end),
            }
      const store = await trustedStore(CLOSE)
      while (await follow(store, Object.assign(kalshi, { saved }), NOW));
      expect(await recordOf(store)).toEqual(await recordOf(whole))
      return asked.filter((series) => series === "KXBTC15M").length
    }
    expect(await recordWith(CLOSE)).toBe(0)
    // The step that goes past the saved days needs the windows after them.
    expect(await recordWith(CLOSE - HOUR)).toBe(1)
  })

  it("waits with an hour while the result of its window is still to come", async () => {
    const store = await trustedStore(CLOSE)
    while (await follow(store, past(CLOSE), NOW));
    expect((await recordOf(store))?.through).toBe(CLOSE - HOUR)
    // Nothing new, until the window is there.
    expect(await follow(store, past(CLOSE), NOW + MINUTE)).toBe(false)
    expect((await recordOf(store))?.through).toBe(CLOSE - HOUR)
    await follow(store, past(), NOW + 2 * MINUTE)
    const whole = await trustedStore(CLOSE)
    while (await follow(whole, past(), NOW));
    expect(await recordOf(store)).toEqual(await recordOf(whole))
  })

  it("goes on without an hour whose window never comes", async () => {
    const store = await trustedStore(CLOSE)
    const lost = CLOSE - 5 * HOUR
    while (await follow(store, past(lost), NOW));
    expect((await recordOf(store))?.through).toBe(CLOSE)
  })
})
