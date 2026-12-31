/** One bot, several strategies and series: who trades what. */
import type { BotControl, Fill, Order, Position } from "@ktrader/core"
import { CONTRACT, DOLLAR } from "@ktrader/core"
import type { PlanLeg } from "@ktrader/core/plan-legs"
import { describe, expect, it } from "vitest"

import {
  gainsOf,
  heldByLeg,
  legOfOrder,
  ordersOfLeg,
  partFill,
  partOf,
  partResult,
  type Parts,
  partsOf,
  roleOf,
  sellable,
  together,
  unowned,
} from "./legs"
import { bench, market, OPEN, ruleWith } from "./testing/bench"

/** Buys one YES contract at the price on offer and holds it to the result. */
const TAKE = ruleWith()
/** The series for a plan that names none, as the real bot has them. */
const SERIES = { updown: "BTC15", above: "BTCHOUR" } as const

const bitcoin = market({ ticker: "BTC15-1", seriesTicker: "BTC15" })
const ether = market({ ticker: "ETH15-1", seriesTicker: "ETH15" })

const placed = (desk: ReturnType<typeof bench>): string[] =>
  desk.trail.flatMap((step) =>
    step.startsWith("place ") ? [step.slice("place ".length)] : []
  )

describe("a plan with one rule", () => {
  it("does not buy an Ether window that it hears", async () => {
    const desk = bench()
    const trader = desk.trader("a", { series: SERIES })
    desk.list(bitcoin, ether)
    desk.quote(bitcoin.ticker, 48, 50)
    desk.quote(ether.ticker, 48, 50)
    await desk.arm(TAKE)
    await desk.run(5_000)
    const orders = placed(desk)
    expect(orders).toHaveLength(1)
    expect(orders[0]).toContain("-BTC15-1-")
    expect(Object.keys(trader.state?.account.positions ?? {})).toEqual([
      bitcoin.ticker,
    ])
    // The rule never looked at the other coin, so it keeps no memory of it.
    expect(Object.keys(trader.state?.rules ?? {})).toEqual([bitcoin.ticker])
  })

  it("stays on the series of its own kind of market", async () => {
    const desk = bench()
    desk.trader("a", { series: SERIES })
    const hourly = market({
      ticker: "BTCHOUR-1",
      seriesTicker: "BTCHOUR",
      kind: "above",
    })
    // A market of the rule's kind in a series that is named for another kind.
    const stray = market({ ticker: "BTCHOUR-2", seriesTicker: "BTCHOUR" })
    desk.list(hourly, stray)
    desk.quote(hourly.ticker, 48, 50)
    desk.quote(stray.ticker, 48, 50)
    await desk.arm(TAKE)
    await desk.run(5_000)
    expect(placed(desk)).toEqual([])
  })

  it("trades every market of its kind where no series is named, as it always did", async () => {
    const desk = bench()
    desk.trader("a")
    desk.list(bitcoin, ether)
    desk.quote(bitcoin.ticker, 48, 50)
    desk.quote(ether.ticker, 48, 50)
    await desk.arm(TAKE)
    await desk.run(5_000)
    expect(placed(desk)).toHaveLength(2)
  })

  it("counts the turns that it missed while it was off on its own series only", async () => {
    /** Buys in every minute. */
    const turns = ruleWith({ every: 60, maxEntries: 13 })
    const missedOn = async (spec: typeof bitcoin): Promise<number> => {
      const desk = bench()
      const trader = desk.trader("a", { series: SERIES })
      desk.list(spec)
      desk.quote(spec.ticker, 48, 50)
      await desk.arm(turns)
      await desk.run(2_000)
      await desk.control({ enabled: false })
      for (let passed = 0; passed < 150; passed += 5) {
        desk.quote(spec.ticker, 48, 50)
        await desk.run(5_000)
      }
      return trader.status?.counts?.day.off ?? 0
    }
    expect(await missedOn(bitcoin)).toBeGreaterThan(0)
    expect(await missedOn(ether)).toBe(0)
  })
})

/** A plan of several strategies, for `desk.arm`. */
const set = (...legs: PlanLeg[]): Partial<BotControl> => ({
  plan: { kind: "set", legs },
})

const on = (series: string, share = 1): PlanLeg["markets"] => [
  { series, share },
]

const settled = (
  spec: typeof bitcoin,
  result: "yes" | "no"
): typeof bitcoin => ({ ...spec, status: "settled", result })

/** Lets time pass with prices that stay fresh: the bot does not trade on a price that is older than five seconds. */
async function pass(
  desk: ReturnType<typeof bench>,
  ms: number,
  ...quotes: [ticker: string, bid: number, ask: number][]
): Promise<void> {
  for (let passed = 0; passed < ms; passed += 2_000) {
    for (const [ticker, bid, ask] of quotes) desk.quote(ticker, bid, ask)
    await desk.run(2_000)
  }
}

describe("a plan of several strategies", () => {
  /** Buys two contracts where `TAKE` buys one. */
  const TWO = ruleWith({ size: { kind: "contracts", contracts: 2 } })
  const PRICES: [string, number, number][] = [
    [bitcoin.ticker, 48, 50],
    [ether.ticker, 30, 32],
  ]

  /** Bitcoin and Ether side by side, each with a strategy of its own. */
  const twoCoins = async () => {
    const desk = bench()
    const trader = desk.trader("a", { series: SERIES })
    desk.list(bitcoin, ether)
    desk.quote(bitcoin.ticker, 48, 50)
    desk.quote(ether.ticker, 30, 32)
    await desk.arm(
      TAKE,
      set(
        { id: "btc", rule: TAKE, markets: on("BTC15") },
        { id: "eth", rule: TWO, markets: on("ETH15") }
      )
    )
    await desk.run(5_000)
    return { desk, trader, run: trader.state?.run?.id ?? "" }
  }

  it("trades each strategy on the series it names, and every order names its strategy", async () => {
    const { desk, trader, run } = await twoCoins()
    expect(placed(desk)).toEqual([
      `${run}-btc-BTC15-1-1`,
      `${run}-eth-ETH15-1-1`,
    ])
    const positions: Partial<Record<string, Position>> =
      trader.state?.account.positions ?? {}
    expect(positions[bitcoin.ticker]?.qty).toBe(CONTRACT)
    expect(positions[ether.ticker]?.qty).toBe(2 * CONTRACT)
    // Each strategy remembers a market under its own name.
    expect(Object.keys(trader.state?.rules ?? {}).sort()).toEqual([
      "btc|BTC15-1",
      "eth|ETH15-1",
    ])
    expect(await desk.status()).toMatchObject({
      state: "running",
      sets: true,
      note: "Trading 2 strategies on paper.",
      legs: [
        { id: "btc", markets: on("BTC15") },
        { id: "eth", markets: on("ETH15") },
      ],
    })
  })

  it("writes the strategies into the signal log, and the strategy of every signal", async () => {
    const { desk, trader, run } = await twoCoins()
    const lines = (await desk.signals()).map(({ line }) => line)
    expect(lines.find(({ kind }) => kind === "run")).toMatchObject({
      runId: run,
      legs: [
        { id: "btc", markets: on("BTC15") },
        { id: "eth", markets: on("ETH15") },
      ],
    })
    expect(
      lines.flatMap((line) =>
        line.kind === "signal" ? [[line.leg, line.ticker]] : []
      )
    ).toEqual([
      ["btc", bitcoin.ticker],
      ["eth", ether.ticker],
    ])
    expect(await desk.checkLog(trader)).toMatchObject({ ok: true })
  })

  it("counts, measures, and settles each strategy by itself", async () => {
    const { desk, trader } = await twoCoins()
    desk.list(settled(bitcoin, "yes"), settled(ether, "no"))
    await desk.run(10_000)
    const status = await desk.status()
    const [btc, eth] = status?.legs ?? []
    // Bitcoin's contract paid a dollar for 50 cents. Ether's two cost 32 cents each and paid nothing.
    expect(btc?.pnl).toBeGreaterThan(0)
    expect(btc?.pnl).toBeLessThan(0.5 * DOLLAR)
    expect(eth?.pnl).toBeLessThan(-0.64 * DOLLAR)
    // What the strategies made is what the run made, to the last unit.
    expect((btc?.pnl ?? 0) + (eth?.pnl ?? 0)).toBe(status?.pnlRun)
    expect((btc?.fees ?? 0) + (eth?.fees ?? 0)).toBe(status?.feesTotal)
    expect(status?.counts?.legs).toMatchObject({
      btc: { ordered: 1, filled: 1, markets: 1 },
      eth: { ordered: 1, filled: 1, markets: 1 },
    })
    expect(status?.counts?.run).toMatchObject({
      ordered: 2,
      filled: 2,
      markets: 2,
    })
    // Nothing waits for a result any more.
    expect(trader.state?.parts).toEqual({})
  })

  it("gives each strategy its share of the size in the rule", async () => {
    const desk = bench()
    const trader = desk.trader("a", { series: SERIES })
    /** Four contracts a trade. */
    const four = ruleWith({ size: { kind: "contracts", contracts: 4 } })
    desk.list(bitcoin, ether)
    desk.quote(bitcoin.ticker, 48, 50)
    desk.quote(ether.ticker, 48, 50)
    await desk.arm(
      four,
      set(
        { id: "btc", rule: four, markets: on("BTC15") },
        { id: "eth", rule: four, markets: on("ETH15", 0.5) }
      )
    )
    await desk.run(5_000)
    const positions: Partial<Record<string, Position>> =
      trader.state?.account.positions ?? {}
    expect(positions[bitcoin.ticker]?.qty).toBe(4 * CONTRACT)
    expect(positions[ether.ticker]?.qty).toBe(2 * CONTRACT)
  })

  it("gives each strategy its share of the stake in the money settings", async () => {
    const desk = bench()
    const trader = desk.trader("a", { series: SERIES })
    desk.list(bitcoin, ether)
    desk.quote(bitcoin.ticker, 48, 50)
    desk.quote(ether.ticker, 48, 50)
    await desk.arm(TAKE, {
      ...set(
        { id: "btc", rule: TAKE, markets: on("BTC15") },
        { id: "eth", rule: TAKE, markets: on("ETH15", 0.3) }
      ),
      money: {
        bankroll: 1_000 * DOLLAR,
        openedTs: 0,
        sizing: { kind: "contracts", contracts: 10 },
        minTrade: 0,
        maxTrade: null,
      },
    })
    await desk.run(5_000)
    const positions: Partial<Record<string, Position>> =
      trader.state?.account.positions ?? {}
    expect(positions[bitcoin.ticker]?.qty).toBe(10 * CONTRACT)
    expect(positions[ether.ticker]?.qty).toBe(3 * CONTRACT)
    // With money settings each strategy also says how much of its own edge arrived.
    const status = await desk.status()
    expect(status?.edge).toBeNull()
    expect(status?.legs?.map(({ edge }) => typeof edge?.sentence)).toEqual([
      "string",
      "string",
    ])
  })

  it.each([
    { what: "the size in the rule", money: null },
    {
      what: "the size in the money settings",
      money: {
        bankroll: 1_000 * DOLLAR,
        openedTs: 0,
        sizing: { kind: "contracts" as const, contracts: 4 },
        minTrade: 0,
        maxTrade: null,
      },
    },
  ])(
    "takes a share above one and a part of a contract as they are, of $what",
    async ({ money }) => {
      const desk = bench()
      const trader = desk.trader("a", { series: SERIES })
      /** Four contracts a trade. The money settings say the same. */
      const four = ruleWith({ size: { kind: "contracts", contracts: 4 } })
      desk.list(bitcoin, ether)
      desk.quote(bitcoin.ticker, 48, 50)
      desk.quote(ether.ticker, 48, 50)
      await desk.arm(four, {
        ...set(
          { id: "btc", rule: four, markets: on("BTC15", 2.5) },
          { id: "eth", rule: four, markets: on("ETH15", 0.04) }
        ),
        money,
      })
      await desk.run(5_000)
      const positions: Partial<Record<string, Position>> =
        trader.state?.account.positions ?? {}
      // Two and a half times four contracts are ten. A twenty-fifth of four is sixteen hundredths.
      expect(positions[bitcoin.ticker]?.qty).toBe(10 * CONTRACT)
      expect(positions[ether.ticker]?.qty).toBe(16)
    }
  )

  it("lets two strategies trade one market, each with what it bought itself", async () => {
    const desk = bench()
    const trader = desk.trader("a", { series: SERIES })
    desk.list(bitcoin)
    desk.quote(bitcoin.ticker, 48, 50)
    await desk.arm(
      TAKE,
      set(
        { id: "one", rule: TAKE, markets: on("BTC15") },
        { id: "two", rule: TWO, markets: on("BTC15") }
      )
    )
    await desk.run(5_000)
    const run = trader.state?.run?.id ?? ""
    // One rule alone buys once on a market. Here each strategy buys once.
    expect(placed(desk)).toEqual([
      `${run}-one-BTC15-1-1`,
      `${run}-two-BTC15-1-1`,
    ])
    expect(trader.state?.account.positions[bitcoin.ticker]?.qty).toBe(
      3 * CONTRACT
    )
    const parts = trader.state?.parts ?? {}
    expect(partOf(parts, run, "one", bitcoin.ticker).qty).toBe(CONTRACT)
    expect(partOf(parts, run, "two", bitcoin.ticker).qty).toBe(2 * CONTRACT)
  })

  it("never opens a position with the sale of a strategy, and gives each the result of what it bought", async () => {
    const desk = bench()
    const warned: string[] = []
    const trader = desk.trader("a", {
      series: SERIES,
      trace: ({ level, text }) => {
        if (level === "warn") warned.push(text)
      },
    })
    /** Buys YES and sells it again after ten seconds. */
    const leaves = ruleWith({ exit: { after: 10 } })
    /** Buys NO and holds it to the result. */
    const down = ruleWith({ entry: { kind: "always", side: "no" } })
    desk.list(bitcoin)
    desk.quote(bitcoin.ticker, 48, 50)
    await desk.arm(
      leaves,
      set(
        { id: "up", rule: leaves, markets: on("BTC15") },
        { id: "down", rule: down, markets: on("BTC15") }
      )
    )
    await pass(desk, 30_000, [bitcoin.ticker, 48, 50])
    const run = trader.state?.run?.id ?? ""
    // The exchange nets the two: the account holds nothing, so there is nothing to sell.
    expect(placed(desk)).toEqual([
      `${run}-up-BTC15-1-1`,
      `${run}-down-BTC15-1-1`,
    ])
    expect(trader.state?.account.positions[bitcoin.ticker]?.qty ?? 0).toBe(0)
    // It is said once, however often the rule asks again.
    expect(
      warned.filter((text) =>
        text.includes(
          "Another strategy of this bot holds the other side of this market"
        )
      )
    ).toHaveLength(1)
    desk.list(settled(bitcoin, "yes"))
    await desk.run(10_000)
    const status = await desk.status()
    const [up, low] = status?.legs ?? []
    expect(up?.pnl).toBeGreaterThan(0)
    expect(low?.pnl).toBeLessThan(0)
    expect((up?.pnl ?? 0) + (low?.pnl ?? 0)).toBe(status?.pnlRun)
  })

  it("sends the buy of a strategy that buys in turns, also when it sets off what the strategy holds and another one holds that side", async () => {
    // The first turn, with 14 minutes left, is 30 seconds away.
    const desk = bench(OPEN + 30_000)
    const warned: string[] = []
    const trader = desk.trader("a", {
      series: SERIES,
      trace: ({ level, text }) => {
        if (level === "warn") warned.push(text)
      },
    })
    /** Buys three contracts of the side that is ahead, in every minute, and holds them to the result. */
    const turns = ruleWith({
      every: 60,
      maxEntries: 13,
      entry: { kind: "leader", pick: "leader" },
      size: { kind: "contracts", contracts: 3 },
    })
    /** Buys six contracts of NO at once and holds them to the result. */
    const down = ruleWith({
      entry: { kind: "always", side: "no" },
      size: { kind: "contracts", contracts: 6 },
    })
    const { ticker } = bitcoin
    desk.list(bitcoin)
    desk.quote(ticker, 60, 62)
    await desk.arm(
      turns,
      set(
        { id: "turns", rule: turns, markets: on("BTC15") },
        { id: "down", rule: down, markets: on("BTC15") }
      )
    )
    // Two turns with YES ahead: six contracts of YES. The other strategy holds six of NO, so the account holds nothing.
    await pass(desk, 100_000, [ticker, 60, 62])
    const run = trader.state?.run?.id ?? ""
    expect(placed(desk)).toEqual([
      `${run}-down-BTC15-1-1`,
      `${run}-turns-BTC15-1-1`,
      `${run}-turns-BTC15-1-2`,
    ])
    expect(trader.state?.account.positions[ticker]?.qty ?? 0).toBe(0)
    // Now NO is ahead, and the third turn buys three of it. That is a buy, and no sale of what it holds.
    await pass(desk, 60_000, [ticker, 38, 40])
    expect(placed(desk).slice(3)).toEqual([`${run}-turns-BTC15-1-3`])
    const parts = trader.state?.parts ?? {}
    expect(partOf(parts, run, "turns", ticker).qty).toBe(3 * CONTRACT)
    expect(partOf(parts, run, "down", ticker).qty).toBe(-6 * CONTRACT)
    expect(trader.state?.account.positions[ticker]?.qty).toBe(-3 * CONTRACT)
    expect(warned.filter((text) => text.includes("cannot be sold"))).toEqual([])
    // The turn bought, and the count of the strategy says so.
    const status = await desk.status()
    expect(status?.state).toBe("running")
  })

  it("counts the sale after a stop to what the strategies hold from the run before, so that they buy there again", async () => {
    const desk = bench()
    const warned: string[] = []
    const trader = desk.trader("a", {
      series: SERIES,
      trace: ({ level, text }) => {
        if (level === "warn") warned.push(text)
      },
    })
    /** May buy twice on a market: once it holds nothing there any more, it buys again. */
    const twice = ruleWith({ maxEntries: 2 })
    const legs = (share: number): PlanLeg[] => [
      { id: "btc", rule: twice, markets: on("BTC15") },
      { id: "eth", rule: twice, markets: on("ETH15", share) },
    ]
    desk.list(bitcoin, ether)
    await desk.arm(twice, { ...set(...legs(1)), flattenOnStop: true })
    await pass(desk, 6_000, ...PRICES)
    const first = trader.state?.run?.id ?? ""
    expect(placed(desk)).toEqual([
      `${first}-btc-BTC15-1-1`,
      `${first}-eth-ETH15-1-1`,
    ])
    // Another share is another set: a new run, which goes on with what the strategies of its names hold.
    await desk.control(set(...legs(2)))
    await pass(desk, 20_000, ...PRICES)
    const second = trader.state?.run?.id ?? ""
    expect(second).not.toBe(first)
    expect(placed(desk)).toHaveLength(2)
    expect(heldByLeg(trader.state?.parts ?? {}, "eth", ether.ticker).qty).toBe(
      CONTRACT
    )
    // The owner stops the bot, and it sells what it holds: all of it was bought by the run before.
    await desk.control({ enabled: false })
    await pass(desk, 20_000, ...PRICES)
    // The sales go by the name of the run that was on, and the last part is the second they were sent in.
    const sales = placed(desk).slice(2)
    expect(sales.map((id) => id.slice(0, id.lastIndexOf("-"))).sort()).toEqual([
      `${second}x-${bitcoin.ticker}`,
      `${second}x-${ether.ticker}`,
    ])
    const sold = trader.state
    expect(sold?.account.positions[bitcoin.ticker]?.qty ?? 0).toBe(0)
    expect(sold?.account.positions[ether.ticker]?.qty ?? 0).toBe(0)
    expect(heldByLeg(sold?.parts ?? {}, "btc", bitcoin.ticker).qty).toBe(0)
    expect(heldByLeg(sold?.parts ?? {}, "eth", ether.ticker).qty).toBe(0)
    // Started again, each strategy holds nothing there, and takes its second buy: one contract on Bitcoin, two on Ether.
    await desk.arm(twice, { ...set(...legs(2)), flattenOnStop: true })
    await pass(desk, 20_000, ...PRICES)
    const third = trader.state?.run?.id ?? ""
    expect(third).not.toBe(second)
    expect(placed(desk).slice(4)).toEqual([
      `${third}-btc-BTC15-1-1`,
      `${third}-eth-ETH15-1-1`,
    ])
    expect(trader.state?.account.positions[ether.ticker]?.qty).toBe(
      2 * CONTRACT
    )
    // Nothing was held back from a sale, and nobody was said to hold the other side.
    expect(warned.filter((text) => text.includes("cannot be sold"))).toEqual([])
  })

  it("goes on with the same run while the set stays as it is, and starts a new one when it changes", async () => {
    const { desk, trader, run } = await twoCoins()
    const legs: PlanLeg[] = [
      { id: "btc", rule: TAKE, markets: on("BTC15") },
      { id: "eth", rule: TWO, markets: on("ETH15") },
    ]
    // The same set, written again.
    await desk.control(set(...legs))
    await pass(desk, 20_000, ...PRICES)
    expect(trader.state?.run?.id).toBe(run)
    expect(placed(desk)).toHaveLength(2)
    // Another share is another set.
    await desk.control(
      set(legs[0]!, { id: "eth", rule: TWO, markets: on("ETH15", 0.5) })
    )
    await pass(desk, 20_000, ...PRICES)
    const next = trader.state?.run
    expect(next?.id).not.toBe(run)
    expect(next?.legs?.map(({ id, markets }) => [id, markets])).toEqual([
      ["btc", on("BTC15")],
      ["eth", on("ETH15", 0.5)],
    ])
    expect(await desk.status()).toMatchObject({ state: "running" })
    // Each strategy goes on with what the one of its name holds, so nothing is bought twice in a window.
    expect(placed(desk)).toHaveLength(2)
    expect(trader.state?.account.positions[ether.ticker]?.qty).toBe(
      2 * CONTRACT
    )
    // On a market that the old run did not trade, Ether's strategy gets half of its two contracts.
    const later = market({ ticker: "ETH15-2", seriesTicker: "ETH15" })
    desk.list(bitcoin, ether, later)
    await pass(desk, 6_000, ...PRICES, [later.ticker, 30, 32])
    expect(placed(desk).slice(2)).toEqual([`${next?.id}-eth-ETH15-2-1`])
    expect(trader.state?.account.positions[later.ticker]?.qty).toBe(CONTRACT)
    // The result of the first market goes to the run that bought there.
    desk.list(settled(bitcoin, "yes"), settled(ether, "no"), later)
    await pass(desk, 10_000, [later.ticker, 30, 32])
    const status = await desk.status()
    expect(status?.legs?.map(({ id, pnl }) => [id, pnl > 0, pnl < 0])).toEqual([
      ["btc", false, false],
      // The fee of the one contract that the new run bought.
      ["eth", false, true],
    ])
  })

  it("keeps the buys of a window in the next run, for the strategies that stay as they are", async () => {
    /** Buys once in a window, at the first turn that it sees. */
    const once = ruleWith({ every: 60, maxEntries: 1 })
    const desk = bench()
    const trader = desk.trader("a", { series: SERIES })
    desk.list(bitcoin, ether)
    const quotes = [
      [bitcoin.ticker, 48, 50],
      [ether.ticker, 48, 50],
    ] as [string, number, number][]
    const buys = () => [
      placed(desk).filter((id) => id.includes("BTC15-1")).length,
      placed(desk).filter((id) => id.includes("ETH15-1")).length,
    ]
    for (const [ticker, bid, ask] of quotes) desk.quote(ticker, bid, ask)
    await desk.arm(once)
    await pass(desk, 20_000, ...quotes)
    expect(buys()).toEqual([1, 0])
    const first = trader.state?.run?.id

    // One rule becomes a set, and a strategy joins it in the middle of the window.
    const btc = { id: "btc", rule: once, markets: on("BTC15") }
    await desk.control(set(btc))
    await pass(desk, 70_000, ...quotes)
    const eth = { id: "eth", rule: once, markets: on("ETH15") }
    await desk.control(set(btc, eth))
    await pass(desk, 130_000, ...quotes)
    expect(trader.state?.run?.id).not.toBe(first)
    expect(trader.state?.run?.legs).toHaveLength(2)
    expect(buys()).toEqual([1, 1])
  })

  it("goes from a set to one rule and back with a new run each time", async () => {
    const { desk, trader, run } = await twoCoins()
    await desk.control({
      plan: { kind: "rule", rule: TAKE, counted: false, checksum: null },
    })
    await pass(desk, 20_000, ...PRICES)
    const single = trader.state?.run
    expect(single?.id).not.toBe(run)
    expect(single?.legs).toBeUndefined()
    expect((await desk.status())?.legs).toBeUndefined()
    // A run of one rule goes on with what the account holds, so it buys no second contract in this window.
    expect(placed(desk)).toHaveLength(2)
    // On a market that nobody traded yet it buys under its own name, and only on Bitcoin.
    const [next, other] = ["BTC15", "ETH15"].map((series) =>
      market({ ticker: `${series}-2`, seriesTicker: series })
    )
    desk.list(bitcoin, ether, next!, other!)
    await pass(
      desk,
      6_000,
      ...PRICES,
      [next!.ticker, 48, 50],
      [other!.ticker, 48, 50]
    )
    expect(placed(desk).slice(2)).toEqual([`${single?.id}-BTC15-2-1`])
    // And back: the strategies of the set do not see what the one rule bought there, so each buys on its market.
    await desk.control(
      set(
        { id: "btc", rule: TAKE, markets: on("BTC15") },
        { id: "eth", rule: TWO, markets: on("ETH15") }
      )
    )
    await pass(
      desk,
      20_000,
      ...PRICES,
      [next!.ticker, 48, 50],
      [other!.ticker, 48, 50]
    )
    const again = trader.state?.run
    expect(again?.legs).toHaveLength(2)
    expect(placed(desk).slice(3)).toEqual([
      `${again?.id}-btc-BTC15-2-1`,
      `${again?.id}-eth-ETH15-2-1`,
    ])
  })

  it("buys its hundredth also where the account holds what no strategy bought, and leaves that out of the records", async () => {
    const desk = bench()
    const trader = desk.trader("a", { series: SERIES })
    const second = market({ ticker: "BTC15-2", seriesTicker: "BTC15" })
    const prices: [string, number, number][] = [
      [bitcoin.ticker, 48, 50],
      [second.ticker, 48, 50],
    ]
    // A run of one rule buys one contract, as a person could by hand. No strategy of a set bought it.
    desk.list(bitcoin)
    await desk.arm(TAKE)
    await pass(desk, 6_000, prices[0]!)
    expect(placed(desk)).toHaveLength(1)
    // Ten contracts a trade, of which the strategy gets one in two thousand: half of a hundredth of a contract.
    await desk.control({
      ...set({ id: "btc", rule: TAKE, markets: on("BTC15", 0.0005) }),
      money: {
        bankroll: 1_000 * DOLLAR,
        openedTs: 0,
        sizing: { kind: "contracts", contracts: 10 },
        minTrade: 0,
        maxTrade: null,
      },
    })
    await pass(desk, 20_000, prices[0]!)
    const run = trader.state?.run
    expect(run?.legs).toHaveLength(1)
    // Its stake is too small for a hundredth. It buys one, so that it is measured here too, and only once.
    const first = `${run?.id}-btc-BTC15-1-1`
    expect(placed(desk).slice(1)).toEqual([first])
    desk.list(bitcoin, second)
    await pass(desk, 6_000, ...prices)
    expect(placed(desk).slice(1)).toEqual([first, `${run?.id}-btc-BTC15-2-1`])
    const { account, parts } = trader.state!
    expect(account.positions[second.ticker]?.qty).toBe(1)
    // The contract of the run before is in the account, and in no strategy's record.
    expect(account.positions[bitcoin.ticker]?.qty).toBe(CONTRACT + 1)
    expect(
      Object.values(parts[bitcoin.ticker] ?? {}).map(({ qty }) => qty)
    ).toEqual([1])
  })

  it("keeps what each strategy holds over a restart", async () => {
    const { desk, trader, run } = await twoCoins()
    const before = trader.state?.parts
    desk.kill(trader)
    const next = desk.trader("b", { series: SERIES })
    desk.quote(bitcoin.ticker, 48, 50)
    desk.quote(ether.ticker, 30, 32)
    await desk.run(120_000)
    expect(await desk.status()).toMatchObject({ shift: { holder: "b" } })
    expect(next.state?.run?.id).toBe(run)
    expect(next.state?.parts).toEqual(before)
    // Each strategy still knows that it has bought, so nothing is bought twice.
    expect(placed(desk)).toHaveLength(2)
  })
})

describe("what each strategy holds", () => {
  const RUN = { id: "r1", legs: [{ id: "a" }, { id: "b" }] }
  const fill = (changes: Partial<Fill>): Fill => ({
    id: "f1",
    orderId: "o1",
    clientId: "r1-a-BTC15-1-1",
    ticker: "BTC15-1",
    book: "bid",
    price: 5_000,
    qty: 2 * CONTRACT,
    maker: false,
    fee: 20_000,
    ts: 1,
    ...changes,
  })
  const order = (clientId: string, changes: Partial<Order> = {}): Order => ({
    clientId,
    ticker: "BTC15-1",
    book: "ask",
    price: 6_000,
    qty: CONTRACT,
    tif: "gtc",
    postOnly: true,
    reduceOnly: false,
    expiresTs: null,
    reason: "target",
    orderId: null,
    status: "resting",
    filledQty: 0,
    avgPrice: null,
    fees: 0,
    createdTs: 1,
    updatedTs: 1,
    error: null,
    ...changes,
  })

  it("reads the strategy from the id of an order", () => {
    expect(legOfOrder(RUN, fill({}))).toBe("a")
    expect(legOfOrder(RUN, fill({ clientId: "r1-b-BTC15-1-7" }))).toBe("b")
    // An order of one rule, one of another run, one of no strategy of this run, and a sale after a stop.
    expect(legOfOrder({ id: "r1" }, fill({}))).toBeNull()
    expect(legOfOrder(RUN, fill({ clientId: "r2-a-BTC15-1-1" }))).toBeNull()
    expect(legOfOrder(RUN, fill({ clientId: "r1-c-BTC15-1-1" }))).toBeNull()
    expect(legOfOrder(RUN, fill({ clientId: "r1x-BTC15-1-1" }))).toBeNull()
  })

  it("books a fill to the strategy that sent its order", () => {
    const bought = partFill({}, RUN, fill({}), undefined)
    expect(partOf(bought.parts, "r1", "a", "BTC15-1")).toMatchObject({
      qty: 2 * CONTRACT,
      fees: 20_000,
    })
    expect(partOf(bought.parts, "r1", "b", "BTC15-1").qty).toBe(0)
    expect(bought.gains).toMatchObject([
      { leg: "a", pnl: -20_000, fees: 20_000 },
    ])
    // A run of one rule keeps no parts.
    expect(partFill({}, { id: "r1" }, fill({}), undefined)).toEqual({
      parts: {},
      gains: [],
    })
  })

  it("leaves a fill that is not the run's own out of every part", () => {
    const { parts } = partFill({}, RUN, fill({}), undefined)
    // An order of another run, and a trade that a person made by hand.
    for (const clientId of ["r2-a-BTC15-1-1", "r2x-BTC15-1-1", "", "by hand"])
      expect(
        partFill(parts, RUN, fill({ clientId, book: "ask" }), undefined)
      ).toEqual({ parts, gains: [] })
  })

  it("shares a sale of the whole run out among the strategies that hold that side", () => {
    let parts = partFill({}, RUN, fill({}), undefined).parts
    parts = partFill(
      parts,
      RUN,
      fill({
        id: "f2",
        clientId: "r1-b-BTC15-1-1",
        qty: CONTRACT,
        fee: 10_000,
      }),
      undefined
    ).parts
    // After a stop the run sells all three at once, for a fee of three cents.
    const sale = fill({
      id: "f3",
      clientId: "r1x-BTC15-1-1",
      book: "ask",
      price: 6_000,
      qty: 3 * CONTRACT,
      fee: 30_000,
    })
    const sold = partFill(parts, RUN, sale, undefined)
    expect(partOf(sold.parts, "r1", "a", "BTC15-1").qty).toBe(0)
    expect(partOf(sold.parts, "r1", "b", "BTC15-1").qty).toBe(0)
    // Two thirds of the fee go to the strategy that held two of the three.
    expect(sold.gains.map(({ leg, fees }) => [leg, fees])).toEqual([
      ["a", 20_000],
      ["b", 10_000],
    ])
    // Ten cents a contract, minus the fee.
    expect(sold.gains.map(({ pnl }) => pnl)).toEqual([180_000, 90_000])
  })

  it("shares a sale of the whole run out among what the strategies hold from earlier runs too", () => {
    const bought = (clientId: string, qty: number, id: string): Fill =>
      fill({ id, clientId, qty: qty * CONTRACT, fee: qty * 10_000 })
    // The run before bought three for "a" and one for a strategy that the set no longer has. This run bought two for "a".
    let parts: Parts = {}
    for (const [run, one] of [
      [
        { id: "r0", legs: [{ id: "a" }, { id: "gone" }] },
        bought("r0-a-BTC15-1-1", 3, "f1"),
      ],
      [
        { id: "r0", legs: [{ id: "a" }, { id: "gone" }] },
        bought("r0-gone-BTC15-1-1", 1, "f2"),
      ],
      [RUN, bought("r1-a-BTC15-1-1", 2, "f3")],
    ] as const)
      parts = partFill(parts, run, one, undefined).parts
    expect(heldByLeg(parts, "a", "BTC15-1").qty).toBe(5 * CONTRACT)
    // After a stop this run sells all six at once, at 60 cents, for a fee of six cents.
    const sale = fill({
      id: "f4",
      clientId: "r1x-BTC15-1-1",
      book: "ask",
      price: 6_000,
      qty: 6 * CONTRACT,
      fee: 60_000,
    })
    const sold = partFill(parts, RUN, sale, undefined)
    expect(heldByLeg(sold.parts, "a", "BTC15-1").qty).toBe(0)
    expect(heldByLeg(sold.parts, "gone", "BTC15-1").qty).toBe(0)
    // The strategies of the run come first, each with this run's part before the earlier ones. Then what is left of others.
    expect(sold.gains).toEqual([
      { runId: "r1", leg: "a", pnl: 180_000, fees: 20_000 },
      { runId: "r0", leg: "a", pnl: 270_000, fees: 30_000 },
      { runId: "r0", leg: "gone", pnl: 90_000, fees: 10_000 },
    ])
  })

  it("books no more of a sale of the whole run than the strategies hold, with the fee of that much", () => {
    const { parts } = partFill({}, RUN, fill({}), undefined)
    // The account held five: two of a strategy, and three that a person bought by hand.
    const sale = fill({
      id: "f2",
      clientId: "r1x-BTC15-1-1",
      book: "ask",
      price: 6_000,
      qty: 5 * CONTRACT,
      fee: 50_000,
    })
    const sold = partFill(parts, RUN, sale, undefined)
    expect(partOf(sold.parts, "r1", "a", "BTC15-1").qty).toBe(0)
    // Two fifths of the fee, and ten cents a contract on two.
    expect(sold.gains).toEqual([
      { runId: "r1", leg: "a", pnl: 180_000, fees: 20_000 },
    ])
  })

  it("tells a buy of a rule that buys in turns from a sale, and says what the account makes of an order", () => {
    const turns = { every: 60 }
    const once = {}
    const held = (contracts: number) => ({ qty: contracts * CONTRACT })
    const order = (
      book: "bid" | "ask",
      contracts: number,
      reduceOnly = false
    ) => ({ book, qty: contracts * CONTRACT, reduceOnly }) as const
    // A rule that buys in turns holds five of YES and buys three of NO. Another strategy holds five of NO, so the account holds nothing: a new trade.
    expect(roleOf(order("ask", 3), turns, held(5), held(0))).toEqual({
      isSale: false,
      isClosing: false,
    })
    // Alone on the market, the same buy can only make the position smaller. It is still no sale.
    expect(roleOf(order("ask", 3), turns, held(5), held(5))).toEqual({
      isSale: false,
      isClosing: true,
    })
    // More than it holds opens the other side.
    expect(roleOf(order("ask", 6), turns, held(5), held(5))).toEqual({
      isSale: false,
      isClosing: false,
    })
    // The same from the other side: it holds five of NO and buys YES, and the account holds two of NO.
    expect(roleOf(order("bid", 2), turns, held(-5), held(-2))).toEqual({
      isSale: false,
      isClosing: true,
    })
    expect(roleOf(order("bid", 3), turns, held(-5), held(-2))).toEqual({
      isSale: false,
      isClosing: false,
    })
    // A rule with an exit sells what it holds: with an order that waits at its target, or one that can only close.
    expect(roleOf(order("ask", 5), once, held(5), held(0))).toEqual({
      isSale: true,
      isClosing: false,
    })
    expect(roleOf(order("ask", 5, true), once, held(5), held(5))).toEqual({
      isSale: true,
      isClosing: true,
    })
    // Its first buy is no sale, and neither is an order that buys more of what it holds.
    expect(roleOf(order("bid", 1), once, held(0), held(0))).toEqual({
      isSale: false,
      isClosing: false,
    })
    expect(roleOf(order("bid", 1), once, held(5), held(5))).toEqual({
      isSale: false,
      isClosing: false,
    })
  })

  it("counts the result to every strategy that traded the market", () => {
    let parts = partFill({}, RUN, fill({}), undefined).parts
    parts = partFill(
      parts,
      RUN,
      fill({
        id: "f2",
        clientId: "r1-b-BTC15-1-1",
        book: "ask",
        qty: CONTRACT,
        fee: 10_000,
      }),
      undefined
    ).parts
    const done = partResult(parts, "BTC15-1", "yes")
    expect(done.parts).toEqual({})
    // Two contracts of YES at 50 cents made a dollar. One of NO at 50 cents lost them.
    expect(done.gains).toEqual([
      { runId: "r1", leg: "a", pnl: DOLLAR, fees: 0 },
      { runId: "r1", leg: "b", pnl: -0.5 * DOLLAR, fees: 0 },
    ])
    // Settled at 40 cents, YES loses 10 cents on each of two and NO makes 10.
    expect(partResult(parts, "BTC15-1", 4_000).gains).toEqual([
      { runId: "r1", leg: "a", pnl: -0.2 * DOLLAR, fees: 0 },
      { runId: "r1", leg: "b", pnl: 0.1 * DOLLAR, fees: 0 },
    ])
  })

  const held = (
    qty: number,
    cost: number,
    more: Partial<Position> = {}
  ): Position => ({
    ticker: "BTC15-1",
    qty,
    cost,
    realized: 0,
    fees: 0,
    ...more,
  })

  it("nets two positions the way the exchange does", () => {
    // The same side adds up.
    expect(
      together(held(CONTRACT, 500_000), held(2 * CONTRACT, 1_200_000))
    ).toEqual(held(3 * CONTRACT, 1_700_000))
    expect(together(held(0, 0), held(-CONTRACT, 400_000))).toEqual(
      held(-CONTRACT, 400_000)
    )
    // YES at 50 cents and NO at 40 together pay a dollar: 10 cents are made, whatever the result.
    expect(together(held(CONTRACT, 500_000), held(-CONTRACT, 400_000))).toEqual(
      held(0, 0, { realized: 100_000 })
    )
  })

  it("goes on with what the strategy of the same name bought in the run before", () => {
    const parts = {
      "BTC15-1": {
        // Two contracts of YES at 50 cents, bought by the run before.
        "r1-a": held(2 * CONTRACT, 1_000_000, { fees: 20_000 }),
        // This run sold one of them at 60 cents, which the books keep as a contract of NO at 40.
        "r2-a": held(-CONTRACT, 400_000, { fees: 10_000 }),
        "r2-b": held(5 * CONTRACT, 2_000_000),
      },
    }
    expect(heldByLeg(parts, "a", "BTC15-1")).toEqual(
      held(CONTRACT, 500_000, { realized: 100_000, fees: 30_000 })
    )
    expect(heldByLeg(parts, "b", "BTC15-1").qty).toBe(5 * CONTRACT)
    expect(heldByLeg(parts, "c", "BTC15-1")).toEqual(held(0, 0))
    expect(heldByLeg(parts, "a", "ETH15-1").qty).toBe(0)
  })

  it("finds what the account holds and no strategy bought", () => {
    const parts = { "BTC15-1": { "r1-a": held(CONTRACT, 500_000) } }
    const of = (account: Position | undefined, own: Parts = parts): Position =>
      unowned(account, own, "BTC15-1")
    // A person bought two more by hand, at 60 cents each.
    expect(of(held(3 * CONTRACT, 1_700_000))).toEqual(
      held(2 * CONTRACT, 1_200_000)
    )
    // Everything there is the strategy's.
    expect(of(held(CONTRACT, 500_000))).toEqual(held(0, 0))
    // Also when the exchange paid another price for it than the strategy did, on either side.
    expect(of(held(CONTRACT, 600_000))).toEqual(held(0, 0))
    const no = { "BTC15-1": { "r1-a": held(-CONTRACT, 300_000) } }
    expect(of(held(-CONTRACT, 600_000), no)).toEqual(held(0, 0))
    // No strategy traded there, so all of it counts.
    expect(of(held(2 * CONTRACT, 900_000), {})).toEqual(
      held(2 * CONTRACT, 900_000)
    )
    expect(of(undefined, {})).toEqual(held(0, 0))
    // A person bought two of NO at 30 cents. The exchange netted one against the strategy's, and one is left at that price.
    expect(of(held(-CONTRACT, 300_000))).toEqual(held(-2 * CONTRACT, 600_000))
    // A person sold the strategy's contract. What that was sold for is in nobody's books.
    expect(of(undefined)).toEqual(held(-CONTRACT, 0))
  })

  it("shows a strategy its own orders, and one rule every order of the market", () => {
    const orders = [
      order("r1-a-BTC15-1-1"),
      order("r1-b-BTC15-1-1"),
      order("r1-a-ETH15-1-1", { ticker: "ETH15-1" }),
    ]
    expect(
      ordersOfLeg(orders, RUN, "a", "BTC15-1").map(({ clientId }) => clientId)
    ).toEqual(["r1-a-BTC15-1-1"])
    expect(ordersOfLeg(orders, { id: "r1" }, null, "BTC15-1")).toHaveLength(2)
  })

  it("cuts a sale to what the account holds on that side", () => {
    const now = order("r1-a-BTC15-1-2", {
      tif: "ioc",
      postOnly: false,
      reduceOnly: true,
      qty: 2 * CONTRACT,
    })
    expect(sellable(now, 2 * CONTRACT, [])).toBe(2 * CONTRACT)
    expect(sellable(now, CONTRACT, [])).toBe(CONTRACT)
    // Another strategy holds the other side: flat, or short.
    expect(sellable(now, 0, [])).toBe(0)
    expect(sellable(now, -CONTRACT, [])).toBe(0)
    // A sale of NO buys YES back.
    const back = { ...now, book: "bid" as const }
    expect(sellable(back, -2 * CONTRACT, [])).toBe(2 * CONTRACT)
    expect(sellable(back, CONTRACT, [])).toBe(0)
  })

  it("leaves room for the sales that already wait, so that two of them never offer more than is held", () => {
    const waits = order("r1-a-BTC15-1-2", { qty: 2 * CONTRACT })
    const other = order("r1-b-BTC15-1-2", {
      qty: 2 * CONTRACT,
      filledQty: CONTRACT,
    })
    // Three are held and one of them is on offer already.
    expect(sellable(waits, 3 * CONTRACT, [other])).toBe(2 * CONTRACT)
    expect(sellable(waits, 2 * CONTRACT, [other])).toBe(CONTRACT)
    // Its own order, seen again, takes no room from itself.
    expect(sellable(waits, 2 * CONTRACT, [waits])).toBe(2 * CONTRACT)
    // An order to buy offers nothing.
    expect(
      sellable(waits, 2 * CONTRACT, [{ ...other, book: "bid" as const }])
    ).toBe(2 * CONTRACT)
  })

  it("reads saved parts and gains with care, and none from books of before", () => {
    const held: Position = {
      ticker: "BTC15-1",
      qty: CONTRACT,
      cost: 500_000,
      realized: 0,
      fees: 10_000,
    }
    const shares = { "BTC15-1": { r1: held } }
    const parts = { "BTC15-1": { "r1-a": held } }
    expect(partsOf(shares, parts)).toEqual(parts)
    // Books of a bot from before strategies had parts.
    expect(partsOf(shares, undefined)).toEqual({})
    // A market that waits for no result, and a part that is no position.
    expect(partsOf({}, parts)).toEqual({})
    expect(partsOf(shares, { "BTC15-1": { "r1-a": { qty: "1" } } })).toEqual({})
    expect(gainsOf({ a: { pnl: 5, fees: 1 }, b: { pnl: "5" } })).toEqual({
      a: { pnl: 5, fees: 1 },
    })
    expect(gainsOf(null)).toBeUndefined()
  })
})
