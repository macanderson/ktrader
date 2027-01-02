/**
 * The signs that read a running bot, through `runWatch` with a real database and a
 * made-up signal log. In these parts:
 *
 * 1. which rounds they take, and from where
 * 2. what holds a round back
 * 3. what is never read: Bitcoin's 15-minute weeks, deleted runs, what was there before
 * 4. the bots that were made for the list
 * 5. the rounds that were passed in a wait, once it has an end
 * 6. the owner's number, and what he hears of
 * 7. what is broken: the log, the documents, the database, Kalshi
 *
 * What a sign makes of a round is tested in `@ktrader/core/watch/result-sign`.
 */
import type { Ending, Rule } from "@ktrader/core"
import { addBot, putAway } from "@ktrader/core/bots/list"
import { FAVORITES } from "@ktrader/core/rules/favorites"
import { LADDER_ABOVE_98 } from "@ktrader/core/rules/ladder-above-98"
import { versionOf } from "@ktrader/core/strategy/catalog"
import { alarmShare, runLengthFor } from "@ktrader/core/watch/e-detector"
import {
  FALSE_ALARMS_KEY,
  TELLS_DOUBT_KEY,
} from "@ktrader/core/watch/false-alarms"
import type { BotRun, Db, DocumentStore } from "@ktrader/db"
import {
  changeBotList,
  deleteWholeRun,
  saveBotHistory,
  saveSetting,
} from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { openTestDatabase, startOver } from "@ktrader/db/testing/database"
import type { TestDatabase } from "@ktrader/db/testing/database"
import { run as savedRun } from "@ktrader/db/testing/samples"
import type { MarketFilter, MarketRow } from "@ktrader/kalshi/rest"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { readGapSigns } from "../gap-signs"
import { readResultSigns, resultSignDocuments } from "../result-signs"
import type { SavedResultStream } from "../result-signs"
import { readWatchRecords, signTests } from "../sign-tests"
import {
  addSignals,
  closeAt,
  levelTicker,
  OWNER,
  windowTicker,
} from "../testing/bot-log"
import type { Wanted } from "../testing/bot-log"
import { windowSpec } from "../testing/specs"
import { forgetRun, watchStateDocument } from "../watch-state"
import { blobLike } from "./testing/market"
import { clockAt } from "./testing/scores"
import { runWatch } from "./watch"

const MINUTE = 60_000
const DAY = 86_400_000
const ETH = "KXETH15M"
const VERSION = versionOf(FAVORITES)?.id

let test: TestDatabase
let db: Db
let store: DocumentStore
/** How the markets ended, by ticker. One that is not here has no result yet. */
let endings: Map<string, Ending>
/** Markets that Kalshi lists no more: only its archive has them. */
let archived: Set<string>
let asked: string[][]

beforeAll(async () => {
  test = await openTestDatabase()
  db = test.db
  await ensureSchema(db)
})
afterAll(() => test.close())
beforeEach(async () => {
  store = blobLike()
  endings = new Map()
  archived = new Set()
  asked = []
  await startOver(test)
})

const rest = {
  markets({
    tickers = [],
    archive = false,
  }: MarketFilter): Promise<MarketRow[]> {
    asked.push([...tickers])
    const listed = tickers.filter((ticker) => archived.has(ticker) === archive)
    return Promise.resolve(
      listed.map((ticker) => {
        const ending = endings.get(ticker)
        const spec = windowSpec(0, {
          ticker,
          result: typeof ending === "string" ? ending : null,
          ...(typeof ending === "number" ? { payout: ending } : {}),
        })
        const nobody = { bid: null, bidQty: 0, ask: null, askQty: 0 }
        const quote = { ticker, ts: 0, ...nobody, last: null }
        return { spec, quote, volume: 0, openInterest: 0 }
      })
    )
  },
}

/** One run of the job at a moment, with five minutes to go. */
const look = (
  now: number,
  tools: Partial<Parameters<typeof runWatch>[0]["results"]> = {}
) => {
  const clock = clockAt(now)
  return runWatch({
    store,
    clock,
    deadline: now + 5 * MINUTE,
    results: {
      viewer: OWNER,
      openDb: () => Promise.resolve(db),
      rest,
      ...tools,
    },
  })
}

const startRun = (rule: Rule, id = "run-1", changes: Partial<BotRun> = {}) =>
  saveBotHistory(db, OWNER, {
    run: savedRun({
      id,
      plan: { kind: "rule", rule, counted: false, checksum: null },
      endedTs: closeAt(0),
      stopReason: "stopped_by_owner",
      ...changes,
    }),
  })

/** Rounds `from` to `to` of a series, one signal each. Up wins where `wins` says so. */
const rounds = (
  from: number,
  to: number,
  wins: (n: number) => boolean = () => true,
  change: Partial<Wanted> = {},
  series = ETH
): Wanted[] =>
  Array.from({ length: to - from + 1 }, (_, i) => {
    const n = from + i
    const closeTs = closeAt(n)
    const ticker = windowTicker(series, closeTs)
    endings.set(ticker, wins(n) ? "yes" : "no")
    return { ticker, closeTs, ...change }
  })

const streams = async (
  sign: "results" | "odds"
): Promise<SavedResultStream[]> =>
  Object.values((await readResultSigns(store))[sign]?.streams ?? {})
const only = async (sign: "results" | "odds"): Promise<SavedResultStream> => {
  const [one, ...others] = await streams(sign)
  if (!one || others.length > 0) throw new Error("There is not one stream.")
  return one
}
/** Another store with only the documents whose names begin like this. */
async function storeWith(prefix: string): Promise<DocumentStore> {
  const other = blobLike()
  for (const { name } of (await store.list(prefix)).documents) {
    const found = await store.read(name)
    if (found) await other.write(name, found.body)
  }
  return other
}

const goesBy = async () => (await watchStateDocument.load(store)).value

/** Three of four windows are won, as odds of 74% say. */
const holds = (n: number): boolean => n % 4 !== 0

describe("which rounds the signs take", () => {
  it("takes each closed round once, for both signs, and rests until the next one", async () => {
    await startRun(FAVORITES)
    await addSignals(store, rounds(1, 3, holds))
    const report = await look(closeAt(3) + 4 * MINUTE)
    expect(report).toMatchObject({ missing: [], left: null })
    expect(report.failed).toBeUndefined()
    expect(report.did.results).toEqual({ rounds: 6, rang: [] })

    for (const sign of ["results", "odds"] as const) {
      const stream = await only(sign)
      expect(stream).toMatchObject({
        side: "paper",
        series: ETH,
        version: VERSION,
        has: true,
        state: { lastTs: closeAt(3), counted: 3, refused: 0, alarms: 0 },
        runs: ["run-1"],
      })
      expect(stream.rounds.map(({ ts }) => ts)).toEqual([1, 2, 3].map(closeAt))
    }

    // Nothing has closed since: neither the database nor Kalshi is asked.
    const before = await readResultSigns(store)
    asked = []
    const quiet = await look(closeAt(3) + 10 * MINUTE, {
      openDb: () => Promise.reject(new Error("It was woken.")),
    })
    expect(quiet.failed).toBeUndefined()
    expect(quiet.did.results).toBeUndefined()
    expect(asked).toEqual([])
    expect(await readResultSigns(store)).toEqual(before)
  })

  it("comes to the same signs from the whole log at once as round by round", async () => {
    await startRun(FAVORITES)
    for (let n = 1; n <= 12; n++) {
      await addSignals(store, rounds(n, n, holds))
      await look(closeAt(n) + 4 * MINUTE)
    }
    const slow = await readResultSigns(store)
    expect((await only("odds")).state.counted).toBe(12)

    store = await storeWith("bot/")
    await look(closeAt(12) + 4 * MINUTE)
    expect(await readResultSigns(store)).toEqual(slow)
  })

  it("keeps the bots, the strategies and the series apart, whatever series it is", async () => {
    await startRun(FAVORITES)
    await startRun({ ...FAVORITES, maxEntries: 1 }, "run-2")
    // Another size is the same strategy.
    await startRun(
      { ...FAVORITES, size: { kind: "contracts", contracts: 7 } },
      "run-3"
    )
    await addSignals(store, [
      ...rounds(1, 1),
      ...rounds(1, 1, holds, { runId: "run-2" }),
      ...rounds(1, 1, holds, {}, "KXNEW15M"),
      ...rounds(2, 2, holds, { runId: "run-3" }),
    ])
    await addSignals(store, rounds(1, 1), { id: "real", side: "real" })
    await look(closeAt(2) + 4 * MINUTE)
    expect(
      (await streams("results")).map(({ side, series, version, state }) => [
        side,
        series,
        version,
        state.counted,
      ])
    ).toEqual([
      ["real", ETH, VERSION, 1],
      ["paper", ETH, VERSION, 2],
      ["paper", ETH, null, 1],
      ["paper", "KXNEW15M", VERSION, 1],
    ])
  })

  it("takes the strategies of a set each by its own rule, and the levels of an hour as one round", async () => {
    const closeTs = closeAt(4)
    const levels = [88_000, 89_000].map((floor) => levelTicker(closeTs, floor))
    for (const ticker of levels) endings.set(ticker, "yes")
    await startRun(FAVORITES, "set-1", {
      plan: {
        kind: "set",
        legs: [
          {
            id: "a",
            rule: FAVORITES,
            markets: [{ series: ETH, share: 1 }],
          },
          {
            id: "b",
            rule: LADDER_ABOVE_98,
            markets: [{ series: "KXBTCD", share: 1 }],
          },
        ],
      },
    })
    await addSignals(store, [
      ...rounds(4, 4, holds, { runId: "set-1", leg: "a" }),
      ...levels.map((ticker) => ({
        ticker,
        closeTs,
        runId: "set-1",
        leg: "b",
      })),
    ])
    await look(closeTs + 4 * MINUTE)
    const told = async (sign: "results" | "odds") =>
      (await streams(sign)).map(({ series, version, has, state }) => [
        series,
        version,
        has,
        state.counted,
      ])
    const ladder = ["KXBTCD", versionOf(LADDER_ABOVE_98)?.id] as const
    expect(await told("results")).toEqual([
      [ETH, VERSION, true, 1],
      [...ladder, true, 1],
    ])
    // The levels trade on the model's own odds: no sign, and no part of the owner's number.
    expect(await told("odds")).toEqual([
      [ETH, VERSION, true, 1],
      [...ladder, false, 0],
    ])
    expect(await goesBy()).toMatchObject({ resultDetectors: 3 })
    // An hour has fewer rounds a year than a quarter of an hour, and so a nearer line.
    const [windows, hours] = await streams("results")
    if (!windows || !hours) throw new Error("A stream is missing.")
    const years = 3 * 2
    for (const [{ state, rounds: taken }, minutes] of [
      [windows, 15],
      [hours, 60],
    ] as const)
      expect(taken[0]?.share).toBeCloseTo(
        alarmShare(state.detector, runLengthFor(minutes * MINUTE, years)),
        12
      )
  })

  it("names a sign that the rule cannot have, and never feeds it", async () => {
    await startRun({ ...FAVORITES, exit: { ...FAVORITES.exit, target: 10 } })
    await addSignals(store, rounds(1, 2))
    await look(closeAt(2) + 4 * MINUTE)
    expect(await only("results")).toMatchObject({
      has: false,
      state: { lastTs: null, counted: 0, refused: 0 },
    })
    expect((await only("odds")).state.counted).toBe(2)
  })
})

describe("what holds a round back", () => {
  beforeEach(() => startRun(FAVORITES))

  it("waits for a result, and keeps the later rounds of that stream in their order", async () => {
    await addSignals(store, [
      ...rounds(1, 3, holds),
      ...rounds(1, 3, holds, {}, "KXSOL15M"),
    ])
    const late = windowTicker(ETH, closeAt(2))
    endings.delete(late)
    await look(closeAt(3) + 4 * MINUTE)
    const counted = async () =>
      (await streams("odds")).map(({ state }) => state.counted)
    expect(await counted()).toEqual([1, 3])

    endings.set(late, "no")
    await look(closeAt(3) + 34 * MINUTE)
    expect(await counted()).toEqual([3, 3])
  })

  it("counts it as refused a day later, and goes on", async () => {
    await addSignals(store, rounds(1, 2, holds))
    endings.delete(windowTicker(ETH, closeAt(1)))
    await look(closeAt(1) + DAY - 1)
    expect((await only("odds")).state).toMatchObject({ counted: 0, refused: 0 })
    await look(closeAt(1) + DAY)
    for (const sign of ["results", "odds"] as const)
      expect((await only(sign)).state).toMatchObject({ counted: 1, refused: 1 })
  })

  it("has the log read again from the round that waits, and from no earlier line", async () => {
    await addSignals(store, rounds(1, 2, holds))
    await look(closeAt(2) + 4 * MINUTE)
    const place = async () => (await readResultSigns(store)).odds?.read.paper
    const reached = await place()
    // A signal, its fill and the end of its order for each round.
    expect(reached?.seq).toBe(6)
    await addSignals(store, rounds(3, 3, holds))
    endings.delete(windowTicker(ETH, closeAt(3)))
    await look(closeAt(3) + 4 * MINUTE)
    expect(await place()).toEqual(reached)
  })

  it("waits for the end of an order: a fill can still come", async () => {
    await addSignals(store, rounds(1, 1, holds, { isOver: false }))
    await look(closeAt(1) + 4 * MINUTE)
    expect((await only("results")).state.counted).toBe(0)
    await look(closeAt(1) + DAY)
    expect((await only("results")).state.counted).toBe(1)
  })

  it("waits for a run that the database does not have yet, and holds back no other", async () => {
    await addSignals(store, [
      ...rounds(1, 1, holds, { runId: "run-2" }, "KXSOL15M"),
      ...rounds(1, 1, holds),
    ])
    const seen = async () => (await streams("odds")).map(({ series }) => series)
    await look(closeAt(1) + 4 * MINUTE)
    expect(await seen()).toEqual([ETH])
    await startRun(FAVORITES, "run-2")
    await look(closeAt(1) + 34 * MINUTE)
    expect((await seen()).sort()).toEqual([ETH, "KXSOL15M"])
    expect((await streams("odds")).map(({ state }) => state.counted)).toEqual([
      1, 1,
    ])
  })

  it("does not look at a round before its bot has written its last line", async () => {
    await addSignals(store, rounds(1, 1))
    await look(closeAt(1) + MINUTE)
    expect(asked).toEqual([])
    expect(await streams("odds")).toEqual([])
  })
})

describe("what the signs never read", () => {
  it("names Bitcoin's 15-minute windows, reads none of them and asks Kalshi for none", async () => {
    await startRun(FAVORITES)
    await addSignals(store, rounds(1, 3, holds, {}, "KXBTC15M"))
    await look(closeAt(3) + 4 * MINUTE)
    expect(asked).toEqual([])
    for (const sign of ["results", "odds"] as const)
      expect(await only(sign)).toMatchObject({
        series: "KXBTC15M",
        state: { lastTs: null, counted: 0, refused: 0 },
        rounds: [],
      })
    // They are behind it, so the next look has nothing to do.
    await look(closeAt(4), {
      openDb: () => Promise.reject(new Error("It was woken.")),
    })
  })

  it("takes no round that closed before the signs were set", async () => {
    await startRun(FAVORITES)
    await addSignals(store, rounds(-2, 1, holds))
    await look(closeAt(1) + 4 * MINUTE)
    expect(asked).toEqual([[windowTicker(ETH, closeAt(1))]])
    expect((await only("odds")).rounds.map(({ ts }) => ts)).toEqual([
      closeAt(1),
    ])
  })

  it("names no strategy that has given no signal since the signs were set", async () => {
    await startRun(FAVORITES)
    await addSignals(store, [
      ...rounds(-3, -3, holds, {}, "KXBTC15M"),
      ...rounds(-3, 0, holds),
    ])
    const { did } = await look(closeAt(1000))
    expect(did.results).toBeUndefined()
    expect(asked).toEqual([])
    for (const sign of ["results", "odds"] as const)
      expect(await streams(sign)).toEqual([])
    expect(await goesBy()).toBeNull()
    // They are behind it, so the next look has nothing to do.
    await look(closeAt(1001), {
      openDb: () => Promise.reject(new Error("It was woken.")),
    })
  })

  it("leaves out a deleted run, and begins again a stream that had taken it", async () => {
    await startRun(FAVORITES, "run-1")
    await startRun(FAVORITES, "run-2")
    await startRun(FAVORITES, "run-3")
    await addSignals(store, rounds(1, 2, holds))
    await look(closeAt(2) + 4 * MINUTE)
    expect((await only("results")).state.counted).toBe(2)

    await deleteWholeRun(db, OWNER, "run-1")
    await deleteWholeRun(db, OWNER, "run-3")
    await addSignals(store, [
      ...rounds(3, 3, holds, { runId: "run-2" }),
      ...rounds(4, 4, holds, { runId: "run-3" }),
    ])
    await look(closeAt(4) + 4 * MINUTE)
    for (const sign of ["results", "odds"] as const) {
      const { state, rounds: taken, runs } = await only(sign)
      expect(state).toMatchObject({ lastTs: closeAt(3), counted: 1 })
      expect(taken.map(({ ts }) => ts)).toEqual([closeAt(3)])
      expect(runs).toEqual(["run-2"])
    }
  })

  it("leaves a sign failed whose false alarms were of a run that is deleted", async () => {
    await startRun(FAVORITES)
    await addSignals(store, rounds(1, 2, holds))
    await look(closeAt(2) + 4 * MINUTE)
    const rang = [closeAt(1), closeAt(1) + 60 * DAY]
    const judged = rang.map((ts) => ({ ts, count: 40, sum: 5, weight: 40 }))
    const { value } = await resultSignDocuments.results.load(store)
    const [[key, stream] = ["", undefined]] = Object.entries(
      value?.streams ?? {}
    )
    if (!value || !stream) throw new Error("There is no stream.")
    await resultSignDocuments.results.save(store, {
      ...value,
      streams: { [key]: { ...stream, rang, judged } },
    })
    // The run goes from the database alone, as when the store did not answer.
    await deleteWholeRun(db, OWNER, "run-1")
    await startRun(FAVORITES, "run-2")
    const later = 130 * 96
    await addSignals(store, rounds(later, later, holds, { runId: "run-2" }))
    const now = closeAt(later) + 4 * MINUTE
    await look(now)
    expect((await only("results")).rang).toEqual([])
    expect(signTests(await readWatchRecords(store), now).results).toMatchObject(
      { falseAlarms: 2, failedTs: rang[1]! + 57 * DAY }
    )
  })
})

describe("the bots that were made for the list", () => {
  const PAPER = { id: "b00001", side: "paper", name: "Alpha" } as const
  const REAL = { id: "b00002", side: "real", name: "Beta" } as const
  const made = {
    paper: { ...PAPER, series: null, share: null },
    real: { ...REAL, series: ETH, share: 5_000 },
  }
  const list = (bot: (typeof made)["paper" | "real"]) =>
    changeBotList(store, OWNER, (bots) =>
      addBot(bots, { ...bot, version: null, createdTs: closeAt(0) })
    )
  /** By bot, how many rounds a sign has counted. */
  const counted = async (sign: "results" | "odds" = "results") =>
    Object.fromEntries(
      (await streams(sign)).map(({ botId, side, state }) => [
        botId ?? side,
        state.counted,
      ])
    )

  beforeEach(() => startRun(FAVORITES))

  it("each have signs of their own, and the two old bots keep theirs as they were saved", async () => {
    await addSignals(store, rounds(1, 2, holds))
    await look(closeAt(2) + 4 * MINUTE)
    const before = await readResultSigns(store)
    expect(Object.keys(before.odds?.streams ?? {})).toEqual([
      `paper ${ETH} ${(await only("odds")).hash}`,
    ])

    await list(made.paper)
    await list(made.real)
    await addSignals(store, rounds(1, 3, holds), PAPER)
    await addSignals(store, rounds(1, 1, holds), REAL)
    await look(closeAt(3) + 4 * MINUTE)
    for (const sign of ["results", "odds"] as const) {
      expect(await counted(sign)).toEqual({ paper: 2, b00001: 3, b00002: 1 })
      const { [sign]: after } = await readResultSigns(store)
      expect(after).toMatchObject(before[sign] ?? {})
      expect(after?.read).toMatchObject({
        b00001: { seq: 9 },
        b00002: { seq: 3 },
      })
    }
    expect(await goesBy()).toMatchObject({ resultDetectors: 6 })

    // Each goes on from its own line.
    asked = []
    await addSignals(store, rounds(4, 4, holds), PAPER)
    await look(closeAt(4) + 4 * MINUTE)
    expect(asked).toEqual([[windowTicker(ETH, closeAt(4))]])
    expect(await counted()).toEqual({ paper: 2, b00001: 4, b00002: 1 })
  })

  it("are named to the owner when a sign rings", async () => {
    await list(made.real)
    const lost = rounds(1, 40, () => false, { blended: 0.95 })
    await addSignals(store, lost, REAL)
    await look(closeAt(40) + 4 * MINUTE)
    const news = (await goesBy())?.news ?? []
    expect(news.length).toBeGreaterThan(0)
    for (const { id, text } of news) {
      expect(id).toMatch(/^faded-(results|odds)-b00002-KXETH15M-/)
      expect(text).toContain("(the bot Beta with real money, ")
    }
  })

  it("take their rounds with real money first when the time is nearly up", async () => {
    await list(made.paper)
    await list(made.real)
    await addSignals(store, rounds(1, 130, holds), PAPER)
    await addSignals(store, rounds(131, 140, holds, {}, "KXSOL15M"), REAL)
    const now = closeAt(140) + 4 * MINUTE
    const stop = new AbortController()
    await runWatch({
      store,
      clock: clockAt(now),
      deadline: now + 5 * MINUTE,
      signal: stop.signal,
      results: {
        viewer: OWNER,
        openDb: () => Promise.resolve(db),
        rest: {
          markets(filter: MarketFilter, signal?: AbortSignal) {
            if (asked.length === 1) stop.abort()
            signal?.throwIfAborted()
            return rest.markets(filter)
          },
        },
      },
    })
    expect(await counted()).toEqual({ b00002: 10, b00001: 90 })
    expect((await look(now + 30 * MINUTE)).did.state).toBe("up_to_date")
    expect(await counted()).toEqual({ b00002: 10, b00001: 130 })
  })

  it("have no round of a deleted run", async () => {
    await list(made.paper)
    await startRun(FAVORITES, "run-2")
    await addSignals(
      store,
      [...rounds(1, 2, holds), ...rounds(3, 3, holds, { runId: "run-2" })],
      PAPER
    )
    await deleteWholeRun(db, OWNER, "run-1")
    await look(closeAt(3) + 4 * MINUTE)
    expect(await counted()).toEqual({ b00001: 1 })
  })

  it("are read for their last rounds after they were put away, and no more a month later", async () => {
    await list(made.paper)
    await addSignals(store, rounds(1, 1, holds), PAPER)
    await changeBotList(store, OWNER, (bots) =>
      putAway(bots, PAPER.id, closeAt(1))
    )
    await look(closeAt(1) + 4 * MINUTE)
    expect(await counted()).toEqual({ b00001: 1 })
    await addSignals(store, rounds(2, 2, holds), PAPER)
    await look(closeAt(1) + 31 * DAY)
    expect(await counted()).toEqual({ b00001: 1 })
  })

  it("wait while the list is damaged, which the run says, and the two old bots go on", async () => {
    await list(made.paper)
    await store.write(`bot/${OWNER.userId}/bots.json`, "{")
    await addSignals(store, rounds(1, 1, holds))
    await addSignals(store, rounds(1, 1, holds), PAPER)
    const report = await look(closeAt(1) + 4 * MINUTE)
    expect(report.failed).toContain("The list of the bots is damaged.")
    expect(await counted()).toEqual({ paper: 1 })
    // Also when there is no round to take.
    const quiet = await look(closeAt(1) + 34 * MINUTE)
    expect(quiet.failed).toContain("The list of the bots is damaged.")
  })
})

describe("the rounds that were passed while the watch waited with their series", () => {
  const BTC = "KXBTC15M"
  /** The wait ends after the second window, and that is written down later. */
  const waitsUntil = (series: string) => (series === BTC ? closeAt(2) : 0)
  const placesOf = async () => {
    const { results, odds } = await readResultSigns(store)
    return [results, odds].map((one) => [one?.read, one?.waits])
  }

  beforeEach(() => startRun(FAVORITES))

  it("are taken once the wait has an end, as from the first line of the log, and no other round again", async () => {
    // Bitcoin's first window lies after a round of another series.
    await addSignals(store, [
      ...rounds(1, 1, holds),
      ...rounds(1, 3, holds, {}, BTC),
    ])
    await look(closeAt(3) + 4 * MINUTE)
    await addSignals(store, [
      ...rounds(4, 5, holds, {}, BTC),
      ...rounds(4, 4, holds),
    ])
    await look(closeAt(5) + 4 * MINUTE)
    asked = []
    const { did } = await look(closeAt(900), { waitsUntil })
    expect(asked).toEqual([[3, 4, 5].map((n) => windowTicker(BTC, closeAt(n)))])
    expect(did.results).toEqual({ rounds: 6, rang: [] })
    const late = await readResultSigns(store)
    const places = await placesOf()

    // Nothing is left of the wait, so the next look has nothing to do.
    const quiet = await look(closeAt(901), {
      waitsUntil,
      openDb: () => Promise.reject(new Error("It was woken.")),
    })
    expect(quiet.failed).toBeUndefined()

    store = await storeWith("bot/")
    await look(closeAt(900), { waitsUntil })
    expect(await placesOf()).toEqual(places)
    for (const sign of ["results", "odds"] as const) {
      const statesOf = (record: typeof late) =>
        Object.entries(record[sign]?.streams ?? {})
          .map(([key, { state }]) => [key, state] as const)
          .sort(([a], [b]) => a.localeCompare(b))
      expect(statesOf(late)).toEqual(statesOf(await readResultSigns(store)))
      expect(
        (await streams(sign)).map(({ series, state }) => [
          series,
          state.counted,
        ])
      ).toEqual([
        [ETH, 2],
        [BTC, 3],
      ])
    }
  })

  it("are taken from a log that begins with one, and wait again when Kalshi does not answer", async () => {
    await addSignals(store, rounds(3, 4, holds, {}, BTC))
    await look(closeAt(4) + 4 * MINUTE)
    const report = await look(closeAt(900), {
      waitsUntil,
      rest: { markets: () => Promise.reject(new Error("Kalshi is away.")) },
    })
    expect(report.failed).toContain("Kalshi is away.")
    await look(closeAt(900) + 30 * MINUTE, { waitsUntil })
    expect((await only("odds")).state.counted).toBe(2)
  })

  it("still wait for their results once the wait has an end", async () => {
    await addSignals(store, [
      ...rounds(3, 3, holds, {}, BTC),
      ...rounds(3, 4, holds),
    ])
    const late = windowTicker(BTC, closeAt(3))
    endings.delete(late)
    await look(closeAt(4) + 4 * MINUTE)
    await look(closeAt(5) + 4 * MINUTE, { waitsUntil })
    const counted = async () =>
      Object.fromEntries(
        (await streams("odds")).map(({ series, state }) => [
          series,
          state.counted,
        ])
      )
    expect(await counted()).toEqual({ [ETH]: 2, [BTC]: 0 })
    endings.set(late, "yes")
    await look(closeAt(7) + 4 * MINUTE, { waitsUntil })
    expect(await counted()).toEqual({ [ETH]: 2, [BTC]: 1 })
  })

  it("are taken from the new log when the bot has put the old one aside", async () => {
    await addSignals(store, [
      ...rounds(1, 9, holds),
      ...rounds(9, 9, holds, {}, BTC),
    ])
    await look(closeAt(9) + 4 * MINUTE)
    store = await storeWith("watch/")
    await addSignals(store, [
      ...rounds(10, 10, holds, {}, BTC),
      ...rounds(10, 10, holds),
    ])
    await look(closeAt(10) + 4 * MINUTE)
    await look(closeAt(900), { waitsUntil })
    const [, bitcoin] = await streams("odds")
    expect(bitcoin?.rounds.map(({ ts }) => ts)).toEqual([closeAt(10)])
  })
})

describe("the owner's number", () => {
  it("is divided among the streams that are fed, one half of it", async () => {
    await startRun(FAVORITES)
    await addSignals(store, rounds(1, 1))
    await look(closeAt(1) + 4 * MINUTE)
    expect(await goesBy()).toEqual({
      falseAlarmsAYear: 1,
      tellsDoubt: false,
      resultDetectors: 2,
      news: [],
    })

    await saveSetting(
      db,
      OWNER,
      FALSE_ALARMS_KEY,
      "every_three_months",
      closeAt(1)
    )
    await addSignals(store, rounds(2, 2))
    await look(closeAt(2) + 4 * MINUTE)
    const { state, rounds: taken } = await only("odds")
    expect(await goesBy()).toMatchObject({
      falseAlarmsAYear: 4,
      resultDetectors: 2,
    })
    expect(taken.at(-1)?.share).toBeCloseTo(
      alarmShare(state.detector, runLengthFor(15 * MINUTE, 2 / (4 / 2))),
      12
    )
  })

  it("counts a strategy in every run of the month, also when none of its orders bought anything", async () => {
    await startRun(FAVORITES)
    await addSignals(store, rounds(1, 1, holds, { paid: null }))
    await look(closeAt(1) + 4 * MINUTE)
    expect((await only("results")).state.lastTs).toBeNull()
    expect(await goesBy()).toMatchObject({ resultDetectors: 2 })
    await addSignals(store, rounds(2, 2, holds, {}, "KXSOL15M"))
    await look(closeAt(2) + 4 * MINUTE)
    expect(await goesBy()).toMatchObject({ resultDetectors: 4 })
  })

  it("no longer counts a stream that has had no round for a month", async () => {
    await startRun(FAVORITES)
    await addSignals(store, rounds(1, 1))
    await look(closeAt(1) + 4 * MINUTE)
    const later = 31 * 96
    await addSignals(store, rounds(later, later, holds, {}, "KXSOL15M"))
    await look(closeAt(later) + 4 * MINUTE)
    expect(await goesBy()).toMatchObject({ resultDetectors: 2 })

    // The same when the whole log is read again.
    store = await storeWith("bot/")
    await look(closeAt(later) + 4 * MINUTE)
    expect(await goesBy()).toMatchObject({ resultDetectors: 2 })
  })

  it("tells of a sign that rings once the odds no longer hold, and of a doubt only when he wants it", async () => {
    await startRun(FAVORITES)
    // The rule says 95% and pays 71 cents. Every window is lost.
    await addSignals(
      store,
      rounds(1, 40, () => false, { blended: 0.95 })
    )
    const now = closeAt(40) + 4 * MINUTE
    const { did } = await look(now)
    const { rang, doubted, state } = await only("odds")
    expect(state.alarms).toBeGreaterThan(0)
    expect(rang).toHaveLength(state.alarms)
    expect(doubted[0]).toBeLessThan(rang[0] ?? 0)
    expect(did.results?.rang).toContainEqual({
      sign: "odds",
      stream: Object.keys(
        (await readResultSigns(store)).odds?.streams ?? {}
      )[0],
      ts: rang[0],
    })

    const news = (await goesBy())?.news ?? []
    const alarms = [...(await only("results")).rang, ...rang]
    expect(news.map(({ ts }) => ts).sort()).toEqual(alarms.sort())
    for (const { id, text } of news) {
      expect(id).toMatch(/^faded-(results|odds)-paper-KXETH15M-[A-Za-z0-9-]+$/)
      expect(text).toContain("Ethereum's 15-minute windows")
      expect(text).toContain("it stops nothing")
    }

    await saveSetting(db, OWNER, TELLS_DOUBT_KEY, true, now)
    await addSignals(store, rounds(41, 41))
    await look(closeAt(41) + 4 * MINUTE)
    const more = (await goesBy())?.news ?? []
    expect(more.length).toBeGreaterThan(news.length)
    expect(more.some(({ id }) => id.startsWith("doubt-odds-"))).toBe(true)
    // What was news before still has the same name, so nobody hears of it twice.
    const ids = more.map(({ id }) => id)
    expect(news.every(({ id }) => ids.includes(id))).toBe(true)
  })
})

it("judges an alarm by the rounds after it, and begins again with the stream", async () => {
  await startRun(FAVORITES)
  await addSignals(
    store,
    rounds(1, 40, () => false, { blended: 0.95 })
  )
  await look(closeAt(40) + 4 * MINUTE)
  const { rang, judged } = await only("odds")
  expect(rang.length).toBeGreaterThan(0)
  expect(judged?.map(({ ts }) => ts)).toEqual(rang)
  const [lost] = judged ?? []
  const atRound = rounds(1, 40).findIndex(({ closeTs }) => closeTs === rang[0])
  expect(lost?.count).toBe(40 - atRound - 1)
  // Every window was lost, so the results lie on the side of the price.
  expect(lost?.sum).toBeGreaterThan(0)

  await addSignals(
    store,
    rounds(41, 60, () => true, { blended: 0.95 })
  )
  await look(closeAt(60) + 4 * MINUTE)
  const won = (await only("odds")).judged?.[0]
  expect(won?.count).toBe((lost?.count ?? 0) + 20)
  expect(won?.sum).toBeLessThan(lost?.sum ?? 0)

  await deleteWholeRun(db, OWNER, "run-1")
  await forgetRun(store, "run-1", closeAt(61))
  expect((await only("odds")).judged).toBeUndefined()
})

describe("what is broken", () => {
  it("reads a new log from its first line, and takes no round twice", async () => {
    await startRun(FAVORITES)
    await addSignals(store, rounds(1, 3, holds))
    await look(closeAt(3) + 4 * MINUTE)
    store = await storeWith("watch/")
    await addSignals(store, rounds(3, 4, holds))
    await look(closeAt(4) + 4 * MINUTE)
    expect((await only("odds")).state).toMatchObject({
      lastTs: closeAt(4),
      counted: 4,
    })
  })

  it("makes lost documents again from the log, also of markets that only Kalshi's archive has", async () => {
    await startRun(FAVORITES)
    await addSignals(
      store,
      rounds(1, 40, () => false, { blended: 0.95 })
    )
    await look(closeAt(40) + 4 * MINUTE)
    const before = await readResultSigns(store)
    expect((await only("odds")).state.alarms).toBeGreaterThan(0)

    store = await storeWith("bot/")
    for (let n = 1; n <= 30; n++) archived.add(windowTicker(ETH, closeAt(n)))
    await look(closeAt(40) + 60 * DAY)
    for (const sign of ["results", "odds"] as const) {
      const { state, rang } = await only(sign)
      expect(state).toMatchObject({ counted: 40, refused: 0 })
      expect(rang).toEqual(Object.values(before[sign]?.streams ?? {})[0]?.rang)
    }
  })

  it("keeps what a long log gave when the time is up, and carries on from there", async () => {
    await startRun(FAVORITES)
    await addSignals(store, rounds(1, 130, holds))
    const now = closeAt(130) + 4 * MINUTE
    const stop = new AbortController()
    const slow = {
      markets(filter: MarketFilter, signal?: AbortSignal) {
        if (asked.length === 1) stop.abort()
        signal?.throwIfAborted()
        return rest.markets(filter)
      },
    }
    const report = await runWatch({
      store,
      clock: clockAt(now),
      deadline: now + 5 * MINUTE,
      signal: stop.signal,
      results: { viewer: OWNER, openDb: () => Promise.resolve(db), rest: slow },
    })
    expect(report.did).toMatchObject({ state: "behind", problem: null })
    expect(report.left).toContain("The next run carries on.")
    expect((await only("odds")).state.counted).toBe(100)

    asked = []
    expect((await look(now + 30 * MINUTE)).did.state).toBe("up_to_date")
    expect(asked.flat()).toHaveLength(30)
    expect((await only("odds")).state.counted).toBe(130)
  })

  it("takes nothing while Kalshi does not answer, says so, and carries on later", async () => {
    await startRun(FAVORITES)
    await addSignals(store, rounds(1, 1))
    const report = await look(closeAt(1) + 4 * MINUTE, {
      rest: { markets: () => Promise.reject(new Error("Kalshi is away.")) },
    })
    expect(report.failed).toContain("the bots' results: Kalshi is away.")
    expect(await streams("odds")).toEqual([])
    await look(closeAt(1) + 34 * MINUTE)
    expect((await only("odds")).state.counted).toBe(1)
  })

  it("says that there is no database, and that is no failure of the run", async () => {
    await addSignals(store, rounds(1, 1))
    const report = await look(closeAt(1) + 4 * MINUTE, {
      openDb: () => Promise.resolve(null),
    })
    expect(report.failed).toBeUndefined()
    expect(report.missing).toEqual(["database"])
    expect(report.left).toContain("were not fed")
    expect(await streams("odds")).toEqual([])
  })

  it("feeds the gap signs all the same, by the number that was read last", async () => {
    const { saveDays, steady } = await import("../testing/gap-days")
    await saveSetting(
      db,
      OWNER,
      FALSE_ALARMS_KEY,
      "every_two_years",
      closeAt(0)
    )
    await startRun(FAVORITES)
    await addSignals(store, rounds(1, 1))
    await look(closeAt(1) + 4 * MINUTE)
    await addSignals(store, rounds(2, 2))
    await saveDays(store, "eth-15m", steady(8))
    const report = await look(closeAt(2) + 4 * MINUTE, {
      openDb: () => Promise.reject(new Error("The database is away.")),
    })
    expect(report.failed).toContain("The database is away.")
    expect(report.did.days).toEqual({ "eth-15m": 8 })
    expect(Object.keys((await readGapSigns(store))?.signs ?? {})).toEqual([
      "eth-15m",
    ])
    expect(await goesBy()).toMatchObject({ falseAlarmsAYear: 0.5 })
  })
})
