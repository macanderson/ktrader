/**
 * The tests of `jobsHealth`, in these parts, then `saveRun`:
 *
 * 1. a job without a good run: failing, stopped, never run
 * 2. work that falls behind although the runs end well: the saved days, the nightly
 *    numbers, what the bot's server does for a job, the nightly tests, the test of a setup
 * 3. the watch: its three hours, a sign that has not taken a saved day, a sign that
 *    read nothing
 * 4. the judge of the candidates: its three hours, a day that it has not taken, what
 *    it leaves out
 * 5. a day on which the books differ from Kalshi's
 * 6. the saved prices of the underlyings
 * 7. days that lack events, results that cannot be looked up, the journal, no file
 *    storage
 */
import type { MarketBars } from "@ktrader/core"
import { prediction } from "@ktrader/core/records/testing"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import { TEST_SETTINGS } from "@ktrader/core/variables/testing"
import { startJudgedCandidate } from "@ktrader/core/watch/candidate-judge"
import type { JudgedCandidate } from "@ktrader/core/watch/candidate-judge"
import type { DocumentStore, Viewer } from "@ktrader/db"
import { memoryStore, publishDataset, saveShard } from "@ktrader/db"
import { saveBooksCheck } from "@ktrader/db/books-check"
import { KalshiError } from "@ktrader/kalshi/rest"
import { UNDERLYING_CHARTS } from "@ktrader/kalshi/underlying-charts"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { PAST_SERIES } from "../bars"
import type { CandidateGap } from "../candidate-gaps"
import { candidateTestsDocument, startCandidateTests } from "../candidate-tests"
import { systemClock } from "../clock"
import { GAP_SIGNS, gapSignsDocument } from "../gap-signs"
import { rememberNights } from "../nights"
import type { OwnerNews } from "../owner-news"
import { scoresDocument, setScoresDocument } from "../scores"
import { ONE } from "../testing/candidate-days"
import { fakePast, windowAt } from "../testing/fake-past"
import { dayOf, saveDays, signAfter, steady } from "../testing/gap-days"
import { advanceTrust } from "../trust"
import { saveUnderlyingsKept } from "../underlyings-kept"
import type { KeptUnderlying } from "../underlyings-kept"
import { keepRegistry, tallyStatus } from "../variables/tallies"
import { watchStateDocument } from "../watch-state"
import { ARCHIVE_SERIES } from "./archive"
import { type JobsHealth, jobsHealth, LATE_AFTER_MS } from "./health"
import { DATASETS } from "./history"
import { noAnswers } from "./kalshi"
import { KALSHI_LEASE, takeLease } from "./lease"
import { collectResults, followPredictions } from "./results"
import { JOBS, knownSince, readRuns, saveRun } from "./runs"
import {
  ALWAYS,
  BY_NIGHTLY,
  LIST_DOCUMENT,
  TESTS_DOCUMENT,
  wish,
  writeDown,
} from "./testing/candidates"
import { blobLike, finish } from "./testing/market"
import { runUnderlyingValues } from "./underlying-values"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** A Monday, two minutes past noon in New York. */
const NOW = Date.UTC(2026, 11, 28, 17, 2)
const TODAY = Date.UTC(2026, 11, 28)

let store: DocumentStore
const OWNER: Viewer = { userId: "owner", role: "owner" }

/** Everything as it is a minute after every job has done its work. */
beforeEach(async () => {
  store = blobLike()
  for (const job of JOBS)
    await saveRun(store, job, { ts: NOW - MINUTE, failed: null })
  const { load } = fakePast({ since: TODAY - DAY })
  for (const series of PAST_SERIES)
    while (await advanceTrust(store, series, load, NOW));
  await days(TODAY)
  await copied(NOW - 2 * MINUTE, 100)
  await saveUnderlyingsKept(store, { pausedUntil: 0, kept: keptWith({}) })
})

afterEach(() => {
  vi.useRealTimers()
})

/** The prices of every underlying are saved up to now, but for these: up to there, or not at all. `isOver`: Kalshi has nothing older. */
const keptWith = (
  until: Readonly<Record<string, number | null>>,
  isOver = false
): Record<string, KeptUnderlying> => {
  const back = { from: "2026-12-21", missed: [], isOver }
  return Object.fromEntries(
    UNDERLYING_CHARTS.map(({ id }) => {
      const newestTs = id in until ? (until[id] ?? null) : NOW
      return [
        id,
        {
          to: "2026-12-28",
          open: {},
          again: {},
          failed: {},
          empty: [],
          seconds: back,
          minutes: back,
          firstTs: newestTs,
          newestTs,
        },
      ]
    })
  )
}

const days = async (through: number): Promise<void> => {
  await store.write(
    "jobs/history.json",
    JSON.stringify({
      through: Object.fromEntries(DATASETS.map(({ id }) => [id, through])),
      lockedFrom: {},
    })
  )
  await store.write(
    "jobs/archive.json",
    JSON.stringify({
      through: Object.fromEntries(
        ARCHIVE_SERIES.map((series) => [series, through])
      ),
      days: {},
      cleanedTs: 0,
    })
  )
}
const copied = (ts: number, megabytes: number): Promise<unknown> =>
  store.write(
    "journal-progress.json",
    JSON.stringify({
      window: 0,
      done: {},
      space: { usedBytes: megabytes * 1e6, limitBytes: 900e6, ts },
      copiedTs: ts,
    })
  )
/** One contract that got a prediction before it closed. */
const follow = (closeTs: number): Promise<void> =>
  followPredictions(
    store,
    [
      prediction(0, 5, {
        ticker: `T${closeTs}`,
        eventTicker: `E${closeTs}`,
        closeTs,
      }),
    ],
    closeTs - MINUTE
  )
/** Looks results up the way the minute job does, with a Kalshi that answers this. */
async function lookUp(ts: number, failure: Error): Promise<number> {
  const results = await collectResults({
    store,
    rest: {
      event: () => Promise.reject(failure),
      trades: () => Promise.reject(failure),
    },
    clock: { ...systemClock, now: () => ts },
    until: ts + MINUTE,
  })
  await results.commit()
  return results.report.gaveUp
}
const look = (now = NOW, hasDatabase = true) =>
  jobsHealth({ store, now, viewer: OWNER, hasDatabase })

/** What a sign of the watch has to tell. */
const faded = (id: string, ts: number): OwnerNews => ({
  id,
  ts,
  title: "an edge may have faded",
  text: "Test",
})
const saveSigns = (...news: OwnerNews[]) =>
  watchStateDocument.save(store, {
    falseAlarmsAYear: 1,
    tellsDoubt: false,
    resultDetectors: 0,
    news,
  })

describe("jobsHealth", () => {
  it("passes on what the watch has to tell for a week, and calls it no fault", async () => {
    const [old, fresh] = [faded("a", NOW - 7 * DAY), faded("b", NOW - 6 * DAY)]
    await saveSigns(old, fresh)
    expect(await look()).toMatchObject({ ok: true, late: [], news: [fresh] })
  })

  it("says what keeps the nightly workflow from the tallies of the variables, and names no job", async () => {
    await keepRegistry(
      store,
      { variables: TEST_SETTINGS, assets: [] },
      NOW - DAY
    )
    await tallyStatus.save(store, { ts: NOW - DAY, problems: ["No tally."] })
    expect(await look()).toMatchObject({
      ...{ ok: false, late: [], problems: ["No tally."] },
    })
  })

  it("is well when every job did its work", async () => {
    const health = await look()
    expect(health).toMatchObject({
      ok: true,
      checkedTs: NOW,
      late: [],
      problems: [],
      missing: [],
      incompleteDays: [],
      news: [],
    })
    expect(health.jobs.minute).toEqual({
      lastTs: NOW - MINUTE,
      goodTs: NOW - MINUTE,
      failed: null,
      kalshi: { asked: 0, refused: 0 },
      lateAfterMs: LATE_AFTER_MS.minute,
      isLate: false,
    })
    expect(health.freshness?.datasets["btc-15m"]).toBe(TODAY)
  })

  it("names a job whose runs fail, once that has lasted too long", async () => {
    const failed = "No odds were written down for this minute."
    await saveRun(store, "minute", { ts: NOW, failed })
    // One bad minute is no news.
    const soon = await look()
    expect(soon.late).toEqual([])
    expect(soon.jobs.minute).toMatchObject({ failed, isLate: false })

    const later = NOW + 11 * MINUTE
    await saveRun(store, "minute", { ts: later, failed })
    const health = await look(later)
    expect(health.ok).toBe(false)
    expect(health.late).toEqual(["minute"])
    expect(health.problems).toEqual([
      "The minute job is late. Its last good run ended at 2026-12-28 17:01 UTC. The last one failed: No odds were written down for this minute.",
    ])
  })

  it("names a job that has stopped running", async () => {
    await saveRun(store, "news", { ts: NOW - HOUR, failed: null })
    expect((await look()).late).toEqual(["news"])
  })

  describe("of a job that is new", () => {
    /** As before a deploy: a version without the pack job has run here. */
    beforeEach(async () => {
      await store.remove(["jobs/runs/pack.json"])
      for (const job of JOBS) await change(job, { pack: undefined })
    })
    /** Changes what the runs of a job say of when each job was first known. */
    const change = async (
      job: string,
      known: Record<string, number | undefined>
    ): Promise<void> => {
      const name = `jobs/runs/${job}.json`
      const saved = await store.read(name)
      if (!saved) return
      const run = JSON.parse(new TextDecoder().decode(saved.body)) as {
        known: object
      }
      run.known = { ...run.known, ...known }
      await store.write(name, JSON.stringify(run))
    }
    const LIMIT = LATE_AFTER_MS.pack
    const ofPack = ({ problems }: JobsHealth): string[] =>
      problems.filter((problem) => problem.includes("The pack job"))

    it("says nothing before its first turn, and names one that never runs", async () => {
      expect(await look()).toMatchObject({ ok: true, late: [] })
      // The next run of any job that ends writes down that there is a pack job now. Those after it change nothing.
      for (const ts of [NOW, NOW + HOUR])
        await saveRun(store, "minute", { ts, failed: null })
      expect(ofPack(await look(NOW + LIMIT))).toEqual([])
      const health = await look(NOW + LIMIT + 1)
      expect(health.late).toContain("pack")
      expect(health.jobs.pack).toBeNull()
      expect(ofPack(health)).toEqual([
        "The pack job is late. It has not ended a run yet.",
      ])
    })

    it("names one whose runs all fail, after as long", async () => {
      const failed = "It broke."
      for (const ts of [NOW, NOW + HOUR, NOW + 2 * HOUR])
        await saveRun(store, "pack", { ts, failed })
      expect(ofPack(await look(NOW + LIMIT))).toEqual([])
      expect(ofPack(await look(NOW + LIMIT + 1))).toEqual([
        "The pack job is late. None of its runs went well yet. The last one failed: It broke.",
      ])
    })

    it("still names the minute job when no run ends any more, so nobody writes the new one down", async () => {
      const { late } = await look(NOW + DAY)
      expect(late).toContain("minute")
      expect(late).not.toContain("pack")
    })

    it("keeps the first time through every later run, a damaged document and a job that this version lacks", async () => {
      await saveRun(store, "minute", { ts: NOW, failed: null })
      await saveRun(store, "news", { ts: NOW + HOUR, failed: "It broke." })
      await change("minute", { "a-later-one": NOW + 1 })
      await saveRun(store, "minute", { ts: NOW + 2 * HOUR, failed: null })
      const runs = await readRuns(store)
      expect(knownSince(runs, "pack")).toBe(NOW)
      expect(runs.minute?.known).toMatchObject({ "a-later-one": NOW + 1 })
      await store.write("jobs/runs/minute.json", "{")
      expect(knownSince(await readRuns(store), "pack")).toBe(NOW + HOUR)
    })

    it("is written with the run, in one document, and is no part of the answer", async () => {
      const write = vi.spyOn(store, "compareAndSwap")
      await saveRun(store, "minute", { ts: NOW, failed: null })
      expect(write.mock.calls.map(([name]) => name)).toEqual([
        "jobs/runs/minute.json",
      ])
      expect((await look()).jobs.minute).not.toHaveProperty("known")
    })
  })

  it("calls every job late where no run of any ever ended", async () => {
    store = blobLike()
    expect((await look()).late).toEqual(expect.arrayContaining([...JOBS]))
  })

  it("names what a job could not read for a day, though its runs count as good", async () => {
    const run = (ts: number, unread?: string[]) =>
      saveRun(store, "bench-moves", {
        ...{ ts, failed: unread ? null : "It broke.", unread },
      })
    const told = async (now: number): Promise<string[]> =>
      (await look(now)).problems.filter((one) => one.includes("could not read"))
    await run(NOW, ["the bots"])
    await run(NOW + 9 * HOUR, ["the trades", "the bots"])
    // One that failed did not look, so it does not say that all was read.
    await run(NOW + 20 * HOUR)
    await run(NOW + DAY, ["the trades", "the bots"])
    expect(await told(NOW + DAY)).toEqual([])
    expect(await told(NOW + DAY + 1)).toEqual([
      "The bench-moves job could not read all of the bots since 2026-12-28 17:02 UTC, so what it writes down has gaps.",
    ])
    expect((await look(NOW + DAY + 1)).late).toContain("bench-moves")
    // Read once in between, it begins anew.
    await run(NOW + DAY + HOUR, ["the trades"])
    await run(NOW + DAY + 2 * HOUR, ["the trades", "the bots"])
    expect(await told(NOW + DAY + 3 * HOUR)).toEqual([])
    await run(NOW + DAY + 4 * HOUR, [])
    expect((await readRuns(store))["bench-moves"]).not.toHaveProperty("unread")
  })

  it("names the jobs whose work falls behind although their runs end well", async () => {
    await days(TODAY - 24 * HOUR)
    const health = await look()
    expect([...health.late].sort()).toEqual(["archive", "history"])
    expect(health.problems).toContain(
      "The dataset btc-15m is missing finished days."
    )

    await days(TODAY)
    await store.remove(["trust/KXBTCD.json"])
    const unlearned = await look()
    expect(unlearned.late).toEqual(["minute"])
    expect(unlearned.problems).toEqual([
      "Nothing has been learned from KXBTCD yet.",
    ])
  })

  it("names the coins whose nightly numbers are old", async () => {
    const nights = (of: Record<string, number>) =>
      store.write("jobs/nights.json", JSON.stringify({ nights: of, stuck: {} }))
    const yesterday = TODAY - 24 * HOUR
    // The night of today is there minutes after midnight. Three hours later somebody should look.
    await nights({ BTC: yesterday, ETH: yesterday })
    expect((await look(TODAY + 2 * HOUR)).late).not.toContain("nights")
    await nights({ BTC: TODAY, ETH: yesterday, SOL: yesterday - 24 * HOUR })
    const health = await look()
    expect(health.late).toEqual(["nights"])
    expect(health.problems).toEqual([
      "The nightly numbers of Ethereum, Solana are old. The oldest are from 2026-12-26 00:00 UTC.",
    ])
  })

  it("names the series whose nightly odds teach nothing any more, although the usual ones do", async () => {
    const trust = (through: number, standInFrom?: number) =>
      store.write(
        "trust/nightly/KXBTC15M.json",
        JSON.stringify({ through, learned: null, nights: [], standInFrom })
      )
    const nights = (ts: number) =>
      store.write(
        "jobs/nights.json",
        JSON.stringify({ nights: { BTC: ts }, stuck: {} })
      )
    // A trust that has not begun is no fault: a coin that is new waits for its saved days.
    await nights(TODAY)
    expect(await look()).toMatchObject({ ok: true })

    await trust(NOW - 6 * HOUR)
    expect(await look()).toMatchObject({ ok: true })
    await trust(NOW - 6 * HOUR - 1)
    expect(await look()).toMatchObject({
      late: ["minute"],
      problems: [
        "Learning from the nightly odds of KXBTC15M has only come to 2026-12-28 11:01 UTC.",
      ],
    })

    await trust(NOW, NOW - 6 * HOUR - 1)
    expect(await look()).toMatchObject({
      late: ["minute"],
      problems: [
        "The minute job has learned nothing from the nightly odds of KXBTC15M since 2026-12-28 11:01 UTC. The bot's server does it.",
      ],
    })

    // Without the night of today nobody can learn past midnight, and that is the nights job's to make.
    await nights(TODAY - DAY)
    await trust(TODAY)
    expect((await look()).late).toEqual(["nights"])
  })

  describe("hours of the nightly odds that open all at once", () => {
    const { load } = fakePast({ since: TODAY - DAY })
    /** One look, when all but the nightly odds has kept up. */
    const lookAt = async (now: number) => {
      await saveRun(store, "minute", { ts: now, failed: null })
      for (const series of PAST_SERIES)
        while (await advanceTrust(store, series, load, now));
      const { problems } = await look(now)
      return problems.filter((one) => one.includes("nightly odds"))
    }
    const trust = (state: object) =>
      store.write(
        "trust/nightly/KXBTC15M.json",
        JSON.stringify({ learned: null, nights: [], ...state })
      )
    const onlyTo = (moment: string) => [
      `Learning from the nightly odds of KXBTC15M has only come to ${moment} UTC.`,
    ]
    const CAME = TODAY + 7 * HOUR

    it("gives the minute job its six hours from when a late night came", async () => {
      await rememberNights(store, { nights: { BTC: TODAY - DAY } })
      await trust({ through: TODAY })
      expect(await lookAt(CAME - MINUTE)).toEqual([])
      await rememberNights(store, { nights: { BTC: TODAY }, madeTs: CAME })
      expect(await lookAt(CAME)).toEqual([])
      expect(await lookAt(CAME + 6 * HOUR - 1)).toEqual([])
      expect(await lookAt(CAME + 6 * HOUR)).toEqual(onlyTo("2026-12-28 00:00"))

      // The same when the server is quick and the job is not.
      await trust({ through: CAME + 6 * HOUR, standInFrom: TODAY })
      expect(await lookAt(CAME + 6 * HOUR - 1)).toEqual([])
      expect(await lookAt(CAME + 6 * HOUR)).toEqual([
        "The minute job has learned nothing from the nightly odds of KXBTC15M since 2026-12-28 00:00 UTC. The bot's server does it.",
      ])
    })

    it("still names what the job left before the night came", async () => {
      await rememberNights(store, { nights: { BTC: TODAY - DAY } })
      await rememberNights(store, {
        nights: { BTC: TODAY },
        madeTs: TODAY + 5 * MINUTE,
      })
      const stopped = TODAY - 5 * HOUR
      await trust({ through: stopped })
      expect(await lookAt(stopped + 6 * HOUR)).toEqual([])
      expect(await lookAt(stopped + 6 * HOUR + 1)).toEqual(
        onlyTo("2026-12-27 19:00")
      )
    })

    it("gives it six hours from when the trust began", async () => {
      await rememberNights(store, { nights: { BTC: TODAY } })
      await trust({ through: TODAY, begunTs: CAME })
      expect(await lookAt(CAME)).toEqual([])
      expect(await lookAt(CAME + 6 * HOUR - 1)).toEqual([])
      expect(await lookAt(CAME + 6 * HOUR)).toEqual(onlyTo("2026-12-28 00:00"))
    })
  })

  it("names learning that moves on although no finished market teaches anything", async () => {
    const later = NOW + 2 * DAY
    const { load } = fakePast({ since: TODAY - DAY })
    const none = () => Promise.resolve([])
    for (const series of PAST_SERIES)
      while (
        await advanceTrust(
          store,
          series,
          series === "KXBTC15M" ? none : load,
          later
        )
      );
    await saveRun(store, "minute", { ts: later, failed: null })
    const { late, problems } = await look(later)
    expect(late).toContain("minute")
    expect(problems.filter((one) => /earn/.test(one))).toEqual([
      "Learning from KXBTC15M goes on, but no finished market has taught it anything since 2026-12-28, so its weights grow old.",
    ])
  })

  it("names a job whose work the bot's server does, although nothing is behind", async () => {
    // The server has learned about these windows for hours. The runs of the job end well all the same.
    const { load } = fakePast({ since: TODAY - DAY })
    const byServer = (now: number) =>
      advanceTrust(store, "KXBTC15M", load, now, undefined, undefined, true)
    const learnedAt = NOW - (NOW % (15 * MINUTE))
    const later = learnedAt + 6 * HOUR
    for (const series of PAST_SERIES)
      while (
        await (series === "KXBTC15M"
          ? byServer(later)
          : advanceTrust(store, series, load, later))
      );
    const minute = async (now: number) => {
      await saveRun(store, "minute", { ts: now, failed: null })
      const { late, problems } = await look(now)
      return late.includes("minute")
        ? problems.filter((one) => /minute|earn/.test(one))
        : []
    }
    const says =
      "The minute job has learned nothing from KXBTC15M since 2026-12-28 17:00 UTC. The bot's server does it."
    expect(await minute(later)).not.toContain(says)
    expect(await minute(later + 1)).toContain(says)
    await advanceTrust(store, "KXBTC15M", load, later + 15 * MINUTE)
    expect(await minute(later + 15 * MINUTE)).not.toContain(says)

    // It has made the nights as well. One of them the job could not make up for.
    const nights = (from: number) =>
      store.write(
        "jobs/nights.json",
        JSON.stringify({
          nights: { BTC: TODAY, ETH: TODAY },
          stuck: {},
          standInFrom: { BTC: from },
        })
      )
    await nights(TODAY - DAY)
    expect((await look()).late).not.toContain("nights")
    await nights(TODAY - 2 * DAY)
    const { late, problems } = await look()
    expect(late).toContain("nights")
    expect(problems).toContain(
      "The nights job has made no nightly numbers for Bitcoin since those of 2026-12-26 00:00 UTC. The bot's server does it. Only the next midnight UTC shows whether the job works again."
    )
  })

  it("names the datasets whose nightly tests are far behind", async () => {
    const [strategy] = STRATEGY_VERSIONS
    if (!strategy) throw new Error("The catalog is empty.")
    const { info } = await publishDataset(
      store,
      {
        id: "btc-15m",
        title: "Bitcoin, 15 minutes",
        kind: "updown",
        stepMs: MINUTE,
        lockedFrom: TODAY,
        source: "Made up for a test.",
      },
      [await saveShard(store, "btc-15m", [windowAt(TODAY)])]
    )
    const tested = (through: number, key = strategy.hash) =>
      scoresDocument(OWNER, "btc-15m").save(store, {
        strategies: {
          [key]: {
            parts: [{ hash: key, share: 1 }],
            testedTs: through,
            version: info.version,
            scoring: 1,
            from: through - DAY,
            through,
            problem: "Made up.",
          },
        },
      })
    await tested(info.to - 36 * HOUR)
    expect((await look()).ok).toBe(true)
    // A strategy that left the catalog is not tested any more, and that is no fault.
    await tested(info.to - 48 * HOUR, "gone")
    expect((await look()).ok).toBe(true)
    await tested(info.to - 48 * HOUR)
    const health = await look()
    expect(health.late).toEqual(["scores"])
    expect(health.problems).toEqual([
      "The nightly tests of the strategies are far behind the data of btc-15m.",
    ])
  })

  it("says when the test of a setup is far behind the data of one of its coins", async () => {
    const publish = async (id: string) =>
      publishDataset(
        store,
        {
          id,
          title: id,
          kind: "updown",
          stepMs: MINUTE,
          lockedFrom: TODAY,
          source: "Made up for a test.",
        },
        [await saveShard(store, id, [windowAt(TODAY)])]
      )
    const [bitcoin, ether] = [
      await publish("btc-15m"),
      await publish("eth-15m"),
    ]
    const tested = (ago: number, version = ether.info.version) =>
      setScoresDocument(OWNER).save(store, {
        sets: {
          "a set": {
            parts: [
              { hash: "one", series: "KXBTC15M", share: 1 },
              { hash: "one", series: "KXETH15M", share: 0.25, grows: true },
            ],
            testedTs: NOW - ago,
            versions: { "btc-15m": bitcoin.info.version, "eth-15m": version },
            scoring: 1,
            problem: "Made up.",
          },
        },
      })
    // The same data as at its test, however long ago that was.
    await tested(48 * HOUR)
    expect((await look()).ok).toBe(true)
    await tested(36 * HOUR, "older")
    expect((await look()).ok).toBe(true)
    await tested(37 * HOUR, "older")
    const health = await look()
    expect(health.late).toEqual(["scores"])
    expect(health.problems).toEqual([
      "The nightly tests of our setups are far behind.",
    ])
  })

  it("gives the watch three hours without a good run before it is late", async () => {
    // Every job ended a good run a minute before this test's moment.
    const ended = NOW - MINUTE
    expect((await look(ended + 3 * HOUR)).jobs.watch).toMatchObject({
      lateAfterMs: 3 * HOUR,
      isLate: false,
    })
    const later = await look(ended + 3 * HOUR + 1)
    expect(later.jobs.watch?.isLate).toBe(true)
    expect(later.problems).toContain(
      "The watch job is late. Its last good run ended at 2026-12-28 17:01 UTC."
    )
  })

  it("names the series whose sign of the watch has not taken a saved day that ended more than four days ago", async () => {
    const eth = GAP_SIGNS.find(({ dataset }) => dataset === "eth-15m")
    if (!eth) throw new Error("Ether's series has no gap sign.")
    // Six saved days of each series, 22 to 27 December. The last ended at this test's midnight.
    const saved = steady(6, 2)
    await saveDays(store, "btc-15m", saved, { from: 2 })
    await saveDays(store, "eth-15m", saved, { from: 2 })
    const taken = (days: number): Promise<void> =>
      gapSignsDocument.save(store, {
        signs: { "eth-15m": signAfter(eth, saved.slice(0, days), 2) },
      })
    const stale =
      "The signs of the watch have not taken saved days of eth-15m that ended more than 4 days ago."
    const well = { ok: true, late: [], problems: [] }

    // The watch has read none of them. Bitcoin's sign has not begun, so nobody waits for it.
    const unread = await look()
    expect(unread.ok).toBe(false)
    expect(unread.late).toEqual(["watch"])
    expect(unread.problems).toEqual([stale])

    await taken(6)
    expect(await look()).toMatchObject(well)
    // Time, and no count of days: four days are left, and the oldest ended 3 days and
    // 17 hours ago. The history job saves several days at once when it catches up.
    await taken(2)
    expect(await look()).toMatchObject(well)
    // The oldest day left ended 4 days and 17 hours ago.
    await taken(1)
    expect((await look()).problems).toEqual([stale])
    // To the minute.
    const oldestLeftEnded = TODAY - 4 * DAY
    expect(await look(oldestLeftEnded + 4 * DAY)).toMatchObject(well)
    expect((await look(oldestLeftEnded + 4 * DAY + 1)).late).toEqual(["watch"])

    // A document that cannot be read is no sign at all.
    await taken(6)
    await store.write("watch/gap-signs.json", "{")
    expect((await look()).problems).toEqual([stale])
  })

  it("leaves the watch alone when two days of a series arrive at once", async () => {
    const eth = GAP_SIGNS.find(({ dataset }) => dataset === "eth-15m")
    if (!eth) throw new Error("Ether's series has no gap sign.")
    // 26 December had no market. The history job gave it up 27 hours after its end,
    // and saved it and 27 December in the same run, three hours ago.
    const saved = [...steady(4, 2), [], ...steady(1, 7)]
    await saveDays(store, "eth-15m", saved, { from: 2 })
    await gapSignsDocument.save(store, {
      signs: { "eth-15m": signAfter(eth, saved.slice(0, 4), 2) },
    })

    expect(await look(TODAY + 3 * HOUR + 2 * MINUTE)).toMatchObject({
      late: [],
      problems: [],
    })
  })

  it("names the history job alone while a sign waits for a dataset that is itself behind", async () => {
    // Six saved days, and the history job has only come to the end of 24 December.
    await saveDays(store, "eth-15m", steady(6, 2), { from: 2, through: 3 })

    const { late, problems } = await look()

    expect(late).toEqual(["history"])
    expect(problems).toEqual(["The dataset eth-15m is missing finished days."])
  })

  it("names a sign of the watch that read nothing on its last three days", async () => {
    const eth = GAP_SIGNS.find(({ dataset }) => dataset === "eth-15m")
    if (!eth) throw new Error("Ether's series has no gap sign.")
    const blind =
      "The signs of the watch for eth-15m read nothing on their last 3 days, so they cannot ring. Too few of the saved markets carry our odds, or the series had no market."
    const fed = async (
      days: readonly (readonly MarketBars[])[]
    ): Promise<void> => {
      await saveDays(store, "eth-15m", days, { from: 2 })
      await gapSignsDocument.save(store, {
        signs: { "eth-15m": signAfter(eth, days, 2) },
      })
    }
    // Markets without odds of ours give no gap, and so no reading.
    const unread = (day: number): MarketBars[] =>
      dayOf(day, 70, { odds: new Uint16Array(15) })

    // Two days in a row can be an outage at Kalshi.
    await fed([...steady(4, 2), unread(6), []])
    expect(await look()).toMatchObject({ ok: true, late: [], problems: [] })

    await fed([...steady(3, 2), unread(5), [], unread(7)])
    const found = await look()
    expect(found.late).toEqual(["watch"])
    expect(found.problems).toEqual([blind])

    // One day that the sign can use, and it sees again.
    await fed([unread(2), unread(3), [], unread(5), unread(6), ...steady(1, 7)])
    expect(await look()).toMatchObject({ ok: true, late: [], problems: [] })
  })

  it("gives the judge of the candidates three hours without a good run before it is late", async () => {
    const ended = NOW - MINUTE
    expect((await look(ended + 3 * HOUR)).jobs.candidates).toMatchObject({
      lateAfterMs: 3 * HOUR,
      isLate: false,
    })
    const later = await look(ended + 3 * HOUR + 1)
    expect(later.jobs.candidates?.isLate).toBe(true)
    expect(later.problems).toContain(
      "The candidates job is late. Its last good run ended at 2026-12-28 17:01 UTC."
    )
  })

  it("names a finished day that the judge of the candidates has not taken for more than eight days", async () => {
    // Written down at noon on 19 December. Its first day ended eight days before this test's midnight.
    const entry = await writeDown(
      store,
      TODAY - 9 * DAY + 12 * HOUR,
      wish(ALWAYS)
    )
    const firstDayEnded = TODAY - 8 * DAY
    /** The judge as it stands after the days up to the midnight `through`. */
    const judged = (
      through: number | null,
      more: Partial<JudgedCandidate> = {}
    ): Promise<void> =>
      candidateTestsDocument.save(store, {
        ...startCandidateTests(),
        through,
        judged: [{ ...startJudgedCandidate(entry, null), ...more }],
      })
    const staleOn = (date: string): string =>
      `The judge of the candidates has not taken ${date}, and that day ended more than 8 days ago.`
    const well = { ok: true, late: [], problems: [] }

    // No test is kept yet, so the judge has to begin with the day of the entry. To the millisecond.
    expect(await look(firstDayEnded + 8 * DAY)).toMatchObject(well)
    const late = await look(firstDayEnded + 8 * DAY + 1)
    expect(late.late).toEqual(["candidates"])
    expect(late.problems).toEqual([staleOn("2026-12-19")])
    // The same with tests that have taken no day.
    await judged(null)
    expect((await look()).problems).toEqual([staleOn("2026-12-19")])

    // It has taken that day. The next one ended 7 days and 17 hours ago.
    await judged(firstDayEnded)
    expect(await look()).toMatchObject(well)
    // A day later every job is late, and this is one sentence among theirs.
    const nextDay = staleOn("2026-12-20")
    expect((await look(firstDayEnded + 9 * DAY)).problems).not.toContain(
      nextDay
    )
    expect((await look(firstDayEnded + 9 * DAY + 1)).problems).toContain(
      nextDay
    )

    // A candidate whose test has ended waits for no day, however long ago it was.
    await judged(firstDayEnded, {
      last: firstDayEnded,
      stopped: { ts: firstDayEnded, why: "below_least" },
    })
    expect(
      (await look(firstDayEnded + 30 * DAY)).problems.filter((problem) =>
        problem.includes("has not taken")
      )
    ).toEqual([])

    // While the judge cannot judge at all, its runs fail and say why. This check adds nothing.
    await judged(null)
    await store.write(TESTS_DOCUMENT, "{")
    expect(await look()).toMatchObject(well)
    await judged(null)
    expect((await look()).late).toEqual(["candidates"])
    await store.write(LIST_DOCUMENT, "{")
    expect(await look()).toMatchObject(well)
  })

  it("names what the judge of the candidates leaves out, for thirty days from the first", async () => {
    const entry = await writeDown(store, TODAY - 40 * DAY, wish(BY_NIGHTLY))
    /** 27 December: the last day that the judge took. */
    const last = TODAY / DAY - 1
    const leftOut = (gaps: CandidateGap[]): Promise<void> =>
      candidateTestsDocument.save(store, {
        ...startCandidateTests(),
        through: TODAY,
        judged: [startJudgedCandidate(entry, null)],
        gaps,
      })
    const { series } = ONE
    const waited = true
    const nightly = {
      series,
      who: "nightly",
      why: "no_nightly_odds",
      waited,
    } as const
    const well = { ok: true, late: [], problems: [] }

    await leftOut([{ ...nightly, first: last - 2, last }])
    const found = await look()
    expect(found.late).toEqual(["candidates"])
    expect(found.problems).toEqual([
      `The judge of the candidates leaves ${ONE.series} out since 2026-12-25: its markets have no odds of the nightly numbers. The candidates on it that go by the nightly numbers take no round.`,
    ])

    // Every part with its own sentence, and each says whose rounds it takes away.
    await leftOut([
      { series, who: "every", why: "no_days", first: last, last, waited },
      { series, who: "every", why: "lost_days", first: last, last, waited },
      {
        series,
        who: "fixed_trust",
        why: "no_trust",
        first: last - 1,
        last,
        waited,
      },
      {
        series,
        who: "nightly_trust",
        why: "no_trust",
        first: last - 1,
        last,
        waited,
      },
    ])
    expect((await look()).problems).toEqual([
      `The judge of the candidates leaves ${ONE.series} out since 2026-12-27: its saved day did not come. No candidate on it takes a round.`,
      `The judge of the candidates leaves ${ONE.series} out since 2026-12-27: its saved day is gone or damaged. No candidate on it takes a round.`,
      `The judge of the candidates leaves ${ONE.series} out since 2026-12-26: the trust in our odds does not reach its day or no longer keeps it. The candidates on it that read the trust in the odds of the fixed numbers take no round.`,
      `The judge of the candidates leaves ${ONE.series} out since 2026-12-26: the trust in our odds does not reach its day or no longer keeps it. The candidates on it that read the trust in the odds of the nightly numbers take no round.`,
    ])

    // Thirty days, and then it is a fact of the candidate that `candidates_list` tells.
    await leftOut([{ ...nightly, first: last - 29, last }])
    expect((await look()).late).toEqual(["candidates"])
    await leftOut([{ ...nightly, first: last - 30, last }])
    expect(await look()).toMatchObject(well)

    // A gap that has ended is no news. Neither is a part that no day waits for, because it
    // cannot come: a series that is set aside for a test, and the nightly odds of a coin
    // that never gets any. An alarm that nobody can end would hide the others.
    await leftOut([
      { ...nightly, first: last - 5, last: last - 1 },
      { series, who: "every", why: "set_aside", first: last - 2, last },
      { series, who: "nightly", why: "no_nightly_odds", first: last - 2, last },
    ])
    expect(await look()).toMatchObject(well)
  })

  it("names the underlyings whose newest saved price is too old while their market is open", async () => {
    const FRIDAY = Date.UTC(2026, 11, 18)
    const keep = (until: Record<string, number | null>, isOver?: boolean) =>
      saveUnderlyingsKept(store, {
        pausedUntil: 0,
        kept: keptWith(until, isOver),
      })
    await keep({
      // Stocks have only traded for two and a half hours since Christmas Eve.
      INX: Date.UTC(2026, 11, 24, 18),
      GOLD: NOW - 5 * HOUR,
    })
    expect((await look()).ok).toBe(true)

    // After the first deploy. An alarm until each has a price would hide a break of another job for a week.
    await keep({ GOLD: null })
    expect(await look()).toMatchObject({ ok: true, late: [], problems: [] })

    await keep({ INX: FRIDAY, GOLD: null }, true)
    const health = await look()
    expect(health.ok).toBe(false)
    expect(health.late).toEqual(["underlying-values"])
    expect(health.problems).toEqual([
      "No price is saved yet of Gold.",
      "The newest saved prices are too old while the market is open: S&P 500 (2026-12-18 00:00 UTC).",
    ])
  })

  it("finds no late price on New Year's Day where the market is shut, and finds the one that is missing where it is open", async () => {
    const eve = Date.UTC(2026, 11, 31, 22)
    const until = Object.fromEntries(
      UNDERLYING_CHARTS.map(({ id }) => [id, eve])
    )
    // Shanghai closes earlier. The live app called the yuan late at 3:25.
    until.USDCNY = Date.UTC(2026, 11, 31, 15, 30)
    await saveUnderlyingsKept(store, { pausedUntil: 0, kept: keptWith(until) })
    const pricesAt = async (hour: number, minute = 0): Promise<string[]> => {
      const now = Date.UTC(2027, 0, 1, hour, minute)
      const { problems, news } = await look(now)
      // The holidays of the year are known, so nobody is asked for more.
      expect(news).toEqual([])
      return problems.filter((problem) => problem.includes("saved price"))
    }
    expect(await pricesAt(3, 25)).toEqual([])
    // Oil and gas trade through the holiday.
    expect(await pricesAt(12)).toEqual([
      "The newest saved prices are too old while the market is open: WTI crude oil (2026-12-31 22:00 UTC), Brent crude oil (2026-12-31 22:00 UTC), US natural gas (2026-12-31 22:00 UTC).",
    ])
  })

  it("says so when the job that saves the prices of the underlyings never gets its turn, though its runs count as good", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    await store.remove(["jobs/underlying-values.json"])
    await takeLease(store, KALSHI_LEASE, NOW - HOUR, NOW + HOUR)
    const report = await finish(
      runUnderlyingValues({
        store,
        clock: systemClock,
        deadline: Date.now() + 800_000,
        rest: { read: () => Promise.reject(new Error("Nobody may ask.")) },
      }),
      800
    )
    expect(report.did.state).toBe("busy")
    expect(report.failed).toBeUndefined()
    const health = await look()
    expect(health.late).toEqual(["underlying-values"])
    expect(health.problems).toEqual([
      "No price of the underlyings is saved yet.",
    ])
  })

  it("lists the days of a dataset that lack events, and raises no alarm", async () => {
    const shard = async (dayEnd: number, missingEvents?: number) => ({
      ...(await saveShard(store, "btc-15m", [windowAt(dayEnd)])),
      missingEvents,
    })
    await publishDataset(
      store,
      {
        id: "btc-15m",
        title: "Bitcoin, 15 minutes",
        kind: "updown",
        stepMs: MINUTE,
        lockedFrom: TODAY,
        source: "Made up for a test.",
      },
      [
        await shard(TODAY - 4 * DAY),
        await shard(TODAY - 3 * DAY, 0),
        await shard(TODAY - 2 * DAY, 3),
      ],
      [{ from: TODAY - 2 * DAY, to: TODAY - DAY, missingEvents: 96 }]
    )
    const health = await look()
    expect(health.incompleteDays).toEqual([
      { dataset: "btc-15m", day: "2026-12-26", missingEvents: 96 },
      { dataset: "btc-15m", day: "2026-12-25", missingEvents: 3 },
    ])
    expect(health).toMatchObject({ ok: true, late: [], problems: [] })
  })

  it("says so when results cannot be looked up", async () => {
    // Two hours are how long Kalshi's maintenance takes.
    await follow(NOW - 2 * HOUR)
    await lookUp(NOW, new Error("Kalshi is away."))
    expect((await look()).ok).toBe(true)

    await follow(NOW - 3 * HOUR)
    await follow(NOW - 4 * HOUR)
    await lookUp(NOW, new Error("Kalshi is away."))
    const health = await look()
    expect(health.ok).toBe(false)
    expect(health.late).toEqual(["minute"])
    expect(health.problems).toEqual([
      "2 finished events have waited more than two hours for a result. The oldest closed at 2026-12-28 13:02 UTC.",
    ])
  })

  it("keeps saying so while one contract after the other is given up", async () => {
    const first = NOW - 8 * HOUR
    const none = new KalshiError("Kalshi has no such event.", 404, "not_found")
    let gaveUp = 0
    expect((await look()).givenUp).toEqual({ results: 0, tapes: 0 })
    const step = 5 * MINUTE
    for (let ts = first - step; ts <= NOW; ts += step) {
      // One contract closes every hour, and none of them ever gets a result.
      if ((ts + step - first) % HOUR === 0) await follow(ts + step)
      gaveUp += await lookUp(ts, none)
      expect((await look(ts)).ok).toBe(ts <= first + 2 * HOUR)
    }
    expect(gaveUp).toBeGreaterThan(3)
    expect((await look()).givenUp).toEqual({ results: gaveUp, tapes: 0 })
    expect((await look(NOW + 2 * DAY)).givenUp.results).toBe(0)
  })

  it("says so when the journal does not reach the database", async () => {
    await copied(NOW - 2 * HOUR, 100)
    const health = await look()
    expect(health.late).toEqual(["minute"])
    expect(health.problems).toEqual([
      "The journal was last copied into the database at 2026-12-28 15:02 UTC.",
    ])
    // Without a database it waits in the file storage, which is no fault.
    expect(await look(NOW, false)).toMatchObject({
      ok: true,
      missing: ["database"],
    })
  })

  it("speaks up at 70% of the journal's limit", async () => {
    await copied(NOW, 629)
    expect((await look()).ok).toBe(true)
    await copied(NOW, 630)
    const health = await look()
    expect(health.ok).toBe(false)
    expect(health.late).toEqual([])
    expect(health.problems).toEqual([
      "The database holds 630 MB of the 900 MB the journal may fill (70%). At 100% nothing more is copied into it. docs/jobs.md says how to make room.",
    ])
  })

  it("has news of a day on which the books differ from Kalshi's, and calls no job late for it", async () => {
    const day = {
      day: "2026-12-27",
      comparedTs: NOW - HOUR,
      orders: 1,
      markets: 0,
      runs: 0,
      unfollowed: 0,
      waiting: 0,
      totals: null,
      differences: [],
      more: 0,
    }
    const real = { ...OWNER, side: "real" } as const
    await saveBooksCheck(store, real, { days: [day] })
    expect(await look()).toMatchObject({ ok: true, news: [] })
    const fee = {
      kind: "fee",
      ticker: "T",
      orderId: "o",
      booked: 0,
      kalshi: 7_654_321,
    } as const
    await saveBooksCheck(store, real, {
      days: [{ ...day, differences: [fee] }],
    })
    const health = await look()
    expect(health).toMatchObject({ ok: true, late: [], problems: [] })
    expect(health.news).toMatchObject([{ id: "books-real-2026-12-27" }])
    expect(JSON.stringify(health.news)).not.toMatch(/7[.,]?65/)
    // The watch has news of its own, and neither hides the other.
    await saveSigns(faded("faded-1", NOW - DAY))
    expect((await look()).news.map(({ id }) => id)).toEqual([
      "books-real-2026-12-27",
      "faded-1",
    ])
  })

  it("knows nothing without file storage, and says so", async () => {
    store = memoryStore()
    const health = await look()
    expect(health.ok).toBe(false)
    expect(health.missing).toEqual(["file_storage"])
    expect(health.problems).toHaveLength(1)
  })
})

describe("saveRun", () => {
  it("counts for a day how often a job asked Kalshi and was refused", async () => {
    const answers = {
      ...noAnswers(),
      bulk: { asked: 10, refused: 4 },
      quick: { asked: 2, refused: 0 },
    }
    const run = (ts: number) =>
      saveRun(store, "archive", { ts, failed: null, answers })
    // Longer ago than a day, then two in one hour.
    for (const ts of [NOW - 26 * HOUR, NOW - 1, NOW]) await run(ts)
    expect((await look()).jobs).toMatchObject({
      archive: { kalshi: { asked: 24, refused: 8 } },
      minute: { kalshi: { asked: 0, refused: 0 } },
    })
    // What is over goes with the next run.
    expect((await readRuns(store)).archive?.kalshi).toHaveLength(1)
    // An app from before this was counted finds everything that it knows.
    expect((await readRuns(store)).archive).toMatchObject({
      lastTs: NOW,
      goodTs: NOW,
      failed: null,
    })
  })

  it("counts a run once when it was saved and the answer of the store got lost", async () => {
    const answers = { ...noAnswers(), bulk: { asked: 100, refused: 20 } }
    const run = (to: DocumentStore, ts: number) =>
      saveRun(to, "archive", { ts, failed: null, answers })
    await run(store, NOW - 1)
    let isLost = false
    await run(
      {
        ...store,
        compareAndSwap: async (...write) => {
          const etag = await store.compareAndSwap(...write)
          if (isLost) return etag
          isLost = true
          return null
        },
      },
      NOW
    )
    expect(isLost).toBe(true)
    expect((await readRuns(store)).archive).toMatchObject({
      lastTs: NOW,
      kalshi: [{ asked: 200, refused: 40 }],
    })
  })

  it("counts both runs when another one was saved first", async () => {
    const answers = { ...noAnswers(), bulk: { asked: 100, refused: 20 } }
    const run = (to: DocumentStore, ts: number) =>
      saveRun(to, "archive", { ts, failed: null, answers })
    let isFirst = true
    await run(
      {
        ...store,
        compareAndSwap: async (...write) => {
          if (isFirst) {
            isFirst = false
            await run(store, NOW - 1)
          }
          return store.compareAndSwap(...write)
        },
      },
      NOW
    )
    expect((await readRuns(store)).archive).toMatchObject({
      lastTs: NOW,
      kalshi: [{ asked: 200, refused: 40 }],
    })
  })

  it("keeps the last good time while runs fail", async () => {
    await saveRun(store, "pack", { ts: NOW, failed: "It broke." })
    expect((await readRuns(store)).pack).toEqual({
      lastTs: NOW,
      goodTs: NOW - MINUTE,
      failed: "It broke.",
      known: Object.fromEntries(JOBS.map((job) => [job, NOW - MINUTE])),
    })
    await store.remove(["jobs/runs/pack.json"])
    await saveRun(store, "pack", { ts: NOW, failed: "It broke." })
    expect((await readRuns(store)).pack?.goodTs).toBeNull()
  })
})
