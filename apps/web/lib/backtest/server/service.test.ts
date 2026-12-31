import type { BacktestStats, Rule } from "@ktrader/core"
import { BOT_REACTION, DEFAULT_LIMITS, defaultPlan } from "@ktrader/core"
import { LADDER_ABOVE_98 } from "@ktrader/core/rules/ladder-above-98"
import { ruleHash } from "@ktrader/core/rules/schema"
import { summarize } from "@ktrader/core/sim/stats"
import { ruleWith } from "@ktrader/core/sim/testing"
import { bitcoinDays } from "@ktrader/core/testing/bitcoin-days"
import type { Db, DocumentStore, Viewer } from "@ktrader/db"
import {
  addToEarlierDataset,
  commitRule,
  deleteWholeRun,
  listTrials,
  loadDataset,
  memoryStore,
  publishDataset,
  recordTrial,
  saveBotHistory,
  saveRule,
  saveShard,
} from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { openTestDatabase } from "@ktrader/db/testing/database"
import type { TestDatabase } from "@ktrader/db/testing/database"
import { LEAST_LOOKS, looksDocument } from "@ktrader/live/book-offers"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import type { RunTicket, StartRequest } from "../api"
import {
  publishSample,
  SAMPLE_DATASET,
  sampleDays,
  sampleStore,
} from "../testing"
import { lockSteps } from "../settings"
import { readRecord, recordName } from "./record"
import type { Answer, BacktestTools } from "./service"
import {
  commit,
  finishRun,
  LOOK_MS,
  opensAt,
  readDay,
  readSetup,
  startRun,
} from "./service"

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const WEEK = 7 * DAY
const YEAR = 365 * DAY

/** A Monday at midnight UTC. */
const FIRST_DAY = Date.UTC(2026, 9, 5)
/** Twelve days: seven open, then five locked. */
const DAYS = 12
const LOCKED_FROM = FIRST_DAY + WEEK
const LAST_DAY = FIRST_DAY + DAYS * DAY
/** A Wednesday afternoon, after the data ends. */
const NOW = Date.UTC(2026, 9, 21, 15)

const owner: Viewer = { userId: "owner", role: "owner" }
const member: Viewer = { userId: "someone", role: "member" }

let test: TestDatabase
let db: Db
beforeAll(async () => {
  test = await openTestDatabase()
  db = test.db
  await ensureSchema(db)
})
afterAll(() => test.close())
beforeEach(() => test.postgres.exec("delete from ktrader.users"))

interface Desk extends BacktestTools {
  /** Moves the server's clock. */
  clock: { now: number }
}

async function desk(changes: Partial<BacktestTools> = {}): Promise<Desk> {
  const store = sampleStore()
  await publishSample(
    store,
    sampleDays({ firstDay: FIRST_DAY, days: DAYS, perDay: 4 }),
    LOCKED_FROM
  )
  const clock = { now: NOW }
  let ids = 0
  return {
    store,
    database: () => Promise.resolve(db),
    viewer: owner,
    now: () => clock.now,
    newId: () => `run-${++ids}`,
    clock,
    ...changes,
  }
}

const RULE = ruleWith()
const OTHER_RULE = ruleWith({ entry: { kind: "always", side: "no" } })

const openStart = (changes: Partial<StartRequest> = {}): unknown => ({
  datasetId: SAMPLE_DATASET,
  locked: false,
  rule: RULE,
  reaction: BOT_REACTION,
  from: FIRST_DAY,
  to: LAST_DAY,
  ...changes,
})
const lockedStart = (ruleId: string): unknown => ({
  datasetId: SAMPLE_DATASET,
  locked: true,
  ruleId,
  reaction: BOT_REACTION,
})

function ticketOf(answer: Answer<RunTicket>): RunTicket {
  if (!answer.ok) throw new Error(`refused: ${answer.refusal.error}`)
  return answer.value
}
const reasonOf = (answer: Answer<unknown>): string =>
  answer.ok ? "ok" : answer.refusal.reason

const STATS: BacktestStats = { ...summarize([]), trades: 3, days: 2, net: 12.5 }
const result = (stats = STATS): unknown => ({
  datasetId: SAMPLE_DATASET,
  end: { kind: "result", stats, verdict: "too_few" },
})

/** Runs a rule on the open days and reports a result, as its page would. */
async function tryOnOpenDays(tools: BacktestTools, rule: Rule): Promise<void> {
  const { run } = ticketOf(await startRun(tools, openStart({ rule })))
  expect((await finishRun(tools, run.id, result())).ok).toBe(true)
}

/** A rule that is saved, committed and has shown a result on the open days. */
async function committed(tools: BacktestTools, rule = RULE): Promise<string> {
  const saved = await commit(tools, { name: "Always yes", rule })
  if (!saved.ok) throw new Error(saved.refusal.error)
  await tryOnOpenDays(tools, rule)
  return saved.value.rule.id
}

const lockedDay = async (tools: BacktestTools): Promise<string> => {
  const { datasets } = await readSetup(tools)
  const day = datasets[0]?.days.find(({ locked }) => locked)
  if (!day) throw new Error("no locked day")
  return day.name
}

describe("readSetup", () => {
  it("says what is missing when nothing is connected, and throws nothing", async () => {
    const tools = await desk({
      store: memoryStore(),
      database: () => Promise.resolve(null),
    })
    expect(await readSetup(tools)).toEqual({
      missing: ["file_storage", "database"],
      problems: [],
      datasets: [],
      rules: [],
      gone: [],
    })
  })

  it("says so when the database or the file storage does not answer", async () => {
    const down = (): Promise<never> => Promise.reject(new Error("down"))
    const broken: DocumentStore = {
      ...sampleStore(),
      list: down,
      read: down,
    }
    const tools = await desk({ database: down })
    const setup = await readSetup({ ...tools, store: broken })
    expect(setup.missing).toEqual([])
    expect(setup.datasets).toEqual([])
    expect(setup.problems).toHaveLength(2)
    expect(setup.problems.join(" ")).toMatch(/file storage.*database/)
  })

  it("lists every day and marks the ones after the lock", async () => {
    const tools = await desk()
    const { datasets, missing, problems } = await readSetup(tools)
    expect({ missing, problems }).toEqual({ missing: [], problems: [] })
    expect(datasets).toHaveLength(1)
    const [dataset] = datasets
    expect(dataset?.info).toMatchObject({
      id: SAMPLE_DATASET,
      lockedFrom: LOCKED_FROM,
      markets: DAYS * 4,
    })
    expect(dataset?.days.map(({ day }) => day)).toEqual([
      "2026-10-05",
      "2026-10-06",
      "2026-10-07",
      "2026-10-08",
      "2026-10-09",
      "2026-10-10",
      "2026-10-11",
      "2026-10-12",
      "2026-10-13",
      "2026-10-14",
      "2026-10-15",
      "2026-10-16",
    ])
    expect(dataset?.days.map(({ locked }) => locked)).toEqual([
      ...Array.from({ length: 7 }, () => false),
      ...Array.from({ length: 5 }, () => true),
    ])
    expect(dataset).toMatchObject({ tries: 0, runs: [], looks: [], tested: [] })
  })

  it("names the Monday on which the oldest locked week opens", () => {
    // The history job keeps the newest four weeks locked, counted from this week's Monday.
    expect(opensAt(LOCKED_FROM)).toBe(LOCKED_FROM + 5 * WEEK)
    // A lock that began in the middle of a week moves on with a Monday as well.
    expect(opensAt(LOCKED_FROM + 2 * DAY + 5)).toBe(LOCKED_FROM + 5 * WEEK)
    expect(opensAt(LOCKED_FROM - 1)).toBe(LOCKED_FROM + 4 * WEEK)
  })
})

describe("the days from before the dataset began", () => {
  const EARLIER = 30
  /** Adds thirty days before the first one. The dataset has seven open days of its own. */
  async function withEarlierDays(tools: BacktestTools): Promise<void> {
    const manifest = await loadDataset(tools.store, SAMPLE_DATASET)
    if (!manifest) throw new Error("no dataset")
    const firstDay = FIRST_DAY - EARLIER * DAY
    const shards = []
    for (const day of sampleDays({ firstDay, days: EARLIER, perDay: 4 }))
      shards.push(await saveShard(tools.store, SAMPLE_DATASET, day))
    await addToEarlierDataset(
      tools.store,
      manifest.info,
      shards,
      [],
      (a, b) => a.to === b.to
    )
  }

  it("are open days, and a run can cover them all", async () => {
    const tools = await desk()
    await withEarlierDays(tools)
    const { datasets } = await readSetup(tools)
    const days = datasets[0]?.days ?? []
    expect(datasets[0]).toMatchObject({
      isComplete: false,
      info: { markets: (EARLIER + DAYS) * 4 },
    })
    expect(days[0]).toMatchObject({ day: "2026-09-05", locked: false })
    expect(days.filter(({ locked }) => locked)).toHaveLength(5)

    const from = FIRST_DAY - EARLIER * DAY
    const all = ticketOf(await startRun(tools, openStart({ from })))
    expect(all.days).toHaveLength(EARLIER + 7)
    const first = await readDay(tools, SAMPLE_DATASET, all.days[0]!.name, null)
    expect(first.ok).toBe(true)
    expect((await finishRun(tools, all.run.id, result())).ok).toBe(true)
  })

  // No day from before the dataset began says when news was due.
  it("leave the page and the server with one name for a rule", async () => {
    const tools = await desk()
    const manifest = await loadDataset(tools.store, SAMPLE_DATASET)
    if (!manifest) throw new Error("no dataset")
    await publishDataset(
      tools.store,
      manifest.info,
      manifest.shards.map((shard) => ({ ...shard, events: [] }))
    )
    const rule = ruleWith({ filters: { ...RULE.filters, skipNews: true } })
    await tryOnOpenDays(tools, rule)
    await withEarlierDays(tools)
    const [dataset] = (await readSetup(tools)).datasets
    if (!dataset) throw new Error("no dataset")
    expect(lockSteps(dataset, [], rule).tested).toBe(true)
  })

  it("leave the locked weeks and the one look at them as they were", async () => {
    const tools = await desk()
    const ruleId = await committed(tools)
    const alone = await readSetup(tools)
    await withEarlierDays(tools)
    const joined = await readSetup(tools)
    expect(joined.datasets[0]?.tested).toEqual(alone.datasets[0]?.tested)
    const ticket = ticketOf(await startRun(tools, lockedStart(ruleId)))
    // Its own days alone, the open ones first for a rule that learns.
    expect(ticket.days).toHaveLength(DAYS)
    expect(ticket.days[0]?.day).toBe("2026-10-05")
    expect((await finishRun(tools, ticket.run.id, result())).ok).toBe(true)
    expect(reasonOf(await startRun(tools, lockedStart(ruleId)))).not.toBe("ok")
  })
})

describe("an open run", () => {
  it("gets the open days of its period and nothing else", async () => {
    const tools = await desk()
    const all = ticketOf(await startRun(tools, openStart()))
    expect(all.days).toHaveLength(7)
    expect(all.days.every(({ locked }) => !locked)).toBe(true)
    expect(all.dataset).toMatchObject({ lockedFrom: LOCKED_FROM })

    const some = ticketOf(
      await startRun(
        tools,
        openStart({ from: FIRST_DAY + 2 * DAY, to: FIRST_DAY + 5 * DAY })
      )
    )
    expect(some.days.map(({ day }) => day)).toEqual([
      "2026-10-07",
      "2026-10-08",
      "2026-10-09",
    ])
  })

  it("gets what order books were measured to offer, without the runs deleted since", async () => {
    // No user who deleted a run can be deleted, so this has a database of its own.
    const own = await openTestDatabase()
    try {
      await ensureSchema(own.db)
      const tools = await desk({ database: () => Promise.resolve(own.db) })
      const offered = async (changes: Partial<BacktestTools> = {}) =>
        ticketOf(await startRun({ ...tools, ...changes }, openStart())).offers
      expect(await offered()).toEqual({})
      const sizes = (size: number): number[] =>
        Array.from({ length: LEAST_LOOKS }, () => size)
      const looksOf = (runId: string, size: number) =>
        sizes(size).map((one) => ({ size: one, runs: [runId] }))
      await looksDocument(owner).save(tools.store, {
        ts: 1,
        looks: {
          KXSAMPLE15M: [...looksOf("gone", 500), ...looksOf("kept", 200)],
        },
      })
      await saveBotHistory(own.db, owner, {
        run: {
          id: "gone",
          mode: "paper",
          plan: defaultPlan(),
          limits: DEFAULT_LIMITS,
          limitChanges: [],
          startedTs: NOW,
          updatedTs: NOW,
          endedTs: NOW,
          stopReason: null,
          pnl: 0,
          fees: 0,
        },
        equity: [],
      })
      expect(await offered()).toEqual({
        KXSAMPLE15M: [...sizes(500), ...sizes(200)],
      })
      expect(await deleteWholeRun(own.db, owner, "gone")).toBe(true)
      expect(await offered()).toEqual({ KXSAMPLE15M: sizes(200) })
      // Nobody can say then which runs were deleted, so no look counts.
      const database = () => Promise.reject(new Error("asleep"))
      expect(await offered({ database })).toEqual({})
    } finally {
      await own.close()
    }
  })

  it("is counted when it starts, and stored with its settings", async () => {
    const tools = await desk()
    const first = ticketOf(await startRun(tools, openStart()))
    tools.clock.now += MINUTE
    const second = ticketOf(
      await startRun(
        tools,
        openStart({
          rule: OTHER_RULE,
          reaction: { kind: "hand", delayMs: 6_000 },
          from: FIRST_DAY + DAY,
          to: FIRST_DAY + 3 * DAY,
        })
      )
    )
    expect([first.tried, second.tried]).toEqual([1, 2])
    // Nobody has reported back, and both are in the record.
    expect(await readRecord(tools.store, owner, SAMPLE_DATASET)).toEqual({
      runs: [
        {
          id: "run-1",
          ts: NOW,
          datasetVersion: first.dataset.version,
          ruleHash: ruleHash(RULE),
          rule: RULE,
          reaction: BOT_REACTION,
          locked: false,
          from: FIRST_DAY,
          to: LAST_DAY,
          missing: { events: 0, days: [], uncountedDays: 0 },
          end: null,
        },
        {
          id: "run-2",
          ts: NOW + MINUTE,
          datasetVersion: first.dataset.version,
          ruleHash: ruleHash(OTHER_RULE),
          rule: OTHER_RULE,
          reaction: { kind: "hand", delayMs: 6_000 },
          locked: false,
          from: FIRST_DAY + DAY,
          to: FIRST_DAY + 3 * DAY,
          missing: { events: 0, days: [], uncountedDays: 0 },
          end: null,
        },
      ],
    })
    const { datasets } = await readSetup(tools)
    expect(datasets[0]).toMatchObject({ tries: 2 })
    expect(datasets[0]?.runs.map(({ id }) => id)).toEqual(["run-2", "run-1"])
  })

  it("hands out each day with its scheduled news, and says nothing for a day that does not know it", async () => {
    const tools = await desk()
    const { info, shards } = (await loadDataset(tools.store, SAMPLE_DATASET))!
    const event = {
      id: "test",
      quietFrom: FIRST_DAY,
      quietTo: FIRST_DAY + 60 * MINUTE,
      knownFrom: FIRST_DAY - DAY,
    }
    const events = [[event], []]
    await publishDataset(
      tools.store,
      info,
      shards.map((shard, at) =>
        events[at] ? { ...shard, events: events[at] } : shard
      )
    )
    const { days } = ticketOf(await startRun(tools, openStart()))
    expect(days.map((day) => day.events)).toEqual([
      [event],
      [],
      ...days.slice(2).map(() => undefined),
    ])
  })

  it("writes down which events its days lack, and no others", async () => {
    const store = sampleStore()
    const sample = sampleDays({ firstDay: FIRST_DAY, days: DAYS, perDay: 4 })
    const manifest = await publishSample(
      store,
      // Nothing came back for the fourth day.
      sample.filter((_, at) => at !== 3),
      LOCKED_FROM,
      SAMPLE_DATASET,
      // The second day, and one that is locked.
      { 1: 3, 8: 2 }
    )
    const [first, ...others] = manifest.shards
    if (!first) throw new Error("no first day")
    // The first day is from before missing events were counted.
    const { missingEvents: _, ...uncounted } = first
    await publishDataset(
      store,
      manifest.info,
      [uncounted, ...others],
      [
        {
          from: FIRST_DAY + 3 * DAY,
          to: FIRST_DAY + 4 * DAY,
          missingEvents: 96,
        },
      ]
    )
    const tools = await desk({ store })

    const whole = {
      events: 99,
      days: [
        { day: "2026-10-06", events: 3, isEmpty: false },
        { day: "2026-10-08", events: 96, isEmpty: true },
      ],
      uncountedDays: 1,
    }
    expect(ticketOf(await startRun(tools, openStart())).run.missing).toEqual(
      whole
    )
    const record = await readRecord(store, owner, SAMPLE_DATASET)
    expect(record === "damaged" ? null : record.runs[0]?.missing).toEqual(whole)

    const later = openStart({ from: FIRST_DAY + 4 * DAY })
    expect(ticketOf(await startRun(tools, later)).run.missing).toEqual({
      events: 0,
      days: [],
      uncountedDays: 0,
    })

    const ruleId = await committed(tools)
    const look = ticketOf(await startRun(tools, lockedStart(ruleId)))
    expect(look.run.missing).toEqual({
      events: 2,
      days: [{ day: "2026-10-14", events: 2, isEmpty: false }],
      uncountedDays: 0,
    })
  })

  it("still reads a record from before missing events were written down", async () => {
    const tools = await desk()
    const { run } = ticketOf(await startRun(tools, openStart()))
    const { missing: _, ...older } = run
    await tools.store.write(
      recordName(owner, SAMPLE_DATASET),
      JSON.stringify({ runs: [older] })
    )
    expect(ticketOf(await startRun(tools, openStart())).tried).toBe(2)
  })

  it("counts the same rule again, and runs from two tabs one after the other", async () => {
    const tools = await desk()
    const tickets = await Promise.all(
      Array.from({ length: 6 }, () => startRun(tools, openStart()))
    )
    expect(tickets.map((ticket) => ticketOf(ticket).tried).sort()).toEqual([
      1, 2, 3, 4, 5, 6,
    ])
    expect(ticketOf(await startRun(tools, openStart())).tried).toBe(7)
  })

  it("is refused before it counts when it cannot run", async () => {
    const tools = await desk()
    const refused: [body: unknown, reason: string, status: number][] = [
      [null, "bad_request", 400],
      ["run it", "bad_request", 400],
      [
        openStart({ reaction: { kind: "bot", delayMs: -1 } }),
        "bad_request",
        400,
      ],
      [openStart({ from: Number.NaN }), "bad_request", 400],
      [openStart({ rule: { ...RULE, cooldown: -5 } }), "bad_request", 400],
      [openStart({ rule: ruleWith({ market: "above" }) }), "wrong_market", 409],
      [openStart({ datasetId: "nothing" }), "no_dataset", 404],
      // Before the first day, and all inside the locked weeks.
      [openStart({ from: 0, to: FIRST_DAY }), "no_days", 409],
      [openStart({ from: LOCKED_FROM, to: LAST_DAY }), "no_days", 409],
    ]
    for (const [body, reason, status] of refused) {
      const answer = await startRun(tools, body)
      expect(reasonOf(answer)).toBe(reason)
      expect(answer.ok ? 200 : answer.status).toBe(status)
      expect(answer.ok ? "" : answer.refusal.error).toMatch(/\.$/)
    }
    expect(await readRecord(tools.store, owner, SAMPLE_DATASET)).toEqual({
      runs: [],
    })
  })

  it("of a rule on whole hours gets the data with the hourly levels, and no other", async () => {
    const tools = await desk()
    const hourly = bitcoinDays({ seed: 3, days: 2, firstDay: FIRST_DAY })
    const shards = []
    for (const day of hourly)
      shards.push({
        ...(await saveShard(tools.store, "sample-hourly", day.hourly)),
        missingEvents: 0,
      })
    await publishDataset(
      tools.store,
      {
        id: "sample-hourly",
        title: "Sample levels",
        kind: "above",
        stepMs: MINUTE,
        lockedFrom: LOCKED_FROM,
        source: "Made up for a test.",
      },
      shards
    )
    const rule = LADDER_ABOVE_98
    const asked = openStart({ datasetId: "sample-hourly", rule })
    const { run, days } = ticketOf(await startRun(tools, asked))
    expect(run.rule).toEqual(rule)
    expect(days).toHaveLength(2)
    // The other way round, each names the data to pick.
    const refused = await startRun(tools, openStart({ rule }))
    expect(refused).toMatchObject({
      status: 409,
      refusal: {
        reason: "wrong_market",
        error:
          "This rule is for the hourly levels, and this data holds other contracts. Pick the data that goes with the rule.",
      },
    })
    const quarter = openStart({ datasetId: "sample-hourly" })
    expect(reasonOf(await startRun(tools, quarter))).toBe("wrong_market")
  })

  it("is not for somebody who may not backtest, and not without file storage", async () => {
    const tools = await desk()
    const stranger = { ...tools, viewer: member }
    expect(reasonOf(await startRun(stranger, openStart()))).toBe("not_allowed")
    expect(reasonOf(await finishRun(stranger, "run-1", result()))).toBe(
      "not_allowed"
    )
    expect(reasonOf(await commit(stranger, { name: "x", rule: RULE }))).toBe(
      "not_allowed"
    )
    const day = (await readSetup(tools)).datasets[0]?.days[0]?.name ?? ""
    expect(reasonOf(await readDay(stranger, SAMPLE_DATASET, day, null))).toBe(
      "not_allowed"
    )

    const bare = { ...tools, store: memoryStore() }
    expect(reasonOf(await startRun(bare, openStart()))).toBe("no_file_storage")
    expect(reasonOf(await readDay(bare, SAMPLE_DATASET, day, null))).toBe(
      "no_file_storage"
    )
    expect(reasonOf(await finishRun(bare, "run-1", result()))).toBe(
      "no_file_storage"
    )
  })

  it("does not start while the record cannot be read, and leaves it alone", async () => {
    const tools = await desk()
    const name = recordName(owner, SAMPLE_DATASET)
    await tools.store.write(name, '{"runs":[{"id":')
    const answer = await startRun(tools, openStart())
    expect(reasonOf(answer)).toBe("damaged_record")
    expect(answer.ok ? "" : answer.refusal.error).toContain(name)
    expect(new TextDecoder().decode((await tools.store.read(name))?.body)).toBe(
      '{"runs":[{"id":'
    )
    expect((await readSetup(tools)).datasets[0]).toMatchObject({
      damaged: true,
      tries: 0,
    })
  })

  it("can load its days, and no locked one", async () => {
    const tools = await desk()
    const { run, days } = ticketOf(await startRun(tools, openStart()))
    for (const day of days) {
      const answer = await readDay(tools, SAMPLE_DATASET, day.name, run.id)
      expect(answer.ok && answer.value.body.length).toBe(day.bytes)
      expect(answer.ok && answer.value.locked).toBe(false)
    }
    const locked = await lockedDay(tools)
    for (const runId of [run.id, null, "made-up", ""])
      expect(
        reasonOf(await readDay(tools, SAMPLE_DATASET, locked, runId))
      ).toBe("locked")
    expect(
      reasonOf(await readDay(tools, SAMPLE_DATASET, "gone.bin", null))
    ).toBe("data_changed")
    expect(reasonOf(await readDay(tools, "nothing", locked, null))).toBe(
      "no_dataset"
    )
  })
})

describe("the lock", () => {
  it("opens once, for a committed rule that has run on the open days", async () => {
    const tools = await desk()
    const ruleId = await committed(tools)
    const ticket = ticketOf(await startRun(tools, lockedStart(ruleId)))
    expect(ticket.run).toMatchObject({
      locked: true,
      rule: RULE,
      from: LOCKED_FROM,
      to: LAST_DAY,
    })
    // The open days come along: what the rule learns, it learns from them.
    expect(ticket.days).toHaveLength(DAYS)
    expect(ticket.days.filter(({ locked }) => locked)).toHaveLength(5)
    expect(ticket.tried).toBe(2)
    for (const day of ticket.days)
      expect(
        (await readDay(tools, SAMPLE_DATASET, day.name, ticket.run.id)).ok
      ).toBe(true)
    expect((await readSetup(tools)).datasets[0]?.looks).toEqual([ticket.run])
  })

  it("stays shut without a database, a saved rule, a commitment or a first run", async () => {
    const tools = await desk()
    const noDatabase = { ...tools, database: () => Promise.resolve(null) }
    const down = {
      ...tools,
      database: () => Promise.reject(new Error("down")),
    }
    expect(reasonOf(await startRun(noDatabase, lockedStart("rule")))).toBe(
      "no_database"
    )
    expect(reasonOf(await startRun(down, lockedStart("rule")))).toBe(
      "unreachable"
    )
    expect(reasonOf(await startRun(tools, lockedStart("rule")))).toBe(
      "not_saved"
    )

    await saveRule(db, owner, { id: "draft", name: "Draft", rule: RULE }, NOW)
    expect(reasonOf(await startRun(tools, lockedStart("draft")))).toBe(
      "not_committed"
    )
    await commitRule(db, owner, "draft", ruleHash(RULE), NOW)
    expect(reasonOf(await startRun(tools, lockedStart("draft")))).toBe(
      "not_tried"
    )
    // A run that was stopped, and one that could not run, are no result.
    const stopped = ticketOf(await startRun(tools, openStart()))
    const failed = ticketOf(await startRun(tools, openStart()))
    await finishRun(tools, failed.run.id, {
      datasetId: SAMPLE_DATASET,
      end: {
        kind: "problem",
        problem: "This data does not say where Bitcoin was.",
      },
    })
    expect(stopped.run.end).toBeNull()
    expect(reasonOf(await startRun(tools, lockedStart("draft")))).toBe(
      "not_tried"
    )
    // Another rule's result does not count for this one either.
    await tryOnOpenDays(tools, OTHER_RULE)
    expect(reasonOf(await startRun(tools, lockedStart("draft")))).toBe(
      "not_tried"
    )
    expect((await readSetup(tools)).datasets[0]?.looks).toEqual([])

    await tryOnOpenDays(tools, RULE)
    expect(reasonOf(await startRun(tools, lockedStart("draft")))).toBe("ok")
  })

  it("runs the rule as it was committed, not as the page says it is", async () => {
    const tools = await desk()
    const ruleId = await committed(tools)
    const ticket = ticketOf(
      await startRun(tools, {
        ...(lockedStart(ruleId) as object),
        rule: OTHER_RULE,
        from: 0,
        to: LAST_DAY,
      })
    )
    expect(ticket.run.rule).toEqual(RULE)
    expect(ticket.run.ruleHash).toBe(ruleHash(RULE))
  })

  it("is shut again for a rule that was changed after it was committed", async () => {
    const tools = await desk()
    const ruleId = await committed(tools)
    await tryOnOpenDays(tools, OTHER_RULE)
    await saveRule(
      db,
      owner,
      { id: ruleId, name: "Changed", rule: OTHER_RULE },
      NOW
    )
    expect(reasonOf(await startRun(tools, lockedStart(ruleId)))).toBe(
      "not_committed"
    )
  })

  it("refuses a replayed request, during the look and after it", async () => {
    const tools = await desk()
    const ruleId = await committed(tools)
    const { run } = ticketOf(await startRun(tools, lockedStart(ruleId)))
    expect(reasonOf(await startRun(tools, lockedStart(ruleId)))).toBe(
      "already_looked"
    )
    await finishRun(tools, run.id, result())
    expect(reasonOf(await startRun(tools, lockedStart(ruleId)))).toBe(
      "already_looked"
    )
    // Committing the same rule again changes nothing about that.
    await commit(tools, { name: "Once more", rule: RULE })
    expect(reasonOf(await startRun(tools, lockedStart(ruleId)))).toBe(
      "already_looked"
    )
    const { datasets } = await readSetup(tools)
    expect(datasets[0]?.looks.map(({ id }) => id)).toEqual([run.id])
  })

  it("lets one of two tabs through that ask in the same moment", async () => {
    const tools = await desk()
    const ruleId = await committed(tools)
    const answers = await Promise.all(
      Array.from({ length: 8 }, () => startRun(tools, lockedStart(ruleId)))
    )
    expect(answers.map(reasonOf).sort()).toEqual([
      ...Array.from({ length: 7 }, () => "already_looked"),
      "ok",
    ])
    const record = await readRecord(tools.store, owner, SAMPLE_DATASET)
    expect(
      record !== "damaged" && record.runs.filter(({ locked }) => locked)
    ).toHaveLength(1)
  })

  it("does not hand the locked days to the tab that lost, or to an open run", async () => {
    const tools = await desk()
    const ruleId = await committed(tools)
    const open = ticketOf(await startRun(tools, openStart()))
    const look = ticketOf(await startRun(tools, lockedStart(ruleId)))
    const day = await lockedDay(tools)
    expect(
      reasonOf(await readDay(tools, SAMPLE_DATASET, day, open.run.id))
    ).toBe("locked")
    expect(reasonOf(await readDay(tools, SAMPLE_DATASET, day, "run-99"))).toBe(
      "locked"
    )
    expect(
      reasonOf(await readDay(tools, SAMPLE_DATASET, day, look.run.id))
    ).toBe("ok")
  })

  it("does not open because a clock was moved", async () => {
    const tools = await desk()
    const day = await lockedDay(tools)
    for (const moved of [NOW + 10 * YEAR, 0, NOW - 10 * YEAR]) {
      tools.clock.now = moved
      // The weeks that are locked are the dataset's, whatever the time is.
      const ticket = ticketOf(await startRun(tools, openStart()))
      expect(ticket.days.every(({ locked }) => !locked)).toBe(true)
      expect(ticket.days).toHaveLength(7)
      expect(reasonOf(await readDay(tools, SAMPLE_DATASET, day, null))).toBe(
        "locked"
      )
      const { datasets } = await readSetup(tools)
      expect(datasets[0]?.days.filter(({ locked }) => locked)).toHaveLength(5)
      expect(datasets[0]?.opensTs).toBe(LOCKED_FROM + 5 * WEEK)
    }
  })

  it("takes no word from the page about the time or the lock", async () => {
    const tools = await desk()
    const ticket = ticketOf(
      await startRun(tools, {
        ...(openStart() as object),
        now: NOW + 10 * YEAR,
        lockedFrom: LAST_DAY + YEAR,
        dataset: { lockedFrom: LAST_DAY + YEAR },
        days: [await lockedDay(tools)],
      })
    )
    expect(ticket.days.every(({ locked }) => !locked)).toBe(true)
    expect(ticket.dataset.lockedFrom).toBe(LOCKED_FROM)
    expect(ticket.run.ts).toBe(NOW)
  })

  it("does not count a rule as committed before the moment it was", async () => {
    const tools = await desk()
    const ruleId = await committed(tools)
    tools.clock.now = NOW - DAY
    expect(reasonOf(await startRun(tools, lockedStart(ruleId)))).toBe(
      "not_committed"
    )
    tools.clock.now = NOW
    expect(reasonOf(await startRun(tools, lockedStart(ruleId)))).toBe("ok")
  })

  it("hands the locked days out only while the look is under way", async () => {
    const tools = await desk()
    const ruleId = await committed(tools)
    const { run } = ticketOf(await startRun(tools, lockedStart(ruleId)))
    const day = await lockedDay(tools)
    const read = async (): Promise<string> =>
      reasonOf(await readDay(tools, SAMPLE_DATASET, day, run.id))

    tools.clock.now = NOW + LOOK_MS
    expect(await read()).toBe("ok")
    tools.clock.now = NOW + LOOK_MS + 1
    expect(await read()).toBe("locked")
    // Setting the clock back does not bring the look back.
    tools.clock.now = NOW - 1
    expect(await read()).toBe("locked")
    tools.clock.now = NOW - 10 * YEAR
    expect(await read()).toBe("locked")

    tools.clock.now = NOW + MINUTE
    expect(await read()).toBe("ok")
    await finishRun(tools, run.id, result())
    expect(await read()).toBe("locked")
  })

  it("remembers a look that only the database knows of", async () => {
    const tools = await desk()
    const ruleId = await committed(tools)
    // The record in file storage was lost, or the look happened before there was one.
    await tools.store.remove([recordName(owner, SAMPLE_DATASET)])
    await tryOnOpenDays(tools, RULE)
    await recordTrial(db, owner, {
      id: "earlier",
      ts: NOW - DAY,
      datasetId: SAMPLE_DATASET,
      datasetVersion: "before",
      rule: RULE,
      reaction: BOT_REACTION,
      locked: true,
      stats: STATS,
      verdict: "too_few",
    })
    expect(reasonOf(await startRun(tools, lockedStart(ruleId)))).toBe(
      "already_looked"
    )
  })

  it("gives no second look for a change that moves no trade", async () => {
    // A trade held to the result is the only one, whatever else is allowed, and
    // this data does not know the news.
    const twins = [
      ruleWith({ cooldown: 300 }),
      ruleWith({ maxEntries: 2 }),
      ruleWith({ maxEntries: 100, cooldown: 60 }),
      ruleWith({ filters: { skipNews: true } }),
      ruleWith({ filters: { price: { min: 10, max: 90.001 } } }),
    ]
    const tools = await desk()
    const first = await committed(tools)
    expect(reasonOf(await startRun(tools, lockedStart(first)))).toBe("ok")
    for (const rule of twins) {
      expect(ruleHash(rule)).not.toBe(ruleHash(RULE))
      const id = await committed(tools, rule)
      expect(reasonOf(await startRun(tools, lockedStart(id)))).toBe(
        "already_looked"
      )
    }
    // The page is told so too: they all count as one rule that was tried.
    const setup = await readSetup(tools)
    expect(setup.datasets[0]?.tested).toHaveLength(1)
  })

  it("gives no second look to a rule that only waits for its minute, whichever of the two looked first", async () => {
    // Only the bot waits. In every backtest the two make the same trades.
    const entry = { kind: "edge", minEdge: 1, odds: "model" } as const
    const plain = ruleWith({ every: 60, entry })
    const waits = ruleWith({
      every: 60,
      entry: { ...entry, waitsForMinute: true },
    })
    for (const [one, twin] of [
      [plain, waits],
      [waits, plain],
    ] as const) {
      const tools = await desk()
      const first = await committed(tools, one)
      expect(reasonOf(await startRun(tools, lockedStart(first)))).toBe("ok")
      const second = await committed(tools, twin)
      expect(reasonOf(await startRun(tools, lockedStart(second)))).toBe(
        "already_looked"
      )
      expect((await readSetup(tools)).datasets[0]?.tested).toHaveLength(1)
    }
  })

  it("keeps a look spent that was written down under another hash", async () => {
    const tools = await desk()
    const first = await committed(tools)
    expect(reasonOf(await startRun(tools, lockedStart(first)))).toBe("ok")
    const name = recordName(owner, SAMPLE_DATASET)
    const record = await readRecord(tools.store, owner, SAMPLE_DATASET)
    if (record === "damaged") throw new Error("The record is damaged.")
    const runs = record.runs.map((run) => ({ ...run, ruleHash: "from-before" }))
    await tools.store.write(name, JSON.stringify({ runs }))
    expect(reasonOf(await startRun(tools, lockedStart(first)))).toBe(
      "already_looked"
    )
  })

  it("remembers a twin's look that only the database knows of", async () => {
    const tools = await desk()
    const ruleId = await committed(tools)
    await recordTrial(db, owner, {
      id: "earlier",
      ts: NOW - DAY,
      datasetId: SAMPLE_DATASET,
      datasetVersion: "before",
      rule: ruleWith({ cooldown: 60 }),
      reaction: BOT_REACTION,
      locked: true,
      stats: STATS,
      verdict: "too_few",
    })
    expect(reasonOf(await startRun(tools, lockedStart(ruleId)))).toBe(
      "already_looked"
    )
  })

  it("gives every rule its own look", async () => {
    const tools = await desk()
    const first = await committed(tools, RULE)
    const second = await committed(tools, OTHER_RULE)
    expect(reasonOf(await startRun(tools, lockedStart(first)))).toBe("ok")
    expect(reasonOf(await startRun(tools, lockedStart(second)))).toBe("ok")
    expect(reasonOf(await startRun(tools, lockedStart(second)))).toBe(
      "already_looked"
    )
  })
})

describe("finishRun", () => {
  it("keeps the first report and ignores every later one", async () => {
    const tools = await desk()
    const { run } = ticketOf(await startRun(tools, openStart()))
    tools.clock.now = NOW + MINUTE
    const first = await finishRun(tools, run.id, result())
    const better = { ...STATS, net: 900, t: 9 }
    tools.clock.now = NOW + 2 * MINUTE
    const second = await finishRun(tools, run.id, result(better))
    const third = await finishRun(tools, run.id, {
      datasetId: SAMPLE_DATASET,
      end: { kind: "problem", problem: "Never mind." },
    })
    for (const answer of [first, second, third]) {
      expect(answer.ok && answer.value.dataset.runs[0]?.end).toEqual({
        kind: "result",
        ts: NOW + MINUTE,
        stats: STATS,
        verdict: "too_few",
      })
      expect(answer.ok && answer.value.dataset.tries).toBe(1)
    }
  })

  it("keeps what the run made of a sum of money, and nothing else about it", async () => {
    const tools = await desk()
    const { run } = ticketOf(await startRun(tools, openStart()))
    const account = { start: 100_000_000, end: 124_000_000, days: 5 }
    const answer = await finishRun(tools, run.id, {
      datasetId: SAMPLE_DATASET,
      end: {
        kind: "result",
        stats: STATS,
        verdict: "too_few",
        account: { ...account, curve: [1, 2, 3] },
      },
    })
    expect(answer.ok && answer.value.dataset.runs[0]?.end).toEqual({
      kind: "result",
      ts: NOW,
      stats: STATS,
      verdict: "too_few",
      account,
    })
    // And it is still there when the record is read again.
    const setup = await readSetup(tools)
    expect(setup.datasets[0]?.runs[0]?.end).toMatchObject({ account })
  })

  it("keeps the K scores with the way that they count, and that there were too few days for them", async () => {
    const money = { start: 100_000_000, end: 124_000_000, days: 5 }
    const scores = {
      ...{ profit: 62, safety: 48, days: 90, paths: 2_000 },
      ...{ start: money.start, low: 0, middle: 1, high: 2 },
      ...{ profitable: 0.91, dead: 0.01, fall: 0.47 },
    }
    for (const kScores of [scores, null]) {
      const tools = await desk()
      const { run } = ticketOf(await startRun(tools, openStart()))
      const account = { ...money, kScores }
      await finishRun(tools, run.id, {
        datasetId: SAMPLE_DATASET,
        end: {
          ...{ kind: "result", stats: STATS, verdict: "too_few", account },
          scoring: 7,
        },
      })
      const setup = await readSetup(tools)
      expect(setup.datasets[0]?.runs[0]?.end).toMatchObject({
        account,
        scoring: 7,
      })
    }
  })

  it("copies a result into the trials, with the run's own settings", async () => {
    const tools = await desk()
    const ruleId = await committed(tools)
    const { run } = ticketOf(await startRun(tools, lockedStart(ruleId)))
    // Whatever the page claims about the run, the record has it.
    await finishRun(tools, run.id, {
      ...(result() as object),
      locked: false,
      rule: OTHER_RULE,
    })
    const { rows } = await listTrials(db, owner, { datasetId: SAMPLE_DATASET })
    expect(rows.map(({ id, locked, rule }) => ({ id, locked, rule }))).toEqual([
      { id: run.id, locked: true, rule: RULE },
      { id: "run-1", locked: false, rule: RULE },
    ])
    expect(rows[0]).toMatchObject({ stats: STATS, verdict: "too_few" })
  })

  it("saves the result in the record when the database is away", async () => {
    const tools = await desk()
    const { run } = ticketOf(await startRun(tools, openStart()))
    const down = {
      ...tools,
      database: () => Promise.reject(new Error("down")),
    }
    const answer = await finishRun(down, run.id, result())
    expect(answer.ok && answer.value.dataset.runs[0]?.end?.kind).toBe("result")
    const none = { ...tools, database: () => Promise.resolve(null) }
    const next = ticketOf(await startRun(none, openStart()))
    expect((await finishRun(none, next.run.id, result())).ok).toBe(true)
  })

  it("does not count a run that could not run at all", async () => {
    const tools = await desk()
    const failed = ticketOf(await startRun(tools, openStart()))
    const answer = await finishRun(tools, failed.run.id, {
      datasetId: SAMPLE_DATASET,
      end: { kind: "problem", problem: "x".repeat(2_000) },
    })
    expect(answer.ok && answer.value.dataset).toMatchObject({
      tries: 0,
      runs: [],
    })
    expect(ticketOf(await startRun(tools, openStart())).tried).toBe(1)
    // It stays in the record, with what went wrong cut to a paragraph.
    const record = await readRecord(tools.store, owner, SAMPLE_DATASET)
    const [first] = record === "damaged" ? [] : record.runs
    expect(first?.end).toEqual({
      kind: "problem",
      ts: NOW,
      problem: "x".repeat(500),
    })
  })

  it("counts a run that never reported back", async () => {
    const tools = await desk()
    ticketOf(await startRun(tools, openStart()))
    expect(ticketOf(await startRun(tools, openStart())).tried).toBe(2)
    const { datasets } = await readSetup(tools)
    expect(datasets[0]?.tries).toBe(2)
    expect(datasets[0]?.runs.map(({ end }) => end)).toEqual([null, null])
  })

  it("refuses what is not a result, and a run it does not know", async () => {
    const tools = await desk()
    const { run } = ticketOf(await startRun(tools, openStart()))
    const broken: unknown[] = [
      null,
      { datasetId: SAMPLE_DATASET },
      { datasetId: SAMPLE_DATASET, end: { kind: "result" } },
      result({ ...STATS, net: Number.NaN }),
      result({ ...STATS, t: Number.POSITIVE_INFINITY }),
      result({ ...STATS, trades: -1 }),
      result({ ...STATS, pnl: "1000" as unknown as number }),
      {
        datasetId: SAMPLE_DATASET,
        end: { kind: "result", stats: STATS, verdict: "certain" },
      },
      {
        datasetId: SAMPLE_DATASET,
        end: {
          kind: "result",
          stats: STATS,
          verdict: "too_few",
          account: { start: 100, end: "200", days: 5 },
        },
      },
      { datasetId: SAMPLE_DATASET, end: { kind: "problem" } },
    ]
    for (const body of broken)
      expect(reasonOf(await finishRun(tools, run.id, body))).toBe("bad_request")
    expect(reasonOf(await finishRun(tools, "run-77", result()))).toBe("no_run")
    expect(
      reasonOf(
        await finishRun(tools, run.id, {
          ...(result() as object),
          datasetId: "nothing",
        })
      )
    ).toBe("no_run")
    const record = await readRecord(tools.store, owner, SAMPLE_DATASET)
    expect(record !== "damaged" && record.runs[0]?.end).toBeNull()
  })
})

describe("commit", () => {
  it("saves a rule and calls it final, once", async () => {
    const tools = await desk()
    const first = await commit(tools, { name: "  Always yes  ", rule: RULE })
    expect(first.ok && first.value.rule).toEqual({
      id: `rule-${ruleHash(RULE)}`,
      name: "Always yes",
      rule: RULE,
      ruleHash: ruleHash(RULE),
      updatedTs: NOW,
      committedTs: NOW,
    })
    tools.clock.now = NOW + DAY
    const again = await commit(tools, { name: "Renamed", rule: RULE })
    expect(again.ok && again.value.rules).toEqual([
      expect.objectContaining({ name: "Renamed", committedTs: NOW }),
    ])
    const other = await commit(tools, { name: "Another", rule: OTHER_RULE })
    expect(
      other.ok && other.value.rules.map(({ name }) => name).sort()
    ).toEqual(["Another", "Renamed"])
    expect((await readSetup(tools)).rules).toHaveLength(2)
  })

  it("refuses a rule that is not one, a missing name and a missing database", async () => {
    const tools = await desk()
    const refused: [body: unknown, reason: string][] = [
      [null, "bad_request"],
      [{ name: "", rule: RULE }, "bad_request"],
      [{ name: "   ", rule: RULE }, "bad_request"],
      [{ name: "x".repeat(81), rule: RULE }, "bad_request"],
      [{ name: "Broken", rule: { ...RULE, maxEntries: 0 } }, "bad_request"],
      [{ name: "Not a rule", rule: "buy low" }, "bad_request"],
    ]
    for (const [body, reason] of refused)
      expect(reasonOf(await commit(tools, body))).toBe(reason)
    expect((await readSetup(tools)).rules).toEqual([])

    const none = { ...tools, database: () => Promise.resolve(null) }
    expect(reasonOf(await commit(none, { name: "x", rule: RULE }))).toBe(
      "no_database"
    )
    const down = { ...tools, database: () => Promise.reject(new Error("down")) }
    expect(reasonOf(await commit(down, { name: "x", rule: RULE }))).toBe(
      "unreachable"
    )
  })
})
