import type { Fill, RunMode } from "@ktrader/core"
import { planFor } from "@ktrader/core"
import { newRunId } from "@ktrader/core/bots/run-id"
import { newClientId } from "@ktrader/core/risk/order-machine"
import { EVERY_MINUTE } from "@ktrader/core/rules/learned-odds"
import { SCORING } from "@ktrader/core/sim/scoring"
import { bodyHash, STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import {
  deleteWholeRun,
  type DocumentStore,
  saveBotHistory,
  takeStrategyCatalog,
  updateDocument,
} from "@ktrader/db"
import type * as Db from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { outcomes } from "@ktrader/db/schema"
import {
  openTestDatabase,
  startOver,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import { fill, outcome, run } from "@ktrader/db/testing/samples"
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import { systemClock } from "../clock"
import { scoresDocument } from "../scores"
import { writeSampleScores } from "../testing/scores"
import { sampleDays, saveStrategies } from "../testing/strategies"
import { readTrack, trackDocument, trackMonths } from "../track"
import { blobLike } from "./testing/market"
import { runTrack, type TrackRequest } from "./track"

// The real one, which a test can let fail.
vi.mock("@ktrader/db", async (load) => {
  const db = await load<typeof Db>()
  return { ...db, takeStrategyCatalog: vi.fn(db.takeStrategyCatalog) }
})
const takeCatalog = vi.mocked(takeStrategyCatalog)

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** The afternoon of New Year's Eve in New York. */
const NOW = Date.UTC(2026, 11, 31, 19)
const HASH = bodyHash(EVERY_MINUTE)
const MODES: Record<"paper" | "real", readonly RunMode[]> = {
  paper: ["paper", "demo"],
  real: ["live"],
}

let test: TestDatabase
beforeAll(async () => {
  test = await openTestDatabase()
  await ensureSchema(test.db)
})
afterAll(() => test.close())
beforeEach(() => startOver(test))

/** Everything of the owner. Each test begins with nothing. */
function deskOf(now = NOW) {
  const viewer = { userId: "owner", role: "owner" } as const
  const store = blobLike()
  const bought = (runId: string, ticker: string, ts: number): Fill =>
    fill({
      ...{ id: `${runId}-${ticker}`, ticker, ts },
      clientId: newClientId(runId, ticker, 1),
    })
  return {
    viewer,
    store,
    trade: async (
      runId: string,
      mode: RunMode,
      fills: { ticker: string; ts: number; result?: "yes" | "no" }[]
    ) => {
      await saveBotHistory(test.db, viewer, {
        run: run({
          ...{ id: runId, mode, plan: planFor(EVERY_MINUTE) },
          startedTs: Math.min(...fills.map(({ ts }) => ts)) - HOUR,
        }),
        orders: [],
        fills: fills.map(({ ticker, ts }) => bought(runId, ticker, ts)),
        equity: [],
      })
      const known = fills.flatMap(({ ticker, result }) =>
        result ? [{ ...outcome({ ticker, result }), recordedTs: now }] : []
      )
      if (known.length > 0) await test.db.insert(outcomes).values(known)
    },
    /** One night's scores and `days` days of the test, which was read up to `through`. */
    tested: async (days: number, wins = 15, through = now) => {
      await saveStrategies(store, viewer, "KXBTC15M", {
        through,
        versions: [
          {
            ...{ hash: HASH, from: now - days * DAY },
            days: sampleDays(now, days, 20, 7_000, () => wins),
          },
        ],
      })
      await writeSampleScores(store, viewer, "btc-15m", { [HASH]: 44 }, now)
    },
    look: (more: Partial<TrackRequest> = {}) =>
      runTrack({
        ...{ store, viewer, modes: MODES, deadline: now + 60_000 },
        clock: { ...systemClock, now: () => now },
        openDb: () => Promise.resolve(test.db),
        ...more,
      }),
    lines: (deleted: string[] = []) =>
      readTrack(store, viewer, deleted, "person"),
  }
}

describe("the track job", () => {
  it("writes a line for each bot and day, beside what the test had shown before that day", async () => {
    const desk = deskOf()
    await desk.tested(10)
    await desk.trade("p1", "paper", [
      { ticker: "KXBTC15M-BOTH-1", ts: NOW - DAY, result: "yes" },
      { ticker: "KXBTC15M-BOTH-2", ts: NOW - HOUR, result: "no" },
      // Without a result it is on no day yet.
      { ticker: "KXBTC15M-BOTH-3", ts: NOW - HOUR },
    ])
    await desk.trade("m1", "live", [
      { ticker: "KXETH15M-BOTH-1", ts: NOW - HOUR, result: "yes" },
    ])
    const report = await desk.look()
    expect(report.failed).toBeUndefined()
    expect(report.did).toEqual({
      ...{ state: "up_to_date", lines: 3, written: ["2026-12"] },
      catalog: expect.objectContaining({ linked: 0, differs: [] }) as unknown,
      problem: null,
    })
    const lines = await desk.lines()
    expect(lines).toMatchObject([
      {
        ...{ side: "paper", strategy: HASH, series: "KXBTC15M", runs: ["p1"] },
        live: { day: "2026-12-30", trades: 1, wins: 1 },
        // The scores of that night are not kept, so a line that is written later has none.
        profit: null,
      },
      {
        ...{ side: "paper", series: "KXBTC15M", profit: 44 },
        live: { day: "2026-12-31", trades: 1, losses: 1 },
      },
      {
        ...{ side: "real", series: "KXETH15M", runs: ["m1"] },
        live: { day: "2026-12-31", trades: 1 },
        // Nobody followed it on Ethereum.
        ...{ test: null, profit: null },
      },
    ])
    // Ten days were tested, the newest of them the 30th. A day is never in its own line.
    expect(lines.map(({ test }) => test?.days ?? null)).toEqual([9, 10, null])
  })

  it("writes nothing when nothing is new", async () => {
    const desk = deskOf()
    await desk.trade("p2", "paper", [
      { ticker: "KXBTC15M-QUIET-1", ts: NOW - HOUR, result: "yes" },
    ])
    expect((await desk.look()).did.written).toEqual(["2026-12"])
    const { etag } = await trackDocument(desk.viewer, "2026-12").load(
      desk.store
    )
    expect((await desk.look()).did).toMatchObject({ lines: 1, written: [] })
    expect(
      (await trackDocument(desk.viewer, "2026-12").load(desk.store)).etag
    ).toBe(etag)
  })

  it("keeps the test that it wrote down, and takes a result that came late", async () => {
    const desk = deskOf()
    await desk.tested(10)
    const ts = NOW - HOUR
    await desk.trade("p3", "paper", [
      { ticker: "KXBTC15M-LATE-1", ts, result: "yes" },
      { ticker: "KXBTC15M-LATE-2", ts },
    ])
    await desk.look()
    const [first] = await desk.lines()
    // The strategy is tested again with other prices, and gets another score.
    await desk.tested(10, 3)
    await writeSampleScores(
      ...([desk.store, desk.viewer, "btc-15m"] as const),
      ...([{ [HASH]: 5 }, NOW] as const)
    )
    await test.db.insert(outcomes).values({
      ...outcome({ ticker: "KXBTC15M-LATE-2", result: "yes" }),
      recordedTs: NOW,
    })
    await desk.look()
    const [second] = await desk.lines()
    expect(second?.live.trades).toBe(2)
    expect(second?.test).toEqual(first?.test)
    expect(second?.profit).toBe(44)
  })

  it("fills in a test that was not there yet", async () => {
    const desk = deskOf()
    await desk.trade("p4", "paper", [
      { ticker: "KXBTC15M-UNTESTED-1", ts: NOW - HOUR, result: "yes" },
    ])
    await desk.look()
    expect(await desk.lines()).toMatchObject([{ test: null, profit: null }])
    await desk.tested(10)
    await desk.look()
    expect(await desk.lines()).toMatchObject([
      { test: { trades: expect.any(Number) as number }, profit: 44 },
    ])
  })

  it("shows no score of an older way of scoring, and puts the new one in its place", async () => {
    const desk = deskOf()
    /** What is written down, with what nobody reads. */
    const kept = async () => {
      const { value } = await trackDocument(desk.viewer, "2026-12").load(
        desk.store
      )
      return value?.lines.map(({ profit, scoring }) => [profit, scoring])
    }
    await desk.tested(10)
    await desk.trade("p9", "paper", [
      { ticker: "KXBTC15M-RESCORED-1", ts: NOW - HOUR, result: "yes" },
    ])
    await desk.look()
    expect(await kept()).toEqual([[44, SCORING]])
    // As it was before the scoring changed, and from before a line named its scoring.
    for (const scoring of [SCORING - 1, undefined]) {
      await updateDocument(
        desk.store,
        trackDocument(desk.viewer, "2026-12"),
        (saved) => ({
          lines: (saved?.lines ?? []).map((line) => ({
            ...line,
            ...{ profit: 90, scoring },
          })),
        })
      )
      await updateDocument(
        desk.store,
        scoresDocument(desk.viewer, "btc-15m"),
        (saved) => ({
          strategies: Object.fromEntries(
            Object.entries(saved?.strategies ?? {}).map(([hash, line]) => [
              hash,
              { ...line, scoring: SCORING - 1 },
            ])
          ),
        })
      )
      expect(await desk.lines()).toMatchObject([{ profit: null }])
      // Until the strategy is tested again nothing takes its place, and nothing is written.
      expect((await desk.look()).did.written).toEqual([])
      expect(await kept()).toEqual([[90, scoring]])
      await desk.tested(10)
      expect((await desk.look()).did.written).toEqual(["2026-12"])
      expect(await kept()).toEqual([[44, SCORING]])
      expect(await desk.lines()).toMatchObject([{ profit: 44 }])
    }
  })

  it("leaves the score of an earlier day as it was, and never shows it again after the scoring changed", async () => {
    const desk = deskOf()
    await desk.tested(10)
    await desk.trade("p9", "paper", [
      { ticker: "KXBTC15M-LATER-1", ts: NOW - HOUR, result: "yes" },
      { ticker: "KXBTC15M-LATER-2", ts: NOW - HOUR - DAY, result: "yes" },
    ])
    await desk.look()
    const document = trackDocument(desk.viewer, "2026-12")
    await updateDocument(desk.store, document, (saved) => ({
      lines: (saved?.lines ?? []).map((line) => ({
        ...line,
        ...{ profit: 90, scoring: SCORING - 1 },
      })),
    }))
    await desk.look()
    const { value } = await document.load(desk.store)
    expect(value?.lines.map(({ profit }) => profit)).toEqual([90, 44])
    expect((await desk.lines()).map(({ profit }) => profit)).toEqual([null, 44])
  })

  it("leaves out a run that was deleted, at once and then for good", async () => {
    const desk = deskOf()
    await desk.trade("p5", "paper", [
      { ticker: "KXBTC15M-DELETED-1", ts: NOW - 40 * DAY, result: "yes" },
    ])
    await desk.trade("p6", "paper", [
      { ticker: "KXBTC15M-DELETED-2", ts: NOW - HOUR, result: "yes" },
    ])
    await desk.look()
    expect(await trackMonths(desk.store, desk.viewer)).toEqual([
      "2026-11",
      "2026-12",
    ])
    expect(await deleteWholeRun(test.db, desk.viewer, "p5")).toBe(true)
    // The page does not wait for the job.
    expect(await desk.lines(["p5"])).toMatchObject([{ runs: ["p6"] }])
    expect((await desk.look()).did.written).toEqual(["2026-11"])
    expect(await desk.lines()).toMatchObject([{ runs: ["p6"] }])
  })

  it("waits for a test that has not been through every day before", async () => {
    const desk = deskOf()
    await desk.trade("p7", "paper", [
      { ticker: "KXBTC15M-BEHIND-1", ts: NOW - HOUR, result: "yes" },
    ])
    // Weeks are read again when a version is new in the catalog. This far it has come.
    await desk.tested(10, 15, NOW - 2 * DAY)
    await desk.look()
    expect(await desk.lines()).toMatchObject([{ test: null }])
    await desk.tested(10)
    await desk.look()
    expect(await desk.lines()).toMatchObject([{ test: { days: 10 } }])
  })

  it("writes two lines for two paper bots that traded the same, and the old one's as it always was", async () => {
    const desk = deskOf()
    const both = { ticker: "KXBTC15M-OTHERS-1", ts: NOW - HOUR }
    await desk.trade("p8", "paper", [{ ...both, result: "yes" }])
    await desk.trade("rmjq2x0abb0000z", "paper", [both])
    await desk.look()
    const lines = await desk.lines()
    const old = lines.filter(({ runs }) => runs.includes("p8"))
    expect(old).toMatchObject([{ runs: ["p8"], live: { trades: 1, qty: 300 } }])
    // A reader from before every bot had its line finds what it always found.
    expect(old[0]).not.toHaveProperty("bot")
    expect(lines.filter((line) => !old.includes(line))).toMatchObject([
      {
        ...{ bot: "b0000z", runs: ["rmjq2x0abb0000z"] },
        live: { trades: 1, qty: 300 },
      },
    ])
  })

  it("writes the lines of every bot, two with real money and three on paper, and tells an agent of the main paper bot alone", async () => {
    const desk = deskOf()
    const ticker = "KXBTC15M-FIVE-1"
    const both = { ticker, ts: NOW - HOUR }
    await desk.trade(newRunId(true, NOW), "live", [{ ...both, result: "yes" }])
    await desk.trade(newRunId(true, NOW, "b0000r"), "live", [both])
    await desk.trade(newRunId(false, NOW), "paper", [both])
    await desk.trade(newRunId(false, NOW, "b0000p"), "paper", [both])
    await desk.trade(newRunId(false, NOW, "b0000q"), "paper", [both])
    await desk.look()
    const seen = async (caller: "person" | "agent", bots?: readonly string[]) =>
      (await readTrack(desk.store, desk.viewer, [], caller, bots))
        .map(({ bot, side, live }) => `${side} ${bot ?? "old"} ${live.trades}`)
        .sort()
    expect(await seen("person")).toEqual([
      "paper b0000p 1",
      "paper b0000q 1",
      "paper old 1",
      "real b0000r 1",
      "real old 1",
    ])
    // One of the other paper bots can be in a blind test, so an agent has to name it.
    expect(await seen("agent")).toEqual([
      "paper old 1",
      "real b0000r 1",
      "real old 1",
    ])
    expect(await seen("agent", ["b0000q"])).toEqual(["paper b0000q 1"])
    expect(await seen("person", ["paper"])).toEqual(["paper old 1"])
    // Once more with nothing new: no line is written again.
    expect((await desk.look()).did.written).toEqual([])
  })

  it("counts a line again that was written with another count of the same trades", async () => {
    const desk = deskOf()
    await desk.trade("p9", "paper", [
      { ticker: "KXBTC15M-COUNTED-1", ts: NOW - HOUR, result: "yes" },
    ])
    await desk.look()
    const right = await desk.lines()
    const [name] = (await desk.store.list("strategies/owner/track/")).documents
    const path = name?.name ?? ""
    const saved = new TextDecoder().decode((await desk.store.read(path))?.body)
    await desk.store.write(path, saved.replace('"qty":300', '"qty":600'))
    expect(await desk.lines()).toMatchObject([{ live: { qty: 600 } }])
    expect((await desk.look()).did.written).toEqual(["2026-12"])
    expect(await desk.lines()).toEqual(right)
  })

  it("mends a document that cannot be read", async () => {
    const desk = deskOf()
    await desk.trade("p9", "paper", [
      { ticker: "KXBTC15M-DAMAGED-1", ts: NOW - HOUR, result: "yes" },
    ])
    await desk.look()
    const [name] = (await desk.store.list("strategies/owner/track/")).documents
    await desk.store.write(name?.name ?? "", "{ not json")
    expect(await desk.lines()).toEqual([])
    expect((await desk.look()).did.written).toEqual(["2026-12"])
    expect(await desk.lines()).toHaveLength(1)
  })

  it("says what is missing, and fails when the database does not answer", async () => {
    const desk = deskOf()
    const none = await desk.look({ openDb: () => Promise.resolve(null) })
    expect(none.did.state).toBe("no_database")
    expect(none.missing).toEqual(["database"])
    expect(none.failed).toBeUndefined()
    const memory: DocumentStore = { ...desk.store, kind: "memory" }
    expect((await desk.look({ store: memory })).did.state).toBe(
      "no_file_storage"
    )
    const failed = await desk.look({
      openDb: () => Promise.reject(new Error("The database is asleep.")),
    })
    expect(failed.failed).toContain(
      "The track of the strategies could not be written."
    )
  })

  it("takes the strategies of the code into the store of the Lab, once, and writes down the trades when that fails", async () => {
    const desk = deskOf()
    const ids = STRATEGY_VERSIONS.map(({ id }) => id)
    const taken = { linked: 0, differs: [] }
    for (const added of [ids, []])
      expect((await desk.look()).did.catalog).toEqual({
        ...taken,
        added,
      })

    await desk.trade("p10", "paper", [
      { ticker: "KXBTC15M-CATALOG-1", ts: NOW - HOUR, result: "yes" },
    ])
    takeCatalog.mockRejectedValueOnce(new Error("The store is asleep."))
    const broken = await desk.look()
    expect(broken.failed).toBeUndefined()
    expect(broken.left).toBe(
      "The strategies of the code could not be taken into the Lab. The store is asleep."
    )
    expect(broken.did).toMatchObject({ lines: 1, catalog: null })
  })

  it("says which version is another rule in the store, and does not fail", async () => {
    const desk = deskOf()
    const differs = ["above-98@1 is another rule in the store."]
    takeCatalog.mockResolvedValueOnce({ added: [], linked: 0, differs })
    const report = await desk.look()
    expect(report.failed).toBeUndefined()
    expect(report.left).toBe(differs[0])
  })
})
