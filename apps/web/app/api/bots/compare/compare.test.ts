/** All bots side by side, from a real database: whom an agent gets, what each account was worth, and what a deleted or older run must not bring in. */
import { type BotStatus, type BotStatusDetails, planFor } from "@ktrader/core"
import { addBot, type ListedBot, putAway } from "@ktrader/core/bots/list"
import { newRunId } from "@ktrader/core/bots/run-id"
import { findVersion } from "@ktrader/core/strategy/catalog"
import {
  appendSignals,
  changeBotList,
  chainSignal,
  deleteWholeRun,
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
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import {
  botStatus,
  NOW,
  OWNER,
  testTools,
} from "../../../../server/testing/tools"
import type { BotTools } from "../../bot/service"
import { readComparedBots } from "./compare"

const HOUR = 3_600_000
const DAY = 24 * HOUR
const DOLLAR = 1_000_000
const RULE = findVersion("above-98@1")?.rule
if (!RULE) throw new Error("The catalog has no above-98@1.")
const PLAN = planFor(RULE)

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
  tools = { ...made, caller: "person" }
})

const listed = (id: string, name: string): Omit<ListedBot, "archivedTs"> => ({
  ...{ id, name, side: "paper", series: null, share: null, version: null },
  createdTs: NOW - 9 * DAY,
})
const makeBots = (...bots: [id: string, name: string][]) =>
  changeBotList(tools.store, OWNER, (list) =>
    bots.reduce((all, [id, name]) => addBot(all, listed(id, name)), list)
  )

/** A run with a trade a day at 50 cents, ten contracts each, that won or lost. The newest is of an hour ago. */
async function saveRun(
  bot: string,
  won: readonly boolean[],
  { hoursAgo = 24 * (won.length + 1), isReal = false } = {}
) {
  const id = newRunId(isReal, NOW - hoursAgo * HOUR, bot)
  const trades = won.map((isWon, n) => {
    const ts = NOW - HOUR - (won.length - 1 - n) * DAY
    const ticker = `KXBTC15M-${id}${n}-00`.toUpperCase()
    const clientId = `${id}-${ticker}`
    const qty = 1_000
    return { ts, ticker, clientId, qty, isWon }
  })
  await saveBotHistory(database.db, OWNER, {
    run: run({
      ...{ id, plan: PLAN, startedTs: NOW - hoursAgo * HOUR },
      mode: isReal ? "live" : "paper",
    }),
    orders: trades.map(({ clientId, ticker, ts }) =>
      order({ clientId, ticker, createdTs: ts })
    ),
    fills: trades.map(({ clientId, ticker, ts, qty }) =>
      fill({
        ...{ id: clientId, clientId, ticker, price: 5_000, qty, fee: 0, ts },
      })
    ),
  })
  for (const { ticker, isWon } of trades)
    await database.db.insert(outcomes).values({
      ...outcome({
        ...{ ticker, seriesTicker: "KXBTC15M" },
        result: isWon ? "yes" : "no",
      }),
      recordedTs: NOW,
    })
  return { id, trades }
}

const says = (
  bot: Pick<ListedBot, "id" | "side">,
  more: Partial<BotStatus & BotStatusDetails>
) =>
  writeBotStatus(tools.store, ownerOfBot(tools.viewer, bot), {
    ...botStatus(bot.side === "real" ? "live" : "paper"),
    heartbeatTs: NOW,
    ...more,
  })

const read = async (of = tools, named?: string) => {
  const answer = await readComparedBots(of, named)
  if (!answer.ok) throw new Error(answer.refusal.error)
  return answer.value
}

describe("all bots side by side", () => {
  it("counts a bot that was put away for the margins, and lists those in use", async () => {
    await makeBots(["b00001", "Second"], ["b00002", "Gone"], ["b00003", "New"])
    await saveRun("paper", [true, false, true])
    await saveRun("b00001", [false, false, true])
    await saveRun("b00002", [false, false])
    await changeBotList(tools.store, OWNER, (list) =>
      putAway(list, "b00002", NOW)
    )
    const { tries, bots, leftOut, problem } = await read()
    expect({ tries, leftOut, problem }).toEqual({
      ...{ tries: 3, leftOut: 0, problem: null },
    })
    expect(
      bots.map(({ bot, standing, result }) => [
        bot.id,
        standing,
        result?.settled ?? null,
      ])
    ).toEqual([
      ["real", "no_trades", null],
      ["paper", "too_early", 3],
      ["b00001", "too_early", 3],
      ["b00003", "no_trades", null],
    ])
  })

  it("gives an agent the main paper bot and the one that it names, and counts the others all the same", async () => {
    await makeBots(["b00001", "Second"], ["b00002", "Third"])
    for (const bot of ["paper", "b00001", "b00002"])
      await saveRun(bot, [true, false])
    const agent: BotTools = { ...tools, caller: "agent" }
    const own = await read(agent)
    expect(own.bots.map(({ bot }) => bot.id)).toEqual(["real", "paper"])
    expect(own).toMatchObject({ tries: 3, leftOut: 2 })
    expect(JSON.stringify(own)).not.toContain("b0000")
    const named = await read(agent, "b00002")
    expect(named.bots.map(({ bot }) => bot.id)).toEqual([
      ...["real", "paper", "b00002"],
    ])
    expect(named.leftOut).toBe(1)
  })

  it("takes the account of a paper bot at the start of its run, and what the run was counted as", async () => {
    const { id } = await saveRun("paper", [true, false, true], {
      hoursAgo: 48,
    })
    await says(
      { id: "paper", side: "paper" },
      {
        ...{ runId: id, worth: 105 * DOLLAR, pnlRun: 5 * DOLLAR },
        counts: {
          ...{ sinceTs: 0, today: {}, day: {}, windows: [] },
          run: { fair: 90, bought: 3, size: 2, ordered: 3, filled: 3 },
        },
      }
    )
    const paper = (await read()).bots[1]
    // 100 dollars made 5, then lost 5, then made 5, in two days.
    expect(paper?.result?.growth).toBeCloseTo(1.05 ** (1 / 2) - 1)
    expect(paper?.result?.fall).toEqual({
      share: expect.closeTo(5 / 105) as number,
      money: 5 * DOLLAR,
    })
    expect(paper && "did" in paper && paper.did).toEqual({
      ...{ checked: 95, cheap: 5, orders: 3, contracts: 3_000 },
    })
  })

  it("takes nothing from a status that is about another run", async () => {
    await saveRun("paper", [true, false])
    await says(
      { id: "paper", side: "paper" },
      {
        ...{ runId: "another", worth: 105 * DOLLAR, pnlRun: 5 * DOLLAR },
        counts: {
          ...{ sinceTs: 0, today: {}, day: {}, windows: [] },
          run: { bought: 3 },
        },
      }
    )
    const paper = (await read()).bots[1]
    expect(paper?.result).toMatchObject({
      ...{ growth: null, fall: { share: null, money: 5 * DOLLAR } },
    })
    expect(paper && "did" in paper && paper.did).toMatchObject({
      ...{ checked: null, contracts: 2_000 },
    })
  })

  it("goes by the signal log for real money, where the account changes with every payment", async () => {
    const { id, trades } = await saveRun("real", [true, false], {
      ...{ hoursAgo: 48, isReal: true },
    })
    // 50 dollars at the first trade. At the second 450 more had been paid in.
    const worths = [50 * DOLLAR, 505 * DOLLAR]
    const signals = trades.reduce<ReturnType<typeof chainSignal>[]>(
      (lines, { ts, ticker, clientId, qty }, n) => [
        ...lines,
        chainSignal(lines.at(-1) ?? NO_SIGNALS, {
          ...{ kind: "signal", ts: ts - 1_000, runId: id, ticker },
          ...{ closeTs: ts + HOUR, side: "yes", reason: "", book: null },
          ...{ model: 0.6, blended: 0.6, index: null, refused: null },
          quote: { ts, bid: 4_900, bidQty: 100, ask: 5_000, askQty: 100 },
          order: {
            ...{ clientId, book: "bid", price: 5_000, qty, expiresTs: null },
          },
          worth: worths[n],
        }),
      ],
      []
    )
    const real = { id: "real", side: "real" } as const
    await appendSignals(tools.store, ownerOfBot(tools.viewer, real), signals)
    await says(real, {
      ...{ runId: id, worth: 500 * DOLLAR, pnlRun: 0 },
      signals: { seq: signals.length, hash: signals.at(-1)?.hash ?? "" },
    })
    const [first] = (await read()).bots
    // 10% up, then 5 of 505 dollars down. With the worth of now it would be nothing.
    const made = 1.1 * (1 - 5 / 505)
    expect(first?.result?.growth).toBeCloseTo(made ** (1 / 2) - 1)
    expect(first?.result?.fall.share).toBeCloseTo(5 / 505)
  })

  it("goes by the newest run that is left once one was deleted", async () => {
    await saveRun("paper", [false, false, false], { hoursAgo: 120 })
    const { id } = await saveRun("paper", [true], { hoursAgo: 30 })
    expect((await read()).bots[1]?.result?.settled).toBe(1)
    await deleteWholeRun(database.db, OWNER, id)
    expect((await read()).bots[1]?.result?.settled).toBe(3)
  })

  it("says what is missing without a database, and is for nobody without a bot", async () => {
    const without = (openDb: BotTools["openDb"]) => read({ ...tools, openDb })
    expect(await without(() => Promise.resolve(null))).toMatchObject({
      ...{
        bots: [],
        problem: expect.stringContaining("No database") as string,
      },
    })
    expect(
      await without(() => Promise.reject(new Error("down")))
    ).toMatchObject({
      bots: [],
      problem: expect.stringContaining("did not answer") as string,
    })
    const viewer = {
      ...tools.viewer,
      role: "member" as const,
      accountId: "someones",
    }
    expect(await readComparedBots({ ...tools, viewer })).toMatchObject({
      status: 403,
    })
  })
})
