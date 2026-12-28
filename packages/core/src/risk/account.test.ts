import { describe, expect, it } from "vitest"

import type { BookSide, Fill, Position } from "../orders"
import { OPEN } from "../sim/testing"
import { createRandom } from "../testing/random"
import { CONTRACT, DOLLAR, PRICE_ONE } from "../units"
import {
  applyFill,
  drawdown,
  feeOnFill,
  flatPosition,
  marketRisk,
  openAccount,
  openPositions,
  pnlOnDay,
  recordFill,
  recordResult,
  settlePosition,
  STANDARD_FEES,
  totalPnl,
  totalRisk,
} from "./account"
import type { Account } from "./account"

let lastId = 0

/** A trade that happened at once, with the fee Kalshi takes for it. */
function trade(
  book: BookSide,
  cents: number,
  contracts: number,
  changes: Partial<Fill> = {}
): Fill {
  const price = Math.round(cents * 100)
  const qty = Math.round(contracts * CONTRACT)
  return {
    id: `fill-${++lastId}`,
    orderId: "exchange-1",
    clientId: "run-1",
    ticker: "TEST-1",
    book,
    price,
    qty,
    maker: false,
    fee: feeOnFill(book, price, qty, STANDARD_FEES, "taker"),
    ts: OPEN,
    ...changes,
  }
}

const booked = (fills: readonly Fill[], cash = 100 * DOLLAR): Account =>
  fills.reduce(recordFill, openAccount(cash))

/** Cash has to be what the start, the profits, the fees and the open contracts say. */
function expectToAddUp(account: Account): void {
  const all = Object.values(account.positions)
  const sum = (pick: (position: Position) => number): number =>
    all.reduce((total, position) => total + pick(position), 0)
  expect(account.cash).toBe(
    account.start +
      sum(({ realized }) => realized) -
      sum(({ fees }) => fees) -
      sum(({ cost }) => cost)
  )
  expect(account.fees).toBe(sum(({ fees }) => fees))
  expect(totalPnl(account)).toBe(sum(({ realized }) => realized) - account.fees)
  expect(Number.isSafeInteger(account.cash)).toBe(true)
}

describe("one position", () => {
  it("buys YES at 45¢ and sells it at 55¢", () => {
    const bought = booked([trade("bid", 45, 10)])
    // 10 × $0.45, and 7% of 0.45 × 0.55 × 10 = $0.17325 with the balance rounded down to $0.0001.
    expect(bought.cash).toBe(95_326_700)
    expect(bought.positions["TEST-1"]).toEqual({
      ticker: "TEST-1",
      qty: 1_000,
      cost: 4_500_000,
      realized: 0,
      fees: 173_300,
    })
    const sold = recordFill(bought, trade("ask", 55, 10))
    expect(sold.cash).toBe(100_653_400)
    expect(totalPnl(sold)).toBe(1_000_000 - 2 * 173_300)
    expect(openPositions(sold)).toEqual([])
  })

  it("buys NO at 40¢, which is selling YES at 60¢", () => {
    const account = booked([trade("ask", 60, 10)])
    expect(account.cash).toBe(100 * DOLLAR - 4_000_000 - 168_000)
    expect(account.positions["TEST-1"]).toMatchObject({
      qty: -1_000,
      cost: 4_000_000,
    })
    const won = recordResult(account, "TEST-1", "no", OPEN)
    expect(won.cash).toBe(105_832_000)
    expect(totalPnl(won)).toBe(6_000_000 - 168_000)
    const lost = recordResult(account, "TEST-1", "yes", OPEN)
    expect(lost.cash).toBe(95_832_000)
    expect(totalPnl(lost)).toBe(-4_168_000)
  })

  it("takes contracts out at their average cost and loses nothing to rounding", () => {
    const held = [trade("bid", 45, 5), trade("bid", 47, 2)].reduce(
      applyFill,
      flatPosition("TEST-1")
    )
    expect(held.cost).toBe(3_190_000)
    // 3 of 7 contracts: 3,190,000 × 3 / 7 = 1,367,142.86
    const left = applyFill(held, trade("ask", 50, 3))
    expect(left).toMatchObject({
      qty: 400,
      cost: 3_190_000 - 1_367_142,
      realized: 1_500_000 - 1_367_142,
    })
  })

  it("takes NO contracts out in the same way", () => {
    // Bought at 40¢ and 43¢. The first of three is sold at 50¢: 1,260,000 / 3 = 420,000.
    const held = [trade("ask", 60, 1), trade("ask", 57, 2)].reduce(
      applyFill,
      flatPosition("TEST-1")
    )
    expect(applyFill(held, trade("bid", 50, 1))).toMatchObject({
      qty: -200,
      cost: 840_000,
      realized: 80_000,
    })
  })

  it("rounds the balance down, whether money comes or goes", () => {
    // 0.33 contracts at 5.4¢ are $0.017820 and cost a fee of $0.001181.
    const fee = (book: BookSide) =>
      feeOnFill(book, 540, 33, STANDARD_FEES, "taker")
    // $0.019001 becomes $0.0191.
    expect(fee("bid")).toBe(19_100 - 17_820)
    // $0.016639 becomes $0.0166.
    expect(fee("ask")).toBe(17_820 - 16_600)
  })

  it("turns from YES to NO in one trade", () => {
    const long = applyFill(flatPosition("TEST-1"), trade("bid", 30, 5))
    expect(applyFill(long, trade("ask", 40, 8))).toMatchObject({
      qty: -300,
      realized: 500_000,
      // Three NO contracts at 60¢.
      cost: 1_800_000,
    })
  })

  it("pays one dollar for a contract that wins, and no fee", () => {
    const { fees, ...yes } = applyFill(
      flatPosition("TEST-1"),
      trade("bid", 97, 2)
    )
    const won = settlePosition({ ...yes, fees }, "yes")
    expect(won).toMatchObject({ qty: 0, cost: 0, realized: 60_000, fees })
    expect(settlePosition({ ...yes, fees }, "no").realized).toBe(-1_940_000)
  })
})

describe("the books", () => {
  it("counts a fill once, however often it is reported", () => {
    const fill = trade("bid", 50, 1)
    const once = booked([fill])
    expect(recordFill(once, { ...fill })).toBe(once)
  })

  it("keeps the first result and settles a fill that comes after it", () => {
    const settled = recordResult(
      booked([trade("bid", 50, 1)]),
      "TEST-1",
      "yes",
      OPEN
    )
    expect(recordResult(settled, "TEST-1", "no", OPEN)).toBe(settled)
    const late = recordFill(
      settled,
      trade("bid", 50, 1, { maker: true, fee: 0 })
    )
    expect(openPositions(late)).toEqual([])
    expect(late.cash).toBe(settled.cash + 500_000)
    expectToAddUp(late)
  })

  it("starts a new day at midnight in New York", () => {
    const midnight = Date.UTC(2026, 11, 28, 5)
    const account = booked([
      trade("bid", 50, 1, { fee: 0, ts: midnight - 60_000 }),
      trade("ask", 40, 1, { fee: 0, ts: midnight - 1 }),
      trade("bid", 50, 1, { fee: 0, ts: midnight }),
      trade("ask", 53, 1, { fee: 0, ts: midnight + 1 }),
    ])
    expect(pnlOnDay(account, midnight - 1)).toBe(-100_000)
    expect(pnlOnDay(account, midnight)).toBe(30_000)
    expect(pnlOnDay(account, midnight + 86_400_000)).toBe(0)
    expect(totalPnl(account)).toBe(-70_000)
  })

  it("goes on after a restart with the losses of the day", () => {
    const before = booked([
      trade("bid", 50, 4),
      trade("ask", 40, 4),
      trade("bid", 20, 3, { ticker: "TEST-2" }),
    ])
    const { cash, days, fees } = before
    const positions = Object.fromEntries(
      openPositions(before).map((position) => [
        position.ticker,
        { ...position, realized: 0, fees: 0 },
      ])
    )
    const after = openAccount(cash, { positions, days, fees })
    expect(after.start).toBe(before.start)
    expect(after.fees).toBe(before.fees)
    expect(pnlOnDay(after, OPEN)).toBe(pnlOnDay(before, OPEN))
    expect(totalPnl(after)).toBe(totalPnl(before))
  })

  it("goes on after a restart with the best point it had", () => {
    const before = booked([
      trade("bid", 40, 5, { fee: 0 }),
      trade("ask", 60, 5, { fee: 0 }),
      trade("bid", 50, 4, { fee: 0 }),
      trade("ask", 45, 4, { fee: 0 }),
    ])
    expect(before.peak).toBe(DOLLAR)
    const { cash, days, peak } = before
    const after = openAccount(cash, { days, peak })
    expect(after.peak).toBe(DOLLAR)
    expect(drawdown(after)).toBe(200_000)
    // Without it, the best point that is known for sure is where the books stand now, or the start.
    expect(openAccount(cash, { days }).peak).toBe(800_000)
    const lost = booked([trade("bid", 50, 4), trade("ask", 45, 4)])
    expect(openAccount(lost.cash, { days: lost.days }).peak).toBe(0)
  })

  it("can be saved as text and still knows which trades it has counted", () => {
    const fills = [trade("bid", 50, 4), trade("ask", 60, 1)]
    const account = recordResult(booked(fills), "TEST-2", "no", OPEN)
    const saved = JSON.parse(JSON.stringify(account)) as Account
    expect(saved).toEqual(account)
    expect(fills.reduce(recordFill, saved)).toEqual(account)
  })

  it("adds up after any sequence of trades and results", () => {
    const random = createRandom(7)
    const pick = (limit: number): number => Math.floor(random.uniform() * limit)
    for (let run = 0; run < 300; run++) {
      let account = openAccount(1_000 * DOLLAR)
      // The same, kept in the simplest way there is: money in, money out.
      let cash = 1_000 * DOLLAR
      const held = new Map<string, number>()
      const results = new Map<string, "yes" | "no">()
      const fills: Fill[] = []
      for (let i = 0; i < 40; i++) {
        const ticker = `TEST-${pick(3)}`
        if (random.uniform() < 0.05 && !results.has(ticker)) {
          const result = random.uniform() < 0.5 ? "yes" : "no"
          results.set(ticker, result)
          account = recordResult(account, ticker, result, OPEN + i * 3_600_000)
        }
        const repeated =
          random.uniform() < 0.1 ? fills[pick(fills.length)] : null
        const fill =
          repeated ??
          trade(
            random.uniform() < 0.5 ? "bid" : "ask",
            (1 + pick(998)) / 10,
            (1 + pick(random.uniform() < 0.5 ? 3 : 2_000)) / 100,
            { ticker, ts: OPEN + i * 3_600_000 }
          )
        account = recordFill(account, fill)
        if (!repeated) {
          fills.push(fill)
          const sign = fill.book === "bid" ? 1 : -1
          cash -= sign * fill.price * fill.qty + fill.fee
          held.set(ticker, (held.get(ticker) ?? 0) + sign * fill.qty)
        }
        expectToAddUp(account)
      }
      for (const [ticker, result] of [
        ...results,
        ...["TEST-0", "TEST-1", "TEST-2"].map((one) => [one, "yes"] as const),
      ]) {
        account = recordResult(account, ticker, result, OPEN)
        results.set(ticker, results.get(ticker) ?? result)
      }
      expectToAddUp(account)
      // In this simple count a NO contract is a YES contract sold: it costs a dollar when YES wins.
      for (const [ticker, qty] of held)
        if (results.get(ticker) === "yes") cash += qty * PRICE_ONE
      expect(account.cash).toBe(cash)
    }
  })
})

describe("the best point", () => {
  const free = { fee: 0 }

  it("starts at zero, rises with a profit and stays there through a loss", () => {
    const start = openAccount(100 * DOLLAR)
    expect([start.peak, drawdown(start)]).toEqual([0, 0])
    const bought = recordFill(start, trade("bid", 40, 5, free))
    // Nothing is booked while the contracts are held.
    expect([bought.peak, drawdown(bought)]).toEqual([0, 0])
    const won = recordFill(bought, trade("ask", 60, 5, free))
    expect([won.peak, drawdown(won)]).toEqual([DOLLAR, 0])
    const after = [trade("bid", 50, 4, free), trade("ask", 20, 4, free)].reduce(
      recordFill,
      won
    )
    expect([after.peak, totalPnl(after), drawdown(after)]).toEqual([
      DOLLAR,
      -200_000,
      1_200_000,
    ])
  })

  it("counts profit after fees, the way the total does", () => {
    const fee = 30_000
    const account = booked([
      trade("bid", 40, 5, { fee }),
      trade("ask", 60, 5, { fee }),
    ])
    // The fee of the purchase is a loss from the first moment, so the start stays the best point until the sale.
    expect(account.peak).toBe(DOLLAR - 2 * fee)
    expect(account.peak).toBe(totalPnl(account))
  })

  it("does not rise before the start when the run begins with a loss", () => {
    const account = booked([
      trade("bid", 50, 4, free),
      trade("ask", 40, 4, free),
      trade("bid", 50, 1, free),
      trade("ask", 53, 1, free),
    ])
    expect(totalPnl(account)).toBe(-370_000)
    expect(account.peak).toBe(0)
    expect(drawdown(account)).toBe(370_000)
  })

  it("is the highest that the books have stood, after any sequence of trades and results", () => {
    const random = createRandom(11)
    const pick = (limit: number): number => Math.floor(random.uniform() * limit)
    let rose = 0
    let fell = 0
    for (let run = 0; run < 300; run++) {
      let account = openAccount(1_000 * DOLLAR)
      let best = 0
      const fills: Fill[] = []
      for (let i = 0; i < 40; i++) {
        const before = account
        const ticker = `TEST-${pick(3)}`
        const ts = OPEN + i * 3_600_000
        if (random.uniform() < 0.15)
          account = recordResult(account, ticker, pick(2) ? "yes" : "no", ts)
        else {
          const again =
            random.uniform() < 0.1 ? fills[pick(fills.length)] : null
          const book = pick(2) ? "bid" : "ask"
          const fill =
            again ??
            trade(book, 1 + pick(99), (1 + pick(500)) / 100, { ticker, ts })
          if (!again) fills.push(fill)
          account = recordFill(account, fill)
        }
        best = Math.max(best, totalPnl(account))
        expect(account.peak).toBe(best)
        expect(account.peak).toBeGreaterThanOrEqual(before.peak)
        expect(drawdown(account)).toBe(best - totalPnl(account))
        expect(drawdown(account)).toBeGreaterThanOrEqual(0)
        if (account.peak > before.peak) rose++
        if (drawdown(account) > drawdown(before)) fell++
      }
      const saved = JSON.parse(JSON.stringify(account)) as Account
      expect(saved.peak).toBe(best)
    }
    expect(rose).toBeGreaterThan(500)
    expect(fell).toBeGreaterThan(500)
  })

  it("holds whether the result or the last fill of a market is heard first", () => {
    const random = createRandom(12)
    const pick = (limit: number): number => Math.floor(random.uniform() * limit)
    for (let run = 0; run < 300; run++) {
      const fills = Array.from({ length: 2 + pick(4) }, () =>
        trade(pick(2) ? "bid" : "ask", 1 + pick(99), 1 + pick(5))
      )
      const result = pick(2) ? "yes" : "no"
      type Step = (account: Account) => Account
      const steps: Step[] = [
        ...fills.map(
          (fill): Step =>
            (account) =>
              recordFill(account, fill)
        ),
        (account) => recordResult(account, "TEST-1", result, OPEN),
      ]
      /** The same steps with the result moved to another place. */
      const play = (resultAt: number): Account => {
        const order = [...steps.slice(0, -1)]
        order.splice(resultAt, 0, steps.at(-1) ?? ((account) => account))
        let account = openAccount(1_000 * DOLLAR)
        let best = 0
        for (const step of order) {
          const before = account.peak
          account = step(account)
          best = Math.max(best, totalPnl(account))
          expect(account.peak).toBe(best)
          expect(account.peak).toBeGreaterThanOrEqual(before)
        }
        return account
      }
      const inOrder = play(fills.length)
      for (let at = 0; at < fills.length; at++) {
        const early = play(at)
        // Where the books end up does not depend on the order. The way there does, and the best point with it.
        expect(totalPnl(early)).toBe(totalPnl(inOrder))
        expect(early.cash).toBe(inOrder.cash)
        expect(early.peak).toBeGreaterThanOrEqual(totalPnl(early))
        expectToAddUp(early)
      }
    }
  })
})

describe("what can still be lost", () => {
  const order = (book: BookSide, cents: number, contracts: number) => ({
    ticker: "TEST-1",
    book,
    price: cents * 100,
    qty: contracts * CONTRACT,
    filledQty: 0,
  })
  const flat = flatPosition("TEST-1")

  it("is the price and the fee of an order, with a cent for rounding", () => {
    // $4.50 + $0.17325 + $0.01
    expect(marketRisk(flat, [order("bid", 45, 10)])).toBe(4_683_250)
    // Selling YES at 60¢ risks 40¢.
    expect(marketRisk(flat, [order("ask", 60, 10)])).toBe(4_178_000)
  })

  it("counts only one of two orders on opposite sides, because only one can lose", () => {
    const orders = [order("bid", 45, 10), order("ask", 55, 10)]
    expect(marketRisk(flat, orders)).toBe(4_683_250)
  })

  it("counts only what is left of an order", () => {
    const half = { ...order("bid", 45, 20), filledQty: 1_000 }
    expect(marketRisk(flat, [half])).toBe(4_683_250)
    const filled = { ...order("bid", 45, 10), filledQty: 1_000 }
    expect(marketRisk(flat, [filled])).toBe(0)
  })

  it("keeps the orders and positions of each market together", () => {
    const yes = applyFill(flat, trade("bid", 45, 10))
    const no = applyFill(flatPosition("TEST-2"), trade("ask", 60, 10))
    const offer = order("ask", 55, 5)
    const bid = order("bid", 50, 5)
    const risk = (offerOn: string, bidOn: string): number =>
      totalRisk(
        [yes, no],
        [
          { ...offer, ticker: offerOn },
          { ...bid, ticker: bidOn },
        ]
      )
    // Each of them only sells half of what is held, which was bought for $4.50 and $4.
    expect(risk("TEST-1", "TEST-2")).toBe(4_500_000 + 4_000_000)
    // The other way round each adds to it: $2.25 and $2.50 more, with fees and a cent.
    expect(risk("TEST-2", "TEST-1")).toBe(
      4_000_000 +
        2_250_000 +
        86_625 +
        10_000 +
        (4_500_000 + 2_500_000 + 87_500 + 10_000)
    )
  })

  it("does not let a sure profit in one market hide a loss in another", () => {
    const pair = [trade("bid", 45, 10), trade("ask", 55, 10)]
    const sure = pair.reduce(applyFill, flat)
    const other = applyFill(flatPosition("TEST-2"), trade("bid", 10, 10))
    expect(totalRisk([sure, other], [])).toBe(1_000_000)
    expect(totalRisk([other], [order("bid", 45, 10)])).toBe(
      1_000_000 + 4_683_250
    )
  })

  it("is never less than the worst that can happen, and hardly more", () => {
    const random = createRandom(3)
    const pick = (limit: number): number => Math.floor(random.uniform() * limit)
    for (let run = 0; run < 2_000; run++) {
      const position =
        pick(3) === 0
          ? flat
          : applyFill(
              flat,
              trade(pick(2) === 0 ? "bid" : "ask", 1 + pick(99), 1 + pick(20))
            )
      const orders = Array.from({ length: pick(4) }, () =>
        order(pick(2) === 0 ? "bid" : "ask", 1 + pick(99), 1 + pick(20))
      )
      const before = position.realized - position.fees
      let worst = 0
      // Every combination of orders that fill or not, with both results.
      for (let which = 0; which < 2 ** orders.length; which++) {
        const filled = orders
          .filter((_, i) => (which >> i) % 2 === 1)
          .map(({ book, price, qty }) => trade(book, price / 100, qty / 100))
          .reduce(applyFill, position)
        for (const result of ["yes", "no"] as const) {
          const after = settlePosition(filled, result)
          worst = Math.max(worst, before - after.realized + after.fees)
        }
      }
      const risk = marketRisk(position, orders)
      expect(risk).toBeGreaterThanOrEqual(worst)
      expect(risk - worst).toBeLessThanOrEqual(10_000 * orders.length)
    }
  })
})
