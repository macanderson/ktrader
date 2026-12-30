/**
 * Markets that Kalshi settles at a value between yes and no. The bot trades on the
 * stand-in exchange on this computer, and the exchange pays that value. The books
 * have to come to the same cash, the position has to go, and the run has to go on.
 */
import { CONTRACT } from "@ktrader/core"
import { openPositions } from "@ktrader/core/risk/account"
import { openOrders } from "@ktrader/core/risk/order-machine"
import { ruleWith } from "@ktrader/core/sim/testing"
import { KalshiRest } from "@ktrader/kalshi/rest"
import { afterEach, describe, expect, it, vi } from "vitest"

import { resultFinder } from "./result"
import { A, B, positionOf, setUp, stopAll } from "./testing/exchange-desk"
import type { Trader } from "./trader"

afterEach(stopAll)

const FORTY_CENTS = 4_000
/** Buys ten contracts of the side that leads, one time on each market. */
const LEADER = ruleWith({
  entry: { kind: "leader", pick: "leader" },
  size: { kind: "contracts", contracts: 10 },
})

type Desk = Awaited<ReturnType<typeof setUp>>

/**
 * Kalshi tells the balance in steps of 1/10,000 dollar, and the books take it over
 * while nothing is open. So the two may be less than one step apart.
 */
function same(books: number | undefined, exchange: number): void {
  expect(Math.abs((books ?? NaN) - exchange)).toBeLessThan(100)
}

const cashOf = (trader: Trader): number => trader.state?.account.cash ?? NaN

async function holds(desk: Desk, trader: Trader, ticker: string, qty: number) {
  await desk.until(() => {
    expect(desk.held(ticker)).toBe(qty * CONTRACT)
    expect(positionOf(trader, ticker)).toBe(qty * CONTRACT)
    expect(openOrders(trader.state?.ledger ?? {})).toEqual([])
    same(cashOf(trader), desk.exchange.floor.account(0).cash)
  })
}

/** Nothing of the first market is left, and the books hold what the exchange says. */
async function isSettled(desk: Desk, trader: Trader, cash: number) {
  await desk.until(() => {
    expect(openPositions(trader.state!.account)).toEqual([])
    expect(trader.state?.account.results).toEqual({ [A]: FORTY_CENTS })
  })
  same(cashOf(trader), cash)
  expect(desk.exchange.floor.account(0).cash).toBe(cash)
  expect(desk.held(A)).toBe(0)
}

/** The bot still runs, finds nothing wrong, and buys on the next market. */
async function goesOn(desk: Desk, trader: Trader) {
  desk.show(B, 60, 62, 20)
  await holds(desk, trader, B, 10)
  await desk.until(async () => {
    expect(await desk.status()).toMatchObject({
      state: "running",
      stopReason: null,
      problem: null,
      positions: [{ ticker: B, qty: 10 * CONTRACT }],
    })
  })
}

describe("a market that is settled at $0.40", () => {
  it.each<["demo" | "real", string, number, number, number, number]>([
    ["real", "$0.40 for each YES contract", 60, 62, 10, 4_000],
    ["real", "$0.60 for each NO contract", 38, 40, -10, 6_000],
    ["demo", "$0.40 for each YES contract", 60, 62, 10, 4_000],
  ])(
    "pays the %s bot %s, and the run goes on",
    async (side, _, bid, ask, qty, paid) => {
      const desk = await setUp(side)
      desk.show(A, bid, ask, 20)
      const trader = desk.trader("a")
      await desk.arm(LEADER)
      await holds(desk, trader, A, qty)
      const before = desk.exchange.floor.account(0).cash

      desk.settle(A, FORTY_CENTS)
      await isSettled(desk, trader, before + 10 * CONTRACT * paid)
      await goesOn(desk, trader)
    }
  )

  it("is booked by the next process when the first one died before it", async () => {
    const desk = await setUp("real")
    desk.show(A, 60, 62, 20)
    const old = desk.trader("a")
    await desk.arm(LEADER)
    await holds(desk, old, A, 10)
    const before = desk.exchange.floor.account(0).cash
    desk.kill(old)
    desk.settle(A, FORTY_CENTS)

    const next = desk.trader("b")
    await isSettled(desk, next, before + 10 * CONTRACT * FORTY_CENTS)
    await goesOn(desk, next)
  })

  it("is looked up at Kalshi when the stream never showed it", async () => {
    const desk = await setUp("real")
    const rest = new KalshiRest({
      hosts: desk.exchange.hosts,
      now: desk.clock.now,
    })
    const tell = vi.fn<(problem: string) => void>()
    desk.show(A, 60, 62, 20)
    const trader = desk.trader("a", { findResult: resultFinder(rest, tell) })
    await desk.arm(LEADER)
    await holds(desk, trader, A, 10)
    const before = desk.exchange.floor.account(0).cash

    // The exchange settles it, and nobody tells the bot.
    desk.exchange.settle(A, FORTY_CENTS)
    desk.clock.jump(16 * 60_000)
    await isSettled(desk, trader, before + 10 * CONTRACT * FORTY_CENTS)
    expect(tell).not.toHaveBeenCalled()
  })
})
