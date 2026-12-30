/** Our best setup in the bot: five strategies on four coins in one account, one of them four times. */
import type { BotControl, BotMoney, BotPlan } from "@ktrader/core"
import { CONTRACT, DEFAULT_MONEY, DOLLAR, PAPER_LIMITS } from "@ktrader/core"
import { tallyKey } from "@ktrader/core/edge-track"
import { freeLegId, type PlanLeg } from "@ktrader/core/plan-legs"
import { ABOVE_98 } from "@ktrader/core/rules/above-98"
import {
  BEST_SETUPS,
  bestFor,
  type StrategySetup,
} from "@ktrader/core/strategy/catalog"
import { startOver } from "@ktrader/db"
import { UPDOWN_SERIES } from "@ktrader/kalshi/coins"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"
import { describe, expect, it } from "vitest"

import { runCommand } from "./run-command"
import { bench, market, OPEN, OWNER } from "./testing/bench"

type Desk = ReturnType<typeof bench>
type Result = "yes" | "no"

/** As the web app makes it (`app/bot/setups.ts`). */
function legsOf({ strategies }: StrategySetup): PlanLeg[] {
  const legs: PlanLeg[] = []
  for (const { versions, coin, share } of strategies) {
    const rule = bestFor(null, versions)?.version.rule
    const series = UPDOWN_SERIES.find(
      (one) => one.coin.id === coin && one.minutes === 15
    )?.series
    if (!rule || !series) throw new Error("This setup cannot be traded.")
    const id = freeLegId(legs, coin)
    legs.push({ id, rule, markets: [{ series, share }] })
  }
  return legs
}

const LEGS = legsOf(BEST_SETUPS[0]!)
const PLAN: BotPlan = { kind: "set", legs: LEGS }
const IDS = ["btc", "btc2", "eth", "sol", "xrp"]
/** The strategies for the favorites from 70¢: one rule, four times. */
const FAVORITES = LEGS.filter(({ rule }) => rule !== ABOVE_98)
const SERIES = FAVORITES.map(({ markets }) => markets[0]?.series ?? "")
/** Where the books keep what each strategy measured. */
const KEYS = LEGS.map(({ id, rule }) => tallyKey("paper", rule, id))
const ETHER = KEYS[IDS.indexOf("eth")] ?? ""

const windowOf = (series: string, n: number) =>
  market({ ticker: `${series}-${n}`, seriesTicker: series })

/** The `n`th window of every coin with UP at 85¢, which the numbers of the night rate at 90%. The rules look at the end of each minute, so each window gets a minute of its own. */
async function shows(desk: Desk, n: number): Promise<void> {
  while (desk.now % 60_000 !== 0) await desk.run(500)
  desk.list(...SERIES.map((series) => windowOf(series, n)))
  for (const series of SERIES) {
    const { ticker } = windowOf(series, n)
    desk.setNight(ticker, { nightTs: OPEN - 60_000, model: 0.9 })
    desk.quote(ticker, 84, 85, 50_000)
  }
  await desk.run(4_000)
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

/** The strategies that sent an order in the `n`th window. */
const buyers = (desk: Desk, n: number): string[] =>
  [
    ...new Set(
      desk.trail.flatMap((step) => {
        const found = /^place [^-]+-([a-z0-9]+)-KX[A-Z]+15M-(\d+)-\d+$/.exec(
          step
        )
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
/** Where Ether lost and the others won. Nobody offered anything above 98¢. */
const EACH_BY_ITSELF = [
  [1, 1],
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

describe("five strategies that start with one press", () => {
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
      1, 0, 1, 1, 1,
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
