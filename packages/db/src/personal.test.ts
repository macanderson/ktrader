import type { Alert, Fill, Order, RunMode } from "@ktrader/core"
import { WAITING_AT_TARGET } from "@ktrader/core/orders"
import { legIdOf, orderPrefix } from "@ktrader/core/plan-legs"
import { newClientId } from "@ktrader/core/risk/order-machine"
import { botOfRun, newRunId } from "@ktrader/core/bots/run-id"
import { mergeTallies } from "@ktrader/core/records/bot-trades"
import { ruleHash } from "@ktrader/core/rules/schema"
import { is } from "drizzle-orm"
import { getTableConfig, PgTable } from "drizzle-orm/pg-core"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { type Db, ensureSchema } from "./client"
import type { Page } from "./paging"
import { deleteWholeRun, listDeletedRuns } from "./deleted-runs"
import * as inReadings from "./experiment-readings"
import * as inSteps from "./experiment-steps"
import * as inExperiments from "./experiments"
import { listLabRecords } from "./lab-records"
import * as inPersonal from "./personal"
import { listRunFills } from "./run-record"
import { omit } from "./rows"
import * as schema from "./schema"
import {
  addStrategyVersion,
  linkExperimentStrategy,
  listExperimentStrategies,
  registerStrategy,
} from "./strategies"
import { addTenant } from "./testing/accounts"
import { openTestDatabase, type TestDatabase } from "./testing/database"
import {
  experimentWish,
  fill,
  newsItem,
  NOW,
  order,
  outcome,
  readingWish,
  RULE,
  run,
  strategyWish,
  trial,
  versionWish,
} from "./testing/samples"
import type { Viewer } from "./viewer"

/** Every function that reads or writes the rows of one person. `experiments-import.test.ts` has those of the old record. */
const personal = {
  ...inPersonal,
  ...omit(inExperiments, "NO_EXPERIMENT_REGISTRY", "orNoRegistry"),
  ...inReadings,
  ...inSteps,
  listLabRecords,
  // The rest of `strategies.ts` is about an account and not a person: `strategies.test.ts`.
  linkExperimentStrategy,
  listExperimentStrategies,
  deleteWholeRun,
  listDeletedRuns,
  listRunFills,
}

const first: Viewer = { userId: "owner", role: "owner" }
/** Members, each in a tenant of their own. */
const member = (userId: string): Viewer => ({
  userId,
  role: "member",
  accountId: userId,
})
const second = member("second")
const stranger = member("stranger")

let test: TestDatabase
let db: Db
beforeAll(async () => {
  test = await openTestDatabase()
  db = test.db
  await ensureSchema(db)
})
afterAll(() => test.close())
// Everything personal hangs off its owner. What was traded has to go first, by hand.
// The database refuses to take out a part of a run, so its triggers rest meanwhile.
// Each tenant has a strategy of the same name.
beforeEach(async () => {
  await test.postgres.exec(`
    set session_replication_role = replica;
    delete from ktrader.experiment_readings;
    delete from ktrader.experiment_steps;
    delete from ktrader.experiment_strategies;
    delete from ktrader.strategy_versions;
    delete from ktrader.strategies;
    delete from ktrader.bot_equity;
    delete from ktrader.bot_fills;
    delete from ktrader.bot_orders;
    delete from ktrader.bot_runs;
    delete from ktrader.deleted_runs;
    set session_replication_role = origin;
    delete from ktrader.users;`)
  await addTenant(db, second)
  for (const who of [first, second]) {
    await registerStrategy(db, who, strategyWish(), NOW)
    await addStrategyVersion(db, who, "sample-strategy", versionWish(1))
  }
})

const alert = (id: string, ts: number, title: string): Alert => ({
  id,
  ts,
  kind: "news",
  item: newsItem({ title }),
})
const ruleOf = (n: number) => ({ ...RULE, cooldown: n })
const hashOf = (n: number) => ruleHash(ruleOf(n))

/** Both people use the same ids and names. Only `n`, and so the contents, can differ. */
const writes: Record<string, (who: Viewer, n: number) => Promise<unknown>> = {
  saveSetting: (who, n) =>
    personal.saveSetting(db, who, "theme", { of: `person ${n}` }, NOW + n),
  saveRule: (who, n) =>
    personal.saveRule(
      db,
      who,
      { id: "rule", name: `person ${n}`, rule: ruleOf(n) },
      NOW + n
    ),
  commitRule: (who, n) =>
    personal.commitRule(db, who, "rule", hashOf(n), NOW + n),
  recordTrial: (who, n) =>
    personal.recordTrial(db, who, {
      ...trial(),
      rule: ruleOf(n),
      locked: true,
      datasetVersion: `person ${n}`,
    }),
  saveBotHistory: (who, n) =>
    personal.saveBotHistory(db, who, {
      run: run({ pnl: n }),
      orders: [order({ reason: `person ${n}`, qty: 1_000 + n })],
      fills: [fill({ ticker: `person ${n}` })],
      equity: [{ ts: NOW, pnl: n }],
    }),
  // The second time neither the run nor its delete does anything.
  deleteWholeRun: async (who, n) => {
    await personal.saveBotHistory(db, who, {
      run: run({ id: "deleted", startedTs: NOW + n }),
      orders: [],
      fills: [],
      equity: [],
    })
    await personal.deleteWholeRun(db, who, "deleted")
  },
  // The second time it is there already, and nothing changes.
  registerExperiment: (who, n) =>
    personal.registerExperiment(
      db,
      who,
      experimentWish({
        title: `person ${n}`,
        // A count of both people would be the same for each of them otherwise.
        subject: `person-${n}`,
        variation: { n },
      }),
      NOW + n
    ),
  // Before the reading, which fixes the plan.
  reviseExperimentPlan: (who, n) =>
    personal.reviseExperimentPlan(
      db,
      who,
      experimentWish().id,
      { mechanism: `person ${n}` },
      NOW + n
    ),
  addReading: (who, n) =>
    personal.addReading(db, who, readingWish({ note: `person ${n}` }), NOW + n),
  setSteps: (who, n) =>
    personal.setSteps(db, who, experimentWish().id, [{ text: `person ${n}` }]),
  finishStep: (who, n) =>
    personal.finishStep(db, who, experimentWish().id, 1, NOW + n),
  linkExperimentStrategy: (who, n) =>
    personal.linkExperimentStrategy(db, who, {
      experimentId: experimentWish().id,
      versionId: "sample-strategy@1",
      role: n === 1 ? "tests" : "produced",
    }),
  noteExperimentRepeat: (who, n) =>
    personal.noteExperimentRepeat(db, who, experimentWish().id, {
      ...{ ts: NOW + n, by: "cli", id: "again", title: `person ${n}` },
    }),
  recordExperimentResult: (who, n) =>
    personal.recordExperimentResult(
      db,
      who,
      experimentWish().id,
      { status: "running", result: `person ${n}` },
      NOW + n
    ),
  saveAlerts: (who, n) =>
    personal.saveAlerts(db, who, [alert("alert", NOW, `person ${n}`)]),
  saveCredential: (who, n) =>
    personal.saveCredential(db, who, {
      vaultEntry: "env:TEST",
      exchange: "kalshi",
      permission: "read",
      createdTs: NOW + n,
      checkedTs: null,
    }),
}
/** What writes once more when it runs twice: a list of steps can hold the same words two times. */
const additions: typeof writes = {
  addSteps: (who, n) =>
    personal.addSteps(db, who, experimentWish().id, [{ text: `more ${n}` }]),
}
/** These need something to work on. */
const deletions: typeof writes = {
  saveSetting: (who) => personal.saveSetting(db, who, "theme", null, NOW),
  deleteRule: (who) => personal.deleteRule(db, who, "rule"),
}

/** Makes the experiment of each person a line of a study of its own, so that the two differ. */
const nameStudies = () =>
  test.postgres.exec(
    `update ktrader.experiments set imported = jsonb_build_object('partOf', 'study-' || right(title, 1))`
  )

const reads: Record<string, (who: Viewer, n: number) => Promise<unknown>> = {
  readSettings: (who) => personal.readSettings(db, who),
  listRules: (who) => personal.listRules(db, who),
  countTried: (who) => personal.countTried(db, who, "windows"),
  listTrials: (who) => personal.listTrials(db, who),
  listRuns: (who) => personal.listRuns(db, who),
  listEveryRun: (who) => personal.listEveryRun(db, who),
  listNewestRuns: (who) => personal.listNewestRuns(db, who),
  getRun: (who) => personal.getRun(db, who, "run-1"),
  listOrders: (who) => personal.listOrders(db, who, "run-1"),
  listLegTallies: (who) => personal.listLegTallies(db, who, "paper"),
  listOrderTallies: (who) => personal.listOrderTallies(db, who, "paper"),
  listFills: (who) => personal.listFills(db, who, "run-1"),
  listRunFills: async (who) =>
    (await personal.listRunFills(db, who, [{ id: "run-1", mode: "paper" }])).of(
      "run-1"
    ),
  listEquity: (who) => personal.listEquity(db, who, "run-1"),
  listDeletedRuns: (who) => personal.listDeletedRuns(db, who),
  findExperimentClash: (who, n) =>
    personal.findExperimentClash(
      db,
      who,
      experimentWish({ subject: `person-${n}`, variation: { n } })
    ),
  readExperiment: (who) =>
    personal.readExperiment(db, who, experimentWish().id),
  listExperiments: (who) => personal.listExperiments(db, who),
  listReadings: (who) => personal.listReadings(db, who, experimentWish().id),
  listSteps: (who) => personal.listSteps(db, who, experimentWish().id),
  listExperimentStrategies: (who) =>
    personal.listExperimentStrategies(db, who, {
      strategyId: "sample-strategy",
    }),
  countExperimentLines: async (who) => {
    await nameStudies()
    const linesOf = (study: string) =>
      personal.countExperimentLines(db, who, study)
    return (
      Number(await linesOf("study-1")) + 10 * Number(await linesOf("study-2"))
    )
  },
  listExperimentSources: async (who) => {
    await nameStudies()
    return personal.listExperimentSources(db, who)
  },
  countExperiments: (who) => personal.countExperiments(db, who),
  listLabRecords: (who) => personal.listLabRecords(db, who),
}

describe("every function", () => {
  const personalTables = Object.values(schema)
    .filter((table) => is(table, PgTable))
    .map((table) => getTableConfig(table))
    .filter(({ columns }) => columns.some(({ name }) => name === "user_id"))
    .map(({ name }) => name)
    // Who belongs to an account and agreed to what: see platform.test.ts. What a user is
    // called and was given: see tenant-users.test.ts.
    .filter(
      (name) =>
        ![
          "members",
          "consents",
          "sign_in_links",
          "strategy_shares",
          "user_access",
          "user_profiles",
        ].includes(name)
    )
  type Rows = { user_id: string }[]
  /** Every row somebody owns, table by table. */
  const everything = async (): Promise<Rows[]> =>
    (
      await test.postgres.exec(
        personalTables
          .map((name) => `select * from ktrader.${name} order by user_id;`)
          .join("")
      )
    ).map(({ rows }) => rows as Rows)
  const without = (tables: Rows[], { userId }: Viewer): Rows[] =>
    tables.map((rows) => rows.filter((row) => row.user_id !== userId))

  it("is in one of the lists above", () => {
    expect(
      Object.keys({ ...writes, ...additions, ...deletions, ...reads }).sort()
    ).toEqual(Object.keys(personal).sort())
    expect(personalTables).toHaveLength(14)
  })

  it.each([
    ["different things", 2],
    ["exactly the same", 1],
  ])(
    "writes only its owner's rows, and the same ones when it runs twice (two people save %s)",
    async (_, other) => {
      const check = async (list: typeof writes, isSameTwice = true) => {
        for (const [name, write] of Object.entries(list))
          for (const [who, n] of [
            [first, 1],
            [second, other],
          ] as const) {
            const before = await everything()
            await write(who, n)
            const after = await everything()
            expect(after, `${name} did nothing`).not.toEqual(before)
            expect(without(after, who), `${name} for others`).toEqual(
              without(before, who)
            )
            if (!isSameTwice) continue
            await write(who, n)
            expect(await everything(), `${name} twice`).toEqual(after)
          }
      }
      await check(writes)
      // Now each of them has one row in every table.
      for (const who of [first, second])
        expect(
          without(await everything(), who).map((rows) => rows.length)
        ).toEqual(personalTables.map(() => 1))
      await check(additions, false)
      await check(deletions)
    }
  )

  it("reads only its owner's rows", async () => {
    for (const write of Object.values(writes)) {
      await write(first, 1)
      await write(second, 2)
    }
    // One more rule for the second person, so that the counts differ as well.
    await personal.recordTrial(db, second, {
      ...trial(),
      id: "trial-2",
      rule: ruleOf(3),
      datasetVersion: "person 2",
    })

    for (const [name, read] of Object.entries(reads)) {
      const [one, two, none] = [
        await read(first, 1),
        await read(second, 2),
        await read(stranger, 1),
      ].map((answer) => JSON.stringify(answer))
      expect(["{}", "[]", "0", "null", '{"rows":[],"next":null}']).toContain(
        none
      )
      expect(one, name).not.toBe(none)
      expect(two, name).not.toBe(none)
      expect(one, name).not.toBe(two)
      expect(one, name).not.toMatch(/person 2|"second"/)
      expect(two, name).not.toMatch(/person 1|"owner"/)
    }
    expect(await personal.countTried(db, first, "windows")).toBe(1)
    expect(await personal.countTried(db, second, "windows")).toBe(2)
  })
})

/** Follows `next` to the end. */
async function all<T>(
  read: (cursor: string | null) => Promise<Page<T>>
): Promise<T[]> {
  const rows: T[] = []
  let cursor: string | null = null
  do {
    const page: Page<T> = await read(cursor)
    rows.push(...page.rows)
    cursor = page.next
  } while (cursor !== null && rows.length < 10_000)
  return rows
}

it("creates the owner with the first thing they save, and stores nothing about them", async () => {
  await personal.saveSetting(db, first, "a", 1, NOW)
  const { rows } = await test.postgres.query(
    "select * from ktrader.users where id <> 'second'"
  )
  expect(rows).toEqual([
    { id: "owner", role: "owner", created_ts: expect.any(Date) as Date },
  ])
})

describe("settings", () => {
  it("keep any JSON value, and null brings back the default", async () => {
    const values = { a: "x", b: 0, c: false, d: [1, { e: null }], f: "" }
    for (const [key, value] of Object.entries(values))
      await personal.saveSetting(db, first, key, value, NOW)
    expect(await personal.readSettings(db, first)).toEqual(values)

    await personal.saveSetting(db, first, "a", "y", NOW)
    await personal.saveSetting(db, first, "b", null, NOW)
    expect(await personal.readSettings(db, first)).toEqual({
      a: "y",
      c: false,
      d: [1, { e: null }],
      f: "",
    })
  })
})

describe("rules", () => {
  const save = (id: string, n: number, now: number, name = "Name") =>
    personal.saveRule(db, first, { id, name, rule: ruleOf(n) }, now)

  it("are listed with the last changed one first", async () => {
    await save("a", 1, NOW)
    await save("b", 2, NOW + 1)
    await save("a", 3, NOW + 2, "New name")
    expect(await personal.listRules(db, first)).toEqual([
      {
        id: "a",
        name: "New name",
        rule: ruleOf(3),
        ruleHash: hashOf(3),
        createdTs: NOW,
        updatedTs: NOW + 2,
        committedTs: null,
      },
      {
        id: "b",
        name: "Name",
        rule: ruleOf(2),
        ruleHash: hashOf(2),
        createdTs: NOW + 1,
        updatedTs: NOW + 1,
        committedTs: null,
      },
    ])
  })

  it("stay final when renamed, and become drafts again when changed", async () => {
    const committed = async () =>
      (await personal.listRules(db, first))[0]?.committedTs
    const commit = (n: number, now: number) =>
      personal.commitRule(db, first, "a", hashOf(n), now)

    expect(await commit(1, NOW)).toBe(false)
    await save("a", 1, NOW)
    expect(await commit(2, NOW)).toBe(false)
    expect(await committed()).toBe(null)
    expect(await commit(1, NOW + 5)).toBe(true)
    // The first time is the one that counts.
    expect(await commit(1, NOW + 9)).toBe(true)
    expect(await committed()).toBe(NOW + 5)

    await save("a", 1, NOW + 10, "Other name")
    expect(await committed()).toBe(NOW + 5)
    await save("a", 2, NOW + 11)
    expect(await committed()).toBe(null)
  })

  it("have to be valid", async () => {
    const broken = { ...RULE, maxEntries: 0 }
    await expect(
      personal.saveRule(db, first, { id: "a", name: "", rule: broken }, NOW)
    ).rejects.toThrow("not a valid rule")
    await expect(
      personal.recordTrial(db, first, { ...trial(), rule: broken })
    ).rejects.toThrow("not a valid rule")
    expect(await personal.listRules(db, first)).toEqual([])
  })

  it("leave their trials behind when they are deleted", async () => {
    await save("a", 1, NOW)
    await personal.recordTrial(db, first, { ...trial(), rule: ruleOf(1) })
    await personal.deleteRule(db, first, "a")
    expect(await personal.listRules(db, first)).toEqual([])
    expect(await personal.countTried(db, first, "windows")).toBe(1)
  })
})

describe("trials", () => {
  const record = (id: string, n: number, more = {}) =>
    personal.recordTrial(db, first, {
      ...trial(),
      id,
      rule: ruleOf(n),
      ...more,
    })

  it("count different rules, per dataset", async () => {
    expect(await record("a", 1)).toEqual({ recorded: true, tried: 1 })
    expect(await record("b", 1)).toEqual({ recorded: true, tried: 1 })
    expect(await record("c", 2)).toEqual({ recorded: true, tried: 2 })
    // New weeks were added: still the same history, so still the same count.
    expect(await record("d", 3, { datasetVersion: "v2" })).toEqual({
      recorded: true,
      tried: 3,
    })
    expect(await record("e", 1, { datasetId: "hourly" })).toEqual({
      recorded: true,
      tried: 1,
    })
    // The same rule with its parts in another order is not another rule.
    const { cooldown, ...rest } = ruleOf(1)
    expect(await record("f", 1, { rule: { cooldown, ...rest } })).toEqual({
      recorded: true,
      tried: 3,
    })
  })

  it("never change once they are there", async () => {
    await record("a", 1)
    await record("a", 2, { verdict: "promising" })
    const { rows } = await personal.listTrials(db, first)
    expect(rows).toEqual([
      {
        ...trial(),
        id: "a",
        userId: "owner",
        rule: ruleOf(1),
        ruleHash: hashOf(1),
      },
    ])
  })

  it("allow one look at the locked weeks per rule and dataset", async () => {
    const locked = { locked: true }
    expect((await record("a", 1)).recorded).toBe(true)
    expect((await record("b", 1, locked)).recorded).toBe(true)
    expect((await record("c", 1, locked)).recorded).toBe(false)
    // Sending the first one again is not a second look.
    expect((await record("b", 1, locked)).recorded).toBe(true)
    expect((await record("d", 2, locked)).recorded).toBe(true)
    expect(
      (await record("e", 1, { ...locked, datasetId: "hourly" })).recorded
    ).toBe(true)
    expect((await record("f", 1)).recorded).toBe(true)
    const { rows } = await personal.listTrials(db, first)
    expect(rows.flatMap(({ id, locked }) => (locked ? id : [])).sort()).toEqual(
      ["b", "d", "e"]
    )
  })

  it("are not mixed up with somebody else's trial of the same name", async () => {
    const locked = { ...trial(), rule: ruleOf(1), locked: true }
    await personal.recordTrial(db, second, { ...locked, id: "same" })
    await personal.recordTrial(db, first, { ...locked, id: "mine" })
    expect(
      await personal.recordTrial(db, first, { ...locked, id: "same" })
    ).toEqual({ recorded: false, tried: 1 })
  })

  it("are listed page by page, all or for one dataset", async () => {
    for (let i = 0; i < 7; i++)
      await record(`t${i}`, i, {
        ts: NOW + Math.floor(i / 3),
        datasetId: i % 2 ? "hourly" : "windows",
      })
    const ids = async (datasetId?: string) =>
      (
        await all((cursor) =>
          personal.listTrials(db, first, {
            limit: 2,
            cursor,
            ...(datasetId === undefined ? {} : { datasetId }),
          })
        )
      ).map((row) => row.id)
    expect(await ids()).toEqual(["t6", "t5", "t4", "t3", "t2", "t1", "t0"])
    expect(await ids("hourly")).toEqual(["t5", "t3", "t1"])
  })
})

describe("the bot's record", () => {
  const save = (id: string, history: Partial<inPersonal.BotHistory>) =>
    personal.saveBotHistory(db, first, { run: run({ id }), ...history })

  it("counts the runs of one bot on the list alone when it is named", async () => {
    const own = newRunId(false, NOW, "b00001")
    const old = newRunId(false, NOW)
    for (const id of [own, old])
      await save(id, { fills: [fill()], orders: [order()] })
    for (const [botId, id] of [
      ["b00001", own],
      ["paper", old],
    ] as const) {
      const legs = await personal.listLegTallies(db, first, "paper", { botId })
      const orders = await personal.listOrderTallies(db, first, "paper", {
        botId,
      })
      expect([...legs, ...orders].map(({ runId }) => runId)).toEqual([id, id])
    }
    expect(await personal.listLegTallies(db, first, "paper")).toHaveLength(2)
  })

  it("tells the contracts that a strategy sold from those that it bought", async () => {
    const sale = (id: string, changes: Partial<Order>, price: number) => ({
      orders: [order({ clientId: id, book: "ask", ...changes })],
      fills: [fill({ id, clientId: id, book: "ask", price, qty: 100 })],
    })
    const stopped = sale("stop", { reduceOnly: true }, 7_400)
    const target = sale("target", { reason: WAITING_AT_TARGET }, 7_500)
    // The same side of the book, and a purchase of NO.
    const opened = sale("no", {}, 7_000)
    const all = [stopped, target, opened]
    await save("run-1", {
      orders: [order(), ...all.flatMap(({ orders }) => orders)],
      fills: [
        fill({ price: 7_000, qty: 200 }),
        ...all.flatMap(({ fills }) => fills),
      ],
    })
    const [tally] = await personal.listLegTallies(db, first, "paper")
    expect(tally).toMatchObject({
      ...{ yesQty: 200, noQty: 300 },
      closed: { yesQty: 0, yesValue: 0, noQty: 200, noValue: 1_490_000 },
    })
    await save("run-2", { orders: [order()], fills: [fill()] })
    const [plain] = await personal.listLegTallies(db, first, "paper", {
      runId: "run-2",
    })
    expect(plain).not.toHaveProperty("closed")
  })

  it("adds the fills of a market up and names its result once it is known", async () => {
    await db
      .insert(schema.outcomes)
      .values({ ...outcome({ ticker: "WON" }), recordedTs: NOW })
      .onConflictDoNothing()
    const one = { ticker: "WON", price: 4_000, qty: 200, fee: 30_000 }
    await save("run-1", {
      fills: [
        fill({ ...one, id: "a", book: "bid", ts: NOW }),
        fill({ ...one, id: "b", book: "bid", price: 5_000, ts: NOW + 2 }),
        fill({ ...one, id: "c", book: "ask", price: 7_000, ts: NOW + 1 }),
        fill({ ...one, id: "d", book: "ask", ticker: "OPEN", ts: NOW + 9 }),
      ],
    })
    await save("run-2", {
      fills: [fill({ ...one, id: "a", book: "bid", ts: NOW + 5 })],
    })
    const none = { leg: null, yesQty: 0, yesValue: 0, noQty: 0, noValue: 0 }
    expect(await personal.listLegTallies(db, first, "paper")).toEqual([
      {
        ...none,
        runId: "run-1",
        ticker: "OPEN",
        ts: NOW + 9,
        result: null,
        noQty: 200,
        noValue: 800_000,
        fees: 30_000,
      },
      {
        ...none,
        runId: "run-2",
        ticker: "WON",
        ts: NOW + 5,
        result: "yes",
        yesQty: 200,
        yesValue: 800_000,
        fees: 30_000,
      },
      {
        leg: null,
        runId: "run-1",
        ticker: "WON",
        ts: NOW + 2,
        result: "yes",
        yesQty: 400,
        yesValue: 1_800_000,
        noQty: 200,
        noValue: 1_400_000,
        fees: 90_000,
      },
    ])
    expect(await personal.listLegTallies(db, first, "demo")).toEqual([])
    const only = await personal.listLegTallies(db, first, "paper", {
      runId: "run-2",
    })
    expect(only.map(({ runId, ticker }) => [runId, ticker])).toEqual([
      ["run-2", "WON"],
    ])
  })

  it("adds the fills up for each strategy of a set, as the ids of its orders name it", async () => {
    const window = "KXBTC15M-26DEC281215-15"
    const ether = "KXETH15M-26DEC281215-15"
    const level = "KXBTCD-26DEC2817-T187499.99"
    /** An order's id as the bot writes it: the run, the leg where there is one, the market and a number. */
    const sent = (run: string, leg: string | null, ticker: string, n: number) =>
      newClientId(orderPrefix(run, leg), ticker, n)
    const one = { price: 4_000, qty: 100, fee: 10_000, book: "bid" } as const
    let next = 0
    const bought = (ticker: string, clientId: string): Fill =>
      fill({ ...one, id: `f${next}`, ticker, clientId, ts: NOW + next++ })
    const fills: Record<string, Fill[]> = {
      // A set: "btc" buys a window twice, "eth" another one, and both of them the same level.
      rmjq2x0a: [
        bought(window, sent("rmjq2x0a", "btc", window, 1)),
        bought(window, sent("rmjq2x0a", "btc", window, 2)),
        bought(ether, sent("rmjq2x0a", "eth", ether, 1)),
        bought(level, sent("rmjq2x0a", "btc", level, 3)),
        bought(level, sent("rmjq2x0a", "12345678", level, 1)),
        // The sale of everything after a stop, which one order makes for both.
        bought(window, newClientId("rmjq2x0ax", window, 1_798_000_000)),
        // An order that names no strategy, and two that the run never sent.
        bought(window, sent("rmjq2x0a", null, window, 9)),
        bought(window, sent("rmjq2x0ab", "btc", window, 1)),
        bought(ether, "by-hand-1"),
        // No name of a strategy: a capital letter, and too long.
        bought(ether, `rmjq2x0a-Eth-${ether}-1`),
        bought(ether, `rmjq2x0a-123456789-${ether}-1`),
      ],
      // An older id with a dash in it, and a run of one rule.
      "run-1": [bought(window, sent("run-1", "s1", window, 1))],
      rone: [bought(window, sent("rone", null, window, 1))],
    }
    for (const [id, own] of Object.entries(fills))
      await save(id, { fills: own })

    const tallies = await personal.listLegTallies(db, first, "paper")
    const found = Object.fromEntries(
      tallies.map(({ runId, ticker, leg, yesQty }) => [
        `${runId} ${ticker} ${leg}`,
        yesQty,
      ])
    )
    expect(found).toEqual({
      [`rmjq2x0a ${window} btc`]: 200,
      [`rmjq2x0a ${window} null`]: 300,
      [`rmjq2x0a ${ether} eth`]: 100,
      [`rmjq2x0a ${ether} null`]: 300,
      [`rmjq2x0a ${level} btc`]: 100,
      [`rmjq2x0a ${level} 12345678`]: 100,
      [`run-1 ${window} s1`]: 100,
      [`rone ${window} null`]: 100,
    })
    expect(tallies).toHaveLength(8)
    // The database reads an id the way the bot's own code does.
    const expected: Record<string, number> = {}
    for (const [id, own] of Object.entries(fills))
      for (const { ticker, clientId, qty } of own) {
        const key = `${id} ${ticker} ${legIdOf(clientId, id, ticker)}`
        expected[key] = (expected[key] ?? 0) + qty
      }
    expect(found).toEqual(expected)
    // Added up without the strategies, a market has every fill of its run.
    for (const [id, own] of Object.entries(fills)) {
      const whole = mergeTallies(tallies.filter(({ runId }) => runId === id))
      expect(whole).toHaveLength(new Set(own.map(({ ticker }) => ticker)).size)
      for (const { ticker, yesQty, yesValue, fees, ts } of whole) {
        const of = own.filter((bought) => bought.ticker === ticker)
        expect({ yesQty, yesValue, fees, ts }).toEqual({
          yesQty: of.length * one.qty,
          yesValue: of.length * one.qty * one.price,
          fees: of.length * one.fee,
          ts: Math.max(...of.map((bought) => bought.ts)),
        })
      }
    }
    // A bot of the list has its name at the end of its runs. The others are of the old one.
    const named = "rmjq2x0abb0000z"
    await save(named, {
      fills: [bought(window, sent(named, "btc", window, 1))],
    })
    const of = async (botId: string) =>
      (await personal.listLegTallies(db, first, "paper", { botId })).length
    expect(await of("b0000z")).toBe(1)
    expect(await of("paper")).toBe(8)
    expect(await personal.listLegTallies(db, first, "demo")).toEqual([])
    expect(await personal.listLegTallies(db, second, "paper")).toEqual([])
  })

  it("counts what became of the orders of each run, on each series by itself", async () => {
    const ended = (
      id: string,
      status: Order["status"],
      filledQty: number,
      ticker = "KXBTC15M-1"
    ) => order({ clientId: id, status, qty: 300, filledQty, ticker })
    await save("run-1", {
      orders: [
        ended("a", "filled", 300),
        ended("b", "canceled", 100),
        ended("c", "canceled", 0),
        ended("d", "rejected", 0),
        ended("e", "resting", 100),
        ended("f", "filled", 300, "KXEURUSD15M-1"),
      ],
    })
    const found = await personal.listOrderTallies(db, first, "paper")
    expect(found.sort((a, b) => (a.series < b.series ? -1 : 1))).toEqual([
      {
        runId: "run-1",
        series: "KXBTC15M",
        sent: 5,
        filled: 1,
        partly: 1,
        unfilled: 2,
        open: 1,
        qty: 1_500,
        filledQty: 500,
      },
      {
        ...{ runId: "run-1", series: "KXEURUSD15M", sent: 1, filled: 1 },
        ...{ partly: 0, unfilled: 0, open: 0, qty: 300, filledQty: 300 },
      },
    ])
    expect(await personal.listOrderTallies(db, first, "live")).toEqual([])
  })
})

describe("the bot's history", () => {
  const save = (history: Partial<inPersonal.BotHistory>) =>
    personal.saveBotHistory(db, first, { run: run(), ...history })
  const orders = () => personal.listOrders(db, first, "run-1")

  it("moves runs and orders forward, never back", async () => {
    const filled: Partial<Order> = {
      status: "filled",
      orderId: "exchange-1",
      filledQty: 1_000,
      avgPrice: 5_600.5,
      updatedTs: NOW + 10,
    }
    await save({ orders: [order()] })
    const resting = { status: "resting", updatedTs: NOW + 5 } as const
    await save({
      run: run({ pnl: 5, updatedTs: NOW + 10, endedTs: NOW + 10 }),
      // Two states of one order at once: the later one counts, in either order.
      orders: [
        order(filled),
        order(resting),
        order({ ...resting, clientId: "order-2" }),
        order({ ...filled, clientId: "order-2" }),
      ],
    })
    await save({
      run: run({ pnl: -9 }),
      orders: [order({ status: "canceled", updatedTs: NOW + 9 })],
    })
    expect((await orders()).rows).toEqual([
      order({ ...filled, clientId: "order-2" }),
      order(filled),
    ])
    expect((await personal.listRuns(db, first)).rows).toEqual([
      run({ pnl: 5, updatedTs: NOW + 10, endedTs: NOW + 10 }),
    ])
  })

  it("lists the orders on some series alone, page by page", async () => {
    const tickers = [
      "KXBTC15M-1",
      "KXEURUSD15M-1",
      "KXEURUSDAH-1",
      "KXBTC15M-2",
    ]
    await save({
      orders: tickers.map((ticker, at) =>
        order({ clientId: `order-${at}`, ticker, createdTs: NOW + at })
      ),
    })
    const listed = async (series: string[], cursor: string | null = null) => {
      const { rows, next } = await personal.listOrders(db, first, "run-1", {
        ...{ series, cursor, limit: 1 },
      })
      return { tickers: rows.map(({ ticker }) => ticker), next }
    }
    const page = await listed(["KXBTC15M"])
    expect(page.tickers).toEqual(["KXBTC15M-2"])
    const last = await listed(["KXBTC15M"], page.next)
    expect(last).toEqual({ tickers: ["KXBTC15M-1"], next: null })
    // A series whose name only begins the same way is another one.
    expect((await listed(["KXEURUSD15M"])).next).toBeNull()
    expect((await listed([])).tickers).toEqual([])
  })

  it("keeps the first version of a fill and of a point in time", async () => {
    await save({ fills: [fill()], equity: [{ ts: NOW, pnl: 1 }] })
    await save({
      fills: [fill({ price: 1 }), fill({ id: "fill-2" })],
      equity: [
        { ts: NOW, pnl: 2 },
        { ts: NOW + 1, pnl: 3 },
      ],
    })
    expect((await personal.listFills(db, first, "run-1")).rows).toEqual([
      fill({ id: "fill-2" }),
      fill(),
    ])
    expect(await personal.listEquity(db, first, "run-1")).toEqual([
      { ts: NOW, pnl: 1 },
      { ts: NOW + 1, pnl: 3 },
    ])
  })

  it("saves all of it or nothing", async () => {
    await expect(
      save({ orders: [order()], fills: [fill({ qty: 0.5 })] })
    ).rejects.toThrow()
    expect((await personal.listRuns(db, first)).rows).toEqual([])
    expect((await orders()).rows).toEqual([])
  })

  it("takes a long outage at once and pages through it without gaps", async () => {
    const fills: Fill[] = Array.from({ length: 1_203 }, (_, i) =>
      fill({ id: `fill-${i}`, ts: NOW + Math.floor(i / 4) })
    )
    const equity = fills.map((_, i) => ({ ts: NOW + i, pnl: 1 - i }))
    const many = fills.map((_, i) =>
      order({ clientId: `order-${i}`, createdTs: NOW + i })
    )
    await save({ fills, equity, orders: many })
    const found = await all((cursor) =>
      personal.listFills(db, first, "run-1", { limit: 100, cursor })
    )
    expect(found.map((row) => row.ts)).toEqual(
      fills.map((row) => row.ts).toReversed()
    )
    expect(new Set(found.map((row) => row.id)).size).toBe(1_203)
    expect(
      await db
        .select({ ts: schema.botEquity.ts, pnl: schema.botEquity.pnl })
        .from(schema.botEquity)
        .orderBy(schema.botEquity.ts)
    ).toEqual(equity)
    expect(
      await all((cursor) =>
        personal.listOrders(db, first, "run-1", { limit: 500, cursor })
      )
    ).toEqual(many.toReversed())
  })

  it("shows a run of 31 days from its start to its end in at most 400 points", async () => {
    const minutes = 31 * 24 * 60
    // Profit goes up and down all the time. One minute each is the worst and the best.
    const equity = Array.from({ length: minutes + 1 }, (_, i) => ({
      ts: NOW + i * 60_000,
      pnl: i === 0 ? 0 : ((i * 7_919) % 1_000) - 500,
    }))
    const worst = { ts: NOW + 12_345 * 60_000, pnl: -9_000_000 }
    const best = { ts: NOW + 23_456 * 60_000, pnl: 9_000_000 }
    equity[12_345] = worst
    equity[23_456] = best
    await save({ equity })
    // Another run at the same time has no say in it.
    await save({ run: run({ id: "run-2" }), equity: [{ ts: NOW - 1, pnl: 5 }] })

    const curve = await personal.listEquity(db, first, "run-1")
    expect(curve.length).toBeLessThanOrEqual(400)
    expect(curve.length).toBeGreaterThan(390)
    expect(curve[0]).toEqual({ ts: NOW, pnl: 0 })
    expect(curve.at(-1)).toEqual(equity.at(-1))
    expect(curve).toContainEqual(worst)
    expect(curve).toContainEqual(best)
    // Real points only, in order, and no stretch of the run is missing.
    const written = new Map(equity.map(({ ts, pnl }) => [ts, pnl]))
    curve.forEach(({ ts, pnl }, i) => {
      expect(written.get(ts)).toBe(pnl)
      const before = curve[i - 1]?.ts ?? NOW - 1
      expect(ts).toBeGreaterThan(before)
      expect(ts - before).toBeLessThan((2 * minutes * 60_000) / 199 + 60_000)
    })
  })

  it("keeps every point of a curve of 400, and thins one of 401", async () => {
    // All but the last within a second: evenly cut steps would keep only a few.
    const equity = Array.from({ length: 400 }, (_, i) => ({
      ts: i === 399 ? NOW + 86_400_000 : NOW + i,
      pnl: i,
    }))
    await save({ equity })
    expect(await personal.listEquity(db, first, "run-1")).toEqual(equity)
    await save({ equity: [{ ts: NOW + 500, pnl: 0 }] })
    expect((await personal.listEquity(db, first, "run-1")).length).toBeLessThan(
      400
    )
  })

  it("has no curve before the first point, and one point after it", async () => {
    await save({})
    expect(await personal.listEquity(db, first, "run-1")).toEqual([])
    await save({ equity: [{ ts: NOW, pnl: 0 }] })
    expect(await personal.listEquity(db, first, "run-1")).toEqual([
      { ts: NOW, pnl: 0 },
    ])
  })

  it("lists runs newest first, page by page", async () => {
    for (let i = 0; i < 5; i++)
      await save({ run: run({ id: `run-${i}`, startedTs: NOW + i }) })
    const found = await all((cursor) =>
      personal.listRuns(db, first, { limit: 2, cursor })
    )
    expect(found.map((row) => row.id)).toEqual([
      "run-4",
      "run-3",
      "run-2",
      "run-1",
      "run-0",
    ])
  })

  it("lists the runs that traded some kinds of money only, and pages through those", async () => {
    const modes = ["live", "paper", "demo", "live", "paper"] as const
    for (const [i, mode] of modes.entries())
      await save({ run: run({ id: `run-${i}`, mode, startedTs: NOW + i }) })
    const idsOf = async (wanted: readonly RunMode[]): Promise<string[]> =>
      (
        await all((cursor) =>
          personal.listRuns(db, first, { limit: 1, cursor, modes: wanted })
        )
      ).map(({ id }) => id)
    expect(await idsOf(["live"])).toEqual(["run-3", "run-0"])
    expect(await idsOf(["paper", "demo"])).toEqual(["run-4", "run-2", "run-1"])
  })

  it("lists the runs of one bot only", async () => {
    const bots = ["b00001", "b00002"].map((id, at) =>
      newRunId(false, NOW + at, id)
    )
    const [one, two] = bots as [string, string]
    // The time of this one ends like the first bot.
    const old = "rmjb00001"
    const real = newRunId(true, NOW)
    for (const [at, id] of [old, one, two].entries())
      await save({ run: run({ id, startedTs: NOW + at }) })
    await save({ run: run({ id: real, mode: "live", startedTs: NOW + 9 }) })
    const of = async (botId?: string) =>
      (await personal.listRuns(db, first, { botId })).rows.map(({ id }) => id)
    expect(await of()).toEqual([real, two, one, old])
    expect(await of("b00001")).toEqual([one])
    expect(await of("b00002")).toEqual([two])
    expect(await of("b00003")).toEqual([])
    expect(await of("paper")).toEqual([old])
    expect(await of("real")).toEqual([real])
    for (const row of (await personal.listRuns(db, first)).rows)
      expect(await of(botOfRun(row))).toContain(row.id)
  })

  it("gives a run on the demo exchange to the bot on paper, and finds the newest of every bot", async () => {
    const at = (ts: number, botId?: string) => newRunId(false, NOW + ts, botId)
    const runs = [
      { id: at(0), mode: "paper" as const },
      { id: at(1), mode: "demo" as const },
      { id: at(2, "b00001"), mode: "paper" as const },
      { id: at(3, "b00001"), mode: "paper" as const },
      { id: newRunId(true, NOW + 4), mode: "live" as const },
    ]
    for (const [index, { id, mode }] of runs.entries())
      await save({ run: run({ id, mode, startedTs: NOW + index }) })
    const newest = await personal.listNewestRuns(db, first)
    expect(newest.map((one) => [botOfRun(one), one.id]).sort()).toEqual([
      ["b00001", at(3, "b00001")],
      ["paper", at(1)],
      ["real", newRunId(true, NOW + 4)],
    ])
    const { rows } = await personal.listRuns(db, first, { botId: "paper" })
    expect(rows.map(({ id }) => id)).toEqual([at(1), at(0)])
  })

  it("cannot be attached to somebody else's run, not even by hand", async () => {
    await save({})
    await personal.saveSetting(db, second, "a", 1, NOW)
    await expect(
      db
        .insert(schema.botEquity)
        .values({ userId: "second", runId: "run-1", ts: NOW, pnl: 1 })
    ).rejects.toThrow()
  })
})

describe("alerts", () => {
  it("are kept once", async () => {
    const list = Array.from({ length: 5 }, (_, i) =>
      alert(`a${i}`, NOW + Math.floor(i / 2), "Test")
    )
    await personal.saveAlerts(db, first, list.slice(0, 3))
    await personal.saveAlerts(db, first, [...list, ...list])
    await personal.saveAlerts(db, first, [])
    const kept = await db
      .select({ alert: schema.alerts.alert })
      .from(schema.alerts)
      .orderBy(schema.alerts.id)
    expect(kept.map((row) => row.alert)).toEqual(list)
  })
})

describe("connected keys", () => {
  const credential: inPersonal.ApiCredential = {
    vaultEntry: "env:TEST_KEY_ID",
    exchange: "kalshi",
    permission: "read",
    createdTs: NOW,
    checkedTs: null,
  }

  const noted = () =>
    db
      .select({
        vaultEntry: schema.apiCredentials.vaultEntry,
        exchange: schema.apiCredentials.exchange,
        permission: schema.apiCredentials.permission,
        createdTs: schema.apiCredentials.createdTs,
        checkedTs: schema.apiCredentials.checkedTs,
      })
      .from(schema.apiCredentials)

  it("are noted with what they may do and when that was last checked", async () => {
    await personal.saveCredential(db, first, credential)
    const checked = {
      ...credential,
      permission: "trade",
      checkedTs: NOW + 9,
    } as const
    await personal.saveCredential(db, first, { ...checked, createdTs: NOW + 9 })
    expect(await noted()).toEqual([checked])
  })

  it("never include the key", async () => {
    for (const vaultEntry of [
      "-----BEGIN PRIVATE KEY-----",
      "env:-----BEGIN PRIVATE KEY-----\nMC4CAQAw",
      "env:MC4CAQAwBQYDK2VwBCIEIA+/=",
      "0d6e8a52-0000-4000-8000-000000000000",
      `env:${"A".repeat(65)}`,
      "env:",
      "",
    ])
      await expect(
        personal.saveCredential(db, first, { ...credential, vaultEntry })
      ).rejects.toThrow("not the name of a vault entry")
    expect(await noted()).toEqual([])
  })
})
