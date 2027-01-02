import type { MarketBars } from "@ktrader/core"
import { DAYS_BEHIND_A_NIGHT } from "@ktrader/core/pricing/nightly"
import type { DocumentStore } from "@ktrader/db"
import { publishDataset, saveShard } from "@ktrader/db"
import type { Viewer } from "@ktrader/db/viewer"
import { BITCOIN } from "@ktrader/kalshi/coins"
import type { Coin } from "@ktrader/kalshi/coins"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { BarsLoader, BarsRequest } from "../bars"
import type { Clock } from "../clock"
import { systemClock } from "../clock"
import { saveIndexDay } from "../index-days"
import type { IndexDay } from "../index-days"
import { addNights, readNightsState, rememberNights } from "../nights"
import { fakePast, windowAt } from "../testing/fake-past"
import { kalshiAnswers } from "../testing/kalshi-answers"
import { indexDayOf, nightOf } from "../testing/nights"
import { beginNightlyTrust, readTrust } from "../trust"
import { DATASETS, readHistoryState, runHistory } from "./history"
import { BULK_PACE } from "./kalshi"
import { learn } from "./learn"
import { KALSHI_LEASE, takeLease, takeTurns } from "./lease"
import { runNights } from "./nights"
import type { NightsRequest } from "./nights"
import { sleep } from "./report"
import { runSelfLearning, selfLearningReaders } from "./self-learning"
import type { SelfLearningOrder } from "./self-learning"
import { blobLike } from "./testing/market"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** A Tuesday, four hours and a few minutes after midnight. */
const MIDNIGHT = Date.UTC(2026, 11, 29)
const NOW = MIDNIGHT + 4 * HOUR + 6 * MINUTE
/** The jobs ended here, late in the evening before. */
const STOPPED = MIDNIGHT - 30 * MINUTE
const viewer: Viewer = { userId: "owner", role: "owner" }
const LEASE = "jobs/leases/kalshi.json"
const [WINDOWS, HOURS] = ["KXBTC15M", "KXBTCD"]

const orderAt = (
  now: number,
  changes: Partial<SelfLearningOrder> = {}
): SelfLearningOrder => ({
  now,
  until: now + 400 * SECOND,
  usual: [WINDOWS],
  nightly: [WINDOWS],
  nights: ["BTC"],
  ...changes,
})

function clockAt(start: number): Clock & { pass(ms: number): void } {
  let now = start
  return { ...systemClock, now: () => now, pass: (ms) => void (now += ms) }
}

/** Kalshi's index, a day at a time. */
function index() {
  const asked: string[] = []
  const openIndex: NightsRequest["openIndex"] = (coin: Coin) => (to) => {
    asked.push(coin.id)
    return Promise.resolve(indexDayOf(to))
  }
  return { asked, openIndex }
}

const past = () => fakePast({ ours: 0.7, nightly: 0.6, since: STOPPED - DAY })

const indexDays = new Map<number, IndexDay>()
/** Bitcoin's made-up index at the end of a minute. */
function indexAt(ts: number): number {
  const to = Math.ceil(ts / DAY) * DAY
  const day = indexDays.get(to) ?? indexDayOf(to)
  indexDays.set(to, day)
  return day.closes[(ts - (to - DAY)) / MINUTE - 1] ?? 0
}

/**
 * Finished windows on that index, so that the nights say something about them. Only those
 * of the last night have its odds from the start. Nothing came of the other series.
 */
const onIndex: BarsLoader = ({ series, from, to }) => {
  const WINDOW = 15 * MINUTE
  const bars: MarketBars[] = []
  if (series !== WINDOWS) return Promise.resolve(bars)
  for (
    let closeTs = Math.ceil(from / WINDOW) * WINDOW;
    closeTs <= to;
    closeTs += WINDOW
  ) {
    const strike = indexAt(closeTs - WINDOW)
    const minutes = Array.from({ length: 15 }, (_, i) =>
      indexAt(closeTs - (14 - i) * MINUTE)
    )
    bars.push({
      ...windowAt(closeTs, 0.5, closeTs > MIDNIGHT ? 0.6 : undefined),
      floorStrike: strike,
      index: Float64Array.from(minutes),
      result: indexAt(closeTs) >= strike ? "yes" : "no",
    })
  }
  return Promise.resolve(bars)
}

/**
 * Every document of a store but the leases, whose holders have names of their own. With a
 * character for each byte: the saved days are no text.
 */
async function textsIn(store: DocumentStore): Promise<Record<string, string>> {
  const texts: Record<string, string> = {}
  let next: string | null = null
  do {
    const page = await store.list("", next)
    for (const { name } of page.documents)
      if (!name.startsWith("jobs/leases/"))
        texts[name] = Buffer.from(
          (await store.read(name))?.body ?? []
        ).toString("latin1")
    next = page.next
  } while (next !== null)
  return texts
}

/** Both documents of trust and the note of the nights: all that says who has learned it. */
const SIGNED = [
  `trust/${WINDOWS}.json`,
  `trust/nightly/${WINDOWS}.json`,
  "jobs/nights.json",
]

/**
 * The same without the word of who has learned it. To the letter, so a bot of any version
 * that reads what a job has written reads this.
 */
const unsigned = (texts: Record<string, string>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(texts).map(([name, text]) => {
      if (!SIGNED.includes(name)) return [name, text]
      const saved = JSON.parse(text) as Record<string, unknown>
      delete saved.standInFrom
      return [name, JSON.stringify(saved)]
    })
  )

async function copyOf(store: DocumentStore): Promise<DocumentStore> {
  const copy = blobLike()
  for (const [name, text] of Object.entries(await textsIn(store)))
    await copy.write(name, Buffer.from(text, "latin1"))
  return copy
}

/** What the jobs have left: both kinds of trust until `STOPPED`, and Bitcoin's night of the day before. */
async function left(): Promise<DocumentStore> {
  const store = blobLike()
  const newest = MIDNIGHT - DAY
  for (let day = 0; day <= DAYS_BEHIND_A_NIGHT; day++)
    await saveIndexDay(store, "BTC", indexDayOf(newest - day * DAY))
  await addNights(store, "BTC", [nightOf(newest - DAY), nightOf(newest)])
  await rememberNights(store, { nights: { BTC: newest } })
  const begin = async function* () {
    const through = STOPPED - HOUR
    const bars = [windowAt(through, 0.7, 0.6)]
    yield await Promise.resolve({ bars, through })
  }
  await beginNightlyTrust(store, WINDOWS, begin(), STOPPED)
  await learn({
    store,
    load: past().load,
    clock: clockAt(STOPPED + MINUTE),
    until: STOPPED + 10 * MINUTE,
    trustOnly: { usual: [WINDOWS], nightly: [WINDOWS] },
  })
  return store
}

/** As if the history job had saved every finished day. A trust in the nightly numbers can begin then. */
async function saveNoDaysToCome(store: DocumentStore): Promise<void> {
  const through = Object.fromEntries(DATASETS.map(({ id }) => [id, MIDNIGHT]))
  await store.write(
    "jobs/history.json",
    JSON.stringify({ through, lockedFrom: {} })
  )
}

/** Both jobs of the web app, one after the other. */
async function jobs(store: DocumentStore, now: number): Promise<void> {
  const clock = clockAt(now)
  const { openIndex } = index()
  const deadline = now + 800 * SECOND
  await runNights({ store, clock, openIndex, deadline, coins: [BITCOIN] })
  const until = now + 280 * SECOND
  await learn({ store, load: past().load, viewer, clock, until })
}

/** How far the web app had come where the bot's server has learned last. */
const standInFromIn = async (store: DocumentStore) => ({
  usual: (await readTrust(store, WINDOWS))?.standInFrom,
  nightly: (await readTrust(store, WINDOWS, "nightly"))?.standInFrom,
  night: (await readNightsState(store)).standInFrom?.BTC,
})
const BY_THE_APP = { usual: undefined, nightly: undefined, night: undefined }

const throughOf = async (store: DocumentStore) => ({
  usual: (await readTrust(store, WINDOWS))?.through,
  nightly: (await readTrust(store, WINDOWS, "nightly"))?.through,
  night: (await readNightsState(store)).nights.BTC,
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe("a turn of learning by the bot's server", () => {
  it("makes up for both jobs, and writes what they would have written", async () => {
    const store = await left()
    const before = await textsIn(store)
    const theirs = await copyOf(store)
    expect(await throughOf(store)).toEqual({
      usual: STOPPED,
      nightly: STOPPED,
      night: MIDNIGHT - DAY,
    })

    const { load, asked } = past()
    const report = await runSelfLearning({
      store,
      clock: clockAt(NOW),
      order: orderAt(NOW),
      load,
      openIndex: index().openIndex,
    })
    const newest = NOW - 6 * MINUTE
    expect(report).toEqual({
      state: "up_to_date",
      problem: null,
      moved: {
        usual: { [WINDOWS]: newest },
        nightly: { [WINDOWS]: newest },
        nights: { BTC: MIDNIGHT },
      },
      daysRead: 1,
    })
    // One look at Kalshi serves both kinds of trust, and no other series is read.
    expect(asked).toEqual([
      { series: WINDOWS, from: STOPPED + 15 * MINUTE, to: newest },
    ])

    await jobs(theirs, NOW)
    const texts = await textsIn(store)
    const [ours, whole] = [unsigned(texts), await textsIn(theirs)]
    const changed = Object.keys(ours).filter(
      (name) => ours[name] !== before[name]
    )
    expect(changed.sort()).toEqual([
      "index/BTC/2026-12-28.json",
      "jobs/nights.json",
      "model/nights/BTC.json",
      `trust/${WINDOWS}.json`,
      `trust/nightly/${WINDOWS}.json`,
    ])
    for (const name of changed) expect(ours[name]).toBe(whole[name])
    expect(await standInFromIn(theirs)).toEqual(BY_THE_APP)
    expect(await standInFromIn(store)).toEqual({
      usual: STOPPED,
      nightly: STOPPED,
      night: MIDNIGHT - DAY,
    })
    // Nothing was lost on the way either: the job drops the days that nobody needs.
    expect(Object.keys(before).filter((name) => !(name in ours))).toEqual(
      Object.keys(before).filter((name) => !(name in whole))
    )
  })

  it("meets the web app's jobs without counting anything twice, whoever comes first", async () => {
    const start = await left()
    const alone = await copyOf(start)
    await jobs(alone, NOW)
    const expected = await textsIn(alone)
    for (const isFirst of [true, false]) {
      const store = await copyOf(start)
      const turn = () =>
        runSelfLearning({
          store,
          clock: clockAt(NOW),
          order: orderAt(NOW),
          load: past().load,
          openIndex: index().openIndex,
        })
      const job = () =>
        learn({
          store,
          load: past().load,
          viewer,
          clock: clockAt(NOW),
          until: NOW + 280 * SECOND,
        })
      const both = isFirst ? [turn(), job()] : [job(), turn()]
      const states = (await Promise.all(both)).map(({ state }) => state)
      expect(states).toContain("busy")
      // Whoever was sent away comes back on its next run and finds what is left.
      await turn()
      await jobs(store, NOW)
      expect(unsigned(await textsIn(store))).toEqual(expected)
    }
  })

  it("says that the web app does not learn, whatever its jobs say, until they learn the same by themselves", async () => {
    const store = await left()
    const turn = (now: number) =>
      runSelfLearning({
        store,
        clock: clockAt(now),
        order: orderAt(now),
        load: past().load,
        openIndex: index().openIndex,
      })
    // Kalshi refuses the web app's address. Both jobs run all the same, and nights that are there leave nothing to do.
    const refused = new Error("Kalshi answered 403.")
    const jobsFail = async (now: number) => {
      const { did, failed } = await runNights({
        store,
        clock: clockAt(now),
        openIndex: () => () => Promise.reject(refused),
        deadline: now + 800 * SECOND,
        coins: [BITCOIN],
      })
      const { problem } = await learn({
        store,
        load: () => Promise.reject(refused),
        viewer,
        clock: clockAt(now),
        until: now + 280 * SECOND,
      })
      return { state: did.state, failed, problem }
    }
    expect(await jobsFail(NOW)).toMatchObject({ state: "behind" })
    for (const days of [0, 1]) {
      const now = NOW + days * DAY
      expect(await turn(now)).toMatchObject({ state: "up_to_date" })
      const run = await jobsFail(now + MINUTE)
      expect(run).toMatchObject({ state: "up_to_date", failed: undefined })
      expect(await standInFromIn(store)).toEqual({
        usual: STOPPED,
        nightly: STOPPED,
        night: MIDNIGHT - DAY,
      })
    }
    // The minute job is well again. The next midnight shows the same of the nights job.
    await jobs(store, NOW + DAY + HOUR)
    expect(await standInFromIn(store)).toEqual({
      ...BY_THE_APP,
      night: MIDNIGHT - DAY,
    })
    await jobs(store, NOW + 2 * DAY)
    expect(await standInFromIn(store)).toEqual(BY_THE_APP)
    // A night that the server makes later begins anew.
    await turn(NOW + 3 * DAY)
    expect((await standInFromIn(store)).night).toBe(MIDNIGHT + 2 * DAY)
  })

  it("counts from now where what was learned is lost", async () => {
    const store = await left()
    await store.write(`trust/${WINDOWS}.json`, "{")
    await store.write("jobs/nights.json", "{")
    await runSelfLearning({
      store,
      clock: clockAt(NOW),
      order: orderAt(NOW, { nightly: [] }),
      load: past().load,
      openIndex: index().openIndex,
    })
    // The trust begins again 45 days back. Nobody has failed to learn for so long.
    expect(await standInFromIn(store)).toMatchObject({
      usual: NOW,
      night: MIDNIGHT,
    })
  })

  it("asks Kalshi for nothing when the jobs have been faster", async () => {
    const store = await left()
    await jobs(store, NOW)
    const before = await textsIn(store)
    const { load, asked } = past()
    const { openIndex, asked: days } = index()
    const lease = (await store.read(LEASE))?.etag
    const clock = clockAt(NOW + MINUTE)
    const order = orderAt(NOW + MINUTE)
    const report = await runSelfLearning({
      store,
      clock,
      order,
      load,
      openIndex,
    })
    expect(report).toEqual({
      state: "up_to_date",
      problem: null,
      moved: { usual: {}, nightly: {}, nights: {} },
      daysRead: 0,
    })
    expect([asked, days]).toEqual([[], []])
    expect(await textsIn(store)).toEqual(before)
    expect((await store.read(LEASE))?.etag).toBe(lease)
  })

  it("waits for three minutes while somebody else has the lease, and goes on when it has run out", async () => {
    vi.useFakeTimers({ now: NOW })
    const store = await left()
    const before = await textsIn(store)
    const { load, asked } = past()
    const { openIndex, asked: days } = index()
    vi.setSystemTime(NOW)
    // A job that died has it until its time is over.
    await takeLease(store, KALSHI_LEASE, NOW, NOW + 10 * MINUTE)
    const turn = async (
      ms: number,
      changes?: Partial<SelfLearningOrder>
    ): Promise<string> => {
      const order = orderAt(Date.now(), changes)
      const clock = systemClock
      const ended = runSelfLearning({ store, clock, order, load, openIndex })
      await vi.advanceTimersByTimeAsync(ms)
      return (await ended).state
    }
    // The night has waited for it. What comes after that does not wait once more.
    expect(await turn(190 * SECOND)).toBe("busy")
    expect(await turn(190 * SECOND, { nights: [] })).toBe("busy")
    expect([asked, days]).toEqual([[], []])
    expect(await textsIn(store)).toEqual(before)
    vi.setSystemTime(NOW + 10 * MINUTE - SECOND)
    expect(await turn(10 * SECOND)).toBe("up_to_date")
  })

  it("gets its turn from a job that gives the lease back while somebody waits", async () => {
    vi.useFakeTimers({ now: NOW })
    for (const order of [
      orderAt(NOW),
      orderAt(NOW, { nights: [] }),
      orderAt(NOW, { nights: [], nightly: [HOURS] }),
    ]) {
      vi.setSystemTime(NOW)
      const store = await left()
      await saveNoDaysToCome(store)
      vi.setSystemTime(NOW)
      const history = await takeTurns({
        ...{ store, job: KALSHI_LEASE, name: "history", clock: systemClock },
        until: NOW + 13 * MINUTE,
      })
      const ended = runSelfLearning({
        ...{ store, clock: systemClock, order, load: past().load },
        openIndex: index().openIndex,
      })
      // The history job reads one piece after the other all the time.
      const works = (async () => {
        for (let piece = 0; piece < 38; piece++) {
          await history?.next()
          await sleep(systemClock, 10 * SECOND)
        }
      })()
      await vi.advanceTimersByTimeAsync(400 * SECOND)
      expect(await ended).toMatchObject({
        state: "up_to_date",
        moved: { usual: { [WINDOWS]: NOW + 9 * MINUTE - 15 * MINUTE } },
      })
      await works
    }
  })

  it("learns from saved days while another job has the lease, whatever else waits for it", async () => {
    vi.useFakeTimers({ now: NOW })
    for (const order of [
      // A night to make.
      orderAt(NOW, { nights: ["BTC"] }),
      // A trust to begin.
      orderAt(NOW, { nights: [], nightly: [HOURS] }),
    ]) {
      vi.setSystemTime(NOW)
      const store = await left()
      await saveNoDaysToCome(store)
      await takeLease(store, KALSHI_LEASE, NOW, NOW + HOUR)
      const { load, asked } = past()
      const ended = runSelfLearning({
        store,
        clock: systemClock,
        order,
        load: Object.assign(load, {
          saved: async (request: BarsRequest) =>
            request.from > MIDNIGHT
              ? null
              : {
                  bars: await past().load({ ...request, to: MIDNIGHT }),
                  to: MIDNIGHT,
                },
        }),
        openIndex: index().openIndex,
      })
      await vi.advanceTimersByTimeAsync(400 * SECOND)
      const { state, moved } = await ended
      expect({ state, usual: moved.usual }).toEqual({
        state: "busy",
        usual: { [WINDOWS]: MIDNIGHT },
      })
      expect(asked).toEqual([])
    }
  })

  it("learns the rest when one source fails, and says which one", async () => {
    const store = await left()
    const { load } = past()
    const failing: BarsLoader = (request, signal) =>
      request.series === HOURS
        ? Promise.reject(new Error("Kalshi answered 503."))
        : load(request, signal)
    const clock = clockAt(NOW)
    const order = orderAt(NOW, { usual: [WINDOWS, HOURS] })
    const report = await runSelfLearning({
      store,
      clock,
      order,
      load: failing,
      openIndex: () => () => Promise.reject(new Error("There is no chart.")),
    })
    expect(report.state).toBe("behind")
    expect(report.problem).toContain("There is no chart.")
    expect(report.problem).toContain("KXBTCD: Kalshi answered 503.")
    // The nightly odds of a day wait for its night. The usual ones do not.
    expect(report.moved).toEqual({
      usual: { [WINDOWS]: NOW - 6 * MINUTE },
      nightly: { [WINDOWS]: MIDNIGHT },
      nights: {},
    })
  })

  it("begins the trust in the nightly odds from the saved days, as the history job would have", async () => {
    // The history job has saved its days before the coin had nights, and has given only some of them their odds since.
    const start = blobLike()
    const history = (
      store: DocumentStore,
      seconds: number,
      clock = clockAt(NOW)
    ) =>
      runHistory({
        store,
        load: onIndex,
        clock,
        deadline: NOW + seconds * SECOND,
      })
    await history(start, 800)
    const nights = []
    for (let ts = MIDNIGHT - 50 * DAY; ts <= MIDNIGHT; ts += DAY) {
      nights.push(nightOf(ts, 1.3))
      await saveIndexDay(start, "BTC", indexDayOf(ts))
    }
    await addNights(start, "BTC", nights)
    await rememberNights(start, { nights: { BTC: MIDNIGHT } })
    const clock = clockAt(NOW)
    let read = 0
    const slow: DocumentStore = {
      ...start,
      read(name) {
        if (name.startsWith("index/") && ++read === 60) clock.pass(10 * MINUTE)
        return start.read(name)
      },
    }
    await history(slow, 600, clock)
    const done = (await readHistoryState(start)).nightly?.["btc-15m"] ?? 0
    expect(done).toBeGreaterThan(MIDNIGHT - 45 * DAY)
    expect(done).toBeLessThan(MIDNIGHT - 5 * DAY)
    expect(await readTrust(start, WINDOWS, "nightly")).toBeNull()

    const theirs = await copyOf(start)
    await history(theirs, 800)
    expect((await readTrust(theirs, WINDOWS, "nightly"))?.through).toBe(
      MIDNIGHT
    )
    await learn({
      store: theirs,
      load: onIndex,
      viewer,
      clock: clockAt(NOW),
      until: NOW + 280 * SECOND,
    })

    const before = await textsIn(start)
    const turn = (until: number) =>
      runSelfLearning({
        store: start,
        clock: clockAt(NOW),
        order: orderAt(NOW, { usual: [], nights: [], until }),
        load: onIndex,
        openIndex: index().openIndex,
      })
    // Half of the days would be a trust that knows only those, so without the time for all of them there is none.
    expect(await turn(NOW)).toMatchObject({
      state: "behind",
      problem: `There was no time to read all saved days of ${WINDOWS}, so its trust in the nightly numbers has not begun.`,
    })
    expect(await textsIn(start)).toEqual(before)
    // A day later its dataset lacks a day. Begun from it, the trust would have to read that one from Kalshi once more.
    const late = await copyOf(start)
    const day = NOW + DAY
    expect(
      await runSelfLearning({
        store: late,
        clock: clockAt(day),
        order: orderAt(day, { usual: [], nights: [] }),
        load: onIndex,
        openIndex: index().openIndex,
      })
    ).toMatchObject({
      state: "behind",
      problem: `The history job has not saved all days of ${WINDOWS}, so its trust in the nightly numbers has not begun.`,
      moved: { nightly: {} },
    })
    expect(await textsIn(late)).toEqual(before)
    expect(await turn(NOW + 400 * SECOND)).toEqual({
      state: "up_to_date",
      problem: null,
      moved: {
        usual: {},
        nightly: { [WINDOWS]: NOW - 6 * MINUTE },
        nights: {},
      },
      daysRead: 0,
    })
    const { standInFrom } = (await readTrust(start, WINDOWS, "nightly")) ?? {}
    // The last of the saved days. From there on it has learned by itself.
    expect(standInFrom).toBe(MIDNIGHT)
    const ours = unsigned(await textsIn(start))
    const whole = await textsIn(theirs)
    const name = `trust/nightly/${WINDOWS}.json`
    expect(ours[name]).toBe(whole[name])
    // The dataset is the history job's to change.
    expect({ ...ours, [name]: "" }).toEqual({ ...before, [name]: "" })
  }, 60_000)

  it("says how many days of the index it read when its time ran out before a night was made", async () => {
    const store = await left()
    const clock = clockAt(NOW)
    const { openIndex } = index()
    // Ether has no day yet, and each takes a while.
    const report = await runSelfLearning({
      store,
      clock,
      order: orderAt(NOW, { usual: [], nightly: [], nights: ["ETH"] }),
      load: past().load,
      openIndex: (coin) => {
        const readDay = openIndex(coin)
        return (...asked) => {
          clock.pass(MINUTE)
          return readDay(...asked)
        }
      },
    })
    expect(report).toMatchObject({
      state: "behind",
      problem: null,
      moved: { nights: {} },
    })
    expect(report.daysRead).toBeGreaterThan(1)
    expect(report.daysRead).toBeLessThan(DAYS_BEHIND_A_NIGHT)
  })

  it("says that it waits for a day that Kalshi's chart does not have yet", async () => {
    const report = await runSelfLearning({
      store: await left(),
      clock: clockAt(NOW),
      order: orderAt(NOW, { usual: [], nightly: [] }),
      load: past().load,
      openIndex: () => () => Promise.resolve(null),
    })
    expect(report).toMatchObject({
      state: "behind",
      problem:
        "The last minutes of the day are not in Kalshi's chart yet. The next run asks again.",
      daysRead: 0,
    })
  })

  it("says nothing of a day that it waits for after a turn that learned something", async () => {
    const report = await runSelfLearning({
      store: await left(),
      clock: clockAt(NOW),
      order: orderAt(NOW, { nightly: [] }),
      load: past().load,
      openIndex: () => () => Promise.resolve(null),
    })
    // A problem would cost the bot's server a quarter of an hour, with more to learn.
    expect(report).toMatchObject({
      state: "behind",
      problem: null,
      moved: { usual: { [WINDOWS]: NOW - 6 * MINUTE }, nights: {} },
      daysRead: 0,
    })
  })

  it("stops as soon as it is told to, and leaves the lease to the next one", async () => {
    const store = await left()
    const before = await textsIn(store)
    const stop = new AbortController()
    const { load } = past()
    const report = await runSelfLearning({
      store,
      clock: clockAt(NOW),
      order: orderAt(NOW, { nights: [] }),
      // The bot ends while Kalshi is being read.
      load: (request, signal) => {
        stop.abort()
        signal?.throwIfAborted()
        return load(request, signal)
      },
      openIndex: index().openIndex,
      signal: stop.signal,
    })
    expect(report).toMatchObject({ state: "behind", problem: null })
    expect(await textsIn(store)).toEqual(before)
    expect(await takeLease(store, KALSHI_LEASE, NOW, NOW + 1)).not.toBeNull()
  })

  it("reads nothing from Kalshi that the datasets hold", async () => {
    const store = await left()
    const day = { series: WINDOWS, from: MIDNIGHT - DAY + MINUTE, to: MIDNIGHT }
    await publishDataset(
      store,
      {
        id: "btc-15m",
        title: "Windows",
        kind: "updown",
        stepMs: MINUTE,
        lockedFrom: NOW,
        source: "test",
      },
      [await saveShard(store, "btc-15m", await past().load(day))]
    )
    const stop = new AbortController()
    const { signal } = stop
    // The first request is for the windows of today, which nobody has saved.
    vi.stubGlobal("fetch", () => {
      stop.abort()
      return Promise.reject(new Error("The request was stopped."))
    })
    const { moved } = await runSelfLearning({
      store,
      clock: clockAt(NOW),
      order: orderAt(NOW, { nightly: [], nights: [] }),
      ...selfLearningReaders(store, clockAt(NOW), signal),
      signal,
    })
    expect(signal.aborted).toBe(true)
    expect(moved.usual).toEqual({ [WINDOWS]: MIDNIGHT })
  })

  it("keeps no day of the index whose charts were cut off by the end", async () => {
    const store = await left()
    // This day has waited for longer than anyone waits for a chart, so Bitstamp may fill its holes.
    const stuck = { BTC: { to: MIDNIGHT, since: NOW - 2 * DAY } }
    await rememberNights(store, { stuck })
    const before = await textsIn(store)
    const stop = new AbortController()
    const kalshi = kalshiAnswers({ now: () => NOW })
    const bitstamp = (start: number) => ({
      data: {
        ohlc: Array.from({ length: 1_000 }, (_, i) => ({
          timestamp: String(start + 60 * i),
          ...{ open: "50000", high: "50000", low: "50000", close: "50000" },
          volume: "1",
        })),
      },
    })
    vi.stubGlobal("fetch", (url: URL | string, init?: RequestInit) => {
      const { host, searchParams } = new URL(url)
      if (host === "www.bitstamp.net")
        return Promise.resolve(
          Response.json(bitstamp(Number(searchParams.get("start"))))
        )
      if (kalshi.asked.length === 3) stop.abort()
      init?.signal?.throwIfAborted()
      return kalshi.fetch(url, init)
    })
    const { signal } = stop
    const report = await runSelfLearning({
      store,
      clock: clockAt(NOW),
      order: orderAt(NOW, { usual: [], nightly: [] }),
      ...selfLearningReaders(store, clockAt(NOW), signal),
      signal,
    })
    expect(report).toMatchObject({ state: "behind", problem: null })
    expect(kalshi.asked).toHaveLength(3)
    expect(await textsIn(store)).toEqual(before)
  })

  it("never asks Kalshi faster than the first pace of the jobs, however well Kalshi answers", async () => {
    vi.useFakeTimers({ now: NOW })
    const kalshi = kalshiAnswers()
    vi.stubGlobal("fetch", kalshi.fetch)
    const store = await left()
    const ended = runSelfLearning({
      store,
      clock: systemClock,
      order: orderAt(NOW, { usual: [WINDOWS, HOURS] }),
      ...selfLearningReaders(store, systemClock, new AbortController().signal),
    })
    await vi.advanceTimersByTimeAsync(400 * SECOND)
    expect((await ended).moved.usual[WINDOWS]).toBe(NOW - 6 * MINUTE)

    const { asked } = kalshi
    expect(new Set(asked.map(({ path }) => path.split("/")[1]))).toEqual(
      new Set(["markets", "series", "historical", "live_data"])
    )
    // Between any two requests: what can be saved up, and what came in since the first of them.
    const { capacity, perSecond } = BULK_PACE
    asked.forEach(({ ts: from }, first) => {
      let tokens = 0
      for (const { ts, tokens: more } of asked.slice(first)) {
        tokens += more
        const most = capacity + (perSecond * (ts - from)) / SECOND
        expect(tokens).toBeLessThanOrEqual(most + 1e-6)
      }
    })
  }, 60_000)
})
