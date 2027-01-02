/** All bots in a few numbers, from a real database, a made-up status and made-up prices. */
import { readFile } from "node:fs/promises"

import type { MarketSpec, Position } from "@ktrader/core"
import { addBot, putAway } from "@ktrader/core/bots/list"
import { newRunId } from "@ktrader/core/bots/run-id"
import {
  changeBotList,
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
import type { KalshiRest, MarketRow } from "@ktrader/kalshi/rest"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import {
  botStatus,
  NOW,
  OWNER,
  testTools,
} from "../../../../server/testing/tools"
import type { BotTools } from "../../bot/service"

import { type BotsSummary, readBotsSummary } from "./summary"

const HOUR = 3_600_000
const DAY = 24 * HOUR
const DOLLAR = 1_000_000
const NOTHING = { trades: 0, unpriced: 0, pnl: 0 }

let database: TestDatabase
let tools: BotTools
beforeAll(async () => {
  database = await openTestDatabase()
  await ensureSchema(database.db)
})
afterAll(() => database.close())
beforeEach(async () => {
  await startOver(database)
  tools = await testTools(OWNER, () => Promise.resolve(database.db)).bot(
    "paper"
  )
})
afterEach(() => {
  vi.restoreAllMocks()
})

/** Kalshi with these prices for YES. The markets close in an hour, unless they are named as closed. */
const kalshi = (
  prices: Record<string, [bid: number, ask: number]> = {},
  closed: readonly string[] = []
) => {
  const markets = vi.fn<KalshiRest["markets"]>(({ tickers = [] }) =>
    Promise.resolve(
      tickers.flatMap((ticker): MarketRow[] => {
        const found = prices[ticker]
        const closeTs = NOW + (closed.includes(ticker) ? -1 : HOUR)
        return found
          ? [
              {
                spec: { ticker, closeTs } as MarketSpec,
                quote: {
                  ...{ ticker, ts: NOW, last: null, bidQty: 100, askQty: 100 },
                  ...{ bid: found[0], ask: found[1] },
                },
                ...{ volume: 0, openInterest: 0 },
              },
            ]
          : []
      })
    )
  )
  return { markets }
}

async function read(
  rest: Pick<KalshiRest, "markets"> = kalshi(),
  asked?: Parameters<typeof readBotsSummary>[2]
): Promise<BotsSummary> {
  const answer = await readBotsSummary(tools, rest, asked)
  if (!answer.ok) throw new Error(answer.refusal.error)
  return answer.value
}

/** A run of one trade: ten contracts for 60 cents each, which pay a dollar each when it is won. */
async function traded(
  bot: { side: "real" | "paper"; id?: string },
  ago: number,
  result: "yes" | "no" | null = "yes"
): Promise<string> {
  const ts = NOW - ago
  const id = newRunId(bot.side === "real", ts, bot.id)
  const ticker = `KXBTC15M-${id}`
  const one = { clientId: `${id}-${ticker}`, ticker, price: 6_000 }
  await saveBotHistory(database.db, OWNER, {
    run: run({
      id,
      mode: bot.side === "real" ? "live" : "paper",
      startedTs: ts,
    }),
    orders: [order({ ...one, createdTs: ts })],
    fills: [fill({ ...one, id: `${id}-fill`, qty: 1_000, ts })],
  })
  if (result)
    await database.db.insert(outcomes).values({
      ...outcome({ ticker, closeTs: ts + 60_000, result }),
      recordedTs: NOW,
    })
  return ticker
}

const held = (ticker: string): Position => ({
  ...{ ticker, qty: 1_000, cost: 6 * DOLLAR, realized: 0, fees: 0 },
})

const holds = (side: "real" | "paper", positions: Position[]) =>
  writeBotStatus(tools.store, ownerOfBot(OWNER, { id: side, side }), {
    ...botStatus(side === "real" ? "live" : "paper"),
    ...{ state: "running", positions },
  })

describe("readBotsSummary", () => {
  it("tells what each side made today, in 7 days and in all", async () => {
    await traded({ side: "real" }, HOUR)
    await traded({ side: "real" }, 3 * DAY, "no")
    await traded({ side: "paper" }, 20 * DAY)
    await holds("real", [])
    await holds("paper", [])
    const { sides, problems } = await read()
    expect(sides.real.made).toEqual({
      ...{ today: 4 * DOLLAR, week: -2 * DOLLAR, all: -2 * DOLLAR },
    })
    expect(sides.paper.made).toEqual({ today: 0, week: 0, all: 4 * DOLLAR })
    expect(problems).toEqual([])
  })

  it("has the main paper bot alone in the sum for paper, and lists the others only when asked", async () => {
    const id = "b00001"
    await changeBotList(tools.store, OWNER, (bots) =>
      addBot(bots, {
        ...{ id, name: "Second", side: "paper", series: null },
        ...{ share: null, version: null, createdTs: NOW - DAY },
      })
    )
    await traded({ side: "paper" }, HOUR)
    await traded({ side: "paper", id }, 2 * HOUR, "no")
    const before = await read(kalshi(), { everyPaperBot: true })
    expect(before.bots.map(({ name, made }) => [name, made?.all])).toEqual([
      ["Real money", 0],
      ["Paper", 4 * DOLLAR],
      ["Second", -6 * DOLLAR],
    ])
    const main = { bots: 1, made: { all: 4 * DOLLAR } }
    expect(before.sides.paper).toMatchObject(main)
    const short = await read()
    expect(short.bots.map(({ name }) => name)).toEqual(["Real money", "Paper"])
    expect(short.sides.paper).toMatchObject(main)
  })

  it("keeps what a bot with real money made that was put away", async () => {
    const id = "b00001"
    await changeBotList(tools.store, OWNER, (bots) =>
      addBot(bots, {
        ...{ id, name: "Second", side: "real", series: "KXETH15M" },
        ...{ share: 0, version: null, createdTs: NOW - DAY },
      })
    )
    await traded({ side: "real" }, HOUR)
    await traded({ side: "real", id }, 2 * HOUR, "no")
    await changeBotList(tools.store, OWNER, (bots) => putAway(bots, id, NOW))
    const { sides, bots } = await read()
    expect(bots).toHaveLength(2)
    expect(sides.real).toMatchObject({ bots: 1, made: { all: -2 * DOLLAR } })
  })

  it("tells what the open trades would bring now, and leaves out those with a result", async () => {
    const open = await traded({ side: "real" }, HOUR, null)
    const over = await traded({ side: "real" }, 2 * HOUR)
    await holds("real", [held(open), held(over)])
    const rest = kalshi({ [open]: [7_000, 7_200], [over]: [9_900, 10_000] })
    const { sides, bots } = await read(rest)
    expect(sides.real.open).toEqual({ trades: 1, unpriced: 0, pnl: DOLLAR })
    expect(sides.paper.open).toEqual(NOTHING)
    expect(bots[0]).toMatchObject({ word: "Running", isTrading: true })
    expect(sides.real.trading).toBe(1)
    expect(rest.markets).toHaveBeenCalledTimes(1)
    expect(rest.markets).toHaveBeenCalledWith(
      { tickers: [open] },
      expect.any(AbortSignal)
    )
  })

  it("has no number for a trade whose market is closed and has no result yet", async () => {
    await holds("paper", [held("CLOSED")])
    const { sides } = await read(kalshi({ CLOSED: [5_000, 5_100] }, ["CLOSED"]))
    expect(sides.paper.open).toEqual({ trades: 1, unpriced: 1, pnl: null })
  })

  it("asks Kalshi for nothing when nothing is open", async () => {
    const rest = kalshi()
    expect((await read(rest)).sides.real.open).toEqual(NOTHING)
    expect(rest.markets).not.toHaveBeenCalled()
  })

  it("answers with the rest, and says so, when Kalshi or the database is away", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    await traded({ side: "real" }, HOUR)
    await holds("real", [held("OPEN")])
    const noPrices = await read({
      markets: () => Promise.reject(new Error("away")),
    })
    expect(noPrices.sides.real).toMatchObject({
      made: { today: 4 * DOLLAR },
      open: { trades: 1, unpriced: 1, pnl: null },
    })
    expect(noPrices.problems).toEqual([expect.stringMatching(/^Kalshi/)])

    tools = { ...tools, openDb: () => Promise.reject(new Error("away")) }
    const noDatabase = await read(kalshi({ OPEN: [7_000, 7_100] }))
    expect(noDatabase.sides.real).toMatchObject({
      made: null,
      open: { trades: 1, pnl: DOLLAR },
    })
    expect(noDatabase.problems).toHaveLength(1)
  })

  it("waits for Kalshi only so long", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    const within = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(AbortSignal.abort(new Error("too late")))
    await holds("real", [held("OPEN")])
    const { sides, problems } = await read({
      markets: (_, signal) =>
        signal?.aborted
          ? Promise.reject(signal.reason as Error)
          : new Promise(() => undefined),
    })
    expect(within).toHaveBeenCalledWith(8_000)
    expect(sides.real.open).toEqual({ trades: 1, unpriced: 1, pnl: null })
    expect(problems).toEqual([expect.stringMatching(/^Kalshi/)])
  })

  it("does not take a bot whose status cannot be read for one that holds nothing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    // It traded, so it has written a status: none is a damaged one.
    await traded({ side: "real" }, HOUR)
    await holds("paper", [held("OPEN")])
    const { sides, bots, problems } = await read(
      kalshi({ OPEN: [7_000, 7_100] })
    )
    expect(bots.map(({ name, open }) => [name, open?.pnl])).toEqual([
      ["Real money", undefined],
      ["Paper", DOLLAR],
    ])
    expect(sides.real.open).toBeNull()
    expect(sides.paper.open).toMatchObject({ pnl: DOLLAR })
    expect(problems).toEqual([expect.stringContaining("Real money")])
  })

  it("says so when the list of bots is damaged", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    const saved = vi.spyOn(tools.store, "compareAndSwap")
    await changeBotList(tools.store, OWNER, (bots) =>
      addBot(bots, {
        ...{ id: "b00001", name: "Second", side: "paper", series: null },
        ...{ share: null, version: null, createdTs: NOW - DAY },
      })
    )
    const [name = ""] = saved.mock.lastCall ?? []
    await tools.store.write(name, "{")
    const { bots, problems } = await read()
    expect(bots).toHaveLength(2)
    expect(problems).toEqual([expect.stringMatching(/^The list of your bots/)])
  })

  it("does not price what a bot holds on the demo exchange", async () => {
    await writeBotStatus(
      tools.store,
      ownerOfBot(OWNER, { id: "paper", side: "paper" }),
      { ...botStatus("demo"), state: "running", positions: [held("OPEN")] }
    )
    const rest = kalshi({ OPEN: [7_000, 7_100] })
    const { sides } = await read(rest)
    expect(sides.paper.open).toEqual({ trades: 1, unpriced: 1, pnl: null })
    expect(rest.markets).not.toHaveBeenCalled()
  })

  it("answers in the shape that the widgets read", async () => {
    const file = new URL(
      "../../../../../widget/Tests/summary.json",
      import.meta.url
    )
    const expected = JSON.parse(await readFile(file, "utf8")) as BotsSummary
    await holds("real", [held("OPEN")])
    const { sides, bots, ...rest } = await read(
      kalshi({ OPEN: [7_000, 7_100] })
    )
    const shapeOf = (value: unknown): unknown =>
      Array.isArray(value)
        ? "a list"
        : value !== null && typeof value === "object"
          ? Object.fromEntries(
              Object.entries(value)
                .map(([name, one]) => [name, shapeOf(one)])
                .sort()
            )
          : typeof value
    expect(shapeOf(sides.real)).toEqual(shapeOf(expected.sides.real))
    expect(shapeOf(bots[0])).toEqual(shapeOf(expected.bots[0]))
    expect(shapeOf({ sides: {}, bots, ...rest })).toEqual(
      shapeOf({ ...expected, sides: {} })
    )
  })

  it("is for nobody without a bot", async () => {
    const viewer = {
      ...tools.viewer,
      role: "member" as const,
      accountId: "someones",
    }
    const answer = await readBotsSummary({ ...tools, viewer }, kalshi())
    expect(answer).toMatchObject({ ok: false, status: 403 })
  })
})
