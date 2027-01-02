import {
  type BotStatus,
  DEFAULT_LIMITS,
  planFor,
  type Rule,
} from "@ktrader/core"
import { newRunId } from "@ktrader/core/bots/run-id"
import { orderPrefix, type PlanLeg } from "@ktrader/core/plan-legs"
import { newClientId } from "@ktrader/core/risk/order-machine"
import { LADDER_ABOVE_98 } from "@ktrader/core/rules/ladder-above-98"
import { EVERY_MINUTE } from "@ktrader/core/rules/learned-odds"
import { SCORING } from "@ktrader/core/sim/scoring"
import { PRICE_ONE } from "@ktrader/core/units"
import {
  bodyHash,
  findVersion,
  STRATEGY_VERSIONS,
} from "@ktrader/core/strategy/catalog"
import {
  assignRule,
  assignSet,
  botFolder,
  type Db,
  type DocumentStore,
  memoryStore,
  NO_SIGNALS,
  notePayouts,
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
  startOver,
} from "@ktrader/db/testing/database"
import { fill, outcome, trial } from "@ktrader/db/testing/samples"
import { isVersionFollowed, seriesOfMarket } from "@ktrader/live/strategies"
import { sampleDays, saveStrategies } from "@ktrader/live/testing/strategies"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { type BotTools, readBot, sendCommand } from "../api/bot/service"
import { testWords } from "../../components/strategy-results/words"
import type { BotSide } from "../bot/side"
import { recordEnd, recordStart } from "../../lib/backtest/server/record"
import {
  lacksResults,
  readEverything,
  readStrategiesPage,
  readStrategyResults,
  type StrategyRow,
} from "./load"
import { deleteStrategies, restoreStrategies } from "./deleted"
import { heldBy, heldOnPage } from "./held"
import { ruleOf } from "./names"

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
// Every test is the owner's, whose rows the handle of `getDb` reaches.
beforeEach(() => startOver(test))

const toolsFor = (
  store: DocumentStore,
  openDb: () => Promise<Db | null>
): Record<BotSide, BotTools> => {
  const tools = (side: BotSide): BotTools => ({
    sample: null,
    viewer: { userId: "owner", role: "owner", side },
    caller: "person",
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
  it("lists every version of the catalog, whatever it made", async () => {
    const found = await readStrategiesPage(
      toolsFor(blobStore(), () => Promise.resolve(null))
    )
    expect(found.problems).toEqual([])
    expect(found.own).toEqual([])
    expect(found.deleted).toEqual([])
    expect(found.paperRunEnds).toBeNull()
    const rows = found.strategies.flatMap((one) => one.rows)
    expect(rows.map(({ ref }) => ref).toSorted()).toEqual(
      STRATEGY_VERSIONS.map(({ id }) => `version:${id}`).toSorted()
    )
    for (const row of rows)
      expect(row).toMatchObject({
        coins: [],
        backtested: null,
        isDeleted: false,
        // What a bot trades to which nothing was assigned.
        assigned: row.ref === "version:learned-odds@5" ? ["paper", "real"] : [],
      })
  })

  it("says of a version that nothing ever tests that no test comes, and why", async () => {
    const found = await readStrategiesPage(
      toolsFor(blobStore(), () => Promise.resolve(null))
    )
    const rows = found.strategies.flatMap((one) => one.rows)
    const wordsOf = (id: string) => {
      const row = rows.find(({ ref }) => ref === `version:${id}`)
      if (!row) throw new Error(`No row for ${id}.`)
      return testWords(row)
    }
    // It decides at every change of the market, and the saved prices are one a minute.
    expect(wordsOf("pace-test@2")).toMatch(/^No test\. This data has one price/)
    expect(wordsOf("big-orders@1")).toMatch(/^No test\. The saved days do not/)
    expect(wordsOf("pace-test@1")).toContain("The scheduled jobs work them out")
    // The promise stands at the versions that are followed somewhere, and at no other.
    for (const { id, rule, hash } of STRATEGY_VERSIONS)
      expect(wordsOf(id).includes("yet"), id).toBe(
        seriesOfMarket(rule.market).some((series) =>
          isVersionFollowed({ hash, rule }, series)
        )
      )
  })

  it("lists no strategy that the owner deleted, and names the bots that keep it", async () => {
    const tools = toolsFor(blobStore(), () => Promise.resolve(null))
    const refs = ["version:learned-odds@5", "version:learned-odds@2"] as const
    const listed = async () => {
      const read = await readStrategiesPage(tools)
      return {
        ...read,
        refs: read.strategies.flatMap((one) => one.rows.map(({ ref }) => ref)),
      }
    }
    await deleteStrategies(refs, tools.paper)
    const { deleted, gone, ...after } = await listed()
    expect(after.refs).toHaveLength(STRATEGY_VERSIONS.length - 2)
    for (const ref of refs) expect(after.refs).not.toContain(ref)
    expect(deleted).toMatchObject([
      { ref: refs[0], deletedTs: NOW, assigned: ["paper", "real"] },
      { ref: refs[1], deletedTs: NOW, assigned: [] },
    ])
    expect(gone.toSorted()).toEqual(
      refs
        .map((ref) => findVersion(ref.slice("version:".length))?.hash)
        .toSorted()
    )
    await restoreStrategies([refs[1]], tools.paper)
    expect((await listed()).refs).toContain(refs[1])
    expect((await listed()).deleted).toHaveLength(1)
  })

  it("says week by week what a strategy made, and whether that gets better", async () => {
    const who = { userId: "owner", role: "owner" } as const
    const store = blobStore()
    const tools = toolsFor(store, () => Promise.resolve(null))
    const [version] = STRATEGY_VERSIONS
    if (!version) throw new Error("The catalog is empty.")
    // 60 days with 20 trades each. In the last four weeks more of them won.
    await saveStrategies(store, who, "KXBTC15M", {
      through: NOW,
      versions: [
        {
          hash: version.hash,
          from: NOW - 60 * DAY,
          days: [
            ...sampleDays(NOW - 28 * DAY, 32, 20, 7_000, () => 14),
            ...sampleDays(NOW, 28, 20, 7_000, () => 18),
          ],
        },
      ],
    })
    const { strategies } = await readStrategiesPage(tools)
    const row = strategies
      .flatMap((one) => one.rows)
      .find(({ ref }) => ref === `version:${version.id}`)
    const followed = row?.coins[0]?.followed
    expect(followed?.trend).toMatchObject({
      kind: "improving",
      // Its days end the day before the page is read.
      recent: { trades: 27 * 20 },
      before: { trades: 33 * 20 },
    })
    expect(followed?.weeks).toHaveLength(12)
    expect(followed?.weeks.at(-1)).toMatchObject({
      last: "2026-12-29",
      trades: 6 * 20,
    })
    expect(followed?.weeks[0]?.trades).toBe(0)
  })

  it("puts results, backtests and runs with the strategy they belong to", async () => {
    const who = { userId: "owner", role: "owner" } as const
    const store = blobStore()
    const { db } = test
    const tools = toolsFor(store, () => Promise.resolve(db))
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
    // Nothing was recorded of it. It is listed all the same.
    expect(row("version:learned-odds@2")).toMatchObject({ coins: [] })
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
    const who = { userId: "owner", role: "owner" } as const
    const { db } = test
    const store = blobStore()
    const tools = toolsFor(store, () => Promise.resolve(db))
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
    const [favorites] = await readStrategyResults(tools, {
      hash: bodyHash(FAVORITES),
    })
    const coins = favorites?.row.coins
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

  it("counts what every bot on a side traded with a strategy, and keeps the first two apart for Home", async () => {
    const who = { userId: "owner", role: "owner" } as const
    const { db } = test
    const tools = toolsFor(blobStore(), () => Promise.resolve(db))
    const [old, named] = [NOW - 2 * DAY, NOW - DAY].map((ts, n) =>
      newRunId(false, ts, n === 0 ? undefined : "b00001")
    ) as [string, string]
    for (const [runId, tickers] of [
      [old, ["KXBTC15M-MANY-1"]],
      [named, ["KXBTC15M-MANY-2", "KXBTC15M-MANY-3"]],
    ] as const)
      await saveBotHistory(db, who, {
        ...runOf(runId, "paper", FAVORITES),
        fills: tickers.map((ticker) => fill({ id: ticker, ticker, ts: NOW })),
      })
    await db.insert(outcomes).values(
      [1, 2, 3].map((n) => ({
        ...outcome({ ticker: `KXBTC15M-MANY-${n}`, result: "yes" }),
        recordedTs: NOW,
      }))
    )
    const hash = bodyHash(FAVORITES)
    const [found] = await readStrategyResults(tools, { hash })
    expect(found?.row.coins).toMatchObject([
      { traded: { paper: { each: { trades: 3 } }, real: null } },
    ])
    // Each bot by itself has its own trade alone.
    const { bots } = await readEverything(tools)
    const main = bots.find(({ id }) => id === "paper")
    expect(main?.fills.map(({ ticker }) => ticker)).toEqual(["KXBTC15M-MANY-1"])
    expect(
      main?.daysOf(hash, "KXBTC15M").reduce((sum, day) => sum + day.trades, 0)
    ).toBe(1)
  })

  it("says that trades may be missing while what their markets paid cannot be read", async () => {
    const store = blobStore()
    const tools = toolsFor(store, () => Promise.resolve(test.db))
    const ticker = "KXBTC15M-BETWEEN-1"
    await saveBotHistory(
      test.db,
      { userId: "owner", role: "owner" },
      {
        ...runOf(newRunId(false, NOW - DAY), "paper", FAVORITES),
        fills: [fill({ id: ticker, ticker, ts: NOW })],
      }
    )
    // The database does not have it yet.
    await notePayouts(store, [
      {
        ...{ ticker, eventTicker: "KXBTC15M-BETWEEN" },
        ...{ seriesTicker: "KXBTC15M", payout: 4_000 },
        ...{ closeTs: NOW, settledTs: NOW },
      },
    ])
    const hash = bodyHash(FAVORITES)
    const read = async () => {
      const page = await readEverything(tools)
      const [row] = page.byHash.get(hash)?.coins ?? []
      const { problems, lacks } = page
      const trades = row?.traded.paper?.each.trades ?? 0
      return { trades, problems, lacks: lacks.payouts, page }
    }
    const before = await read()
    expect(before).toMatchObject({ trades: 1, problems: [], lacks: false })
    expect(lacksResults(before.page)).toBe(false)

    const { read: readDocument } = store
    store.read = (name, ...more) =>
      name.includes("journal-payouts")
        ? Promise.reject(new Error("The storage of the test is down."))
        : readDocument.call(store, name, ...more)
    const after = await read()
    expect(after).toMatchObject({
      ...{ trades: 0, lacks: true },
      problems: [
        "What some contracts paid could not be read, so trades on them may be missing from the results. Load the page again in a minute.",
      ],
    })
    // Nothing is shared with others on the strength of it either.
    expect(lacksResults(after.page)).toBe(true)

    // A note that is there and cannot be used is no note without payouts.
    store.read = readDocument
    await store.write("journal-payouts.json", new TextEncoder().encode("[{"))
    const damaged = await read()
    expect(damaged).toMatchObject({ trades: 0, lacks: true })
    expect(damaged.problems).toEqual(after.problems)
  })

  it("tells the bot that trades a strategy from one that is only assigned to it", async () => {
    const store = blobStore()
    const tools = toolsFor(store, () => Promise.resolve(null))
    const running = (heartbeatTs: number) =>
      writeBotStatus(store, tools.paper.viewer, {
        ...STATUS,
        heartbeatTs,
        strategy: bodyHash(FAVORITES),
      })
    const favorites = async () =>
      (await readStrategyResults(tools, { hash: bodyHash(FAVORITES) }))[0]?.row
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
    const who = { userId: "owner", role: "owner" } as const
    const { db } = test
    const store = blobStore()
    const tools = toolsFor(store, () => Promise.resolve(db))
    await recordTrial(db, who, trial({ id: "asked", ts: NOW, rule: UNNAMED }))
    expect(await readStrategyResults(tools, { bot: "paper" })).toMatchObject([
      {
        title: "Learned odds 5: favorites, pays up to 10¢ more",
        row: { ref: "version:learned-odds@5", assigned: ["paper", "real"] },
      },
    ])
    // It can be assigned by the name of its run, and is not listed until a bot has it.
    const which = { hash: bodyHash(UNNAMED) }
    expect(await readStrategyResults(tools, which)).toMatchObject([
      {
        title: "A rule of your own",
        row: { ref: "trial:asked", backtested: { count: 1, id: "asked" } },
      },
    ])
    expect((await readStrategiesPage(tools)).own).toEqual([])
    await assignRule(store, tools.paper.viewer, NOW, UNNAMED)
    expect((await readStrategiesPage(tools)).own).toMatchObject([
      {
        ...{ ref: "trial:asked", assigned: ["paper"], trading: [] },
        // It names no contract, so it is for the one that its market stands for.
        duty: [{ side: "paper", series: "KXBTC15M", isRunning: false }],
      },
    ])
    expect(await readStrategyResults(tools, { bot: "paper" })).toMatchObject([
      { row: { ref: "trial:asked" } },
    ])
    expect(await readStrategyResults(tools, { hash: bodyHash(OWN) })).toEqual([
      null,
    ])
  })

  it("knows from the record of runs what a sum became, and how often the rule traded", async () => {
    const who = { userId: "owner", role: "owner" } as const
    const { db } = test
    const store = blobStore()
    const tools = toolsFor(store, () => Promise.resolve(db))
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
    const [found] = await readStrategyResults(tools, tested)
    expect(found?.row.backtested).toMatchObject({
      id: "money",
      account,
      tradesADay: stats.trades / 10,
    })
  })

  it("leaves out the scores of a backtest that counted another way, or did not say how", async () => {
    const { db } = test
    const tested = { hash: bodyHash(EVERY_MINUTE) }
    const money = { start: 100_000_000, end: 124_000_000, days: 10 }
    const kScores = {
      ...{ profit: 62, safety: 48, days: 90, paths: 2_000 },
      ...{ start: money.start, low: 0, middle: 1, high: 2 },
      ...{ profitable: 0.91, dead: 0.01, fall: 0.47 },
    }
    /** What the pages get of a backtest that was scored that way. */
    const accountOf = async (id: string, scoring?: number) => {
      await startOver(test)
      const who = { userId: "owner", role: "owner" } as const
      const store = blobStore()
      const tools = toolsFor(store, () => Promise.resolve(db))
      const { stats, verdict, ...started } = trial({
        ...{ id, ts: NOW, rule: EVERY_MINUTE },
      })
      await recordStart(store, who, started.datasetId, {
        ...started,
        ...{ ruleHash: "hash", from: NOW - 10 * DAY, to: NOW, end: null },
      })
      await recordEnd(store, who, started.datasetId, id, {
        ...{ kind: "result", ts: NOW, stats, verdict },
        account: { ...money, kScores },
        ...(scoring !== undefined && { scoring }),
      })
      await recordTrial(db, who, { ...started, stats, verdict })
      const [found] = await readStrategyResults(tools, tested)
      return found?.row.backtested?.account
    }
    expect(await accountOf("todays", SCORING)).toEqual({ ...money, kScores })
    expect(await accountOf("older", SCORING - 1)).toEqual(money)
    expect(await accountOf("unnamed")).toEqual(money)
  })

  it("says whose prices the newest backtest ran with", async () => {
    const who = { userId: "owner", role: "owner" } as const
    const { db } = test
    const tools = toolsFor(blobStore(), () => Promise.resolve(db))
    for (const [id, datasetId, ts] of [
      ["on-bitcoin", "btc-15m", NOW - DAY],
      ["on-ether", "eth-15m", NOW],
    ] as const)
      await recordTrial(db, who, trial({ id, datasetId, ts, rule: UNNAMED }))
    const which = { hash: bodyHash(UNNAMED) }
    expect(
      (await readStrategyResults(tools, which))[0]?.row.backtested
    ).toMatchObject({
      count: 2,
      id: "on-ether",
      series: "KXETH15M",
      market: "Ethereum",
    })
  })

  it("names the part of the hour that a rule on whole hours is tested on", async () => {
    const who = { userId: "owner", role: "owner" } as const
    const store = blobStore()
    const { db } = test
    const tools = toolsFor(store, () => Promise.resolve(db))
    const market = "Bitcoin, hourly levels, last 15 minutes"
    await saveStrategies(store, who, "KXBTCD", {
      through: NOW,
      versions: [
        {
          hash: bodyHash(LADDER_ABOVE_98),
          from: NOW - 2 * DAY,
          days: sampleDays(NOW, 2, 24, 9_900, () => 24),
        },
      ],
    })
    await recordTrial(
      db,
      who,
      trial({
        id: "hour",
        datasetId: "btc-hourly",
        ts: NOW,
        rule: LADDER_ABOVE_98,
      })
    )
    const { strategies, problems } = await readStrategiesPage(tools)
    expect(problems).toEqual([])
    const [row] = strategies.flatMap(({ id, rows }) =>
      id === "ladder-above-98" ? rows : []
    )
    expect(row).toMatchObject({
      coins: [{ series: "KXBTCD", name: market }],
      backtested: { series: "KXBTCD", market },
    })
  })

  it("says that the paper bot is on the paper run", async () => {
    const store = blobStore()
    const tools = toolsFor(store, () => Promise.resolve(null))
    await startPaperRun(store, tools.paper.viewer, NOW, true)
    expect((await readStrategiesPage(tools)).paperRunEnds).toContain(
      "This ends the paper run, which cannot be taken up again"
    )
  })

  it("shows nothing as assigned while the owner's choice is lost, so that it can be assigned again", async () => {
    const store = blobStore()
    const tools = toolsFor(store, () => Promise.resolve(null))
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
    const { strategies, problems, tracks, setupTests } =
      await readStrategiesPage(toolsFor(store, away))
    expect(strategies.flatMap((one) => one.rows)).toHaveLength(
      STRATEGY_VERSIONS.length
    )
    expect(strategies.flatMap((one) => one.rows)[0]?.assigned).toEqual([])
    // Of the results, the bots, the nightly tests, the list of bots and the stored record.
    expect(problems).toHaveLength(5)
    expect({ tracks, setupTests }).toEqual({ tracks: null, setupTests: null })
  })
})

describe("a bot that trades several strategies at once", () => {
  const leg = (id: string, rule: Rule, series: string): PlanLeg => ({
    id,
    rule,
    markets: [{ series, share: 1 }],
  })
  /** Bitcoin by version 4, Ethereum by version 2. */
  const LEGS = [
    leg("btc", FAVORITES, "KXBTC15M"),
    leg("eth", EVERY_MINUTE, "KXETH15M"),
  ]
  const FROM = NOW - 2 * DAY

  /** A run of two days with these strategies. */
  const setOf = (id: string, legs: PlanLeg[]) => {
    const history = runOf(id, "paper", FAVORITES, FROM)
    return {
      ...history,
      run: {
        ...history.run,
        plan: { kind: "set" as const, legs },
        updatedTs: NOW,
      },
    }
  }
  let next = 0
  /** Three contracts at 56 cents, by an order of this strategy. */
  const bought = (run: string, by: string, ticker: string) => {
    next += 1
    return fill({
      id: `set-${next}`,
      ticker,
      clientId: newClientId(orderPrefix(run, by), ticker, next),
      ts: FROM + next * 60_000,
    })
  }
  const settle = (results: Record<string, "yes" | "no">) =>
    test.db.insert(outcomes).values(
      Object.entries(results).map(([ticker, result]) => ({
        ...outcome({ ticker, result }),
        recordedTs: NOW,
      }))
    )
  /** Found by its rule: neither is offered any more, and what it did is kept all the same. */
  const coinsOf = async (tools: Record<BotSide, BotTools>, rule: Rule) => {
    const [found] = await readStrategyResults(tools, { hash: bodyHash(rule) })
    expect(found?.problems).toEqual([])
    return found?.row.coins
  }

  it("shows each strategy with the trades that its own orders made, coin by coin", async () => {
    const who = { userId: "owner", role: "owner" } as const
    const { db } = test
    const tools = toolsFor(blobStore(), () => Promise.resolve(db))
    const bitcoin = [1, 2, 3, 4].map((n) => `KXBTC15M-SET-${n}`)
    const ether = [5, 6].map((n) => `KXETH15M-SET-${n}`)
    await saveBotHistory(db, who, {
      ...setOf("rset", LEGS),
      fills: [
        ...bitcoin.map((ticker) => bought("rset", "btc", ticker)),
        ...ether.map((ticker) => bought("rset", "eth", ticker)),
      ],
    })
    await settle({
      ...{ [bitcoin[0]!]: "yes", [bitcoin[1]!]: "yes" },
      ...{ [bitcoin[2]!]: "no", [bitcoin[3]!]: "no" },
      ...{ [ether[0]!]: "yes", [ether[1]!]: "yes" },
    })
    // Half of Bitcoin's four won, and each contract cost 56 cents.
    expect(await coinsOf(tools, FAVORITES)).toMatchObject([
      {
        series: "KXBTC15M",
        traded: {
          paper: {
            tradesADay: 2,
            each: { trades: 4, winRate: 0.5, net: -600 },
          },
          real: null,
        },
      },
    ])
    // Both of Ethereum's won, for the strategy that bought them and no other.
    expect(await coinsOf(tools, EVERY_MINUTE)).toMatchObject([
      {
        series: "KXETH15M",
        traded: {
          paper: { tradesADay: 1, each: { trades: 2, winRate: 1, net: 4_400 } },
          real: null,
        },
      },
    ])
  })

  it("counts the sale after a stop to the strategy whose contracts it sold", async () => {
    const who = { userId: "owner", role: "owner" } as const
    const { db } = test
    const tools = toolsFor(blobStore(), () => Promise.resolve(db))
    const market = "KXETH15M-STOP-1"
    await saveBotHistory(db, who, {
      ...setOf("rstop", LEGS),
      fills: [
        bought("rstop", "btc", "KXBTC15M-STOP-1"),
        bought("rstop", "eth", market),
        // One order sells what the account holds there. It names no strategy.
        fill({
          id: "sale",
          ticker: market,
          clientId: newClientId("rstopx", market, 1),
          book: "ask",
          price: 5_000,
          ts: FROM + HOUR,
        }),
      ],
    })
    await settle({ "KXBTC15M-STOP-1": "yes", [market]: "yes" })
    // Bought at 56 cents and sold at 50, so that it ended at yes brought nothing. That is
    // six cents lost on the one contract that was bought.
    expect(await coinsOf(tools, EVERY_MINUTE)).toMatchObject([
      { traded: { paper: { each: { trades: 1, winRate: 0, net: -600 } } } },
    ])
    expect(await coinsOf(tools, FAVORITES)).toMatchObject([
      { traded: { paper: { each: { trades: 1, winRate: 1, net: 4_400 } } } },
    ])
  })

  it("names a strategy that has no other name by its run and its place in the set", async () => {
    const who = { userId: "owner", role: "owner" } as const
    const { db } = test
    const tools = toolsFor(blobStore(), () => Promise.resolve(db))
    await saveBotHistory(db, who, {
      ...setOf("rnew", [
        leg("btc", FAVORITES, "KXBTC15M"),
        leg("eth", UNNAMED, "KXETH15M"),
      ]),
      fills: [bought("rnew", "eth", "KXETH15M-NEW-1")],
    })
    await settle({ "KXETH15M-NEW-1": "yes" })
    const { own } = await readStrategiesPage(tools)
    expect(own).toMatchObject([
      { ref: "run:rnew/eth", rule: UNNAMED, coins: [{ series: "KXETH15M" }] },
    ])
    // Its buttons send this name, and the server finds the rule by it.
    const found = (ref: string) => ruleOf(ref, tools.paper)
    expect(await found("run:rnew/eth")).toEqual(UNNAMED)
    expect(await found("run:rnew/btc")).toEqual(FAVORITES)
    expect(await found("run:rnew")).toEqual(FAVORITES)
    expect(await found("run:rnew/sol")).toBeNull()
    expect(await found("run:gone/eth")).toBeNull()
  })

  it("counts the time of a run once for a rule that two of its strategies trade", async () => {
    const who = { userId: "owner", role: "owner" } as const
    const { db } = test
    const tools = toolsFor(blobStore(), () => Promise.resolve(db))
    const tickers = ["KXBTC15M-TWICE-1", "KXETH15M-TWICE-1"] as const
    await saveBotHistory(db, who, {
      ...setOf("rtwice", [
        leg("btc", FAVORITES, "KXBTC15M"),
        leg("eth", FAVORITES, "KXETH15M"),
      ]),
      fills: [
        bought("rtwice", "btc", tickers[0]),
        bought("rtwice", "eth", tickers[1]),
      ],
    })
    await settle({ [tickers[0]]: "yes", [tickers[1]]: "no" })
    // One trade in two days on each coin.
    expect(await coinsOf(tools, FAVORITES)).toMatchObject([
      { series: "KXBTC15M", traded: { paper: { tradesADay: 0.5 } } },
      { series: "KXETH15M", traded: { paper: { tradesADay: 0.5 } } },
    ])
  })

  it("says of each strategy that it is assigned, and that the bot trades it", async () => {
    const store = blobStore()
    const tools = toolsFor(store, () => Promise.resolve(null))
    const { viewer } = tools.paper
    const refsWith = async (key: "assigned" | "trading") =>
      (await readStrategiesPage(tools)).strategies
        .flatMap(({ rows }) => rows)
        .filter((row) => row[key].includes("paper"))
        .map(({ ref }) => ref)
    const both = ["version:learned-odds@2", "version:learned-odds@4"]
    const page = () => readStrategiesPage(tools)
    expect((await page()).strategiesOn).toEqual({ paper: 1, real: 1 })
    // Nobody chose a strategy yet, so another one takes nobody's place.
    expect((await page()).canAdd).toEqual({ paper: false, real: false })
    await assignSet(store, viewer, NOW, LEGS)
    expect(await refsWith("assigned")).toEqual(both)
    expect(await refsWith("trading")).toEqual([])
    // The buttons ask before one strategy takes the place of both.
    expect((await page()).strategiesOn).toEqual({ paper: 2, real: 1 })
    expect((await page()).canAdd).toEqual({ paper: true, real: false })
    await writeBotStatus(store, viewer, {
      ...STATUS,
      strategy: bodyHash(FAVORITES),
      legs: LEGS.map(({ id, rule, markets }) => ({
        ...{ id, markets, strategy: bodyHash(rule) },
        ...{ pnl: 0, fees: 0, edge: null },
      })),
    })
    expect(await refsWith("trading")).toEqual(both)
  })

  it("lets Assign on an older page undo nothing, and says what the bot trades now", async () => {
    const store = blobStore()
    const tools = toolsFor(store, () => Promise.resolve(null))
    const planOf = async (side: BotSide) => {
      const read = await readBot(tools[side])
      if (!read.ok) throw new Error(read.refusal.error)
      return read.value.control.plan
    }
    const pageOf = async () => {
      const which = { hash: bodyHash(FAVORITES) }
      const [read] = await readStrategyResults(tools, which)
      if (!read) throw new Error("The strategy is not listed.")
      return read
    }
    for (const side of ["real", "paper"] as const) {
      const page = await pageOf()
      const press = (onPlan: string) =>
        sendCommand(tools[side], {
          ...{ kind: "assign", strategy: page.row.ref, onPlan },
        })
      const { viewer } = tools[side]
      await assignSet(store, viewer, NOW, LEGS)
      const newer = await planOf(side)
      const refused = await press(page.onPlan[side])
      expect(refused).toMatchObject({
        status: 409,
        refusal: {
          reason: "plan_changed",
          botNow: { control: { plan: newer } },
        },
      })
      expect(await planOf(side)).toEqual(newer)
      // The next question goes by what came with the refusal, which is what a new page reads.
      const held = heldBy((!refused.ok && refused.refusal.botNow) || null)
      const now = await pageOf()
      expect(held).toEqual({
        paperRunEnds: null,
        strategiesOn: now.strategiesOn[side],
        canAdd: now.canAdd[side],
        onPlan: now.onPlan[side],
      })
      expect(held).toMatchObject({ strategiesOn: LEGS.length })
      // The page as it is read now names the plan of now.
      expect(await press((await pageOf()).onPlan[side])).toMatchObject({
        ok: true,
      })
      expect(await planOf(side)).toEqual(planFor(FAVORITES))
    }
    expect((await readStrategiesPage(tools)).onPlan.real).toBe(
      (await pageOf()).onPlan.real
    )
  })

  it("lets Assign undo nothing either when the backend is too old to name the plan", async () => {
    const store = blobStore()
    const tools = toolsFor(store, () => Promise.resolve(null))
    const { onPlan, ...older } = await readStrategiesPage(tools)
    const press = (named: string) =>
      sendCommand(tools.real, {
        ...{ kind: "assign", strategy: "version:learned-odds@2" },
        onPlan: named,
      })
    expect(heldOnPage("real", { ...older, onPlan }).onPlan).toBe(onPlan.real)
    const refused = await press(heldOnPage("real", older).onPlan)
    if (refused.ok) throw new Error("It assigned without the plan's name.")
    expect(refused.refusal.reason).toBe("plan_changed")
    // The next press is made for the plan that came with the refusal.
    const told = heldBy(refused.refusal.botNow ?? null)
    expect(await press(told.onPlan)).toMatchObject({ ok: true })
  })

  it("asks about the paper run once it was started behind the page, before a press can end it", async () => {
    const store = blobStore()
    const tools = toolsFor(store, () => Promise.resolve(null))
    const page = await readStrategiesPage(tools)
    expect(page.paperRunEnds).toBeNull()
    await startPaperRun(store, tools.paper.viewer, NOW, true)
    const refused = await sendCommand(tools.paper, {
      kind: "assign",
      strategy: "version:learned-odds@2",
      onPlan: page.onPlan.paper,
    })
    if (refused.ok) throw new Error("It ended the paper run.")
    const held = heldBy(refused.refusal.botNow ?? null)
    expect(held.paperRunEnds).toContain("This ends the paper run")
    expect(held.onPlan).toBe((await readStrategiesPage(tools)).onPlan.paper)
  })

  it("proposes a better version of a strategy on duty, and moves the bot only by the press", async () => {
    const store = blobStore()
    const { db } = test
    const tools = toolsFor(store, () => Promise.resolve(db))
    const { viewer } = tools.paper
    const better = findVersion("learned-odds@12")
    if (!better) throw new Error("No version 12 in the catalog.")
    await saveStrategies(store, tools.real.viewer, "KXBTC15M", {
      through: NOW,
      versions: [
        [bodyHash(FAVORITES), 15] as const,
        [better.hash, 16] as const,
      ].map(([hash, wins]) => ({
        hash,
        from: NOW - 30 * DAY,
        days: sampleDays(NOW, 30, 20, 7_000, () => wins),
      })),
    })
    await assignSet(store, viewer, NOW, LEGS)
    const plan = async () => {
      const answer = await readBot(tools.paper)
      return answer.ok ? answer.value.control.plan : null
    }
    const before = await plan()

    const { proposals, strategies } = await readStrategiesPage(tools)
    // The real-money bot trades version 5, which has no test here.
    expect(proposals).toMatchObject([
      { side: "paper", coins: [{ name: "Bitcoin" }] },
    ])
    const recent = strategies
      .flatMap(({ rows }) => rows)
      .find(({ ref }) => ref === `version:${better.id}`)
      ?.coins.find(({ series }) => series === "KXBTC15M")?.followed?.recent
    // Today is one of the days, and nothing of it is followed yet.
    expect(recent?.map(({ days, stats }) => [days, stats.trades])).toEqual([
      [7, 120],
      [28, 540],
      [90, 600],
    ])
    // Reading the page, as often as anyone likes, leaves the bot as it is.
    await readStrategiesPage(tools)
    expect(await plan()).toEqual(before)

    const [proposal] = proposals
    if (!proposal) throw new Error("Nothing was proposed.")
    expect(await sendCommand(tools.paper, proposal.command)).toMatchObject({
      ok: true,
    })
    const after = await plan()
    if (after?.kind !== "set") throw new Error("The set is gone.")
    expect(after.legs.map(({ id, rule }) => [id, bodyHash(rule)])).toEqual([
      ["btc", better.hash],
      ["eth", bodyHash(EVERY_MINUTE)],
    ])
    expect(after.legs.map(({ markets }) => markets)).toEqual(
      LEGS.map(({ markets }) => markets)
    )
    // The better version is on duty now, so there is nothing left to propose.
    expect((await readStrategiesPage(tools)).proposals).toEqual([])
  })

  it("says which bots can trade one more strategy beside the one that somebody chose", async () => {
    const store = blobStore()
    const tools = toolsFor(store, () => Promise.resolve(null))
    const { viewer } = tools.paper
    const canAdd = async () => (await readStrategiesPage(tools)).canAdd
    await assignRule(store, viewer, NOW, FAVORITES)
    expect(await canAdd()).toEqual({ paper: true, real: false })
    // An older bot trades one strategy at a time.
    await writeBotStatus(store, viewer, STATUS)
    expect(await canAdd()).toEqual({ paper: false, real: false })
    await writeBotStatus(store, viewer, { ...STATUS, sets: true })
    expect(await canAdd()).toEqual({ paper: true, real: false })
  })

  it("says where the stake of a part that grows is, by the bot's own reading", async () => {
    const store = blobStore()
    const tools = toolsFor(store, () => Promise.resolve(null))
    const { viewer } = tools.paper
    const [btc, eth] = LEGS
    const edge = {
      ...{ share: 0.44, measured: 0.44, orders: 5, contracts: 5 },
      ...{ expected: 1, made: 1, follows: true, sentence: "Its stakes grow." },
    }
    const series = "KXETH15M"
    await assignSet(store, viewer, NOW, LEGS)
    await writeBotStatus(store, viewer, {
      ...STATUS,
      legs: [
        {
          ...{ id: btc!.id, markets: btc!.markets, pnl: 0, fees: 0, edge },
          strategy: bodyHash(btc!.rule),
        },
        {
          id: eth!.id,
          strategy: bodyHash(eth!.rule),
          markets: [{ series, share: 0.25, grows: true }],
          ...{ pnl: 0, fees: 0, edge },
        },
        {
          id: "hourly",
          strategy: bodyHash(LADDER_ABOVE_98),
          markets: [{ series: "KXBTCD", share: 0.25, grows: true }],
          ...{ pnl: 0, fees: 0, edge },
        },
      ],
    })
    const { strategies, problems } = await readStrategiesPage(tools)
    expect(problems).toEqual([])
    const lines = strategies
      .flatMap(({ rows }) => rows)
      .flatMap(({ ref, stakes }) => stakes.map((line) => [ref, line]))
    // The part with a whole stake says nothing of its own.
    expect(lines).toEqual([
      [
        "version:learned-odds@2",
        "Stake now 44%, began at 25% (paper bot, Ethereum)",
      ],
      [
        "version:ladder-above-98@1",
        "Stake now 44%, began at 25% (paper bot, Bitcoin, hourly levels, last 15 minutes)",
      ],
    ])
  })

  it("gives the Bot page every strategy of a set, in the order of the set", async () => {
    const store = blobStore()
    const tools = toolsFor(store, () => Promise.resolve(null))
    const { viewer } = tools.paper
    const shown = async () =>
      (await readStrategyResults(tools, { bot: "paper" })).map(
        (result) => result?.row.ref ?? null
      )
    await assignSet(store, viewer, NOW, LEGS)
    expect(await shown()).toEqual([
      "version:learned-odds@4",
      "version:learned-odds@2",
    ])
    // Nobody saved, tested or traded the second one, so nothing is known about it.
    await assignSet(store, viewer, NOW, [
      leg("eth", EVERY_MINUTE, "KXETH15M"),
      leg("btc", UNNAMED, "KXBTC15M"),
    ])
    expect(await shown()).toEqual(["version:learned-odds@2", null])
    // One rule on two coins is one strategy, with a line for each coin.
    await assignSet(store, viewer, NOW, [
      leg("btc", FAVORITES, "KXBTC15M"),
      leg("eth", FAVORITES, "KXETH15M"),
    ])
    expect(await shown()).toEqual(["version:learned-odds@4"])
  })
})
