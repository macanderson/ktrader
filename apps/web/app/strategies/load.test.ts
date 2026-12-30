import {
  type BotStatus,
  DEFAULT_LIMITS,
  planFor,
  type Rule,
} from "@ktrader/core"
import { EVERY_MINUTE } from "@ktrader/core/rules/learned-odds"
import { PRICE_ONE } from "@ktrader/core/units"
import {
  bodyHash,
  findVersion,
  STRATEGY_VERSIONS,
} from "@ktrader/core/strategy/catalog"
import {
  assignRule,
  botFolder,
  type Db,
  type DocumentStore,
  memoryStore,
  NO_SIGNALS,
  recordTrial,
  saveBotHistory,
  saveRule,
  setBotMoney,
  startPaperRun,
  writeBotStatus,
} from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { outcomes } from "@ktrader/db/schema"
import {
  openTestDatabase,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import { fill, outcome, trial } from "@ktrader/db/testing/samples"
import { sampleDays, saveStrategies } from "@ktrader/live/testing/strategies"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import type { BotTools } from "../api/bot/service"
import type { BotSide } from "../bot/side"
import { recordEnd, recordStart } from "../../lib/backtest/server/record"
import {
  readStrategiesPage,
  readStrategyResult,
  type StrategyRow,
} from "./load"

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

const STATUS: BotStatus = {
  runId: "r",
  heartbeatTs: NOW,
  revision: 0,
  mode: "paper",
  state: "running",
  stopReason: null,
  note: "",
  limits: DEFAULT_LIMITS,
  cash: 0,
  atRisk: 0,
  pnlToday: 0,
  pnlTotal: 0,
  feesTotal: 0,
  drawdown: 0,
  openOrders: [],
  positions: [],
  armedUntil: 0,
  rule: null,
  shift: {
    holder: "shift-1",
    startedTs: NOW - HOUR,
    endsTs: null,
    leaseUntil: NOW + HOUR,
  },
  signals: NO_SIGNALS,
  problem: null,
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
        coins: [],
        backtested: null,
        // What a bot trades to which nothing was assigned.
        assigned: row.ref === "version:learned-odds@5" ? ["paper", "real"] : [],
      })
  })

  it("puts results, backtests and runs with the strategy they belong to", async () => {
    const who = { userId: "busy", role: "owner" } as const
    const store = blobStore()
    const { db } = test
    const tools = toolsFor("busy", store, () => Promise.resolve(db))
    const favorite = STRATEGY_VERSIONS.filter(
      ({ id }) => id === "learned-odds@4"
    )
    await saveStrategies(store, who, "KXBTC15M", {
      through: NOW,
      versions: favorite.map(({ hash }) => ({
        hash,
        from: NOW - 10 * DAY,
        days: sampleDays(NOW, 10, 20, 7_000, () => 15),
      })),
    })
    // The same version on two more coins, each with numbers of its own. XRP lost.
    await saveStrategies(store, who, "KXETH15M", {
      through: NOW,
      versions: favorite.map(({ hash }) => ({
        hash,
        from: NOW - 4 * DAY,
        days: sampleDays(NOW, 4, 10, 6_000, () => 7),
      })),
    })
    await saveStrategies(store, who, "KXXRP15M", {
      through: NOW - DAY,
      versions: favorite.map(({ hash }) => ({
        hash,
        from: NOW - 3 * DAY,
        days: sampleDays(NOW - DAY, 2, 8, 5_000, () => 2),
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
    // Bitcoin first, then the other coins in the order they are followed in. Solana has nothing yet.
    expect(favorites).toMatchObject({
      coins: [
        {
          series: "KXBTC15M",
          name: "Bitcoin",
          followed: {
            stats: { trades: 200, days: 10, winRate: 0.75 },
            from: NOW - 10 * DAY,
            through: NOW,
            tradesADay: 20,
          },
          // Its run has no fill yet.
          traded: { paper: null, real: null },
        },
        {
          series: "KXETH15M",
          name: "Ethereum",
          followed: {
            stats: { trades: 40, days: 4, winRate: 0.7 },
            tradesADay: 10,
          },
          traded: { paper: null, real: null },
        },
        {
          series: "KXXRP15M",
          name: "XRP",
          followed: {
            stats: { trades: 16, days: 2, winRate: 0.25 },
            through: NOW - DAY,
            tradesADay: 8,
          },
        },
      ],
      assigned: ["real"],
    })
    expect(favorites?.coins).toHaveLength(3)
    const [bitcoin, ether, xrp] = favorites?.coins ?? []
    // Three of four pay a dollar, and each cost 70 cents and one of fees.
    expect(bitcoin?.followed?.stats.net).toBeCloseTo(
      0.75 * PRICE_ONE - 7_100,
      6
    )
    expect(ether?.followed?.stats.net).toBeCloseTo(0.7 * PRICE_ONE - 6_100, 6)
    // One of four pays a dollar, and each cost 50 cents and one of fees.
    expect(xrp?.followed?.stats.net).toBeCloseTo(0.25 * PRICE_ONE - 5_100, 6)
    expect(row("version:learned-odds@2")?.assigned).toEqual([])
    expect(own.map(({ ref, name }) => [ref, name])).toEqual([
      ["saved:own", "Mine"],
      ["run:r1", null],
    ])
    expect(row("saved:own")).toMatchObject({
      // Nobody follows a rule that is not in the catalog, and its run has no fill.
      coins: [],
      // Whatever its size was, it is the same strategy.
      backtested: {
        count: 2,
        ts: NOW,
        stats: { net: 70 },
        // Its data is no series of Kalshi's.
        series: null,
        market: null,
      },
      assigned: ["paper"],
    })
  })

  it("counts for each coin how often a bot traded, and what one contract brought it", async () => {
    const who = { userId: "live", role: "owner" } as const
    const { db } = test
    const store = blobStore()
    const tools = toolsFor("live", store, () => Promise.resolve(db))
    const history = runOf("two-days", "paper", FAVORITES, NOW - 2 * DAY)
    // Four markets of Bitcoin's, two of Ethereum's and one that is no coin's.
    const markets = [
      ...[1, 2, 3, 4].map((n) => `KXBTC15M-LIVE-${n}`),
      ...[5, 6].map((n) => `KXETH15M-LIVE-${n}`),
      "LIVE-7",
    ]
    await saveBotHistory(db, who, {
      ...history,
      run: { ...history.run, updatedTs: NOW },
      fills: markets.map((ticker, n) =>
        fill({
          id: `live-${n}`,
          ticker,
          ts: NOW - 2 * DAY + (n + 1) * HOUR,
        })
      ),
    })
    // Two of Bitcoin's four won, and nothing else. Each cost 56 cents.
    await db.insert(outcomes).values(
      markets.map((ticker, n) => ({
        ...outcome({ ticker, result: n < 2 ? "yes" : "no" }),
        recordedTs: NOW,
      }))
    )
    // Ethereum's test is known, Bitcoin's is not: the bot's trades stand with their coin all the same.
    await saveStrategies(store, who, "KXETH15M", {
      through: NOW,
      versions: [
        {
          hash: bodyHash(FAVORITES),
          from: NOW - 4 * DAY,
          days: sampleDays(NOW, 4, 10, 6_000, () => 7),
        },
      ],
    })
    const { strategies } = await readStrategiesPage(tools)
    const coins = strategies
      .flatMap(({ rows }) => rows)
      .find(({ ref }) => ref === "version:learned-odds@4")?.coins
    expect(coins).toMatchObject([
      {
        series: "KXBTC15M",
        name: "Bitcoin",
        followed: null,
        traded: {
          paper: {
            tradesADay: 2,
            each: { trades: 4, winRate: 0.5, net: -600 },
          },
          real: null,
        },
      },
      {
        series: "KXETH15M",
        name: "Ethereum",
        followed: { stats: { trades: 40 } },
        traded: {
          paper: {
            tradesADay: 1,
            each: { trades: 2, winRate: 0, net: -5_600 },
          },
          real: null,
        },
      },
      // A market that is no coin's keeps the name of its series, and comes last.
      {
        series: "LIVE",
        name: "LIVE",
        followed: null,
        traded: { paper: { tradesADay: 0.5, each: { trades: 1 } }, real: null },
      },
    ])
  })

  it("tells the bot that trades a strategy from one that is only assigned to it", async () => {
    const store = blobStore()
    const tools = toolsFor("runs", store, () => Promise.resolve(null))
    const running = (heartbeatTs: number) =>
      writeBotStatus(store, tools.paper.viewer, {
        ...STATUS,
        heartbeatTs,
        strategy: bodyHash(FAVORITES),
      })
    const favorites = async () =>
      (await readStrategyResult(tools, { hash: bodyHash(FAVORITES) }))?.row
    await running(NOW)
    expect(await favorites()).toMatchObject({
      trading: ["paper"],
      // The next start takes what is assigned, which is another one.
      assigned: [],
    })
    // A bot that has gone silent trades nothing.
    await running(NOW - HOUR)
    expect((await favorites())?.trading).toEqual([])
  })

  it("finds the strategy of a bot and a tested rule that nobody saved", async () => {
    const who = { userId: "asks", role: "owner" } as const
    const { db } = test
    const store = blobStore()
    const tools = toolsFor("asks", store, () => Promise.resolve(db))
    await recordTrial(db, who, trial({ id: "asked", ts: NOW, rule: UNNAMED }))
    expect(await readStrategyResult(tools, { bot: "paper" })).toMatchObject({
      title: "Learned odds 5: favorites, pays up to 10¢ more",
      row: { ref: "version:learned-odds@5", assigned: ["paper", "real"] },
    })
    // It can be assigned by the name of its run, and is not listed until a bot has it.
    const which = { hash: bodyHash(UNNAMED) }
    expect(await readStrategyResult(tools, which)).toMatchObject({
      title: "A rule of your own",
      row: { ref: "trial:asked", backtested: { count: 1, id: "asked" } },
    })
    expect((await readStrategiesPage(tools)).own).toEqual([])
    await assignRule(store, tools.paper.viewer, NOW, UNNAMED)
    expect((await readStrategiesPage(tools)).own).toMatchObject([
      { ref: "trial:asked", assigned: ["paper"], trading: [] },
    ])
    expect(await readStrategyResult(tools, { bot: "paper" })).toMatchObject({
      row: { ref: "trial:asked" },
    })
    expect(await readStrategyResult(tools, { hash: bodyHash(OWN) })).toBeNull()
  })

  it("knows from the record of runs what a sum became, and how often the rule traded", async () => {
    const who = { userId: "money", role: "owner" } as const
    const { db } = test
    const store = blobStore()
    const tools = toolsFor("money", store, () => Promise.resolve(db))
    const { stats, verdict, ...started } = trial({
      id: "money",
      ts: NOW,
      rule: EVERY_MINUTE,
    })
    const account = { start: 100_000_000, end: 124_000_000, days: 10 }
    await recordStart(store, who, started.datasetId, {
      ...started,
      ruleHash: "hash",
      from: NOW - 10 * DAY,
      to: NOW,
      end: null,
    })
    await recordEnd(store, who, started.datasetId, "money", {
      ...{ kind: "result", ts: NOW, stats, verdict },
      account,
    })
    await recordTrial(db, who, { ...started, stats, verdict })
    const tested = { hash: bodyHash(EVERY_MINUTE) }
    const found = await readStrategyResult(tools, tested)
    expect(found?.row.backtested).toMatchObject({
      id: "money",
      account,
      tradesADay: stats.trades / 10,
    })
  })

  it("says whose prices the newest backtest ran with", async () => {
    const who = { userId: "ether", role: "owner" } as const
    const { db } = test
    const tools = toolsFor("ether", blobStore(), () => Promise.resolve(db))
    for (const [id, datasetId, ts] of [
      ["on-bitcoin", "btc-15m", NOW - DAY],
      ["on-ether", "eth-15m", NOW],
    ] as const)
      await recordTrial(db, who, trial({ id, datasetId, ts, rule: UNNAMED }))
    const which = { hash: bodyHash(UNNAMED) }
    expect(
      (await readStrategyResult(tools, which))?.row.backtested
    ).toMatchObject({
      count: 2,
      id: "on-ether",
      series: "KXETH15M",
      market: "Ethereum",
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
    const money = {
      bankroll: 0,
      sizing: { kind: "contracts", contracts: 3 },
      minTrade: 0,
      maxTrade: null,
    } as const
    await setBotMoney(store, viewer, NOW, money, DEFAULT_LIMITS, false)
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
