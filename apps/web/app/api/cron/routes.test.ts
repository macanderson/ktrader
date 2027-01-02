/**
 * The routes of the scheduled jobs, each called the way the scheduler calls it, with a
 * made-up clock, no network and a store in memory. In this order:
 *
 * 1. helpers: `ROUTES` (a route is loaded anew for every test), `call`, `connect`
 * 2. every route: without the secret, without storage
 * 3. /api/cron/minute
 * 4. /api/cron/news
 * 5. /api/cron/repair
 * 6. /api/cron/books
 * 7. /api/cron/scores, /api/cron/track, /api/cron/odds-skill, /api/cron/bot-records,
 *    /api/cron/bench-moves and /api/cron/statements
 * 8. /api/cron/candidates
 * 9. /api/cron/watch
 * 10. /api/cron/shepherd
 * 11. /api/cron/history, /api/cron/archive and /api/cron/nights
 * 12. /api/cron/underlying-values
 * 13. /api/cron/factory
 * 14. /api/cron/search
 *
 * A new route gets a line in `ROUTES` and a part of its own. When each route starts:
 * `vercel.test.ts`. What a job does: the test beside it in `packages/live/src/jobs`.
 */
import type { DocumentStore } from "@ktrader/db"
import { memoryStore } from "@ktrader/db"
import type { HistoryDid } from "@ktrader/live/jobs/history"
import { readEarlierDays } from "@ktrader/live/earlier-days"
import type { ArchiveDid } from "@ktrader/live/jobs/archive"
import type { BooksDid } from "@ktrader/live/jobs/books"
import type { FactoryDid } from "@ktrader/live/jobs/factory"
import type { CandidatesDid } from "@ktrader/live/jobs/candidates"
import type { EarlierDaysDid } from "@ktrader/live/jobs/earlier-days"
import type { MinuteDid } from "@ktrader/live/jobs/minute"
import type { NewsDid } from "@ktrader/live/jobs/news"
import { NIGHTLY_COINS } from "@ktrader/live/jobs/nights"
import type { NightsDid } from "@ktrader/live/jobs/nights"
import { loadNews } from "@ktrader/live/jobs/readers"
import type { JobReport } from "@ktrader/live/jobs/report"
import type { RepairDid } from "@ktrader/live/jobs/repair"
import type { ScoreStrategiesDid } from "@ktrader/live/jobs/score-strategies"
import { ALWAYS, wish, writeDown } from "@ktrader/live/jobs/testing/candidates"
import { blobLike } from "@ktrader/live/jobs/testing/market"
import type { BotRecordsDid } from "@ktrader/live/jobs/bot-records"
import type { TrackDid } from "@ktrader/live/jobs/track"
import type { UnderlyingValuesDid } from "@ktrader/live/jobs/underlying-values"
import type { WatchDid } from "@ktrader/live/jobs/watch"
import { readCandidateTests } from "@ktrader/live/candidate-tests"
import { readGapSigns } from "@ktrader/live/gap-signs"
import type { Hub } from "@ktrader/live/hub"
import type { OddsSkillDid } from "@ktrader/live/jobs/odds-skill"
import type { SearchDid } from "@ktrader/live/search/loop"
import { rememberNights } from "@ktrader/live/nights"
import type * as OpenHubModule from "@ktrader/live/open-hub"
import { addSignals, windowTicker } from "@ktrader/live/testing/bot-log"
import { saveDays, steady } from "@ktrader/live/testing/gap-days"
import { leaveNightlyTrust } from "@ktrader/live/testing/nights"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { BenchMovesDid } from "../../../server/bench-moves-job"
import type * as Sharing from "../../../server/sharing/owner"
import type { ShepherdDid } from "../../../server/shepherd/job"
import type { StatementsDid } from "../../../server/statement-job"

const { openHub } = vi.hoisted(() => ({
  openHub: vi.fn<typeof OpenHubModule.openHub>(),
}))
const { refreshShared } = vi.hoisted(() => ({
  refreshShared: vi.fn<typeof Sharing.refreshSharedResults>(() =>
    Promise.resolve()
  ),
}))
vi.mock("../../../server/sharing/owner", () => ({
  refreshSharedResults: refreshShared,
}))
vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))
vi.mock("@ktrader/live/open-hub", async (original) => ({
  ...(await original<typeof OpenHubModule>()),
  openHub,
}))

const SECRET = "a-long-secret-for-the-scheduler"
const NOW = Date.UTC(2026, 11, 28, 17, 5)
const SECOND = 1_000
const offline = vi.fn(() => Promise.reject(new Error("No network.")))

type Handler = (request: Request) => Promise<Response>
/**
 * Each route keeps clients for the life of its process. They are loaded anew
 * for every test, after the clock was set: a client keeps the clock it was born with.
 */
const ROUTES: Record<string, () => Promise<{ GET: Handler }>> = {
  minute: () => import("./minute/route"),
  news: () => import("./news/route"),
  repair: () => import("./repair/route"),
  books: () => import("./books/route"),
  history: () => import("./history/route"),
  nights: () => import("./nights/route"),
  archive: () => import("./archive/route"),
  scores: () => import("./scores/route"),
  track: () => import("./track/route"),
  "odds-skill": () => import("./odds-skill/route"),
  "bot-records": () => import("./bot-records/route"),
  "bench-moves": () => import("./bench-moves/route"),
  statements: () => import("./statements/route"),
  watch: () => import("./watch/route"),
  candidates: () => import("./candidates/route"),
  shepherd: () => import("./shepherd/route"),
  factory: () => import("./factory/route"),
  "underlying-values": () => import("./underlying-values/route"),
  search: () => import("./search/route"),
}

/** Knows nothing but how to say hello. */
function quietHub(): Hub & { running: number } {
  const hub = {
    running: 0,
    start: () => void (hub.running += 1),
    stop: () => void (hub.running -= 1),
    on: () => () => undefined,
    snapshot: () => [
      { type: "hello" as const, now: 0, mode: "poll" as const, lifetimeMs: 0 },
    ],
  }
  return hub
}

/** Calls a job the way Vercel does, and lets the clock run until it answers. */
async function call<Did>(
  job: keyof typeof ROUTES,
  authorization = `Bearer ${SECRET}`
): Promise<{ status: number; report: JobReport<Did> }> {
  const { GET } = await (ROUTES[job] ?? ROUTES.news!)()
  const pending = GET(
    new Request("https://ktrader.test/api/cron", { headers: { authorization } })
  )
  let response: Response | null = null
  void pending.then((answer) => (response = answer))
  for (let passed = 0; response === null && passed < 400; passed++)
    await vi.advanceTimersByTimeAsync(SECOND)
  if (response === null) throw new Error("The job did not stop by itself.")
  // What a job gave up waiting for still runs out: the next test starts with nothing in the air.
  await vi.runAllTimersAsync()
  const answered = response as Response
  return {
    status: answered.status,
    report: (await answered.json()) as JobReport<Did>,
  }
}

const connect = (store: DocumentStore | undefined): void => {
  ;(globalThis as { ktraderDocuments?: DocumentStore }).ktraderDocuments = store
}

let hub: ReturnType<typeof quietHub>
const logError = vi.spyOn(console, "error")
const log = vi.spyOn(console, "log")

beforeEach(() => {
  vi.resetModules()
  logError.mockReset().mockReturnValue(undefined)
  log.mockReset().mockReturnValue(undefined)
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  offline.mockClear()
  vi.stubGlobal("fetch", offline)
  vi.stubEnv("CRON_SECRET", SECRET)
  for (const name of [
    "BLOB_STORE_ID",
    "BLOB_READ_WRITE_TOKEN",
    "DATABASE_URL",
    "KALSHI_API_KEY_ID",
    "KALSHI_PRIVATE_KEY",
  ])
    vi.stubEnv(name, undefined)
  hub = quietHub()
  openHub.mockReset().mockReturnValue(hub)
  connect(undefined)
})
afterEach(() => {
  connect(undefined)
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe("the scheduled jobs", () => {
  it("refuse without the secret, before anything is read", async () => {
    for (const job of Object.keys(ROUTES)) {
      expect((await call(job, "Bearer something-else")).status).toBe(401)
      vi.stubEnv("CRON_SECRET", undefined)
      expect((await call(job)).status).toBe(503)
      vi.stubEnv("CRON_SECRET", SECRET)
    }
    expect(offline).not.toHaveBeenCalled()
    expect(openHub).not.toHaveBeenCalled()
  })

  it("answer with what is missing when no storage is connected", async () => {
    for (const job of Object.keys(ROUTES)) {
      const { status, report } = await call<unknown>(job)
      // Nothing can be reached either, so there are no odds and no headlines.
      expect(status).toBe(["minute", "news"].includes(job) ? 500 : 200)
      expect(report.job).toBe(job)
      expect(report.startedTs).toBeGreaterThanOrEqual(NOW)
      expect(report.missing).toContain("file_storage")
    }
    expect(hub.running).toBe(0)
  })
})

describe("GET /api/cron/minute", () => {
  it("gets through a minute in which nothing can be reached", async () => {
    const { status, report } = await call<MinuteDid>("minute")
    expect(status).toBe(500)
    expect(report.failed).toBe("No odds were written down for this minute.")
    expect(report.missing.sort()).toEqual(["database", "file_storage"])
    expect(report.did).toMatchObject({
      learning: { state: "no_file_storage", steps: 0 },
      desk: "partial",
      predictions: 0,
    })
    expect(report.did.problems).toEqual([
      "Bitcoin's last hours could not be read in time, so this minute has no odds.",
    ])
    // It gave the prices 25 seconds, and stopped long before its five minutes were up.
    expect(report.tookMs).toBeGreaterThanOrEqual(25 * SECOND)
    expect(report.tookMs).toBeLessThan(120 * SECOND)
    expect(openHub).toHaveBeenCalledTimes(1)
    // The hub estimates Bitcoin itself, from the two exchanges.
    expect(openHub.mock.calls[0]?.[0]).toMatchObject({ credentials: null })
    expect(openHub.mock.calls[0]?.[0].watchExchanges).toBeTypeOf("function")
    expect(hub.running).toBe(0)
  })

  it("says that the database is missing when only file storage is there", async () => {
    connect(blobLike())
    const { status, report } = await call<MinuteDid>("minute")
    expect(status).toBe(500)
    expect(report.missing).toEqual(["database"])
    // Kalshi cannot be reached from here, and the job says so in its report.
    expect(report.did.learning.state).toBe("behind")
    expect(report.did.learning.problem).toBeTypeOf("string")
    expect(report.did.desk).toBe("partial")
    expect(report.left).toContain("learn")
  })

  it("answers 500 when Kalshi, the file storage and the database refuse every call", async () => {
    const refuse = () => Promise.reject(new Error("The store refused."))
    connect({
      kind: "blob",
      read: refuse,
      write: refuse,
      compareAndSwap: refuse,
      list: refuse,
      remove: refuse,
    })
    // Nobody listens there.
    vi.stubEnv(
      "DATABASE_URL",
      "postgres://nobody:nothing-here@127.0.0.1:1/none"
    )
    const { status, report } = await call<MinuteDid>("minute")
    expect(status).toBe(500)
    expect(report.failed).toContain(
      "No odds were written down for this minute."
    )
    expect(report.failed).toContain("could not be copied into the database")
    expect(report.did.predictions).toBe(0)
    expect(report.did.problems).toContain("The store refused.")
    expect(logError).toHaveBeenCalledTimes(1)
    expect(hub.running).toBe(0)
  })
})

describe("GET /api/cron/news", () => {
  it("answers 500 when no source answers, and saves the dates it knows by heart", async () => {
    const store = blobLike()
    connect(store)
    const { status, report } = await call<NewsDid>("news")
    expect(status).toBe(500)
    expect(report.failed).toBe("No source of headlines could be read.")
    expect(logError).toHaveBeenCalledTimes(1)
    expect(report.missing).toEqual([])
    expect(report.did).toMatchObject({
      newItems: 0,
      calendarRead: true,
      saved: true,
      problem: null,
    })
    expect(report.did.failing.length).toBeGreaterThan(0)
    const saved = await loadNews(store)
    expect(saved?.page.events.length).toBe(report.did.events)
    expect(saved?.page.events.length).toBeGreaterThan(0)
  })
})

describe("GET /api/cron/repair", () => {
  it("does without a database, and says so", async () => {
    connect(blobLike())
    const { status, report } = await call<RepairDid>("repair")
    expect(status).toBe(200)
    expect(report.missing).toEqual(["database"])
    expect(report.did).toMatchObject({ state: "no_database", contracts: 0 })
  })
})

describe("GET /api/cron/books", () => {
  it("compares nothing without a database, and says so", async () => {
    connect(blobLike())
    const { status, report } = await call<BooksDid>("books")
    expect(status).toBe(200)
    expect(report.missing).toEqual(["database"])
    expect(report.did).toEqual({ real: null, paper: null })
    expect(offline).not.toHaveBeenCalled()
  })
})

describe("GET /api/cron/scores", () => {
  it("has nothing to test while no dataset has a day", async () => {
    connect(blobLike())
    const { status, report } = await call<ScoreStrategiesDid>("scores")
    expect(status).toBe(200)
    expect(report.did).toEqual({
      state: "up_to_date",
      tested: {},
      problem: null,
    })
    expect(report.left).toBeNull()
    expect(offline).not.toHaveBeenCalled()
  })
})

describe("GET /api/cron/track", () => {
  it("does without a database, and says so", async () => {
    connect(blobLike())
    const { status, report } = await call<TrackDid>("track")
    expect(status).toBe(200)
    expect(report.missing).toEqual(["database"])
    expect(report.did).toMatchObject({ state: "no_database", lines: 0 })
  })

  it("is a good run whatever becomes of what users read", async () => {
    connect(blobLike())
    refreshShared.mockClear()
    refreshShared.mockReturnValueOnce(new Promise(() => undefined))
    expect((await call<TrackDid>("track")).status).toBe(200)
    refreshShared.mockRejectedValueOnce(new Error("No answer."))
    expect((await call<TrackDid>("track")).status).toBe(200)
    expect(refreshShared).toHaveBeenCalledTimes(2)
  })
})

describe("GET /api/cron/bot-records", () => {
  it("copies nothing without a database: nobody could say which runs were deleted", async () => {
    connect(blobLike())
    const { status, report } = await call<BotRecordsDid>("bot-records")
    expect(status).toBe(200)
    expect(report.missing).toEqual(["database"])
    expect(report.did).toMatchObject({ state: "no_database", written: [] })
  })
})

describe("GET /api/cron/bench-moves", () => {
  it("writes nothing without a database", async () => {
    connect(blobLike())
    const { status, report } = await call<BenchMovesDid>("bench-moves")
    expect(status).toBe(200)
    expect(report.missing).toEqual(["database"])
    expect(report.did).toEqual({ state: "no_database" })
  })
})

describe("GET /api/cron/statements", () => {
  it("keeps nothing without a database: nobody could say who placed an order", async () => {
    connect(blobLike())
    const { status, report } = await call<StatementsDid>("statements")
    expect(status).toBe(200)
    expect(report.missing).toEqual(["database"])
    expect(report.did).toMatchObject({ state: "no_database", read: 0 })
    expect(offline).not.toHaveBeenCalled()
  })
})

describe("GET /api/cron/candidates", () => {
  it("has nothing to judge while no candidate is written down", async () => {
    const store = blobLike()
    connect(store)
    const { status, report } = await call<CandidatesDid>("candidates")
    expect(status).toBe(200)
    expect(report.did).toEqual({
      state: "up_to_date",
      days: 0,
      found: [],
      stopped: [],
      leftOut: 0,
      waitsFor: null,
      problem: null,
    })
    expect(report.left).toBeNull()
    expect((await readCandidateTests(store)).record).toBeNull()
    expect(offline).not.toHaveBeenCalled()
  })

  it("replays a candidate on the saved days of its series since its entry, and keeps its test", async () => {
    const store = blobLike()
    // Eight made-up days, 20 to 27 December. The candidate was written down at the start of the sixth.
    await saveDays(store, "eth-15m", steady(8))
    const entry = await writeDown(store, Date.UTC(2026, 11, 25), wish(ALWAYS))
    connect(store)

    const { status, report } = await call<CandidatesDid>("candidates")

    expect(status).toBe(200)
    expect(report.did).toMatchObject({
      state: "up_to_date",
      days: 3,
      leftOut: 0,
      waitsFor: null,
      problem: null,
    })
    const { record } = await readCandidateTests(store)
    expect(record?.through).toBe(Date.UTC(2026, 11, 28))
    expect(record?.judged.map(({ place, entry }) => [place, entry])).toEqual([
      [1, entry.hash],
    ])
    expect(record?.judged[0]?.test.seen).toBeGreaterThan(0)
    expect(offline).not.toHaveBeenCalled()
  })
})

describe("GET /api/cron/watch", () => {
  it("has nothing to read while no dataset has a day", async () => {
    connect(blobLike())
    const { status, report } = await call<WatchDid>("watch")
    expect(status).toBe(200)
    expect(report.did).toEqual({
      state: "up_to_date",
      days: {},
      rang: [],
      problem: null,
    })
    expect(report.left).toBeNull()
    expect(offline).not.toHaveBeenCalled()
  })

  it("gives the signs the saved days of their series, and reads none of Bitcoin's", async () => {
    const store = blobLike()
    // Eight made-up days of each, the last of which ended before this test's moment.
    await saveDays(store, "btc-15m", steady(8))
    await saveDays(store, "eth-15m", steady(8))
    connect(store)

    const { status, report } = await call<WatchDid>("watch")

    expect(status).toBe(200)
    expect(report.did).toEqual({
      state: "up_to_date",
      days: { "eth-15m": 8 },
      rang: [],
      problem: null,
    })
    expect(Object.keys((await readGapSigns(store))?.signs ?? {})).toEqual([
      "eth-15m",
    ])
    expect(offline).not.toHaveBeenCalled()
  })

  it("asks for the database only once a round of a bot has closed, and is well without one", async () => {
    const store = blobLike()
    const round = (closeTs: number) =>
      addSignals(store, [
        { ticker: windowTicker("KXETH15M", closeTs), closeTs },
      ])
    connect(store)
    await round(NOW + 10 * 60 * SECOND)
    expect((await call<WatchDid>("watch")).report.missing).toEqual([])
    // The clock went on while the first call was answered.
    vi.setSystemTime(NOW + 15 * 60 * SECOND)
    const { status, report } = await call<WatchDid>("watch")
    expect(status).toBe(200)
    expect(report.missing).toEqual(["database"])
    expect(report.left).toMatch(/no database/)
    expect(offline).not.toHaveBeenCalled()
  })
})

describe("GET /api/cron/shepherd", () => {
  it("wakes nobody while no one has said what a wake may cost", async () => {
    const store = blobLike()
    connect(store)
    const { status, report } = await call<ShepherdDid>("shepherd")
    expect(status).toBe(200)
    expect(report.did.wake).toBeNull()
    expect(report.left).toContain("SHEPHERD_WAKE_LIMIT_USD")
    expect((await store.list("agent/")).documents).toEqual([])
    expect(offline).not.toHaveBeenCalled()
  })

  it("begins no wake without what it needs to think, and answers 500 with what is missing", async () => {
    vi.stubEnv("SHEPHERD_WAKE_LIMIT_USD", "2")
    vi.stubEnv("STELLA_URL", "")
    const store = blobLike()
    connect(store)
    const { status, report } = await call<ShepherdDid>("shepherd")
    expect(status).toBe(500)
    expect(report.failed).toContain("STELLA_URL")
    expect(report.did.wake).toBeNull()
    // The day keeps all its tries for when the setting is there.
    expect((await store.list("agent/")).documents).toEqual([])
  })
})

describe("GET /api/cron/history, /api/cron/archive and /api/cron/nights", () => {
  it("leave the work for the next run when Kalshi cannot be reached", async () => {
    const store = blobLike()
    connect(store)
    const built = await call<HistoryDid>("history")
    expect(built.status).toBe(500)
    expect(built.report.did).toMatchObject({ state: "behind", days: {} })
    expect(built.report.did.problem).toBeTypeOf("string")
    expect(built.report.left).toBe(
      "There are finished days left to add. The next run carries on."
    )

    const kept = await call<ArchiveDid>("archive")
    expect(kept.status).toBe(500)
    expect(kept.report.did).toMatchObject({ state: "behind", days: {} })
    expect(kept.report.left).toBe(
      "There are finished days left to save. The next run carries on."
    )
    const nights = await call<NightsDid>("nights")
    expect(nights.status).toBe(500)
    expect(nights.report.did).toMatchObject({ state: "behind", nights: {} })
    expect(nights.report.left).toBe(
      "There are nights left to learn. The next run carries on."
    )
    // None left the lease behind: the next job may read Kalshi at once.
    const lease = await store.read("jobs/leases/kalshi.json")
    expect(JSON.parse(new TextDecoder().decode(lease?.body))).toMatchObject({
      until: 0,
    })
  })

  it("go on with the days before learning began once the nights are there, and that never fails the run", async () => {
    const store = blobLike()
    connect(store)
    const midnight = Date.UTC(2026, 11, 28)
    for (const { id } of NIGHTLY_COINS)
      await rememberNights(store, { nights: { [id]: midnight } })
    await leaveNightlyTrust(store, "KXBTC15M", midnight)
    const { status, report } = await call<EarlierDaysDid>("nights")
    expect(status).toBe(200)
    expect(report.failed).toBeUndefined()
    expect(report.did).toMatchObject({
      state: "up_to_date",
      earlier: {},
      problem: "Kalshi's chart of the Bitcoin index did not load.",
    })
    expect(report.left).toBe(
      "There are earlier days left to learn from. The next run carries on."
    )
    // The next run tries the same day again.
    const { failures } = (await readEarlierDays(store)).KXBTC15M ?? {}
    expect(failures).toBe(1)
  })

  it("do nothing without file storage", async () => {
    connect(memoryStore())
    for (const job of [
      "history",
      "archive",
      "nights",
      "scores",
      "track",
      "odds-skill",
      "bot-records",
      "bench-moves",
      "watch",
      "candidates",
    ]) {
      const { report } = await call<
        | HistoryDid
        | ArchiveDid
        | NightsDid
        | ScoreStrategiesDid
        | TrackDid
        | OddsSkillDid
        | BotRecordsDid
        | BenchMovesDid
        | WatchDid
        | CandidatesDid
      >(job)
      expect(report.did.state).toBe("no_file_storage")
    }
    expect(offline).not.toHaveBeenCalled()
  })
})

describe("GET /api/cron/underlying-values", () => {
  it("leaves the work for the next run when Kalshi cannot be reached", async () => {
    const store = blobLike()
    connect(store)
    const { status, report } =
      await call<UnderlyingValuesDid>("underlying-values")
    expect(status).toBe(500)
    expect(report.did).toMatchObject({ state: "behind", charts: 0 })
    expect(report.failed).toBe(report.did.problem)
    expect(report.left).toBe(
      "There are days left to read. The next run carries on."
    )
    const lease = await store.read("jobs/leases/kalshi.json")
    expect(JSON.parse(new TextDecoder().decode(lease?.body))).toMatchObject({
      until: 0,
    })
  })
})

describe("GET /api/cron/factory", () => {
  it("does nothing until somebody turns the factory on", async () => {
    const store = blobLike()
    connect(store)
    const { status, report } = await call<FactoryDid>("factory")
    expect(status).toBe(200)
    expect(report.did).toMatchObject({ state: "off", changed: [] })
    expect((await store.list("factory/")).documents).toEqual([])
  })
})

describe("GET /api/cron/search", () => {
  it("leaves the search alone until somebody turns it on", async () => {
    const store = blobLike()
    connect(store)
    const { status, report } = await call<SearchDid>("search")
    expect(status).toBe(200)
    expect(report.did).toMatchObject({ state: "off", scored: 0 })
    expect(report.left).toBeNull()
    expect(await store.read("search/state.json")).toBeNull()
  })
})
