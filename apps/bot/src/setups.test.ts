/**
 * Our best setup in the bot: seven strategies on four coins in one account. Four trade
 * Bitcoin: three of them the same 15-minute windows, the fourth the levels of the hour.
 */
import type { BotControl, BotMoney, BotPlan, MarketSpec } from "@ktrader/core"
import { CONTRACT, DEFAULT_MONEY, DOLLAR, PAPER_LIMITS } from "@ktrader/core"
import { tallyKey } from "@ktrader/core/edge-track"
import { freeLegId, type PlanLeg } from "@ktrader/core/plan-legs"
import { BEST_SETUPS, type StrategySetup } from "@ktrader/core/strategy/catalog"
import { WHOLE_CENTS } from "@ktrader/core/ticks"
import { startOver } from "@ktrader/db"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"
import { partsOfSetup } from "@ktrader/kalshi/setup-parts"
import { describe, expect, it } from "vitest"

import { runCommand } from "./run-command"
import { bench, market, OPEN, OWNER } from "./testing/bench"

type Desk = ReturnType<typeof bench>
type Result = "yes" | "no"

/** As the web app makes it (`app/bot/setups.ts`). */
function legsOf(setup: StrategySetup): PlanLeg[] {
  const parts = partsOfSetup(setup, null)
  if (!parts) throw new Error("This setup cannot be traded.")
  const legs: PlanLeg[] = []
  for (const { version, coin, market } of parts)
    legs.push({
      id: freeLegId(legs, coin),
      rule: version.rule,
      markets: [market],
    })
  return legs
}

const LEGS = legsOf(BEST_SETUPS[0]!)
const PLAN: BotPlan = { kind: "set", legs: LEGS }
/** `btc2` buys above 98¢, `btc3` the smaller edges of the favorites, `btc4` the levels of the hour. */
const IDS = ["btc", "btc2", "btc3", "btc4", "eth", "sol", "xrp"]
/** The strategies for the favorites from 70¢: one rule, four times. */
const FAVORITES = LEGS.filter(({ rule }) => rule === LEGS[0]?.rule)
const SERIES = FAVORITES.map(({ markets }) => markets[0]?.series ?? "")
const [BITCOIN = ""] = SERIES
const HOURLY = LEGS[IDS.indexOf("btc4")]?.markets[0]?.series ?? ""
/** Where the books keep what each strategy measured. */
const KEYS = LEGS.map(({ id, rule }) => tallyKey("paper", rule, id))
const ETHER = KEYS[IDS.indexOf("eth")] ?? ""

const windowOf = (series: string, n: number) =>
  market({ ticker: `${series}-${n}`, seriesTicker: series })

const NIGHT_TS = OPEN - 60_000

/**
 * The end of a minute, when the rules look, and the seconds after it: longer than a first
 * bid waits, so that what it left is bought too. `tell` gives the prices, again and again
 * as the stream does, because no rule buys at an old one.
 */
async function aTurn(
  desk: Desk,
  specs: MarketSpec[],
  tell: () => void
): Promise<void> {
  while (desk.now % 60_000 !== 0) await desk.run(500)
  desk.list(...specs)
  for (let second = 0; second < 8; second++) {
    tell()
    await desk.run(1_000)
  }
}

/** The `n`th window of every coin with UP at 85¢, which the numbers of the night rate at 90%. Each window gets a minute of its own. */
async function shows(desk: Desk, n: number): Promise<void> {
  const windows = SERIES.map((series) => windowOf(series, n))
  for (const { ticker } of windows)
    desk.setNight(ticker, { nightTs: NIGHT_TS, model: 0.9 })
  await aTurn(desk, windows, () => {
    for (const { ticker } of windows) desk.quote(ticker, 84, 85, 50_000)
  })
}

/** The `n`th window of Bitcoin alone, with UP at this price and these odds. */
async function showsBitcoin(
  desk: Desk,
  n: number,
  [bid, ask]: [number, number],
  model: number
): Promise<void> {
  const window = windowOf(BITCOIN, n)
  desk.setNight(window.ticker, { nightTs: NIGHT_TS, model })
  await aTurn(desk, [window], () => {
    desk.quote(window.ticker, bid, ask, 50_000)
  })
}

/** The level above $49,900 of the hour that closes with the `n`th window. */
const levelOf = (n: number, floorStrike = 49_900) =>
  market({
    ticker: `${HOURLY}-${n}-T${floorStrike}`,
    eventTicker: `${HOURLY}-${n}`,
    seriesTicker: HOURLY,
    kind: "above",
    openTs: OPEN - 45 * 60_000,
    floorStrike,
    floorInclusive: false,
    bands: WHOLE_CENTS,
  })

/** An hour of Bitcoin's levels beside its window, whose strike is $50,000. The one above $49,900 costs 99¢ and is almost certain, nothing else is worth its price. */
async function showsHour(desk: Desk, n: number): Promise<void> {
  const levels = [49_900, 50_000, 50_100].map((strike) => levelOf(n, strike))
  const quotes = levels.map(({ ticker, floorStrike }) => {
    const ask = floorStrike === 49_900 ? 99 : 50
    desk.setNight(ticker, {
      nightTs: NIGHT_TS,
      model: ask === 99 ? 0.997 : 0.5,
      tails: "window",
    })
    return {
      ticker,
      bid: (ask - 1) * 100,
      bidQty: 5_000 * CONTRACT,
      ask: ask * 100,
      askQty: 5_000 * CONTRACT,
      last: null,
    }
  })
  await aTurn(desk, [windowOf(BITCOIN, n), ...levels], () => {
    // Hourly contracts have no order book in the stream.
    const ts = desk.now
    desk.feed({ type: "quotes", quotes: quotes.map((one) => ({ ...one, ts })) })
  })
}

/** The windows get their results, one for each coin. */
async function settles(desk: Desk, n: number, results: Result[]) {
  desk.list(
    ...SERIES.map((series, at) => ({
      ...windowOf(series, n),
      status: "settled" as const,
      result: results[at] ?? "yes",
    }))
  )
  await desk.run(10_000)
}

/** Only what the bot trades itself counts: the tests stand for nothing, so one loss takes a whole stake away. */
const AT_ONCE: BotMoney = {
  ...DEFAULT_MONEY,
  edge: { follows: true, priorOrders: 0, halfLifeDays: 30 },
}

/** The strategies that sent an order in the `n`th window, or in the hour that closes with it. */
const buyers = (desk: Desk, n: number): string[] =>
  [
    ...new Set(
      desk.trail.flatMap((step) => {
        const found = /^place [^-]+-([a-z0-9]+)-KX[A-Z0-9]+-(\d+)-/.exec(step)
        return found?.[1] && Number(found[2]) === n ? [found[1]] : []
      })
    ),
  ].sort()

/** What each strategy measured, in the order of the setup: how many trades, and whether they won or lost. */
const measuredOf = (trader: ReturnType<Desk["trader"]>): number[][] =>
  KEYS.map((key) => {
    const { orders = 0, made = 0 } = trader.state?.edge.tallies[key] ?? {}
    return [orders, Math.sign(made)]
  })
/** Where Ether lost and the others won. There was nothing to buy for the other three on Bitcoin. */
const EACH_BY_ITSELF = [
  [1, 1],
  [0, 0],
  [0, 0],
  [0, 0],
  [1, -1],
  [1, 1],
  [1, 1],
]

/** The one press on the card, and what the owner changes after it. */
async function started({
  money,
  ...changes
}: Partial<Pick<BotControl, "limits" | "money">> = {}) {
  const desk = bench()
  const trader = desk.trader("a", { series: DEFAULT_SERIES })
  await startOver(desk.store, OWNER, desk.now, PLAN)
  await desk.control({
    ...changes,
    ...(money && { money: { ...money, openedTs: desk.now } }),
  })
  return { desk, trader }
}

describe("seven strategies that start with one press", () => {
  it("each buy what they are for, and nothing that is for another one", async () => {
    const { desk, trader } = await started()
    // 85¢ and a fee of 0.9¢ for odds of 86.6%: an edge of 0.7¢, too small for the main rule.
    await showsBitcoin(desk, 1, [84, 85], 0.866)
    await showsBitcoin(desk, 2, [84, 85], 0.9)
    await showsBitcoin(desk, 3, [98.5, 98.6], 0.9999)
    await showsHour(desk, 4)
    expect([1, 2, 3, 4].map((n) => buyers(desk, n))).toEqual([
      ["btc3"],
      ["btc"],
      ["btc2"],
      ["btc4"],
    ])
    const held = Object.keys(trader.state?.account.positions ?? {})
    expect(held).toContain(levelOf(4).ticker)
    expect(held).not.toContain(windowOf(BITCOIN, 4).ticker)
  })

  it("trade one $100 account, each on its coin with its share of the stake", async () => {
    const { desk } = await started()
    await shows(desk, 1)
    const status = await desk.status()
    expect(status).toMatchObject({
      state: "running",
      limits: PAPER_LIMITS,
      money: { bankroll: 100 * DOLLAR },
    })
    expect(status?.legs?.map(({ id }) => id)).toEqual(IDS)
    expect(buyers(desk, 1)).toEqual(["btc", "eth", "sol", "xrp"])
    // What all of them bought is paid from the same $100.
    const bought = new Map(
      status?.positions.map(({ ticker, cost, fees }) => [ticker, cost + fees])
    )
    const paid = [...bought.values()].reduce((sum, one) => sum + one, 0)
    expect((status?.cash ?? 0) + paid).toBeCloseTo(100 * DOLLAR, -4)
    // A quarter of Bitcoin's stake on each other coin.
    const [bitcoin = 0, ...others] = SERIES.map(
      (series) => bought.get(windowOf(series, 1).ticker) ?? 0
    )
    expect(bitcoin).toBeGreaterThan(10 * DOLLAR)
    for (const other of others) expect(other / bitcoin).toBeCloseTo(0.25, 1)
  })

  it("tell what each one decided, also the three that look at the same Bitcoin contract", async () => {
    const { desk } = await started()
    await shows(desk, 1)
    const turns = (await desk.status())?.turns ?? []
    const newest = IDS.map((id) => {
      const turn = turns.findLast(({ leg }) => leg === id)
      return [id, turn?.ticker, turn?.why === null]
    })
    const [bitcoin = "", ether = "", solana = "", ripple = ""] = SERIES
    // UP at 85¢: the favorites buy it. It is far from 98¢, and its edge is no small one. No hour is open.
    expect(newest).toEqual([
      ["btc", windowOf(bitcoin, 1).ticker, true],
      ["btc2", windowOf(bitcoin, 1).ticker, false],
      ["btc3", windowOf(bitcoin, 1).ticker, false],
      ["btc4", undefined, false],
      ["eth", windowOf(ether, 1).ticker, true],
      ["sol", windowOf(solana, 1).ticker, true],
      ["xrp", windowOf(ripple, 1).ticker, true],
    ])
  })

  it("all go on when the owner stops the bot and starts it again in a terminal", async () => {
    const { desk } = await started()
    await desk.run(2_000)
    expect((await desk.status())?.state).toBe("running")
    await runCommand(desk.store, ["stop", "paper", "hold"], desk.now)
    await desk.run(5_000)
    expect((await desk.status())?.state).toBe("off")
    const again = await runCommand(desk.store, ["start", "paper"], desk.now)
    expect(again.ok).toBe(true)
    await shows(desk, 1)
    expect(buyers(desk, 1)).toEqual(["btc", "eth", "sol", "xrp"])
  })

  it("measure their edge apart, also the four that trade the same rule", async () => {
    const { desk, trader } = await started()
    await shows(desk, 1)
    await settles(desk, 1, ["yes", "no", "yes", "yes"])
    expect(new Set(KEYS).size).toBe(LEGS.length)
    expect(measuredOf(trader)).toEqual(EACH_BY_ITSELF)
    const edges = (await desk.status())?.legs?.map(({ edge }) => edge?.orders)
    expect(edges?.map((orders) => Math.round(orders ?? 0))).toEqual([
      1, 0, 0, 0, 1, 1, 1,
    ])
  })

  it("buy a hundredth of a contract where one lost its edge, and measure on with it until the edge is back", async () => {
    const { desk, trader } = await started({ money: AT_ONCE })
    const measured = () => trader.state?.edge.tallies[ETHER]
    const bought = (n: number): number[] =>
      SERIES.map(
        (series) =>
          trader.state?.account.positions[windowOf(series, n).ticker]?.qty ?? 0
      )
    await shows(desk, 1)
    const [, whole = 0] = bought(1)
    expect(whole).toBeGreaterThan(CONTRACT)
    await settles(desk, 1, ["yes", "no", "yes", "yes"])
    expect(measured()?.made).toBeLessThan(0)
    let n = 2
    for (; n <= 12; n++) {
      await shows(desk, n)
      const [bitcoin = 0, ether = 0, ...others] = bought(n)
      // Only the strategy that lost its edge has no stake.
      for (const other of [bitcoin, ...others])
        expect(other).toBeGreaterThan(CONTRACT)
      if (ether !== 1) break
      await settles(desk, n, ["yes", "yes", "yes", "yes"])
      // A hundredth of a contract measures as much as a whole stake.
      expect(measured()?.orders).toBeCloseTo(n, 1)
    }
    expect(n).toBeGreaterThan(2)
    expect(n).toBeLessThan(12)
    expect(bought(n)[1]).toBeGreaterThan(1)
  })

  it("buy that hundredth also where another strategy holds the same side of the market", async () => {
    const { desk, trader } = await started({ money: AT_ONCE })
    const { ticker } = windowOf(BITCOIN, 1)
    const above = KEYS[IDS.indexOf("btc2")] ?? ""
    const boughtBy = (id: string): number => {
      const parts = Object.entries(trader.state?.parts[ticker] ?? {})
      return parts.find(([key]) => key.endsWith(`-${id}`))?.[1].qty ?? 0
    }
    /** Bitcoin at 98.6¢ and almost certain. Only the strategy for above 98¢ buys that. */
    const climbs = (n: number) => showsBitcoin(desk, n, [98.5, 98.6], 0.9999)
    await climbs(0)
    await settles(desk, 0, ["no"])
    expect(trader.state?.edge.tallies[above]?.made).toBeLessThan(0)
    // The favorite is bought first, and a minute later the other strategy has its signal.
    await shows(desk, 1)
    expect(boughtBy("btc")).toBeGreaterThan(CONTRACT)
    await climbs(1)
    expect(boughtBy("btc2")).toBe(1)
    await settles(desk, 1, ["yes", "yes", "yes", "yes"])
    expect(trader.state?.edge.tallies[above]?.orders).toBeCloseTo(2, 1)
  })

  it("measure on while no order can leave, each by its own results", async () => {
    // A hundredth of a contract at 85¢ can already lose more than this.
    const limits = { ...PAPER_LIMITS, maxMarketLoss: 0.005 * DOLLAR }
    const { desk, trader } = await started({ limits })
    await shows(desk, 1)
    expect(buyers(desk, 1)).toEqual([])
    await settles(desk, 1, ["yes", "no", "yes", "yes"])
    expect(measuredOf(trader)).toEqual(EACH_BY_ITSELF)
  })
})

/** Bitcoin with its whole stake beside Ether with a quarter, both by the same rule at the same price and odds. So Ether's contracts over Bitcoin's are the share that Ether gets. */
const PAIR = LEGS.filter(({ id }) => id === "btc" || id === "eth")
const FIXED_PAIR = PAIR.map((leg) => ({
  ...leg,
  markets: leg.markets.map(({ series, share }) => ({ series, share })),
}))

/** The tests count as one order, so one result says where a part goes. */
const SOON: BotMoney = {
  ...DEFAULT_MONEY,
  edge: { follows: true, priorOrders: 1, halfLifeDays: 30 },
}

/** Ether's share of Bitcoin's stake before and after the first window, in which Ether ended as `ether`. */
async function etherShares(
  legs: PlanLeg[],
  ether: Result,
  money: BotMoney = SOON
) {
  const desk = bench()
  const trader = desk.trader("a", { series: DEFAULT_SERIES })
  await startOver(desk.store, OWNER, desk.now, { kind: "set", legs })
  await desk.control({ money: { ...money, openedTs: desk.now } })
  const share = (n: number): number => {
    const [bitcoin = 0, other = 0] = SERIES.map(
      (series) =>
        trader.state?.account.positions[windowOf(series, n).ticker]?.qty ?? 0
    )
    return other / bitcoin
  }
  await shows(desk, 1)
  const first = share(1)
  await settles(desk, 1, ["yes", ether])
  await shows(desk, 2)
  return { first, next: share(2), status: await desk.status() }
}

describe("a part that grows", () => {
  it("is in the best setup wherever a strategy starts with less than a whole stake", () => {
    expect(LEGS.map(({ markets }) => markets[0]?.grows ?? false)).toEqual([
      false,
      true,
      true,
      true,
      true,
      true,
      true,
    ])
  })

  it("buys more after a trade that made what it promised, and the bot says where it is and where it began", async () => {
    const { first, next, status } = await etherShares(PAIR, "yes")
    expect(first).toBeCloseTo(0.25, 2)
    expect(next).toBeCloseTo(1, 2)
    expect(status?.grows).toBe(true)
    expect(status?.legs?.map(({ edge }) => edge?.sentence)).toEqual([
      "Trades brought in all of the edge the rule expected, so stakes are at 100%.",
      "Its stakes are at a whole stake. They began at 25%.",
    ])
  })

  it("buys less after a trade that lost", async () => {
    const { first, next } = await etherShares(PAIR, "no")
    expect(first).toBeCloseTo(0.25, 2)
    // Nothing is left of its stake: a hundredth of a contract, which goes on measuring.
    expect(next).toBeGreaterThan(0)
    expect(next).toBeLessThan(0.01)
  })

  it("keeps its share while the stakes do not follow the edge", async () => {
    const off = { ...SOON, edge: { ...SOON.edge!, follows: false } }
    for (const ether of ["yes", "no"] as const)
      expect((await etherShares(PAIR, ether, off)).next).toBeCloseTo(0.25, 2)
  })

  it("is what the field says: without it the same results never add to a share", async () => {
    expect((await etherShares(FIXED_PAIR, "yes")).next).toBeCloseTo(0.25, 2)
  })
})
