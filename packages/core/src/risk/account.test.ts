import { describe, expect, it } from "vitest"

import { cashChange, feePerContract, tradeFee } from "../fees"
import type { FeeSchedule } from "../market"
import type { BookSide, Fill, Position } from "../orders"
import { OPEN } from "../sim/testing"
import { createRandom } from "../testing/random"
import { CONTRACT, DOLLAR, PRICE_ONE } from "../units"
import type { Micros } from "../units"
import {
  applyFill,
  drawdown,
  feeOnFill,
  flatPosition,
  freeCash,
  marketRisk,
  openAccount,
  openPositions,
  pnlOnDay,
  recordFill,
  recordResult,
  roundingIn,
  settlePosition,
  STANDARD_FEES,
  totalPnl,
  totalRisk,
} from "./account"
import type { Account, FeesOf, RiskOrder } from "./account"

let lastId = 0

/** So many times the usual fee. */
const times = (multiplier: number): FeeSchedule => ({
  kind: "quadratic",
  multiplier,
})

/** A trade that happened at once, with the fee Kalshi takes for it. */
function trade(
  book: BookSide,
  cents: number,
  contracts: number,
  changes: Partial<Fill> = {},
  fees = STANDARD_FEES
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
    fee: feeOnFill(book, price, qty, fees, "taker"),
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

  it("pays a market that was settled at $0.40 to both sides", () => {
    const yes = recordResult(
      booked([trade("bid", 45, 10)]),
      "TEST-1",
      4_000,
      OPEN
    )
    // 10 contracts paid $0.40 each: $4.00 back for the $4.50 they had cost.
    expect(yes.cash).toBe(95_326_700 + 4_000_000)
    expect(totalPnl(yes)).toBe(-500_000 - 173_300)
    expect(pnlOnDay(yes, OPEN)).toBe(totalPnl(yes))
    expect(openPositions(yes)).toEqual([])
    expectToAddUp(yes)

    const no = recordResult(
      booked([trade("ask", 60, 10)]),
      "TEST-1",
      4_000,
      OPEN
    )
    // The other side got $0.60 each: $6.00 back for $4.00.
    expect(totalPnl(no)).toBe(2_000_000 - 168_000)
    expect(openPositions(no)).toEqual([])
    expectToAddUp(no)
    // A second result changes nothing.
    expect(recordResult(no, "TEST-1", "yes", OPEN)).toBe(no)
  })

  it("puts a fill in its place that is reported after a result in between", () => {
    const [first, late] = [trade("bid", 45, 10), trade("bid", 47, 2)]
    const inOrder = recordResult(booked([first, late]), "TEST-1", 4_000, OPEN)
    const lateNews = recordFill(
      recordResult(booked([first]), "TEST-1", 4_000, OPEN),
      late
    )
    expect(lateNews.cash).toBe(inOrder.cash)
    expect(lateNews.days).toEqual(inOrder.days)
    expect(openPositions(lateNews)).toEqual([])
    expectToAddUp(lateNews)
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

  it("counts a trade that is reported after the result on its own day", () => {
    const DAY = 24 * 3_600_000
    // One YES contract bought at 50¢ in the evening. YES wins the morning after.
    const bought = trade("bid", 50, 1)
    const inTime = recordResult(booked([bought]), "TEST-1", "yes", OPEN + DAY)
    const late = recordFill(
      recordResult(openAccount(100 * DOLLAR), "TEST-1", "yes", OPEN + DAY),
      bought
    )
    expect(pnlOnDay(late, OPEN)).toBe(-bought.fee)
    expect(pnlOnDay(late, OPEN + DAY)).toBe(500_000)
    expect(late).toEqual(inTime)
  })

  it("does not take a step between two bookings for a best point", () => {
    // One YES contract bought at 50¢ and sold at 80¢, and YES wins. The sale is reported after the result.
    const fees = { fee: 0 }
    const [bought, sold] = [
      trade("bid", 50, 1, fees),
      trade("ask", 80, 1, fees),
    ]
    const early = recordResult(booked([bought]), "TEST-1", "yes", OPEN + 60_000)
    expect([early.peak, totalPnl(early)]).toEqual([500_000, 500_000])
    const late = recordFill(early, sold)
    // The books stood at 50¢ ahead for a while. They never stood at 80¢, which is the sale without the result taken back.
    expect([late.peak, totalPnl(late)]).toEqual([500_000, 300_000])
    expect(late.settled).toEqual({
      "TEST-1": { ts: OPEN + 60_000, qty: 0, cost: 0 },
    })
    // A late fill that adds profit moves the best point up to where the books stand now.
    const more = recordFill(early, trade("bid", 10, 1, fees))
    expect([more.peak, totalPnl(more)]).toEqual([1_400_000, 1_400_000])
  })

  it("keeps what each market held at its result through a save", () => {
    const account = recordResult(
      booked([trade("bid", 50, 3)]),
      "TEST-1",
      "no",
      OPEN + 60_000
    )
    expect(account.settled).toEqual({
      "TEST-1": { ts: OPEN + 60_000, qty: 300, cost: 1_500_000 },
    })
    const saved = JSON.parse(JSON.stringify(account)) as Account
    const late = trade("ask", 60, 1)
    expect(recordFill(saved, late)).toEqual(recordFill(account, late))
    // A market that held nothing has that written down too.
    const empty = recordResult(openAccount(DOLLAR), "TEST-2", "yes", OPEN)
    expect(empty.settled).toEqual({ "TEST-2": { ts: OPEN, qty: 0, cost: 0 } })
  })

  it("ends up with the same books whether the last fills come before the result or after it", () => {
    const random = createRandom(13)
    const pick = (limit: number): number => Math.floor(random.uniform() * limit)
    const DAY = 24 * 3_600_000
    let moved = 0
    for (let run = 0; run < 300; run++) {
      const fills = Array.from({ length: 2 + pick(4) }, (_, n) =>
        trade(pick(2) ? "bid" : "ask", 1 + pick(99), 1 + pick(5), {
          ts: OPEN + n * 60_000,
        })
      )
      const result = pick(2) ? "yes" : "no"
      const settle = (account: Account): Account =>
        recordResult(account, "TEST-1", result, OPEN + DAY)
      const inTime = settle(booked(fills))
      for (let late = 1; late <= fills.length; late++) {
        const early = settle(booked(fills.slice(0, -late)))
        const after = fills.slice(-late).reduce(recordFill, early)
        // The best point is the one thing that remembers what the books showed in between.
        expect({ ...after, peak: 0 }).toEqual({ ...inTime, peak: 0 })
        expect(after.peak).toBeGreaterThanOrEqual(early.peak)
        expect(after.peak).toBeGreaterThanOrEqual(totalPnl(after))
        expectToAddUp(after)
        if (pnlOnDay(early, OPEN + DAY) !== pnlOnDay(after, OPEN + DAY)) moved++
      }
    }
    // Most of the time the late fills change what the result pays, on the day of the result.
    expect(moved).toBeGreaterThan(500)
  })

  it("puts profit on the same day in whatever order the fills are booked", () => {
    const midnight = Date.UTC(2026, 11, 28, 5)
    const free = { fee: 0 }
    // Bought at 50¢ and sold at 60¢ in the evening. Bought at 40¢ and sold at 70¢ after midnight.
    const fills = [
      trade("bid", 50, 2, { ...free, ts: midnight - 3_000 }),
      trade("ask", 60, 1, { ...free, ts: midnight - 2_000 }),
      trade("bid", 40, 1, { ...free, ts: midnight + 1_000 }),
      trade("ask", 70, 1, { ...free, ts: midnight + 2_000 }),
    ] as const
    const [bought, sold, more, last] = fills
    const inTime = booked(fills)
    // 60 less 50. Then one at 50¢ and one at 40¢ are held, so 70 less 45.
    expect(pnlOnDay(inTime, midnight - 1)).toBe(100_000)
    expect(pnlOnDay(inTime, midnight)).toBe(250_000)
    // The evening's sale is heard of after the purchase of the next day.
    const late = booked([bought, more, last, sold])
    expect(late.days).toEqual(inTime.days)
    expect(late.positions).toEqual(inTime.positions)
    expect(late.cash).toBe(inTime.cash)
    expectToAddUp(late)
  })

  it("ends up with the same days after any order of fills and with the result anywhere among them", () => {
    const random = createRandom(17)
    const pick = (limit: number): number => Math.floor(random.uniform() * limit)
    const midnight = Date.UTC(2026, 11, 28, 5)
    const end = midnight + 3_600_000
    for (let run = 0; run < 300; run++) {
      const fills = Array.from({ length: 2 + pick(8) }, () =>
        trade(pick(2) ? "bid" : "ask", 1 + pick(99), (1 + pick(500)) / 100, {
          // Often two at the same moment.
          ts: midnight + (pick(8) - 4) * 60_000,
        })
      )
      const result = pick(2) ? "yes" : "no"
      const play = (order: readonly Fill[], resultAt: number): Account => {
        let account = openAccount(1_000 * DOLLAR)
        order.forEach((fill, at) => {
          if (at === resultAt)
            account = recordResult(account, "TEST-1", result, end)
          account = recordFill(account, fill)
          expectToAddUp(account)
        })
        return recordResult(account, "TEST-1", result, end)
      }
      const inTime = play(fills, fills.length)
      const mixed = fills
        .map((fill) => ({ fill, at: random.uniform() }))
        .sort((a, b) => a.at - b.at)
        .map(({ fill }) => fill)
      const other = play(mixed, pick(fills.length + 1))
      // The best point and the list of ids remember the way there. Nothing else does.
      const { peak: _p, fillIds: _i, ...books } = inTime
      expect(other).toMatchObject(books)
      expect(Object.keys(other.days).sort()).toEqual(
        Object.keys(inTime.days).sort()
      )
    }
  })

  it("goes on with books that were saved before the fills were kept", () => {
    const [bought, sold] = [trade("bid", 50, 2), trade("ask", 60, 1)]
    const holding = booked([bought])
    const { trades: _t, ...older } = holding
    expect(recordFill(older, sold)).toMatchObject({
      cash: recordFill(holding, sold).cash,
      days: recordFill(holding, sold).days,
      positions: recordFill(holding, sold).positions,
    })
    // An older bot moved the position on and left the kept fills as they were.
    const next = recordFill(holding, sold)
    const stale = { ...next, trades: holding.trades }
    const last = trade("ask", 70, 1)
    expect(recordFill(stale, last).positions).toEqual(
      recordFill(next, last).positions
    )
    expect(recordFill(stale, last).days).toEqual(recordFill(next, last).days)
    // The same with a result that the older bot had booked.
    const over = recordResult(next, "TEST-1", "yes", OPEN)
    const { trades: _u, ...olderOver } = over
    const late = recordFill(olderOver, last)
    expect(late.days).toEqual(recordFill(over, last).days)
    expect(late.settled).toEqual(recordFill(over, last).settled)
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

describe("what rounding takes from a fill", () => {
  const taken = (fill: Fill, fees = STANDARD_FEES): number =>
    roundingIn(fill, fees)

  it("is what the balance loses on top of the fee", () => {
    // A hundredth of a contract at 99 cents costs 9,900 millionths of a dollar and a fee of 6.93. The balance loses 10,000.
    expect(taken(trade("bid", 99, 0.01))).toBeCloseTo(100 - 6.93, 6)
    // Ten contracts at 45 cents cost $4.50 and a fee of $0.17325. The balance loses $4.6733.
    expect(taken(trade("bid", 45, 10))).toBeCloseTo(50, 6)
    // A waiting order pays no fee here. A hundredth at 45.5 cents costs 4,550 and the balance loses 4,600.
    const waited = { maker: true, fee: 50 }
    expect(taken(trade("bid", 45.5, 0.01, waited))).toBeCloseTo(50, 6)
  })

  it("is below zero for a fill with which Kalshi gives earlier rounding back", () => {
    const back = trade("bid", 99, 0.01, { fee: 0 })
    expect(taken(back)).toBeCloseTo(-6.93, 6)
  })

  it("is never more than a hundredth of a cent, so a fee that nobody told us about counts as a fee", () => {
    // Kalshi took twice the usual fee for ten contracts at 50 cents, or none at all.
    expect(taken(trade("bid", 50, 10, { fee: 350_000 }))).toBe(101)
    expect(taken(trade("bid", 50, 10, { fee: 0 }))).toBe(-101)
    expect(taken(trade("bid", 50, 10, { fee: 350_000 }), times(2))).toBeCloseTo(
      0,
      6
    )
  })

  it("leaves the fee as it was before rounding, for every price and size", () => {
    const random = createRandom(11)
    for (let round = 0; round < 500; round++) {
      const pick = (limit: number): number =>
        1 + Math.floor(random.uniform() * limit)
      const fees = times(pick(4) / 2)
      const one = trade(
        pick(2) === 1 ? "bid" : "ask",
        pick(999) / 10,
        pick(3_000) / CONTRACT,
        {},
        fees
      )
      const rounded = taken(one, fees)
      expect(rounded).toBeGreaterThanOrEqual(-1e-6)
      expect(rounded).toBeLessThan(101)
      expect(one.fee - rounded).toBeCloseTo(
        feePerContract(one.price, fees, "taker") * one.qty,
        6
      )
    }
  })
})

/** What one market can lose at the usual fees, unless a test is about others. */
const riskOf = (
  position: Pick<Position, "qty" | "cost">,
  orders: readonly Omit<RiskOrder, "ticker">[],
  fees = STANDARD_FEES
): Micros => marketRisk(position, orders, fees)

/** The same for everything that is open. */
const riskOfAll = (
  positions: readonly Position[],
  orders: readonly RiskOrder[],
  feesOf: FeesOf = () => STANDARD_FEES
): Micros => totalRisk(positions, orders, feesOf)

/** An order that nobody has filled yet. */
const order = (book: BookSide, cents: number, contracts: number) => ({
  ticker: "TEST-1",
  book,
  price: cents * 100,
  qty: contracts * CONTRACT,
  filledQty: 0,
})

describe("the cash that is free", () => {
  const free = (account: Account, orders: readonly RiskOrder[]): Micros =>
    freeCash(account, riskOfAll(openPositions(account), orders))

  it("is all of it while no order is open, whatever is held", () => {
    const account = booked([
      trade("bid", 45, 10),
      trade("ask", 30, 4, { ticker: "TEST-2" }),
    ])
    expect(account.cash).toBeLessThan(100 * DOLLAR)
    expect(free(account, [])).toBe(account.cash)
  })

  it("is less by what the open orders cost if they are filled", () => {
    const account = openAccount(10 * DOLLAR)
    // $4.50 + $0.17325 + $0.01, and twice that for two markets.
    const bid = order("bid", 45, 10)
    expect(free(account, [bid])).toBe(10 * DOLLAR - 4_683_250)
    expect(free(account, [bid, { ...bid, ticker: "TEST-2" }])).toBe(
      10 * DOLLAR - 2 * 4_683_250
    )
  })

  it("does not shrink through an order that sells what is held", () => {
    const account = booked([trade("bid", 45, 10)])
    const sale = { ...order("ask", 60, 10), reduceOnly: true }
    expect(free(account, [sale])).toBe(account.cash)
  })

  it("is below zero when the orders can cost more than is there", () => {
    expect(free(openAccount(DOLLAR), [order("bid", 45, 10)])).toBe(
      DOLLAR - 4_683_250
    )
  })
})

describe("what can still be lost", () => {
  const flat = flatPosition("TEST-1")

  it("is the price and the fee of an order, with a cent for rounding", () => {
    // $4.50 + $0.17325 + $0.01
    expect(riskOf(flat, [order("bid", 45, 10)])).toBe(4_683_250)
    // Selling YES at 60¢ risks 40¢.
    expect(riskOf(flat, [order("ask", 60, 10)])).toBe(4_178_000)
  })

  it("counts the fee that the market itself charges", () => {
    const bid = [order("bid", 45, 10)]
    // $4.50, a cent for rounding, and the fee, which is usually $0.17325.
    expect(riskOf(flat, bid, times(0))).toBe(4_510_000)
    expect(riskOf(flat, bid, times(1))).toBe(4_510_000 + 173_250)
    expect(riskOf(flat, bid, times(1.5))).toBe(4_510_000 + 259_875)
    expect(riskOf(flat, bid, times(2))).toBe(4_510_000 + 346_500)
  })

  it("counts every market at its own fee, and one that nobody knows at the usual one", () => {
    const on = (ticker: string) => ({ ...order("bid", 45, 10), ticker })
    const charged: Record<string, FeeSchedule> = {
      "TEST-1": times(2),
      "TEST-2": times(0),
    }
    expect(
      riskOfAll(
        [],
        [on("TEST-1"), on("TEST-2"), on("TEST-3")],
        (ticker) => charged[ticker]
      )
    ).toBe(3 * 4_510_000 + 346_500 + 0 + 173_250)
  })

  it("keeps a hundredth of a cent for rounding to each hundredth of a contract, and a cent at most", () => {
    const part = (hundredths: number) => ({
      ...order("bid", 45, 1),
      qty: hundredths,
    })
    // One hundredth: 0.45 cents, a fee of 0.0174, and 0.01 for the one fill that it can have.
    expect(riskOf(flat, [part(1)])).toBe(4_500 + 174 + 100)
    // 0.16 contracts: 7.2 cents, a fee of 0.2772, and 0.16 for sixteen fills.
    expect(riskOf(flat, [part(16)])).toBe(72_000 + 2_772 + 1_600)
    // From one contract on it is the cent.
    expect(riskOf(flat, [part(100)])).toBe(450_000 + 17_325 + 10_000)
    expect(riskOf(flat, [part(250)])).toBe(1_125_000 + 43_313 + 10_000)
  })

  it("covers an order that is filled in as many pieces as there can be, each rounded against the account", () => {
    for (const fees of [0, 1, 1.5, 3].map(times))
      for (const cents of [1, 37, 50, 72, 99])
        for (const qty of [1, 2, 16, 99, 100]) {
          const price = cents * 100
          const fee = tradeFee(price, 1, fees, "taker")
          const paid = -qty * cashChange(price, 1, fee, -1)
          const bid = { ...order("bid", cents, 1), qty }
          expect(riskOf(flat, [bid], fees)).toBeGreaterThanOrEqual(paid)
        }
  })

  it("counts only one of two orders on opposite sides, because only one can lose", () => {
    const orders = [order("bid", 45, 10), order("ask", 55, 10)]
    expect(riskOf(flat, orders)).toBe(4_683_250)
  })

  it("counts only what is left of an order", () => {
    const half = { ...order("bid", 45, 20), filledQty: 1_000 }
    expect(riskOf(flat, [half])).toBe(4_683_250)
    const filled = { ...order("bid", 45, 10), filledQty: 1_000 }
    expect(riskOf(flat, [filled])).toBe(0)
  })

  it("counts orders that only close for no more than they can close", () => {
    // Ten YES contracts bought at 45¢. The worst is that all of them end worthless.
    const held = applyFill(flat, trade("bid", 45, 10))
    const close = (book: BookSide, cents: number) => ({
      ...order(book, cents, 10),
      reduceOnly: true,
    })
    expect(riskOf(held, [])).toBe(4_500_000)
    expect(riskOf(held, [close("ask", 40)])).toBe(4_500_000)
    // Two of them cannot sell twenty, because the exchange caps them at the position.
    const twice = [close("ask", 40), close("ask", 30)]
    expect(riskOf(held, twice)).toBe(4_500_000)
    // Two plain offers can. Ten are sold at 30¢ for a loss of $1.50, and ten more
    // at 40¢ that nobody holds. Those can lose 60¢ each. Fees come on top.
    const plain = twice.map((one) => ({ ...one, reduceOnly: false }))
    expect(riskOf(held, plain)).toBeGreaterThan(7_500_000)
    // With nothing to close they do nothing.
    expect(riskOf(flat, twice)).toBe(0)
    expect(riskOf(held, [close("bid", 40)])).toBe(4_500_000)
    // Next to a plain offer the one that only closes can still sell first. Then the plain one opens a bet.
    expect(riskOf(held, [close("ask", 30), order("ask", 40, 10)])).toBe(
      riskOf(held, [order("ask", 30, 10), order("ask", 40, 10)])
    )
  })

  it("keeps the orders and positions of each market together", () => {
    const yes = applyFill(flat, trade("bid", 45, 10))
    const no = applyFill(flatPosition("TEST-2"), trade("ask", 60, 10))
    const offer = order("ask", 55, 5)
    const bid = order("bid", 50, 5)
    const risk = (offerOn: string, bidOn: string): number =>
      riskOfAll(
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
    expect(riskOfAll([sure, other], [])).toBe(1_000_000)
    expect(riskOfAll([other], [order("bid", 45, 10)])).toBe(
      1_000_000 + 4_683_250
    )
  })

  it("counts an order that only closes together with the order that has to trade before it", () => {
    // Nothing is held. A bid for two at 22¢ waits, and an order to sell two at 16¢ that only closes.
    const bid = order("bid", 22, 2)
    const stop = { ...order("ask", 16, 2), reduceOnly: true }
    // The worst is still that the two are bought and end worthless.
    expect(riskOf(flat, [bid, stop])).toBe(riskOf(flat, [bid]))
    expect(riskOf(flat, [bid])).toBeLessThan(500_000)
    // Sold short, the same two contracts could lose 84¢ each.
    const short = { ...stop, reduceOnly: false }
    expect(riskOf(flat, [bid, short])).toBeGreaterThan(1_680_000)
    // Bought at 90¢ and sold again at 16¢ is a loss of 74¢ each when YES wins, but not more than the 90¢ when NO does.
    const dear = order("bid", 90, 2)
    expect(riskOf(flat, [dear, stop])).toBe(riskOf(flat, [dear]))
    // The other way round: sold at 16¢ and bought back at 90¢ loses no more than the short sale alone.
    const cover = { ...order("bid", 90, 2), reduceOnly: true }
    expect(riskOf(flat, [short, cover])).toBe(riskOf(flat, [short]))
  })

  it("lets orders that only close clear the way for each other", () => {
    // Two are held at 72¢. Three are on offer at 19¢, and three more at 12¢ that only
    // close. Two are bid for at 62¢, and three at 84¢ that only close.
    const held = applyFill(flat, trade("bid", 72, 2))
    const orders = [
      order("ask", 19, 3),
      { ...order("ask", 12, 3), reduceOnly: true },
      order("bid", 62, 2),
      { ...order("bid", 84, 3), reduceOnly: true },
    ]
    // The worst: the two are sold at 12¢, three are sold short at 19¢ and bought back
    // at 84¢, two are bought at 62¢, and NO wins.
    const worst = 1_440_000 - 2 * 120_000 + 3 * (840_000 - 190_000) + 1_240_000
    const fees = [
      trade("ask", 12, 2),
      trade("ask", 19, 3),
      trade("bid", 84, 3),
      trade("bid", 62, 2),
    ].reduce((sum, { fee }) => sum + fee, 0)
    expect(worst + fees).toBe(4_498_500)
    const risk = riskOf(held, orders)
    expect(risk).toBeGreaterThanOrEqual(worst + fees)
    expect(risk).toBeLessThan(worst + fees + 500_000)
  })

  it("counts what an order that only closes may have closed before the books changed", () => {
    // Half a contract is sold short. An order to buy five back is still out. Before
    // it went out five were sold short, and another order has bought four and a half since.
    const short = applyFill(flat, trade("ask", 52, 0.5))
    const cover = { ...order("bid", 59, 5), reduceOnly: true }
    // As the books stand it can buy half a contract and end the position.
    expect(riskOf(short, [cover])).toBeLessThan(400_000)
    // If it traded first, it bought all five, and the other four and a half are held now.
    const before = { ...cover, mayHaveClosed: 450 }
    expect(riskOf(short, [before])).toBe(
      riskOf(short, [{ ...cover, reduceOnly: false }])
    )
    expect(riskOf(short, [before])).toBeGreaterThan(2_700_000)
    // Two of them share what there was to close.
    expect(riskOf(short, [before, { ...cover, mayHaveClosed: 100 }])).toBe(
      riskOf(short, [before])
    )
    // It means nothing for an order that can open a position anyway.
    const plain = { ...order("bid", 59, 5), mayHaveClosed: 450 }
    expect(riskOf(short, [plain])).toBe(riskOf(short, [order("bid", 59, 5)]))
  })

  it("is never less than the worst that can happen with orders that only close, and hardly more", () => {
    const random = createRandom(4)
    const pick = (limit: number): number => Math.floor(random.uniform() * limit)
    /** Every order in which `items` can come. */
    const orderings = <T>(items: readonly T[]): T[][] =>
      items.length === 0
        ? [[]]
        : items.flatMap((item, i) =>
            orderings(items.filter((_, j) => j !== i)).map((rest) => [
              item,
              ...rest,
            ])
          )
    /** Every way to fill these orders in part: nothing, one contract, two, and so on up to all. */
    const amounts = (sizes: readonly number[]): number[][] =>
      sizes.reduce<number[][]>(
        (all, size) =>
          all.flatMap((some) =>
            Array.from({ length: size + 1 }, (_, n) => [...some, n])
          ),
        [[]]
      )
    const RUNS = 2_000
    let capped = 0
    let paired = 0
    let close = 0
    for (let run = 0; run < RUNS; run++) {
      const position =
        pick(4) === 0
          ? flat
          : applyFill(
              flat,
              trade(pick(2) === 0 ? "bid" : "ask", 1 + pick(99), 1 + pick(4))
            )
      const orders = Array.from({ length: 1 + pick(4) }, (_, id) => ({
        ...order(pick(2) === 0 ? "bid" : "ask", 1 + pick(99), 1 + pick(3)),
        reduceOnly: pick(2) === 0,
        id,
      }))
      const before = position.realized - position.fees
      const fills = amounts(orders.map(({ qty }) => qty / CONTRACT))
      let worst = 0
      // Every part of every order that can fill, in every order, with both results.
      for (const sequence of orderings(orders))
        for (const filled of fills) {
          let now = position
          for (const { book, price, reduceOnly, id } of sequence) {
            // The exchange lets an order that only closes trade what is held, and no more.
            const closable = Math.max(0, book === "ask" ? now.qty : -now.qty)
            const wanted = (filled[id] ?? 0) * CONTRACT
            const size = reduceOnly ? Math.min(wanted, closable) : wanted
            if (size > 0)
              now = applyFill(now, trade(book, price / 100, size / CONTRACT))
          }
          for (const result of ["yes", "no"] as const) {
            const after = settlePosition(now, result)
            worst = Math.max(worst, before - after.realized + after.fees)
          }
        }
      const risk = riskOf(position, orders)
      const plain = orders.map((one) => ({ ...one, reduceOnly: false }))
      expect(risk).toBeGreaterThanOrEqual(worst)
      expect(risk).toBeLessThanOrEqual(riskOf(position, plain))
      // What it counts on top are fees that may not be paid, and some cents of rounding for each order.
      const fees = orders.reduce(
        (sum, { price, qty }) =>
          sum +
          2 * (feeOnFill("bid", price, qty, STANDARD_FEES, "taker") + 20_000),
        0
      )
      if (risk - worst <= fees) close++
      if (risk < riskOf(position, plain)) capped++
      const closing = orders.filter(({ reduceOnly }) => reduceOnly)
      if (
        closing.some(({ book }) =>
          orders.some((other) => !other.reduceOnly && other.book !== book)
        )
      )
        paired++
    }
    // Where a position stands in the way of orders that close the other side, it
    // counts some more: it leaves out what selling that position would bring in.
    expect(close).toBeGreaterThan(RUNS * 0.97)
    expect(capped).toBeGreaterThan(RUNS / 6)
    expect(paired).toBeGreaterThan(RUNS / 6)
  })

  it.each([
    ["the usual fee", 1],
    ["no fee", 0],
    ["one and a half times the usual fee", 1.5],
    ["twice the usual fee", 2],
  ])(
    "is never less than the worst that can happen, and hardly more, with %s",
    (_name, multiplier) => {
      const fees = times(multiplier)
      const random = createRandom(3)
      const pick = (limit: number): number =>
        Math.floor(random.uniform() * limit)
      for (let run = 0; run < 2_000; run++) {
        const position =
          pick(3) === 0
            ? flat
            : applyFill(
                flat,
                trade(
                  pick(2) === 0 ? "bid" : "ask",
                  1 + pick(99),
                  1 + pick(20),
                  {},
                  fees
                )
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
            .map(({ book, price, qty }) =>
              trade(book, price / 100, qty / 100, {}, fees)
            )
            .reduce(applyFill, position)
          for (const result of ["yes", "no"] as const) {
            const after = settlePosition(filled, result)
            worst = Math.max(worst, before - after.realized + after.fees)
          }
        }
        const risk = riskOf(position, orders, fees)
        expect(risk).toBeGreaterThanOrEqual(worst)
        expect(risk - worst).toBeLessThanOrEqual(10_000 * orders.length)
      }
    }
  )
})
