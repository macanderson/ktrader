/** The favorites above 98¢ in the bot, alone and beside the first favorites. */
import type { PlanLeg } from "@ktrader/core/plan-legs"
import { CONTRACT } from "@ktrader/core"
import { ABOVE_98, ABOVE_98_BID_FIRST } from "@ktrader/core/rules/above-98"
import { FAVORITES_PAY_MORE } from "@ktrader/core/rules/favorites"
import { describe, expect, it } from "vitest"

import { partOf } from "./legs"
import { bench, market, OPEN } from "./testing/bench"
import { filled, HALF_KELLY, linesOf, runBoth } from "./testing/replay-compare"
import { madeUpDays } from "./testing/replay-markets"

const SERIES = { updown: "BTC15" } as const
const FIRST = market({ ticker: "BTC15-1", seriesTicker: "BTC15" })
const WINDOW_MS = 900_000
const SECOND = market({
  ticker: "BTC15-2",
  seriesTicker: "BTC15",
  openTs: OPEN + WINDOW_MS,
  closeTs: OPEN + 2 * WINDOW_MS,
})

type Desk = ReturnType<typeof bench>

/** Lets time pass with a price that stays fresh: the bot does not trade on a price that is older than five seconds. */
async function pass(
  desk: Desk,
  ms: number,
  ticker: string,
  bid: number,
  ask: number
): Promise<void> {
  for (let passed = 0; passed < ms; passed += 2_000) {
    desk.quote(ticker, bid, ask)
    await desk.run(2_000)
  }
}

/** The odds of UP by the numbers of a night, which are the only ones this rule reads. */
const tonight = (desk: Desk, ticker: string, model: number): void => {
  desk.setNight(ticker, { nightTs: OPEN - 60_000, model })
}

const orders = (desk: Desk): string[] =>
  desk.trail.filter((step) => step.startsWith("place "))

const settled = (result: "yes" | "no"): typeof FIRST => ({
  ...FIRST,
  status: "settled",
  result,
})

const on: PlanLeg["markets"] = [{ series: "BTC15", share: 1 }]
const LEGS: PlanLeg[] = [
  { id: "fav", rule: FAVORITES_PAY_MORE, markets: on },
  { id: "top", rule: ABOVE_98, markets: on },
]

/** The first favorites buy UP at 85¢ in the first minute. A minute later this rule finds a side at 98.6¢. */
async function bothBuy(side: "yes" | "no") {
  const desk = bench()
  const trader = desk.trader("a", { series: SERIES })
  desk.list(FIRST)
  desk.setOdds(FIRST.ticker, 0.9)
  tonight(desk, FIRST.ticker, 0.9)
  desk.quote(FIRST.ticker, 84, 85)
  await desk.arm(ABOVE_98, { plan: { kind: "set", legs: LEGS } })
  await desk.run(5_000)
  const [bid, ask, odds] =
    side === "yes" ? [98.5, 98.6, 0.9999] : [1.4, 1.5, 0.0001]
  desk.setOdds(FIRST.ticker, odds)
  tonight(desk, FIRST.ticker, odds)
  await pass(desk, 66_000, FIRST.ticker, bid, ask)
  const run = trader.state?.run?.id ?? ""
  expect(orders(desk)).toEqual([
    `place ${run}-fav-BTC15-1-1`,
    `place ${run}-top-BTC15-1-1`,
  ])
  const parts = trader.state?.parts ?? {}
  return {
    desk,
    fav: partOf(parts, run, "fav", FIRST.ticker),
    top: partOf(parts, run, "top", FIRST.ticker),
  }
}

/*
 * One contract at 85¢ costs 85.8925¢ with its fee, taken as 85.9¢ from the
 * balance, and one at 98.6¢ costs 98.6967¢, taken as 98.7¢.
 */
describe("beside the first favorites", () => {
  it.each<[side: "yes" | "no", topQty: number, topPnl: number]>([
    ["yes", CONTRACT, 13_000],
    ["no", -CONTRACT, -987_000],
  ])(
    "shows its own purchase, cost and result when it buys %s",
    async (side, topQty, topPnl) => {
      const { desk, fav, top } = await bothBuy(side)
      expect(fav).toMatchObject({ qty: CONTRACT, cost: 850_000 })
      expect(top).toMatchObject({ qty: topQty, cost: 986_000 })
      desk.list(settled("yes"))
      await desk.run(10_000)
      const status = await desk.status()
      expect(status?.legs).toMatchObject([
        { id: "fav", pnl: 141_000, fees: 9_000 },
        { id: "top", pnl: topPnl, fees: 1_000 },
      ])
      expect(status?.pnlRun).toBe(141_000 + topPnl)
      expect(status?.feesTotal).toBe(10_000)
    }
  )

  it("shows the whole cost and the fee as lost when it loses", async () => {
    const desk = bench()
    desk.trader("a", { series: SERIES })
    desk.list(FIRST)
    tonight(desk, FIRST.ticker, 0.999)
    desk.quote(FIRST.ticker, 98.9, 99)
    await desk.arm(ABOVE_98, {
      plan: { kind: "set", legs: [{ id: "top", rule: ABOVE_98, markets: on }] },
    })
    await desk.run(5_000)
    desk.list(settled("no"))
    await desk.run(10_000)
    // 99¢ and a fee of 0.0693¢, taken as 99.07¢.
    expect((await desk.status())?.legs).toMatchObject([
      { id: "top", pnl: -990_700, fees: 700 },
    ])
  })
})

it("buys once in a window and again in the next one", async () => {
  const desk = bench()
  const trader = desk.trader("a", { series: SERIES })
  desk.list(FIRST)
  tonight(desk, FIRST.ticker, 0.999)
  tonight(desk, SECOND.ticker, 0.999)
  desk.quote(FIRST.ticker, 98.5, 98.6)
  await desk.arm(ABOVE_98)
  await pass(desk, WINDOW_MS - 70_000, FIRST.ticker, 98.5, 98.6)
  desk.list(settled("yes"), SECOND)
  await pass(desk, 90_000, SECOND.ticker, 98.5, 98.6)
  const run = trader.state?.run?.id ?? ""
  expect(orders(desk)).toEqual([
    `place ${run}-BTC15-1-1`,
    `place ${run}-BTC15-2-1`,
  ])
})

/** Eight windows. From the eighth minute on UP is offered at 98.6¢, the night's odds say 99.5%, and UP wins. */
function daysAbove98(bid: number) {
  const days = madeUpDays({ seed: 1, windows: 8 })
  const traded = days.traded.map((one) => ({
    ...one,
    bid: one.bid.map((_, bar) => (bar < 7 ? 5_000 : bid)),
    ask: one.ask.map((_, bar) => (bar < 7 ? 5_100 : 9_860)),
    result: "yes" as const,
    nightly: {
      odds: new Uint16Array(one.odds.length).fill(9_950),
      expectedMove: one.expectedMove,
      lastWindowSd: one.lastWindowSd,
    },
  }))
  return { all: [...days.all.slice(0, -traded.length), ...traded], traded }
}

// `parity.test.ts` cannot hold this rule to its backtest: on its days nothing costs more than 98¢.
it("sends in the bot what its backtest shows", async () => {
  const days = daysAbove98(9_850)
  const { backtest, bot } = await runBoth(days, ABOVE_98, HALF_KELLY, {
    between: "line",
  })
  expect(bot.orders).toHaveLength(days.traded.length)
  expect(linesOf(bot.orders)).toEqual(linesOf(backtest.orders))
  expect(bot.end).toBe(backtest.account.end)
}, 240_000)

it("bids 98.5¢ first in its second version, buys once in a window, and ends as its backtest does", async () => {
  // 98.3¢ is the best bid of the others, so the bot stands alone.
  const days = daysAbove98(9_830)
  const { backtest, bot } = await runBoth(days, ABOVE_98_BID_FIRST, HALF_KELLY)
  // One bid and one order for what it left, in each window.
  expect(bot.orders.map(({ price }) => price)).toEqual(
    days.traded.flatMap(() => [9_850, 9_910])
  )
  expect(filled(bot.orders).map(({ filledAt }) => filledAt)).toEqual(
    days.traded.map(() => 9_860)
  )
  const prices = (orders: typeof backtest.orders) =>
    orders.map(({ ticker, price, qty }) => [ticker, price, qty])
  expect(prices(bot.orders)).toEqual(prices(backtest.orders))
  expect(bot.end).toBe(backtest.account.end)
}, 240_000)
