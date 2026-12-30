import {
  DEFAULT_LIMITS,
  planFor,
  REAL_LIMITS,
  REAL_MONEY,
  type Rule,
} from "@ktrader/core"
import { EVERY_MINUTE } from "@ktrader/core/rules/learned-odds"
import { PRICE_ONE } from "@ktrader/core/units"
import { findVersion, STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import {
  assignRule,
  botFolder,
  type Db,
  type DocumentStore,
  memoryStore,
  recordTrial,
  saveBotHistory,
  saveRule,
  setBotMoney,
  startPaperRun,
} from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import {
  openTestDatabase,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import { trial } from "@ktrader/db/testing/samples"
import { sampleDays, saveStrategies } from "@ktrader/live/testing/strategies"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import type { BotTools } from "../api/bot/service"
import type { BotSide } from "../bot/side"
import { readStrategiesPage, type StrategyRow } from "./load"

const HOUR = 3_600_000
const DAY = 24 * HOUR
const NOW = Date.UTC(2026, 11, 29, 19)
const FAVORITES = findVersion("learned-odds@4")?.rule ?? EVERY_MINUTE
const OWN: Rule = { ...EVERY_MINUTE, cooldown: 120 }
const UNNAMED: Rule = { ...EVERY_MINUTE, cooldown: 180 }

let test: TestDatabase
beforeAll(async () => {
  test = await openTestDatabase()
  await ensureSchema(test.db)
})
afterAll(() => test.close())

const toolsFor = (
  userId: string,
  store: DocumentStore,
  openDb: () => Promise<Db | null>
): Record<BotSide, BotTools> => {
  const tools = (side: BotSide): BotTools => ({
    sample: null,
    viewer: { userId, role: "owner", side },
    store,
    openDb,
    commit: null,
    now: () => NOW,
    newId: () => "id",
  })
  return { paper: tools("paper"), real: tools("real") }
}

const blobStore = (): DocumentStore => ({ ...memoryStore(), kind: "blob" })
const away = () => Promise.reject(new Error("no answer"))

const runOf = (id: string, mode: "paper" | "live", rule: Rule, ts = NOW) => ({
  run: {
    id,
    mode,
    plan: planFor(rule),
    limits: DEFAULT_LIMITS,
    limitChanges: [],
    startedTs: ts,
    updatedTs: ts,
    endedTs: null,
    stopReason: null,
    pnl: 0,
    fees: 0,
  },
  orders: [],
  fills: [],
  equity: [],
})

describe("the Strategies page", () => {
  it("lists every version of the catalog, also before anything is known", async () => {
    const found = await readStrategiesPage(
      toolsFor("new", blobStore(), () => Promise.resolve(null))
    )
    expect(found.problems).toEqual([])
    expect(found.own).toEqual([])
    expect(found.isPaperRun).toBe(false)
    const rows = found.strategies.flatMap((one) => one.rows)
    expect(rows.map(({ ref }) => ref)).toEqual(
      STRATEGY_VERSIONS.map(({ id }) => `version:${id}`)
    )
    for (const row of rows)
      expect(row).toMatchObject({
        followed: null,
        backtested: null,
        traded: { paper: null, real: null },
        // What a bot trades to which nothing was assigned.
        assigned: row.ref === "version:learned-odds@2" ? ["paper", "real"] : [],
      })
  })

  it("puts results, backtests and runs with the strategy they belong to", async () => {
    const who = { userId: "busy", role: "owner" } as const
    const store = blobStore()
    const { db } = test
    const tools = toolsFor("busy", store, () => Promise.resolve(db))
    await saveStrategies(store, who, "KXBTC15M", {
      through: NOW,
      versions: STRATEGY_VERSIONS.filter(
        ({ id }) => id === "learned-odds@4"
      ).map(({ hash }) => ({
        hash,
        from: NOW - 10 * DAY,
        days: sampleDays(NOW, 10, 20, 7_000, () => 15),
      })),
    })
    await saveRule(db, who, { id: "own", name: "Mine", rule: OWN }, NOW)
    for (const [id, ts, net] of [
      ["old", NOW - DAY, -50],
      ["new", NOW, 70],
    ] as const)
      await recordTrial(db, who, {
        ...trial({
          id,
          ts,
          rule: { ...OWN, size: { kind: "contracts", contracts: 5 } },
        }),
        stats: { ...trial().stats, net },
      })
    await saveBotHistory(db, who, runOf("m1", "live", FAVORITES))
    await saveBotHistory(db, who, runOf("r1", "paper", UNNAMED))
    await saveBotHistory(db, who, runOf("r2", "paper", OWN, NOW - DAY))
    await assignRule(store, tools.real.viewer, NOW, FAVORITES)
    await assignRule(store, tools.paper.viewer, NOW, OWN)

    const { strategies, own, problems } = await readStrategiesPage(tools)
    expect(problems).toEqual([])
    const row = (ref: string): StrategyRow | undefined =>
      [...strategies.flatMap((one) => one.rows), ...own].find(
        (one) => one.ref === ref
      )
    const favorites = row("version:learned-odds@4")
    expect(favorites).toMatchObject({
      followed: {
        stats: { trades: 200, days: 10, winRate: 0.75 },
        tradesADay: 20,
      },
      traded: { paper: null, real: { runs: 1 } },
      assigned: ["real"],
    })
    // Three of four pay a dollar, and each cost 70 cents and one of fees.
    expect(favorites?.followed?.stats.net).toBeCloseTo(
      0.75 * PRICE_ONE - 7_100,
      6
    )
    expect(row("version:learned-odds@2")?.assigned).toEqual([])
    expect(own.map(({ ref, name }) => [ref, name])).toEqual([
      ["saved:own", "Mine"],
      ["run:r1", null],
    ])
    expect(row("saved:own")).toMatchObject({
      followed: null,
      // Whatever its size was, it is the same strategy.
      backtested: { count: 2, ts: NOW, stats: { net: 70 } },
      traded: { paper: { runs: 1 }, real: null },
      assigned: ["paper"],
    })
  })

  it("says that the paper bot is on the 90-day run", async () => {
    const store = blobStore()
    const tools = toolsFor("proof", store, () => Promise.resolve(null))
    await startPaperRun(store, tools.paper.viewer, NOW, true)
    expect((await readStrategiesPage(tools)).isPaperRun).toBe(true)
  })

  it("shows nothing as assigned while the owner's choice is lost, so that it can be assigned again", async () => {
    const store = blobStore()
    const tools = toolsFor("lost", store, () => Promise.resolve(null))
    const { viewer } = tools.real
    await store.write(`${botFolder(viewer)}control.json`, "{ not json")
    // The size and the limits are back, the strategy is not.
    const { bankroll, sizing, minTrade, maxTrade } = REAL_MONEY
    const money = { bankroll, sizing, minTrade, maxTrade }
    await setBotMoney(store, viewer, NOW, money, REAL_LIMITS, false)
    const assigned = async () =>
      (await readStrategiesPage(tools)).strategies
        .flatMap(({ rows }) => rows)
        .filter((row) => row.assigned.includes("real"))
        .map(({ ref }) => ref)
    expect(await assigned()).toEqual([])
    await assignRule(store, viewer, NOW, EVERY_MINUTE)
    expect(await assigned()).toEqual(["version:learned-odds@2"])
  })

  it("shows the strategies when nothing answers, and says what is missing", async () => {
    const store: DocumentStore = {
      kind: "blob",
      read: away,
      write: away,
      compareAndSwap: away,
      list: away,
      remove: away,
    }
    const { strategies, problems } = await readStrategiesPage(
      toolsFor("away", store, away)
    )
    expect(strategies.flatMap((one) => one.rows)).toHaveLength(
      STRATEGY_VERSIONS.length
    )
    expect(strategies.flatMap((one) => one.rows)[0]?.assigned).toEqual([])
    expect(problems).toHaveLength(3)
  })
})
