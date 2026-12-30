import type { MarketBars } from "@ktrader/core"
import { prediction } from "@ktrader/core/records/testing"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import type { DocumentStore, Viewer } from "@ktrader/db"
import { memoryStore, publishDataset, saveShard } from "@ktrader/db"
import { KalshiError } from "@ktrader/kalshi/rest"
import { beforeEach, describe, expect, it } from "vitest"

import { PAST_SERIES } from "../bars"
import { systemClock } from "../clock"
import { GAP_SIGNS, gapSignsDocument } from "../gap-signs"
import { scoresDocument, setScoresDocument } from "../scores"
import { fakePast, windowAt } from "../testing/fake-past"
import { dayOf, saveDays, signAfter, steady } from "../testing/gap-days"
import { advanceTrust } from "../trust"
import { ARCHIVE_SERIES } from "./archive"
import { jobsHealth, LATE_AFTER_MS } from "./health"
import { DATASETS } from "./history"
import { collectResults, followPredictions } from "./results"
import { JOBS, readRuns, saveRun } from "./runs"
import { blobLike } from "./testing/market"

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
})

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

describe("jobsHealth", () => {
  it("is well when every job did its work", async () => {
    const health = await look()
    expect(health).toMatchObject({
      ok: true,
      checkedTs: NOW,
      late: [],
      problems: [],
      missing: [],
      incompleteDays: [],
    })
    expect(health.jobs.minute).toEqual({
      lastTs: NOW - MINUTE,
      goodTs: NOW - MINUTE,
      failed: null,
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

  it("names a job that has stopped running, and one that never ran", async () => {
    await store.remove(["jobs/runs/pack.json"])
    await saveRun(store, "news", { ts: NOW - HOUR, failed: null })
    const health = await look()
    expect([...health.late].sort()).toEqual(["news", "pack"])
    expect(health.jobs.pack).toBeNull()
    expect(health.problems.join(" ")).toContain(
      "The pack job is late. It has not ended a run yet."
    )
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

  it("names a sign of the watch that could use none of its last three days", async () => {
    const eth = GAP_SIGNS.find(({ dataset }) => dataset === "eth-15m")
    if (!eth) throw new Error("Ether's series has no gap sign.")
    const blind =
      "The signs of the watch for eth-15m could use none of their last 3 days, so they cannot ring. Too few of the saved markets carry our odds, or too few days are of one kind."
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
    const step = 5 * MINUTE
    for (let ts = first - step; ts <= NOW; ts += step) {
      // One contract closes every hour, and none of them ever gets a result.
      if ((ts + step - first) % HOUR === 0) await follow(ts + step)
      gaveUp += await lookUp(ts, none)
      expect((await look(ts)).ok).toBe(ts <= first + 2 * HOUR)
    }
    expect(gaveUp).toBeGreaterThan(3)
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
      "The database holds 630 MB of the 900 MB the journal may fill (70%). At 100% nothing more is copied into it.",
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
  it("keeps the last good time while runs fail", async () => {
    await saveRun(store, "pack", { ts: NOW, failed: "It broke." })
    expect((await readRuns(store)).pack).toEqual({
      lastTs: NOW,
      goodTs: NOW - MINUTE,
      failed: "It broke.",
    })
    await store.remove(["jobs/runs/pack.json"])
    await saveRun(store, "pack", { ts: NOW, failed: "It broke." })
    expect((await readRuns(store)).pack?.goodTs).toBeNull()
  })
})
