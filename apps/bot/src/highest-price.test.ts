/**
 * An order that buys at once can name a higher price than the one on offer, so that it
 * still fills when the price has moved. The cash and the owner's amounts have to hold
 * for that price too. The numbers are made up: YES is on offer at 50 cents, and the
 * rule pays up to 10 cents more. With its fee a contract costs 51.75 cents at 50, and
 * 61.68 cents at 60.
 */
import type { BotMoney, Micros } from "@ktrader/core"
import { CONTRACT, DEFAULT_MONEY, DOLLAR, PAPER_LIMITS } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { bench, market, ruleWith, TICK_MS } from "./testing/bench"

const TICKER = "TEST-1"
const PAYS_MORE = ruleWith({ order: { kind: "take", maxSlippage: 10 } })
/** The whole account on one trade. */
const ALL_IN: BotMoney = {
  ...DEFAULT_MONEY,
  sizing: { kind: "percent", percent: 100 },
}

/** A bot with this much cash whose one order has just left, with YES on offer at 50 cents. */
const afterItsOrder = async (
  cash: Micros,
  money: BotMoney,
  limits = PAPER_LIMITS
) => {
  const desk = bench()
  desk.trader("a", { paperCash: cash })
  desk.list(market())
  await desk.arm(PAYS_MORE, { money, limits })
  desk.quote(TICKER, 48, 50, 50_000)
  for (let looks = 0; desk.sends.length === 0 && looks < 20; looks++)
    await desk.run(TICK_MS)
  const orders = (await desk.signals()).flatMap(({ line }) =>
    line.kind === "signal" && line.order !== null ? [line.order] : []
  )
  return {
    orders: orders.map(({ price, qty }) => ({
      cents: price / 100,
      contracts: qty / CONTRACT,
    })),
    /** YES goes to `ask` cents before the order arrives. What the bot holds and has left then. */
    fillAt: async (ask: number) => {
      desk.quote(TICKER, ask - 2, ask, 50_000)
      await desk.run(4 * TICK_MS)
      const status = (await desk.status())!
      const [held] = status.positions
      return {
        contracts: (held?.qty ?? 0) / CONTRACT,
        paid: ((held?.cost ?? 0) + (held?.fees ?? 0)) / DOLLAR,
        cash: status.cash / DOLLAR,
      }
    },
  }
}

describe("an order that names a higher price than the one on offer", () => {
  it.each([
    // The cash less one cent for rounding, by 61.68 cents.
    ["$1,000", 1_000, 1_621.25],
    ["$1", 1, 1.6],
    // Here the room for rounding is a hundredth of a cent for each hundredth of a contract.
    ["5 cents", 0.05, 0.07],
  ])(
    "leaves with %s in the account and all of it on one trade, as large as the cash covers at that price",
    async (_name, dollars, contracts) => {
      const { orders } = await afterItsOrder(dollars * DOLLAR, ALL_IN)
      expect(orders).toEqual([{ cents: 60, contracts }])
    }
  )

  it("is paid for in full when the price has moved there before it arrives", async () => {
    const { fillAt } = await afterItsOrder(1_000 * DOLLAR, ALL_IN)
    const { contracts, paid, cash } = await fillAt(60)
    expect(contracts).toBe(1_621.25)
    expect(paid).toBeCloseTo(999.987, 3)
    expect(cash).toBeCloseTo(0.013, 3)
  })

  it("leaves the difference in the account when it fills at the price on offer", async () => {
    const { fillAt } = await afterItsOrder(1_000 * DOLLAR, ALL_IN)
    const { contracts, paid, cash } = await fillAt(50)
    expect(contracts).toBe(1_621.25)
    expect(paid).toBeCloseTo(838.997, 3)
    expect(cash).toBeCloseTo(161.003, 3)
  })

  it.each<[string, Partial<BotMoney>]>([
    ["a sum", { maxTrade: 61.68 * DOLLAR }],
    ["a share of the account", { shares: { maxTrade: 0.061_68 } }],
  ])(
    "never costs more than the owner's largest trade, as %s",
    async (_name, largest) => {
      const { orders, fillAt } = await afterItsOrder(1_000 * DOLLAR, {
        ...ALL_IN,
        ...largest,
      })
      expect(orders).toEqual([{ cents: 60, contracts: 100 }])
      expect((await fillAt(60)).paid).toBeCloseTo(61.68, 6)
    }
  )

  it("never costs more than a loss limit allows, with a cent of room for rounding", async () => {
    const { orders, fillAt } = await afterItsOrder(1_000 * DOLLAR, ALL_IN, {
      ...PAPER_LIMITS,
      maxMarketLoss: 61.69 * DOLLAR,
    })
    expect(orders).toEqual([{ cents: 60, contracts: 100 }])
    expect((await fillAt(60)).paid).toBeCloseTo(61.68, 6)
  })
})
