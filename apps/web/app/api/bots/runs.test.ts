/** The profit and loss of one run, the list of bots and the runs of a version, from a real database. */
import { type BotStatusDetails, planFor } from "@ktrader/core"
import { addBot, putAway } from "@ktrader/core/bots/list"
import { newRunId } from "@ktrader/core/bots/run-id"
import { bodyHash, findVersion } from "@ktrader/core/strategy/catalog"
import {
  appendSignals,
  changeBotList,
  chainSignal,
  NO_SIGNALS,
  ownerOfBot,
  saveBotHistory,
  writeBotStatus,
} from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { outcomes } from "@ktrader/db/schema"
import {
  openTestDatabase,
  startOver,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import { fill, order, outcome, run } from "@ktrader/db/testing/samples"
import { sampleDays, saveStrategies } from "@ktrader/live/testing/strategies"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { botStatus, NOW, OWNER, testTools } from "../../../server/testing/tools"
import { stillMissing } from "../../bots/each-version"
import type { RunAgainst } from "../../bots/api"
import type { BotTools } from "../bot/service"
import { readBots } from "./list"
import { readRunLedger, readVersionRuns } from "./runs"

const HOUR = 3_600_000
const DOLLAR = 1_000_000
const RULE = findVersion("above-98@1")?.rule
if (!RULE) throw new Error("The catalog has no above-98@1.")
const PLAN = planFor(RULE)
const HELD = "KXBTC15M-26DEC281300-00"
const SOLD = "KXBTC15M-26DEC281315-15"
const OPEN = "KXBTC15M-26DEC281430-30"
const OLDER = newRunId(false, NOW - 30 * HOUR)
const RUN = newRunId(false, NOW - 5 * HOUR)
const NEW_BOT = newRunId(false, NOW - 4 * HOUR, "b00001")

let database: TestDatabase
let tools: BotTools
beforeAll(async () => {
  database = await openTestDatabase()
  await ensureSchema(database.db)
})
afterAll(() => database.close())
beforeEach(async () => {
  await startOver(database)
  const made = await testTools(OWNER, () => Promise.resolve(database.db)).bot(
    "paper"
  )
  // As the page reads it. The stand-in is an agent, for whom weeks are sealed.
  tools = { ...made, caller: "person" }
})

/** No run of these tests is narrowed to contracts. */
const tested = (against: RunAgainst | undefined) =>
  against === "no_strategy" ? undefined : against

/** Ten contracts bought at 98 cents, and what became of them. */
const bought = (runId: string, ticker: string, ts: number) => ({
  order: order({ clientId: `${runId}-${ticker}`, ticker, createdTs: ts }),
  fill: fill({
    ...{ id: `${runId}-${ticker}`, clientId: `${runId}-${ticker}`, ticker },
    ...{ price: 9_800, qty: 1_000, fee: 20_000, ts },
  }),
})

async function saveRuns(plan = PLAN) {
  const { db } = database
  const first = NOW - 3 * HOUR
  const [held, sold, open] = [HELD, SOLD, OPEN].map((ticker, at) =>
    bought(RUN, ticker, first + at * HOUR)
  ) as [
    ReturnType<typeof bought>,
    ReturnType<typeof bought>,
    ReturnType<typeof bought>,
  ]
  const sale = { clientId: `${RUN}-sale`, ticker: SOLD, book: "ask" } as const
  await saveBotHistory(db, OWNER, {
    run: run({ id: OLDER, plan: PLAN, startedTs: NOW - 30 * HOUR }),
  })
  await saveBotHistory(db, OWNER, {
    run: run({ id: RUN, plan, startedTs: NOW - 5 * HOUR }),
    orders: [
      ...[held.order, sold.order, open.order],
      order({ ...sale, reduceOnly: true }),
    ],
    fills: [
      ...[held.fill, sold.fill, open.fill],
      fill({
        ...{ ...sale, id: "sale", price: 9_500, qty: 1_000, fee: 30_000 },
        ts: first + HOUR + 60_000,
      }),
    ],
  })
  const other = bought(NEW_BOT, HELD, first)
  await saveBotHistory(db, OWNER, {
    run: run({ id: NEW_BOT, plan: PLAN, startedTs: NOW - 4 * HOUR }),
    orders: [other.order],
    fills: [other.fill],
  })
  for (const ticker of [HELD, SOLD])
    await db.insert(outcomes).values({
      ...outcome({ ticker, seriesTicker: "KXBTC15M", result: "yes" }),
      recordedTs: NOW,
    })
}

/** A test of above-98@1 on Bitcoin with 24 trades a day, of which 23 won. */
const saveTests = () =>
  saveStrategies(tools.store, OWNER, "KXBTC15M", {
    through: NOW,
    versions: [
      {
        hash: bodyHash(RULE),
        from: NOW - 60 * 24 * HOUR,
        days: sampleDays(NOW, 60, 24, 9_300, () => 23),
      },
    ],
  })

const ledger = async (runId: string | null, of = tools) => {
  const answer = await readRunLedger(of, runId)
  if (!answer.ok) throw new Error(answer.refusal.error)
  return answer.value
}

describe("the ledger of a run", () => {
  it("shows each trade with what it was bought and sold for, or that it was held to the close", async () => {
    await saveRuns()
    const { run: read } = await ledger(null)
    expect(read?.id).toBe(RUN)
    expect(
      read?.trades.map(({ ticker, end, bought, sold, payout, pnl }) => [
        ...[ticker, end, bought.price, sold?.price ?? null, payout, pnl],
      ])
    ).toEqual([
      [OPEN, "open", 9_800, null, null, null],
      [SOLD, "sold", 9_800, 9_500, 0, -350_000],
      [HELD, "held", 9_800, null, 10 * DOLLAR, 180_000],
    ])
    expect(read?.totals).toMatchObject({
      stats: { net: -170_000, settled: 2, waiting: 1, wins: 1, losses: 1 },
      ...{ heldToClose: 1, sold: 1, open: { trades: 1 } },
    })
    expect(read?.curve.map(({ pnl }) => pnl)).toEqual([180_000, -170_000])
  })

  it("lists the bot's runs before it, and none of another bot", async () => {
    await saveRuns()
    const { runs, bot } = await ledger(OLDER)
    expect(bot.id).toBe("paper")
    expect(runs.map(({ id }) => id)).toEqual([RUN, OLDER])
    const answer = await readRunLedger(tools, NEW_BOT)
    expect(answer).toMatchObject({ ok: false, status: 404 })
  })

  it("holds the number of trades and the profit against the tests", async () => {
    await saveRuns()
    await saveTests()
    const { run: read } = await ledger(RUN)
    // Five hours of 24 trades a day are five trades, and it made three.
    expect(tested(read?.against)?.trades).toMatchObject({
      found: 3,
      expected: 5,
    })
    expect(read?.parts).toHaveLength(1)
    expect(read?.parts[0]).toMatchObject({
      series: "KXBTC15M",
      contracts: "Bitcoin",
      hash: bodyHash(RULE),
    })
    // The month so far beside what the days before the run had projected for it.
    const months = read?.months
    if (!months || typeof months === "string")
      throw new Error("Nothing projected.")
    const month = months.months[0]
    expect(month).toMatchObject({ trades: 2, made: -170_000 })
    expect(month?.verdict).toBe("not_over")
    expect(month?.markets.found).toBe(2)
    expect(month?.projected?.low).toBeLessThan(month?.projected?.high ?? 0)
    expect(months.basis.trades).toBeGreaterThan(24 * 50)

    // For an agent the same months rest on the days before the sealed weeks alone.
    const { run: told } = await ledger(RUN, { ...tools, caller: "agent" })
    const open = told?.months
    if (!open || typeof open === "string") throw new Error("Nothing projected.")
    expect(open.basis.trades).toBeLessThan(24 * 40)
    expect(open.months[0]).toMatchObject({ trades: 2, made: -170_000 })
  })

  it("says that no test came before the run, and nothing of the kind when the tests did not answer", async () => {
    await saveRuns()
    expect((await ledger(RUN)).run?.months).toBe("short_test")
    const store = {
      ...tools.store,
      list: () => Promise.reject(new Error("down")),
      read: () => Promise.reject(new Error("down")),
    }
    expect((await ledger(RUN, { ...tools, store })).run?.months).toBeNull()
  })

  it("counts a run that was cut off to the last sign of life of its bot", async () => {
    await saveRuns()
    await saveTests()
    await writeBotStatus(tools.store, tools.viewer, {
      ...botStatus("paper"),
      heartbeatTs: NOW - 2 * HOUR,
    })
    const { run: read, runs } = await ledger(RUN)
    expect(tested(read?.against)?.trades?.expected).toBeCloseTo(3, 1)
    // The one before it ended when the next began.
    expect(tested(runs[1]?.against)?.trades?.expected).toBeCloseTo(25, 1)
  })

  it("ends a run that was cut off at the bot's next one, also when that is not among those listed", async () => {
    await saveTests()
    const start = (hours: number) =>
      saveBotHistory(database.db, OWNER, {
        run: run({
          id: newRunId(false, NOW - hours * HOUR),
          ...{ plan: PLAN, startedTs: NOW - hours * HOUR },
        }),
      })
    for (const hours of [100, 99, ...Array(25).keys()]) await start(hours)
    const { run: read } = await ledger(newRunId(false, NOW - 100 * HOUR))
    expect(tested(read?.against)?.trades?.expected).toBeCloseTo(1, 1)
  })

  it("is empty for a bot that never ran", async () => {
    expect(await ledger(null)).toMatchObject({ run: null, runs: [] })
  })

  it("says what is missing when there is no database", async () => {
    const openDb = () => Promise.resolve(null)
    const answer = await readRunLedger({ ...tools, openDb }, null)
    expect(answer).toMatchObject({
      status: 503,
      refusal: { reason: "no_database" },
    })
  })

  it("is for nobody without a bot", async () => {
    const viewer = {
      ...tools.viewer,
      role: "member" as const,
      accountId: "someones",
    }
    expect(await readRunLedger({ ...tools, viewer }, null)).toMatchObject({
      status: 403,
    })
  })
})

describe("the edge at the time of a trade", () => {
  it("is in the ledger when the signal log says it, and the page is told when it does not", async () => {
    // Above 98 goes by the price, and has no odds.
    const byOdds = findVersion("learned-odds@1")?.rule
    await saveRuns(planFor(byOdds ?? RULE))
    const ts = NOW - 3 * HOUR
    const signal = chainSignal(NO_SIGNALS, {
      ...{ kind: "signal", ts: ts - 1_000, runId: RUN, ticker: HELD },
      ...{ closeTs: ts + HOUR, side: "yes", reason: "", book: null },
      ...{ model: 0.995, blended: 0.995, index: null, refused: null },
      quote: { ts, bid: 9_700, bidQty: 100, ask: 9_800, askQty: 100 },
      order: {
        ...{ clientId: `${RUN}-${HELD}`, book: "bid", price: 9_800 },
        ...{ qty: 1_000, expiresTs: null },
      },
    })
    await appendSignals(tools.store, tools.viewer, [signal])
    await writeBotStatus(tools.store, tools.viewer, {
      ...botStatus("paper"),
      signals: { seq: 1, hash: signal.hash },
    })
    const { run: read } = await ledger(RUN)
    expect(read?.knowsEdges).toBe(true)
    const trade = read?.trades.find(({ ticker }) => ticker === HELD)
    expect(trade?.odds).toBeCloseTo(0.995)
    // 99.5 cents of worth for 98.2 cents with the fee.
    expect(trade?.edge).toBeCloseTo(130, 0)

    const readFails = {
      ...tools.store,
      list: () => Promise.reject(new Error("down")),
      read: () => Promise.reject(new Error("down")),
    }
    const { run: blind } = await ledger(RUN, { ...tools, store: readFails })
    expect(blind).toMatchObject({
      ...{ knowsEdges: false, against: null, months: null },
    })
    expect(blind?.trades).toHaveLength(3)
  })
})

describe("the runs of a strategy version", () => {
  it("are those of every bot, each held against its tests", async () => {
    await saveRuns()
    await saveTests()
    await changeBotList(tools.store, OWNER, (bots) =>
      addBot(bots, {
        ...{ id: "b00001", name: "Second", side: "paper", series: null },
        ...{ share: null, version: null, createdTs: NOW - 5 * HOUR },
      })
    )
    const answer = await readVersionRuns(tools, "version:above-98@1")
    if (!answer.ok) throw new Error(answer.refusal.error)
    expect(
      answer.value.runs.map(({ id, botName, contracts, totals }) => [
        ...[id, botName, contracts, totals.stats.settled],
      ])
    ).toEqual([
      [NEW_BOT, "Second", "Bitcoin", 1],
      [RUN, "Paper", "Bitcoin", 2],
      [OLDER, "Paper", "Bitcoin", 0],
    ])
    expect(tested(answer.value.runs[1]?.against)?.trades?.found).toBe(3)
  })

  it("end at the bot's next run, also when that traded another strategy", async () => {
    const ladder = findVersion("ladder-above-98@1")?.rule
    if (!ladder) throw new Error("The catalog has no ladder-above-98@1.")
    await saveTests()
    const { db } = database
    const next = newRunId(false, NOW - 29 * HOUR)
    await saveBotHistory(db, OWNER, {
      run: run({ id: OLDER, plan: PLAN, startedTs: NOW - 30 * HOUR }),
    })
    await saveBotHistory(db, OWNER, {
      run: run({
        ...{ id: next, plan: planFor(ladder), startedTs: NOW - 29 * HOUR },
      }),
    })
    const first = await readVersionRuns(tools, "version:above-98@1")
    if (!first.ok) throw new Error(first.refusal.error)
    expect(tested(first.value.runs[0]?.against)?.trades?.expected).toBeCloseTo(
      1,
      1
    )

    // A ladder strategy trades a part of the hour, and both answers say so.
    const second = await readVersionRuns(tools, "version:ladder-above-98@1")
    if (!second.ok) throw new Error(second.refusal.error)
    const { run: read } = await ledger(next)
    expect(second.value.runs[0]?.contracts).toBe(
      "Bitcoin, hourly levels, last 15 minutes"
    )
    expect(read?.parts[0]?.contracts).toBe(second.value.runs[0]?.contracts)
  })

  it("are none of another version, and an unknown one is said so", async () => {
    await saveRuns()
    expect(
      await readVersionRuns(tools, "version:ladder-above-98@1")
    ).toMatchObject({ ok: true, value: { runs: [] } })
    for (const ref of ["version:nothing@1", "nonsense", ""])
      expect(await readVersionRuns(tools, ref)).toMatchObject({ status: 404 })
  })
})

describe("the list of bots", () => {
  const view = async (of = tools) => {
    const answer = await readBots(of)
    if (!answer.ok) throw new Error(answer.refusal.error)
    return answer.value
  }

  it("has every bot with its newest run, those with real money first", async () => {
    await saveRuns()
    await saveTests()
    await changeBotList(tools.store, OWNER, (bots) => {
      const one = {
        ...({ side: "paper", series: null, share: null } as const),
        ...{ version: null, createdTs: NOW - 5 * HOUR },
      }
      const second = addBot(bots, { ...one, id: "b00001", name: "Second" })
      const both = addBot(second, { ...one, id: "b00002", name: "Gone" })
      return putAway(both, "b00002", NOW)
    })
    await writeBotStatus(tools.store, tools.viewer, {
      ...botStatus("paper"),
      ...{ listed: true, cash: 90 * DOLLAR, worth: 99 * DOLLAR },
    })
    const { bots, away, noNewBot, problem } = await view()
    expect(
      bots.map(({ bot, run: newest, account }) => [
        ...[bot.id, newest?.id ?? null, newest?.totals.stats.net ?? null],
        account,
      ])
    ).toEqual([
      ["real", null, null, null],
      ["paper", RUN, -170_000, 99 * DOLLAR],
      ["b00001", NEW_BOT, 180_000, null],
    ])
    expect(tested(bots[1]?.run?.against)?.trades?.found).toBe(3)
    expect(away.map(({ bot }) => bot.name)).toEqual(["Gone"])
    expect([noNewBot, problem]).toEqual([null, null])
  })

  it("says all of the capital, and how each bot is in a word", async () => {
    const real = ownerOfBot(OWNER, { id: "real", side: "real" })
    await writeBotStatus(tools.store, real, {
      ...botStatus("live"),
      ...{ listed: true, capital: { all: 500 * DOLLAR, of: 1, whole: 1 } },
    })
    const { bots, capital } = await view()
    expect(capital).toBe(500 * DOLLAR)
    expect(bots[0]).toMatchObject({ isOn: false, state: { word: "Off" } })
  })

  it("adds up the capital of every account at Kalshi, each by its newest report", async () => {
    const of = (id: string) => ({ id, side: "real" }) as const
    await changeBotList(tools.store, OWNER, (bots) =>
      ["b00001", "b00002"].reduce(
        (all, id, n) =>
          addBot(all, {
            ...{ ...of(id), name: id, share: 1_000, version: null },
            ...{ series: ["KXETH15M", "KXSOL15M"][n] ?? "", createdTs: NOW },
          }),
        bots
      )
    )
    const listed = [{ subaccount: 0, cash: 0, cashElsewhere: 0 }]
    const says = (
      id: string,
      used: number,
      ts: number,
      all: number,
      more: Partial<BotStatusDetails> = {}
    ) =>
      writeBotStatus(tools.store, ownerOfBot(OWNER, of(id)), {
        ...{ ...botStatus("live"), listed: true, heartbeatTs: ts },
        accounts: { used, usable: listed, isBound: false },
        capital: { all: all * DOLLAR, of: 1, whole: 2 },
        ...more,
      })
    await says("real", 0, NOW - 2_000, 490)
    await says("b00001", 0, NOW - 1_000, 500)
    await says("b00002", 3, NOW - 3_000, 200)
    expect((await view()).capital).toBe(700 * DOLLAR)
    // Cash on Kalshi's other exchanges is part of the balance.
    await says("b00001", 0, NOW - 1_000, 500, { cashElsewhere: 60 * DOLLAR })
    expect((await view()).capital).toBe(760 * DOLLAR)
    // A sum without an account that nobody knows yet would be too small.
    const accounts = { used: 3, usable: null, isBound: false }
    await says("b00002", 3, NOW - 500, 200, { accounts })
    expect((await view()).capital).toBeNull()
  })

  it("says the whole predictions balance for a bot that has all of it, and its part for one that shares", async () => {
    const real = ownerOfBot(OWNER, { id: "real", side: "real" })
    const says = (of: number) =>
      writeBotStatus(tools.store, real, {
        ...botStatus("live"),
        ...{ listed: true, cash: 300 * DOLLAR, positions: [] },
        ...{ worth: 300 * DOLLAR, cashElsewhere: 194 * DOLLAR },
        capital: { all: 600 * DOLLAR, of, whole: 2 },
      })
    await says(2)
    expect((await view()).bots[0]?.account).toBe(494 * DOLLAR)
    await says(1)
    expect((await view()).bots[0]?.account).toBe(300 * DOLLAR)
  })

  it("still has the bots when the database does not answer", async () => {
    const openDb = () => Promise.reject(new Error("down"))
    const { bots, problem } = await view({ ...tools, openDb })
    expect(bots).toHaveLength(2)
    expect(problem).toContain("did not answer")
  })

  it("says that the program on the server has to be moved before a bot can be made", async () => {
    await writeBotStatus(tools.store, tools.viewer, botStatus("paper"))
    const { noNewBot, toMake } = await view()
    expect(noNewBot).toContain("runs two bots only")
    // An empty list would say that every version has a bot.
    expect(toMake).toBe(null)
  })

  it("does not say that no paper bot is missing while the list of bots cannot be read", async () => {
    await writeBotStatus(tools.store, tools.viewer, {
      ...{ ...botStatus("paper"), listed: true },
    })
    const asked = (await view()).toMake ?? []
    expect(asked.length).toBeGreaterThan(0)
    const { store } = tools
    const read: typeof store.read = (...of) =>
      of[0].endsWith("/bots.json")
        ? Promise.reject(new Error("no answer"))
        : store.read(...of)
    const { noNewBot, toMake } = await view({
      ...tools,
      store: { ...store, read },
    })
    expect(noNewBot).toContain("cannot be read")
    expect(toMake).toBe(null)
    // So the question that was open stays open, with what went wrong.
    expect(stillMissing(asked, toMake)).toEqual(asked)
  })
})
