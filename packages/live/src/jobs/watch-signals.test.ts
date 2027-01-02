/**
 * The sign that counts a strategy's signals a day, with a real database and a made-up signal
 * log: what a day counts, which days are refused, what begins again, and how its alarms
 * are judged. Days are numbered from the first one that counts, 3 January 2027.
 */
import type { BotPlan, SignalLine } from "@ktrader/core"
import { DEFAULT_LIMITS, planFor } from "@ktrader/core/bot"
import { FAVORITES } from "@ktrader/core/rules/favorites"
import type { Db, DocumentStore } from "@ktrader/db"
import { deleteWholeRun, saveBotHistory } from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { openTestDatabase, startOver } from "@ktrader/db/testing/database"
import type { TestDatabase } from "@ktrader/db/testing/database"
import { run as savedRun } from "@ktrader/db/testing/samples"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { gapSignsDocument, gapSignsOf, startSavedGapSign } from "../gap-signs"
import type { GapSignLine, GapSignsRecord } from "../gap-signs"
import {
  readSignalDays,
  SIGNAL_DAYS_FROM,
  signalDaysDocument,
} from "../signal-days"
import type { SavedSignalDays } from "../signal-days"
import { readWatchRecords, signTests } from "../sign-tests"
import {
  addLines,
  addSignals,
  levelTicker,
  OWNER,
  windowTicker,
} from "../testing/bot-log"
import { onTrial } from "../trial-sign-standing"
import { forgetRun, watchNews } from "../watch-state"
import { blobLike } from "./testing/market"
import { clockAt } from "./testing/scores"
import { runWatch } from "./watch"
import { feedSignalDays } from "./watch-signals"

const MINUTE = 60_000
const QUARTER = 15 * MINUTE
const DAY = 86_400_000
const FIRST = SIGNAL_DAYS_FROM / DAY
const ETH = "KXETH15M"
const YEARS = 8
/** As they are set, but that they began before the first day that counts. Bitcoin's waits. */
const PLANS = gapSignsOf(
  (series) => (series === "KXBTC15M" ? null : 0),
  YEARS
).filter(({ coin }) => coin === "ETH" || coin === "BTC")

let test: TestDatabase
let db: Db
let store: DocumentStore
beforeAll(async () => {
  test = await openTestDatabase()
  db = test.db
  await ensureSchema(db)
})
afterAll(() => test.close())
beforeEach(async () => {
  store = blobLike()
  await startOver(test)
  await startRun("run-1")
})

/** A strategy for each of these series, all with the same rule. A leg is named by its series. */
const planOn = (...series: readonly string[]): BotPlan => ({
  kind: "set",
  legs: series.map((one) => ({
    id: legOf(one),
    rule: FAVORITES,
    markets: [{ series: one, share: 1 }],
  })),
})
const legOf = (series: string): string => series.slice(2, 5).toLowerCase()

const startRun = (id: string, plan: BotPlan = planOn(ETH, "KXBTC15M")) =>
  saveBotHistory(db, OWNER, {
    run: savedRun({
      id,
      plan,
      endedTs: SIGNAL_DAYS_FROM,
      stopReason: "stopped_by_owner",
    }),
  })

/** The moment so many minutes into a day. */
const at = (day: number, minutes = 0): number =>
  SIGNAL_DAYS_FROM + day * DAY + minutes * MINUTE

const begins = (ts: number, runId = "run-1"): SignalLine => ({
  ...{ kind: "run", ts, runId, mode: "paper", limits: DEFAULT_LIMITS },
  rule: { checksum: "r1-0f3a9c2d41b7e85c6a1d9e04b3f7", counted: false },
})
const ends = (ts: number, runId = "run-1"): SignalLine => ({
  ...{ kind: "stop", ts, runId, reason: "stopped_by_owner", note: "" },
})

/** One signal in each of the first `n` windows of a day, which the limits refused. */
const windows = (day: number, n: number, runId = "run-1", series = ETH) =>
  Array.from({ length: n }, (_, window) => {
    const closeTs = at(day) + (window + 1) * QUARTER
    const ticker = windowTicker(series, closeTs)
    return { ticker, closeTs, runId, leg: legOf(series), isRefused: true }
  })

/** A gap sign that has taken every day up to this one, for each dataset. */
const gapsOf = (day: number, ...datasets: string[]): GapSignsRecord => {
  const sign = gapsThrough(day).signs["eth-15m"]!
  return { signs: Object.fromEntries(datasets.map((one) => [one, sign])) }
}

/** The gap sign of Ethereum's windows once it has taken every day up to this one. `kindOf` is null for a day without a reading. */
const gapsThrough = (
  day: number,
  kindOf: (day: number) => GapSignLine["kind"] = () => "quiet"
): GapSignsRecord => {
  const sign = startSavedGapSign()
  const lines = Array.from({ length: day + 1 }, (_, one): GapSignLine => ({
    ...{ place: FIRST + one, markets: 96, gaps: 900, spread: 0.1 },
    ...{ move: 0.001, kind: kindOf(one), outcome: "counted", high: 0.5 },
    ...{ level: 1, share: 0, alarm: false },
  }))
  return {
    signs: {
      "eth-15m": {
        ...sign,
        state: { ...sign.state, lastPlace: FIRST + day },
        lines,
      },
    },
  }
}

const feed = (day: number, gaps = gapsThrough(day), plans = PLANS) =>
  feedSignalDays({
    ...{ store, db, gaps, viewer: OWNER, plans, years: YEARS },
    now: at(day + 1, 60),
  })
const streams = async (): Promise<SavedSignalDays[]> =>
  Object.values((await readSignalDays(store))?.streams ?? {})
/** What each day came to: the count of its windows, or null for a day that was refused. */
const counts = async (): Promise<(number | null)[]> => {
  const [stream] = await streams()
  const { past = [], lastPlace } = stream?.sign ?? {}
  return Array.from(
    { length: (lastPlace ?? FIRST - 1) - FIRST + 1 },
    (_, day) => past.find(({ place }) => place === FIRST + day)?.value ?? null
  )
}

describe("what a day counts", () => {
  it("is in how many windows that opened on it the rule wanted to buy, and nothing that is not its", async () => {
    await addLines(store, [begins(at(-1))])
    await addSignals(store, [
      // From before the first day, and in the window that closes at its midnight.
      ...windows(-1, 96),
      ...windows(0, 3),
      // The same window twice is one.
      ...windows(0, 1),
      ...windows(0, 5, "run-1", "KXBTC15M"),
      {
        ...{ ticker: levelTicker(at(0, 60), 90_000), closeTs: at(0, 60) },
        leg: legOf(ETH),
      },
      // The last window of the day closes at the next midnight.
      { ...windows(0, 96)[95]!, isRefused: false },
      ...windows(1, 2),
    ])
    await feed(2)
    expect(await counts()).toEqual([4, 2, 0])
    const [stream, ...others] = await streams()
    expect(others).toEqual([])
    expect(stream).toMatchObject({
      series: ETH,
      side: "paper",
      runs: ["run-1"],
    })
  })

  it("is the same day by day as in one go, whatever line the log is read from", async () => {
    await addLines(store, [begins(at(0))])
    for (let day = 0; day < 6; day++) {
      await addSignals(store, windows(day, day % 4))
      await feed(day)
    }
    const slow = await readSignalDays(store)
    expect(await counts()).toEqual([null, 1, 2, 3, 0, 1])
    await store.write("watch/signal-days.json", "{")
    await feed(5)
    expect(await readSignalDays(store)).toEqual(slow)
    // Nothing is left: the log is not read.
    await feed(5)
    expect(await readSignalDays(store)).toEqual(slow)
  })
})

describe("a day that is refused", () => {
  it("is one on which the rule was off for more than half an hour, by the lines of the runs", async () => {
    await startRun("run-2")
    await addLines(store, [begins(at(0))])
    await addSignals(store, windows(0, 4))
    await addLines(store, [
      ends(at(1, 600)),
      begins(at(1, 630), "run-2"),
      ends(at(2, 600), "run-2"),
    ])
    await feed(2)
    await addLines(store, [begins(at(3, 0))])
    await addSignals(store, windows(3, 2))
    await feed(3)
    expect(await counts()).toEqual([4, 0, null, 2])
  })

  it("is one that the gap sign gave no kind", async () => {
    await addLines(store, [begins(at(0))])
    await addSignals(store, [...windows(0, 4), ...windows(1, 4)])
    await feed(
      2,
      gapsThrough(2, (day) => (day === 1 ? null : "wild"))
    )
    expect(await counts()).toEqual([4, null, 0])
  })

  it("is one on which the rule ran on another series alone, also by the series that a single rule trades", async () => {
    const SOL = "KXSOL15M"
    await startRun("both", planOn(ETH, SOL))
    await startRun("one", planOn(SOL))
    // A plan with one rule trades Bitcoin's windows.
    await startRun("single", planFor(FAVORITES))
    await addLines(store, [begins(at(0), "both")])
    for (let day = 0; day < 75; day++)
      await addSignals(store, [
        ...windows(day, 8 + (day % 5), "both", ETH),
        ...windows(day, 8 + (day % 5), "both", SOL),
      ])
    await addLines(store, [ends(at(75), "both"), begins(at(75), "one")])
    for (let day = 75; day < 100; day++)
      await addSignals(store, windows(day, 8 + (day % 5), "one", SOL))
    await addLines(store, [ends(at(100), "one"), begins(at(100), "single")])
    const plans = gapSignsOf(
      (series) => (series === "KXBTC15M" ? null : 0),
      YEARS
    ).filter(({ coin }) => coin === "ETH" || coin === "SOL")
    await feed(139, gapsOf(139, "eth-15m", "sol-15m"), plans)
    const all = await streams()
    const of = (series: string) => all.find((one) => one.series === series)
    expect(of(ETH)).toMatchObject({ lastSeen: FIRST + 74, alarms: [] })
    // It takes no more days 30 days after the last one.
    expect(of(ETH)?.sign).toMatchObject({
      ...{ counted: 75 - 56, refused: 30, lastPlace: FIRST + 104 },
    })
    expect(of(SOL)).toMatchObject({ lastSeen: FIRST + 99, alarms: [] })
    expect(of(SOL)?.sign).toMatchObject({ counted: 100 - 56, refused: 30 })
    const { signalDays } = onTrial(null, await readSignalDays(store), plans, 8)
    expect(signalDays.map(({ stage }) => stage)).toEqual(["idle", "idle"])
  })

  it("does not come before every gap sign that has begun has taken it", async () => {
    await addLines(store, [begins(at(0))])
    await addSignals(store, windows(0, 4))
    await feed(0, { signs: {} })
    expect(await readSignalDays(store)).toBeNull()
  })

  it("no longer comes once the rule has not run for a month", async () => {
    await addLines(store, [begins(at(0))])
    await addSignals(store, windows(0, 4))
    await addLines(store, [ends(at(1))])
    await feed(60)
    const [stream] = await streams()
    expect(stream?.sign.lastPlace).toBe(FIRST + 30)
    const { signalDays } = onTrial(null, await readSignalDays(store), PLANS, 8)
    expect(signalDays[0]?.stage).toBe("idle")
  })
})

describe("its alarms", () => {
  /** A strategy that finds about ten windows a day, and from day 100 on `later`. */
  const live = async (later: (day: number) => number): Promise<void> => {
    await addLines(store, [begins(at(0))])
    await addSignals(
      store,
      Array.from({ length: 175 }, (_, day) =>
        windows(day, day < 100 ? 8 + ((day * 7) % 5) : later(day))
      ).flat()
    )
    await feed(174)
  }
  const now = at(175)

  it("come when the strategy finds fewer chances, and are right when those stay away", async () => {
    await live(() => 1)
    const [stream] = await streams()
    const [alarm, ...others] = stream?.alarms ?? []
    expect(others).toEqual([])
    expect(alarm?.place).toBeGreaterThan(FIRST + 100)
    expect(alarm?.before).toBeGreaterThan(8)
    expect(alarm?.verdict).toBe("right")
    const records = await readWatchRecords(store)
    expect(signTests(records, now).signals).toMatchObject({
      rightAlarms: 1,
      falseAlarms: 0,
    })
    // It counts for nothing yet.
    expect(watchNews(records, true, now)).toEqual([])
  })

  it("are false when the chances come back", async () => {
    await live((day) => (day < 118 ? 1 : 10))
    const [stream] = await streams()
    expect(stream?.alarms.map(({ verdict }) => verdict)).toEqual(["false"])
  })

  it("do not come while it finds as many as before", async () => {
    await live((day) => 8 + ((day * 3) % 5))
    const [stream] = await streams()
    expect(stream?.alarms).toEqual([])
    expect(stream?.sign.counted).toBe(175 - 56)
  })

  it("are shown with the way to the next one and never with a count of a day", async () => {
    await live(() => 1)
    const { signalDays } = onTrial(
      null,
      await readSignalDays(store),
      PLANS,
      YEARS
    )
    expect(signalDays).toEqual([
      {
        stream: Object.keys((await readSignalDays(store))?.streams ?? {})[0],
        bot: "paper",
        botName: "the paper bot",
        strategy: expect.any(String) as string,
        version: expect.any(String) as string,
        series: ETH,
        contracts: "Ethereum's 15-minute windows",
        stage: "watching",
        pastFilled: null,
        wayToAlarm: expect.any(Number) as number,
        inDoubt: expect.any(Boolean) as boolean,
        daysCounted: 175 - 56,
        daysRefused: 0,
        lastDay: new Date(at(174)).toISOString().slice(0, 10),
        rangOn: [expect.any(String) as string],
      },
    ])
  })
})

it("stays failed when a run that one of its false alarms came from is deleted", async () => {
  await addLines(store, [begins(at(0))])
  await addSignals(store, windows(0, 4))
  await feed(0)
  const { value } = await signalDaysDocument.load(store)
  const [[key, stream] = ["", undefined]] = Object.entries(value?.streams ?? {})
  if (!value || !stream) throw new Error("There is no stream.")
  const falseOn = (day: number) => ({
    ...{ place: FIRST + day, before: 10, verdict: "false" as const },
  })
  await signalDaysDocument.save(store, {
    ...value,
    streams: {
      [key]: { ...stream, alarms: [falseOn(60), falseOn(120)] },
    },
  })
  const failed = async () =>
    signTests(await readWatchRecords(store), at(200)).signals
  const before = await failed()
  expect(before.failedTs).toBe(at(120 + 57))
  await deleteWholeRun(db, OWNER, "run-1")
  // The job finds it in the list of the deleted runs.
  await feedSignalDays({
    ...{ store, db, viewer: OWNER, plans: PLANS, years: YEARS },
    ...{ gaps: gapsThrough(1), now: at(200) },
  })
  expect((await streams())[0]?.alarms).toEqual([])
  expect(await failed()).toEqual(before)
})

it("begins again when a run that is in it is deleted, and takes no day twice", async () => {
  await startRun("run-2")
  await addLines(store, [begins(at(0))])
  await addSignals(store, windows(0, 4))
  await addLines(store, [ends(at(1)), begins(at(1), "run-2")])
  await addSignals(store, windows(1, 5, "run-2"))
  await feed(1)
  expect(await counts()).toEqual([4, 5])
  await deleteWholeRun(db, OWNER, "run-1")
  await forgetRun(store, "run-1", at(2))
  expect((await streams())[0]?.sign).toMatchObject({
    past: [],
    lastPlace: FIRST + 1,
  })
  await feed(2)
  expect(await counts()).toEqual([null, null, 0])
})

it("is fed by the watch job after the gap signs, also when no round has closed since", async () => {
  await addLines(store, [begins(at(0))])
  await addSignals(store, windows(0, 4))
  await gapSignsDocument.save(store, gapsThrough(0))
  const look = (openDb: () => Promise<Db | null>) =>
    runWatch({
      ...{ store, clock: clockAt(at(2)), deadline: at(2, 5) },
      signs: PLANS,
      results: {
        ...{ viewer: OWNER, openDb },
        rest: { markets: () => Promise.resolve([]) },
        waitsUntil: () => null,
      },
    })
  await look(() => Promise.resolve(null))
  expect(await readSignalDays(store)).toBeNull()
  await look(() => Promise.resolve(db))
  expect(await counts()).toEqual([4])
})
