import { loadDataset, memoryStore } from "@ktrader/db"
import type { DocumentStore } from "@ktrader/db"
import type { Viewer } from "@ktrader/db/viewer"
import { describe, expect, it } from "vitest"

import type { BarsLoader } from "../bars"
import { PAST_SERIES } from "../bars"
import type { Clock } from "../clock"
import { systemClock } from "../clock"
import { rememberNights } from "../nights"
import { readStrategies } from "../strategies"
import { fakePast, windowAt } from "../testing/fake-past"
import { beginNightlyTrust, readLearned, readTrust } from "../trust"
import { runHistory } from "./history"
import { BULK_PACE } from "./kalshi"
import { KALSHI_LEASE, takeLease } from "./lease"
import { learn, sentenceOf } from "./learn"
import { withSavedBars } from "./saved-bars"
import { blobLike } from "./testing/market"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** A Monday, a few seconds after a window closed. */
const NOW = Date.UTC(2026, 11, 28, 15) + 20 * SECOND
/** For the tests that are not about what is learned. The days before are empty. */
const SHORT = { ours: 0.7, since: NOW - 2 * DAY }
const viewer: Viewer = { userId: "owner", role: "owner" }
const LEASE = "jobs/leases/kalshi.json"

/** A clock that only moves when it is told to. */
function clockAt(start: number): Clock & { pass(ms: number): void } {
  let now = start
  return {
    ...systemClock,
    now: () => now,
    pass(ms) {
      now += ms
    },
  }
}

/** As if the last run had been cut off at Solana, which came last. So that one has days to catch up with. */
async function leaveSolanaBehind(store: DocumentStore): Promise<void> {
  const name = "jobs/learning.json"
  const body = new TextDecoder().decode((await store.read(name))?.body)
  const turns = JSON.parse(body) as Record<string, { ts: number }>
  const ts = Math.max(...Object.values(turns).map((turn) => turn.ts))
  const cutOff = { ts, isBehind: true }
  await store.write(name, JSON.stringify({ ...turns, KXSOL15M: cutOff }))
}

it("says what went wrong, and nothing of the rows that a query was about", () => {
  const said = "Failed query: insert into made_up values ($1)"
  expect(sentenceOf(new Error(`${said}\nparams: a-made-up-row`))).toBe(said)
  expect(sentenceOf(new Error("Kalshi did not answer."))).toBe(
    "Kalshi did not answer."
  )
  expect(sentenceOf("thrown")).toBe("Something went wrong.")
})

describe("learn", () => {
  // The whole 45 days back, for every strategy and series: about a minute while CI is busy.
  it("catches up a day at a time, and then leaves Kalshi and the store alone", async () => {
    const store = blobLike()
    const clock = clockAt(NOW)
    const { load, asked } = fakePast({ ours: 0.7 })
    const request = {
      store,
      load,
      viewer,
      clock,
      until: NOW + 10 * MINUTE,
    }

    const first = await learn(request)
    expect(first).toMatchObject({ state: "up_to_date", problem: null })
    // A day at a time: 45 of them for the first series alone.
    expect(first.steps).toBeGreaterThan(45)
    // Every series by itself: a coin learns from its own contracts only.
    expect(Object.keys(await readLearned(store)).sort()).toEqual(
      [...PAST_SERIES].sort()
    )
    for (const series of PAST_SERIES)
      expect(
        await readStrategies(store, viewer, series, "person")
      ).not.toBeNull()

    asked.length = 0
    const version = (await store.read(LEASE))?.etag
    clock.pass(MINUTE)
    expect(await learn({ ...request, until: NOW + 11 * MINUTE })).toEqual({
      steps: 0,
      state: "up_to_date",
      between: 0,
      problem: null,
    })
    expect(asked).toEqual([])
    // Nothing to read, so nothing was written either.
    expect((await store.read(LEASE))?.etag).toBe(version)
    // And whoever comes next finds the job free.
    expect(
      await takeLease(store, KALSHI_LEASE, clock.now(), clock.now() + 1)
    ).not.toBeNull()
  }, 240_000)

  it("learns from the odds of the nightly numbers too, without reading anything twice", async () => {
    const store = blobLike()
    const clock = clockAt(NOW)
    const MIDNIGHT = Date.UTC(2026, 11, 28)
    const { load, asked } = fakePast({ ours: 0.3, nightly: 0.7 })
    const request = { store, load, viewer, clock, until: NOW + 10 * MINUTE }
    const nightly = (series: string) => readTrust(store, series, "nightly")
    await rememberNights(store, { nights: { BTC: MIDNIGHT, ETH: MIDNIGHT } })
    // One coin's trust has begun with its saved days. The other one's has not.
    const saved = async function* () {
      yield await Promise.resolve({
        bars: [windowAt(MIDNIGHT, 0.3, 0.7)],
        through: MIDNIGHT,
      })
    }
    await beginNightlyTrust(store, "KXBTC15M", saved(), clock.now())
    expect((await learn(request)).state).toBe("up_to_date")
    expect((await nightly("KXBTC15M"))?.through).toBe(NOW - 20 * SECOND)
    expect(await nightly("KXETH15M")).toBeNull()

    // A window later, one look at Kalshi serves both, and the strategies as well.
    asked.length = 0
    clock.pass(15 * MINUTE)
    await learn({ ...request, until: clock.now() + 10 * MINUTE })
    const closeTs = NOW - 20 * SECOND + 15 * MINUTE
    expect((await nightly("KXBTC15M"))?.through).toBe(closeTs)
    expect(asked.filter(({ series }) => series === "KXBTC15M")).toEqual([
      { series: "KXBTC15M", from: closeTs, to: closeTs },
    ])
  })

  it("waits with the nightly odds of a day until its night is there", async () => {
    const store = blobLike()
    // Half past midnight, and the job that learns the nights has failed.
    const MIDNIGHT = Date.UTC(2026, 11, 28)
    const clock = clockAt(MIDNIGHT + 31 * MINUTE)
    const { load } = fakePast({ nightly: 0.7 })
    const saved = async function* () {
      const through = MIDNIGHT - HOUR
      yield await Promise.resolve({
        bars: [windowAt(through, 0.5, 0.7)],
        through,
      })
    }
    await beginNightlyTrust(store, "KXBTC15M", saved(), clock.now())
    await rememberNights(store, { nights: { BTC: MIDNIGHT - 24 * HOUR } })
    const run = () =>
      learn({ store, load, viewer, clock, until: clock.now() + 10 * MINUTE })
    const through = async () => [
      (await readTrust(store, "KXBTC15M"))?.through,
      (await readTrust(store, "KXBTC15M", "nightly"))?.through,
    ]
    await run()
    expect(await through()).toEqual([MIDNIGHT + 30 * MINUTE, MIDNIGHT])
    await rememberNights(store, { nights: { BTC: MIDNIGHT } })
    clock.pass(MINUTE)
    await run()
    expect(await through()).toEqual([
      MIDNIGHT + 30 * MINUTE,
      MIDNIGHT + 30 * MINUTE,
    ])
  })

  /** Ethereum's nightly trust knows everything until midnight, and the night of the new day is not there yet. */
  async function withLateNight(hoursAfter: number) {
    const store = blobLike()
    const MIDNIGHT = Date.UTC(2026, 11, 28)
    const clock = clockAt(MIDNIGHT + hoursAfter * HOUR)
    let nightly: number | undefined
    const load = withSavedBars(
      () => store,
      (request) => fakePast({ since: MIDNIGHT - DAY, nightly }).load(request),
      () => clock.now()
    )
    const saved = async function* () {
      yield await Promise.resolve({
        bars: [windowAt(MIDNIGHT, 0.5, 0.7)],
        through: MIDNIGHT,
      })
    }
    await beginNightlyTrust(store, "KXETH15M", saved(), clock.now())
    await rememberNights(store, { nights: { ETH: MIDNIGHT - DAY } })
    const through = async () => {
      const until = clock.now() + 10 * MINUTE
      await learn({ store, load, viewer, clock, until })
      return [
        (await readTrust(store, "KXETH15M"))?.through,
        (await readTrust(store, "KXETH15M", "nightly"))?.through,
      ]
    }
    const nightComes = async () => {
      nightly = 0.7
      await rememberNights(store, { nights: { ETH: MIDNIGHT } })
    }
    return { MIDNIGHT, clock, load, through, nightComes }
  }

  it("goes on with the nightly odds of a day whose first hours were read before its night came", async () => {
    const { MIDNIGHT, clock, through, nightComes } = await withLateNight(10)
    expect(await through()).toEqual([clock.now(), MIDNIGHT])
    await nightComes()
    for (const hours of [1, 3, 4, 4]) {
      clock.pass(hours * HOUR)
      expect(await through()).toEqual([clock.now(), clock.now()])
    }
  })

  it("does so in the run in which the usual side takes the same hours from what was kept", async () => {
    const late = await withLateNight(0)
    const { MIDNIGHT, clock, load, through, nightComes } = late
    expect(await through()).toEqual([MIDNIGHT, MIDNIGHT])
    clock.pass(10 * HOUR)
    // A run that was cut off after its first part.
    const [from, to] = [MIDNIGHT + MINUTE, MIDNIGHT + 6 * HOUR]
    await load({ series: "KXETH15M", from, to })
    await nightComes()
    expect(await through()).toEqual([clock.now(), clock.now()])
  })

  it("leaves no market out of the dataset because its result was late when learning read it", async () => {
    const store = blobLike()
    const MIDNIGHT = Date.UTC(2026, 11, 28)
    const [from, until] = [5 * HOUR + 20 * MINUTE, 9 * HOUR + 40 * MINUTE].map(
      (ms) => MIDNIGHT + ms
    ) as [number, number]
    const clock = clockAt(MIDNIGHT + 9 * HOUR + 6 * MINUTE)
    const past = fakePast({ since: MIDNIGHT })
    // Kalshi settles nothing for hours.
    const kalshi: BarsLoader = async (request, signal, onWaiting) => {
      const bars = await past.load(request, signal)
      return bars.filter(({ closeTs }) => {
        const isOpen =
          clock.now() < until && closeTs >= from && closeTs <= until
        if (isOpen) onWaiting?.(closeTs)
        return !isOpen
      })
    }
    const load = withSavedBars(
      () => store,
      kalshi,
      () => clock.now()
    )
    const end = clock.now() + 10 * MINUTE
    await learn({ store, load, viewer, clock, until: end })
    clock.pass(18 * HOUR)
    const deadline = clock.now() + 13 * MINUTE
    await runHistory({ store, load, clock, deadline })
    const day = (await loadDataset(store, "eth-15m"))?.shards.at(-1)
    expect(day).toMatchObject({ markets: 96, missingEvents: 0 })
  })

  it("begins with the first saved day of a coin that it never learned, although Kalshi's archive holds that day", async () => {
    const store = blobLike()
    const clock = clockAt(NOW)
    const { load } = fakePast()
    // One window a day, and only of this coin.
    const thin: BarsLoader = async (request) =>
      request.series === "KXXRP15M"
        ? (await load(request)).filter(({ closeTs }) => closeTs % DAY === 0)
        : []
    const kalshi = withSavedBars(
      () => store,
      Object.assign(thin, {
        archiveEnd: () => Promise.resolve(NOW - 10 * DAY),
      }),
      () => clock.now()
    )
    const deadline = NOW + 13 * MINUTE
    await runHistory({ store, load: kalshi, clock, deadline })
    const until = NOW + 10 * MINUTE
    await learn({ store, load: kalshi, viewer, clock, until })
    const { info } = (await loadDataset(store, "xrp-15m")) ?? {}
    const first = (await readTrust(store, "KXXRP15M"))?.learned?.first ?? 0
    expect(first * DAY).toBe(Math.floor((info?.from ?? 0) / DAY) * DAY)
    expect(NOW - first * DAY).toBeGreaterThan(44 * DAY)
  })

  it("learns only the trust of the series that a bot trades, and leaves the rest to the minute job", async () => {
    const MIDNIGHT = Date.UTC(2026, 11, 28)
    const until = NOW + 10 * MINUTE
    const { load, asked } = fakePast({ ...SHORT, nightly: 0.6 })
    const begun = async () => {
      const store = blobLike()
      await rememberNights(store, { nights: { BTC: MIDNIGHT, ETH: MIDNIGHT } })
      for (const series of ["KXBTC15M", "KXETH15M"])
        await beginNightlyTrust(
          store,
          series,
          (async function* () {
            const bars = [windowAt(MIDNIGHT, 0.7, 0.6)]
            yield await Promise.resolve({ bars, through: MIDNIGHT })
          })(),
          MIDNIGHT
        )
      return store
    }
    const documents = async (store: DocumentStore, folder: string) => {
      const { documents } = await store.list(folder, null)
      const texts = documents.map(async ({ name }) => {
        const body = (await store.read(name))?.body
        return [name, new TextDecoder().decode(body)] as const
      })
      return Object.fromEntries(await Promise.all(texts))
    }

    const store = await begun()
    const before = await documents(store, "trust/")
    const trustOnly = { usual: ["KXETH15M"], nightly: ["KXBTC15M"] }
    const report = await learn({
      store,
      load,
      clock: clockAt(NOW),
      until,
      trustOnly,
    })
    expect(report).toMatchObject({ state: "up_to_date", problem: null })
    expect(new Set(asked.map(({ series }) => series))).toEqual(
      new Set(["KXBTC15M", "KXETH15M"])
    )
    expect(await documents(store, "strategies/")).toEqual({})
    const after = await documents(store, "trust/")
    const changed = Object.keys(after).filter(
      (name) => after[name] !== before[name]
    )
    expect(changed.sort()).toEqual([
      "trust/KXETH15M.json",
      "trust/nightly/KXBTC15M.json",
    ])

    // The minute job writes the same, to the letter. A bot that runs reads its documents.
    const whole = await begun()
    await learn({ store: whole, load, viewer, clock: clockAt(NOW), until })
    const theirs = await documents(whole, "trust/")
    for (const name of changed) expect(after[name]).toBe(theirs[name])
  })

  it("says how many markets were settled between yes and no", async () => {
    const past = fakePast(SHORT)
    let left = 2
    const odd: BarsLoader = async (request, signal) =>
      (await past.load(request, signal)).map((one) =>
        left-- > 0 ? { ...one, result: 4_000 } : one
      )
    const clock = clockAt(NOW)
    const until = NOW + 10 * MINUTE
    const report = await learn({
      store: blobLike(),
      load: odd,
      viewer,
      clock,
      until,
    })
    // The strategies read the same markets again, and each counts once.
    expect(report).toMatchObject({ state: "up_to_date", between: 2 })
  })

  it("counts such a window once too when a ladder rule needs its strike", async () => {
    const store = blobLike()
    const MIDNIGHT = Date.UTC(2026, 11, 28)
    await rememberNights(store, { nights: { BTC: MIDNIGHT + DAY } })
    for (const series of ["KXBTC15M", "KXBTCD"])
      await beginNightlyTrust(
        store,
        series,
        (async function* () {
          yield await Promise.resolve({
            bars: [windowAt(MIDNIGHT, 0.7, 0.7)],
            through: MIDNIGHT,
          })
        })(),
        MIDNIGHT
      )
    const past = fakePast({ ...SHORT, nightly: 0.7 })
    const ODD = MIDNIGHT + 3 * HOUR
    const reads: string[] = []
    const { between } = await learn({
      ...{ store, viewer, clock: clockAt(NOW), until: NOW + 10 * MINUTE },
      load: async (request, signal) => {
        const bars = await past.load(request, signal)
        if (request.series !== "KXBTC15M") return bars
        return bars.map((one) => {
          if (one.closeTs !== ODD) return one
          reads.push(one.ticker)
          return { ...one, result: 4_000 }
        })
      },
    })
    expect(reads.length).toBeGreaterThan(1)
    expect(between).toBe(1)
  })

  it("starts another day only when there is time to finish it", async () => {
    const store = blobLike()
    const clock = clockAt(NOW)
    const past = fakePast()
    const slow: BarsLoader = (request, signal) => {
      clock.pass(100 * SECOND)
      return past.load(request, signal)
    }
    const report = await learn({
      store,
      load: slow,
      viewer,
      clock,
      until: NOW + 250 * SECOND,
    })
    expect(report).toEqual({
      steps: 1,
      state: "behind",
      between: 0,
      problem: null,
    })
    expect(past.asked).toHaveLength(1)
  })

  it("asks for no more at once than it can read in the time it starts a step with", async () => {
    const { load, asked } = fakePast(SHORT)
    await learn({
      store: blobLike(),
      load,
      viewer,
      clock: clockAt(NOW),
      until: NOW + 10 * MINUTE,
    })
    // An hour of hourly contracts is about 270 of Kalshi's tokens. A step only
    // starts with 200 seconds left, and one that is cut off has read for nothing.
    const hourly = asked.filter(({ series }) => series === "KXBTCD")
    expect(hourly.length).toBeGreaterThan(0)
    for (const { from, to } of hourly) {
      const tokens = ((to - from) / HOUR + 1) * 270
      expect(tokens / BULK_PACE.perSecond).toBeLessThan(200)
    }
  })

  it("gets through the hourly contracts although the first of 45 days are in Kalshi's archive", async () => {
    const store = blobLike()
    const clock = clockAt(NOW)
    const past = fakePast({ ours: 0.7 })
    const archivedTs = Date.UTC(2026, 10, 20)
    const load: BarsLoader = Object.assign(
      (async (request, signal) => {
        const bars = await past.load(request)
        // 36 contracts an hour, one request of 50 tokens for each of them in the
        // archive. Elsewhere a hundred contracts come with one request.
        const isArchived = request.from - HOUR < archivedTs
        const hours = (request.to - request.from) / HOUR + 1
        const tokens =
          request.series === "KXBTCD"
            ? hours * (isArchived ? 100 + 36 * 50 : 270)
            : 1_000
        clock.pass((tokens / BULK_PACE.perSecond) * SECOND)
        if (clock.now() > until) throw new Error("The request was stopped.")
        signal?.throwIfAborted()
        return bars
      }) satisfies BarsLoader,
      { archiveEnd: () => Promise.resolve(archivedTs) }
    )
    let until = 0
    let reached = 0
    // A run has time for two steps or three, and the ten series take turns.
    for (let turn = 0; turn < 5; turn++) {
      for (let run = 0; run < 5; run++) {
        until = clock.now() + 270 * SECOND
        const report = await learn({
          store,
          load,
          viewer,
          clock,
          until,
        })
        expect(report.problem).toBeNull()
        clock.pass(MINUTE)
      }
      const through = (await readTrust(store, "KXBTCD"))?.through ?? 0
      expect(through).toBeGreaterThan(reached)
      reached = through
      // The strategies go by the same markets, and nobody read them twice.
      expect(
        (await readStrategies(store, viewer, "KXBTCD", "person"))?.through
      ).toBe(through)
    }
    const hourly = past.asked.filter(({ series }) => series === "KXBTCD")
    expect(hourly[0]?.from).toBe(archivedTs + 25 * HOUR)
    expect(new Set(hourly.map(({ from }) => from)).size).toBe(hourly.length)
  })

  it("learns from saved days while another job reads from Kalshi", async () => {
    const store = blobLike()
    const clock = clockAt(NOW)
    const MIDNIGHT = Date.UTC(2026, 11, 28)
    const { load, asked } = fakePast(SHORT)
    const saved: BarsLoader["saved"] = async (request) => {
      if (request.series !== "KXETH15M" || request.from > MIDNIGHT) return null
      const to = Math.min(request.to, MIDNIGHT)
      return { bars: await fakePast(SHORT).load({ ...request, to }), to }
    }
    await takeLease(store, KALSHI_LEASE, NOW, NOW + 30 * MINUTE)
    const request = { store, load: Object.assign(load, { saved }), viewer }
    const until = NOW + 10 * MINUTE
    expect(await learn({ ...request, clock, until })).toMatchObject({
      state: "busy",
      problem: null,
    })
    expect((await readTrust(store, "KXETH15M"))?.through).toBe(MIDNIGHT)
    expect(
      (await readStrategies(store, viewer, "KXETH15M", "person"))?.through
    ).toBe(MIDNIGHT)
    expect(asked).toEqual([])
  })

  it("learns the same from saved days as from Kalshi", async () => {
    const { load, asked } = fakePast({ ours: 0.7, since: NOW - 4 * DAY })
    const learned = async (store: DocumentStore, loader: BarsLoader) => {
      const until = NOW + 10 * MINUTE
      const clock = clockAt(NOW)
      await learn({ store, load: loader, viewer, clock, until })
      return Promise.all(
        ["KXBTC15M", "KXETH15M"].map(async (series) => [
          await readTrust(store, series),
          await readStrategies(store, viewer, series, "person"),
        ])
      )
    }
    const fromKalshi = await learned(blobLike(), load)

    const store = blobLike()
    const clock = clockAt(NOW)
    const deadline = NOW + 13 * MINUTE
    await runHistory({ store, load, clock, deadline })
    asked.length = 0
    const saving = withSavedBars(
      () => store,
      load,
      () => clock.now()
    )
    expect(await learned(store, saving)).toEqual(fromKalshi)
    // Kalshi was asked for the days before the dataset begins, up to a step that ends in its
    // first day, and for the hours of today.
    const [second, midnight] = [NOW - 3 * DAY, NOW].map(
      (ts) => Math.floor(ts / DAY) * DAY
    ) as [number, number]
    const isSaved = asked.filter(
      ({ from, to }) => to > second && from <= midnight
    )
    expect(isSaved).toEqual([])
    expect(asked.some(({ from }) => from > midnight)).toBe(true)
  })

  it("gives every series its turn when a run has time for one step", async () => {
    const store = blobLike()
    const clock = clockAt(NOW)
    const past = fakePast(SHORT)
    let until = 0
    const slow: BarsLoader = (request) => {
      clock.pass(150 * SECOND)
      return past.load(request)
    }
    const next = async () => {
      past.asked.length = 0
      until = clock.now() + 280 * SECOND
      await learn({ store, load: slow, viewer, clock, until })
      clock.pass(MINUTE)
      return [...new Set(past.asked.map(({ series }) => series))]
    }
    const served: string[] = []
    for (const _ of PAST_SERIES) served.push(...(await next()))
    // What earns money first comes first, and nobody comes twice before all had a turn.
    expect(served).toEqual(PAST_SERIES)
    expect(await next()).toEqual([PAST_SERIES[0]])
  })

  it("starts with the next series after a run that was cut off", async () => {
    const store = blobLike()
    const clock = clockAt(NOW)
    const stuck: string[] = []
    for (let run = 0; run < 3; run++) {
      const stop = new AbortController()
      const load: BarsLoader = ({ series }) => {
        stuck.push(series)
        stop.abort()
        return Promise.reject(new Error("The request was stopped."))
      }
      const until = clock.now() + MINUTE
      const { signal } = stop
      await learn({ store, load, viewer, clock, until, signal })
      clock.pass(MINUTE)
    }
    expect(stuck).toEqual(PAST_SERIES.slice(0, 3))
  })

  it("reads what has nothing to catch up with every three hours and after midnight while another series is behind", async () => {
    const store = blobLike()
    const clock = clockAt(NOW)
    const past = fakePast(SHORT)
    const run = async () => {
      past.asked.length = 0
      const until = clock.now() + 10 * MINUTE
      await learn({ store, load: past.load, viewer, clock, until })
      await leaveSolanaBehind(store)
      return past.asked.filter(({ series }) => series === "KXBTC15M").length
    }
    expect(await run()).toBeGreaterThan(0)
    clock.pass(15 * MINUTE)
    expect(await run()).toBe(0)
    // 6 PM, and then 9 PM.
    clock.pass(166 * MINUTE)
    expect(await run()).toBe(1)
    clock.pass(3 * HOUR)
    expect(await run()).toBe(1)
    clock.pass(2 * HOUR + 50 * MINUTE)
    expect(await run()).toBe(0)
    // Two minutes past midnight. The trust of the new day comes from what closed before.
    clock.pass(10 * MINUTE)
    expect(await run()).toBe(1)
  })

  it("makes no series wait for one that cannot be read", async () => {
    const store = blobLike()
    const clock = clockAt(NOW)
    const past = fakePast(SHORT)
    let refused = 0
    const down: BarsLoader = (request) => {
      if (request.series !== "KXSOL15M") return past.load(request)
      refused += 1
      return Promise.reject(new Error("Kalshi answered 503."))
    }
    const run = async () => {
      past.asked.length = 0
      const until = clock.now() + 10 * MINUTE
      await learn({ store, load: down, viewer, clock, until })
      return past.asked.filter(({ series }) => series === "KXBTC15M").length
    }
    await run()
    clock.pass(15 * MINUTE)
    expect(await run()).toBe(1)
    clock.pass(15 * MINUTE)
    expect(await run()).toBe(1)
    // And that one is asked for again in every run.
    expect(refused).toBe(3)
  })

  it("learns in place of the web app whenever it is told to, and leaves the turns to the minute job", async () => {
    const store = blobLike()
    const clock = clockAt(NOW)
    const past = fakePast(SHORT)
    // One series is behind, so the minute job lets the others wait for three hours.
    const tools = () => ({
      ...{ store, clock, load: past.load },
      until: clock.now() + 10 * MINUTE,
    })
    const turns = async () => (await store.read("jobs/learning.json"))?.etag
    const through = async () =>
      ((await readTrust(store, "KXBTC15M"))?.through ?? 0) - NOW
    await learn({ ...tools(), viewer })
    await leaveSolanaBehind(store)
    clock.pass(15 * MINUTE)
    await learn({ ...tools(), viewer })
    expect(await through()).toBe(-20 * SECOND)
    const before = await turns()
    // Refused, it would report that nothing was new, and the bot would wait for hours again.
    const report = await learn({
      ...tools(),
      trustOnly: { usual: ["KXBTC15M"], nightly: [] },
      isStandIn: true,
    })
    expect(report).toMatchObject({ state: "up_to_date", problem: null })
    expect(await through()).toBe(15 * MINUTE - 20 * SECOND)
    expect(await turns()).toBe(before)
  })

  it("asks again after ten minutes for what closed by midnight and had no result yet", async () => {
    const store = blobLike()
    const clock = clockAt(NOW)
    const MIDNIGHT = Date.UTC(2026, 11, 29)
    let isIn = false
    let isAsked = false
    const load: BarsLoader = (request, _signal, onWaiting) => {
      if (request.series === "KXBTC15M") isAsked = true
      if (!isIn && request.to >= MIDNIGHT) onWaiting?.(MIDNIGHT)
      const missing = isIn ? [] : [MIDNIGHT]
      return fakePast({ ...SHORT, missing }).load(request)
    }
    const run = async () => {
      isAsked = false
      const until = clock.now() + 10 * MINUTE
      await learn({ store, load, viewer, clock, until })
      // So the others do not get a turn after every window of theirs.
      await leaveSolanaBehind(store)
      const through = (await readTrust(store, "KXBTC15M"))?.through ?? 0
      return [isAsked, (through - MIDNIGHT) / MINUTE]
    }
    await run()
    clock.pass(9 * HOUR)
    expect(await run()).toEqual([true, -15])
    isIn = true
    clock.pass(9 * MINUTE)
    expect(await run()).toEqual([false, -15])
    clock.pass(2 * MINUTE)
    expect(await run()).toEqual([true, 0])
    // What has closed since midnight can wait again.
    clock.pass(30 * MINUTE)
    expect(await run()).toEqual([false, 0])
  })

  it("tells the strategies too which results are still to come", async () => {
    const store = blobLike()
    const { load } = fakePast({ ...SHORT, missing: [NOW - 20 * SECOND] })
    const waits: BarsLoader = (request, signal, onWaiting) => {
      if (request.to >= NOW - 20 * SECOND) onWaiting?.(NOW - 20 * SECOND)
      return load(request, signal)
    }
    await learn({
      store,
      load: waits,
      viewer,
      clock: clockAt(NOW),
      until: NOW + 10 * MINUTE,
    })
    const through = (await readTrust(store, "KXBTC15M"))?.through
    expect(through).toBe(NOW - 20 * SECOND - 15 * MINUTE)
    expect(
      (await readStrategies(store, viewer, "KXBTC15M", "person"))?.through
    ).toBe(through)
  })

  it("leaves the reading to a job that waits for its turn", async () => {
    const store = blobLike()
    const { load, asked } = fakePast()
    await store.write(
      LEASE,
      JSON.stringify({ holder: "a", until: 0, wantedUntil: NOW + MINUTE })
    )
    const request = {
      store,
      load,
      viewer,
      clock: clockAt(NOW),
      until: NOW + MINUTE,
    }
    expect((await learn(request)).state).toBe("busy")
    expect(asked).toEqual([])
  })

  it("keeps its place in line when the bot's server asks right after it", async () => {
    const store = blobLike()
    const { load, asked } = fakePast(SHORT)
    const clock = clockAt(NOW)
    const held = await takeLease(store, KALSHI_LEASE, NOW, NOW + 20 * MINUTE)
    const until = NOW + 4 * MINUTE
    const tools = { store, load, clock, until }
    expect((await learn({ ...tools, viewer })).state).toBe("busy")
    clock.pass(SECOND)
    const trustOnly = { usual: ["KXBTC15M"], nightly: [] }
    const server = { ...tools, trustOnly, isStandIn: true, waitUntil: NOW }
    expect((await learn(server)).state).toBe("busy")
    await held?.release()
    // The minute job comes back within the minute. Whoever has no place waits for it.
    const now = NOW + 30 * SECOND
    expect(await takeLease(store, KALSHI_LEASE, now, now + MINUTE)).toBeNull()
    clock.pass(MINUTE)
    expect(asked).toEqual([])
    await learn({ ...tools, viewer })
    expect(asked).not.toEqual([])
  })

  it("leaves the reading to a run that is already at it", async () => {
    const store = blobLike()
    const clock = clockAt(NOW)
    const { load, asked } = fakePast()
    await takeLease(store, KALSHI_LEASE, NOW, NOW + 5 * MINUTE)
    const request = {
      store,
      load,
      viewer,
      clock,
      until: NOW + MINUTE,
    }
    expect(await learn(request)).toEqual({
      steps: 0,
      state: "busy",
      between: 0,
      problem: null,
    })
    expect(asked).toEqual([])
    // That run never came back. Its lease runs out.
    clock.pass(5 * MINUTE)
    const later = await learn({ ...request, until: clock.now() + SECOND })
    expect(later.steps).toBeGreaterThan(0)
  })

  it("does nothing without a place to keep what it learns", async () => {
    const { load, asked } = fakePast()
    const report = await learn({
      store: memoryStore(),
      load,
      viewer,
      clock: clockAt(NOW),
      until: NOW + MINUTE,
    })
    expect(report).toEqual({
      steps: 0,
      state: "no_file_storage",
      between: 0,
      problem: null,
    })
    expect(asked).toEqual([])
  })

  it("says what went wrong and frees the job for the next run", async () => {
    const store = blobLike()
    const clock = clockAt(NOW)
    const report = await learn({
      store,
      load: () => Promise.reject(new Error("Kalshi answered 503.")),
      viewer,
      clock,
      until: NOW + MINUTE,
    })
    expect(report).toEqual({
      steps: 0,
      state: "behind",
      between: 0,
      problem: "Kalshi answered 503.",
    })
    expect(await takeLease(store, KALSHI_LEASE, NOW, NOW + 1)).not.toBeNull()
  })

  it("goes on with the other series when one cannot be read, and catches that one up later", async () => {
    const store = blobLike()
    const clock = clockAt(NOW)
    const { load } = fakePast(SHORT)
    const withoutEther: BarsLoader = (request, signal, onWaiting) =>
      request.series === "KXETH15M"
        ? Promise.reject(new Error("Kalshi answered 404."))
        : load(request, signal, onWaiting)

    const report = await learn({
      store,
      load: withoutEther,
      viewer,
      clock,
      until: NOW + 10 * MINUTE,
    })
    // The report names the series, and the job is not up to date while one is missing.
    expect(report).toMatchObject({
      state: "behind",
      problem: "KXETH15M: Kalshi answered 404.",
    })
    // Every other series is learned to the end, as if nothing had happened.
    const learned = await readLearned(store)
    expect(Object.keys(learned).sort()).toEqual(
      PAST_SERIES.filter((series) => series !== "KXETH15M").sort()
    )
    for (const series of PAST_SERIES) {
      const through = (await readTrust(store, series))?.through
      if (series === "KXETH15M") expect(through).toBeUndefined()
      else expect(through).toBeGreaterThan(NOW - HOUR)
    }
    // The series that failed was asked once, not once a round.
    expect(report.steps).toBeGreaterThan(45 * 3)
    expect(await takeLease(store, KALSHI_LEASE, NOW, NOW + 1)).not.toBeNull()

    // The next run reads it, and what it learns is the series' own.
    clock.pass(MINUTE)
    const next = await learn({
      store,
      load,
      viewer,
      clock,
      until: clock.now() + 10 * MINUTE,
    })
    expect(next).toMatchObject({ state: "up_to_date", problem: null })
    expect(Object.keys(await readLearned(store)).sort()).toEqual(
      [...PAST_SERIES].sort()
    )
  })

  // The whole 45 days back, for every strategy and series: about a minute while CI is busy.
  it("teaches each series from its own results, and saves each under its own name", async () => {
    const store = blobLike()
    const clock = clockAt(NOW)
    // Our odds were right about Bitcoin's windows (up wins seven times of ten) and wrong about Ether's.
    const right = fakePast({ ours: 0.7 }).load
    const wrong = fakePast({ ours: 0.3 }).load
    const load: BarsLoader = (request, signal, onWaiting) =>
      (request.series === "KXETH15M" ? wrong : right)(
        request,
        signal,
        onWaiting
      )
    await learn({ store, load, viewer, clock, until: NOW + 10 * MINUTE })

    const pull = (known: { before: { pull: number }[] } | undefined): number =>
      (known?.before ?? []).reduce((sum, part) => sum + part.pull, 0)
    const learned = await readLearned(store)
    // The results took the side of our odds on Bitcoin, and Kalshi's side on Ether.
    expect(pull(learned.KXBTC15M)).toBeGreaterThan(0)
    expect(pull(learned.KXETH15M)).toBeLessThan(0)
    // Solana had the same past as Bitcoin here, and its document is still its own.
    expect(learned.KXSOL15M).toEqual(learned.KXBTC15M)
    expect((await readTrust(store, "KXETH15M"))?.learned).not.toEqual(
      (await readTrust(store, "KXBTC15M"))?.learned
    )
  }, 240_000)

  it("stops reading when its time is up", async () => {
    const store = blobLike()
    const waits: BarsLoader = (_request, signal) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () =>
          reject(new Error("The request was stopped."))
        )
      })
    const report = await learn({
      store,
      load: waits,
      viewer,
      clock: clockAt(NOW),
      until: NOW + 30,
    })
    expect(report).toEqual({
      steps: 0,
      state: "behind",
      between: 0,
      problem: null,
    })
  })
})
