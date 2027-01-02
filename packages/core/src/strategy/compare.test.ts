import { describe, expect, it } from "vitest"

import type { Ending } from "../market"
import { tradeOf, type TradeTally } from "../records/bot-trades"
import { type LedgerFill, runLedger } from "../records/run-ledger"
import { EVERY_MINUTE, LEARNED_ODDS } from "../rules/learned-odds"
import { newOrder, nothingBooked, openBooks } from "../sim/contract-books"
import { summarize } from "../sim/stats"
import { createRandom } from "../testing/random"
import { CENT, CONTRACT, DOLLAR } from "../units"
import { bodyHash } from "./catalog"
import {
  COMPARE_DAYS,
  COMPARE_TRADES,
  compareTogether,
  compareWithTest,
  liveDays,
  ledgerStats,
  liveByPart,
  liveStats,
  boughtDays,
  talliesByStrategy,
} from "./compare"
import { tradedDays } from "./track"

const DAY = 86_400_000
const NOON = Date.UTC(2026, 9, 5, 16)

const average = (
  net: number,
  margin: number,
  trades = COMPARE_TRADES,
  days = COMPARE_DAYS
) => ({ net, margin, trades, days })

/** So many trades a day of one contract at 60¢. `wins` of every ten are won, or as many as it says of that day. */
const daysOf = (
  name: string,
  days: number,
  aDay: number,
  wins: number | ((day: number) => number)
) =>
  liveDays(
    Array.from({ length: days * aDay }, (_, n) => {
      const day = Math.floor(n / aDay)
      const won = typeof wins === "number" ? wins : wins(day)
      return tally(`${name}-${n}`, n % 10 < won ? "yes" : "no", {
        ts: NOON + day * DAY,
      })
    })
  )

/** Contracts of YES at 60¢ with one cent of fees each. */
const tally = (
  ticker: string,
  result: Ending | null,
  more: Partial<TradeTally> = {}
): TradeTally => ({
  ticker,
  ts: NOON,
  result,
  yesQty: CONTRACT,
  yesValue: 60 * CENT * CONTRACT,
  noQty: 0,
  noValue: 0,
  fees: DOLLAR / 100,
  ...more,
})

describe("an asset class against its tests", () => {
  it("adds up the money exactly, and asks each test for what was bought there", () => {
    const [btc, eth] = [daysOf("BTC", 6, 20, 8), daysOf("ETH", 6, 10, 5)]
    const { live, test, promised, comparison } = compareTogether([
      { days: btc, test: average(300, 100, 900, 60) },
      { days: eth, test: average(900, 400, 500, 50) },
    ])
    const made = [...btc, ...eth].reduce((sum, { pnl }) => sum + pnl, 0)
    expect(live).toMatchObject({ trades: 180, days: 6, pnl: made })
    // 120 contracts at 3¢ and 60 at 9¢.
    expect(promised).toBe(120 * 3 * CENT * CONTRACT + 60 * 9 * CENT * CONTRACT)
    expect(test).toEqual({ net: 500, margin: 200, trades: 1_400, days: 60 })
    expect(comparison.kind).toBe("in_line")
  })

  it("is no surer about coins that move together than about one of them", () => {
    const test = average(300, 100, 900, 60)
    // Good days and bad ones, the same for every coin.
    const part = (name: string) => ({
      days: daysOf(name, 6, 20, (day) => (day % 2 === 0 ? 10 : 4)),
      test,
    })
    const alone = compareTogether([part("BTC")])
    const seven = compareTogether(
      Array.from({ length: 7 }, (_, n) => part(`COIN${n}`))
    )
    // Seven coins that know nothing of each other would make it 2.6 times as sure.
    const margin = alone.live?.margin ?? 0
    expect(margin).toBeGreaterThan(2_000)
    expect(seven.live?.margin).toBeGreaterThan(0.9 * margin)
    expect(seven.test?.margin).toBe(100)
  })

  it("can tell of all of them what is too early for each", () => {
    const part = (name: string) => ({
      days: daysOf(name, 6, 4, 0),
      test: average(300, 100, 900, 60),
    })
    expect(compareTogether([part("BTC")]).comparison.kind).toBe("too_few")
    expect(compareTogether([part("BTC"), part("ETH")]).comparison.kind).toBe(
      "behind"
    )
  })

  it("leaves out what has no test, and says when nothing is left", () => {
    const days = daysOf("BTC", 6, 20, 8)
    const test = average(300, 100, 900, 60)
    const { live } = compareTogether([
      { days, test },
      { days: daysOf("SPX", 6, 20, 0), test: null },
    ])
    expect(live?.trades).toBe(120)
    expect(compareTogether([{ days, test: null }])).toEqual({
      ...{ live: null, test: null, promised: 0 },
      comparison: { kind: "no_test" },
    })
    expect(compareTogether([{ days: [], test }]).comparison.kind).toBe(
      "no_trades"
    )
    expect(compareTogether([]).comparison.kind).toBe("no_test")
  })
})

describe("a bot against its test", () => {
  it("is in line while both margins together reach over the difference", () => {
    // 3 and 4 make 5.
    const test = average(200, 400)
    expect(compareWithTest(average(-300, 300), test)).toEqual({
      kind: "in_line",
      difference: -500,
      margin: 500,
    })
    expect(compareWithTest(average(-301, 300), test).kind).toBe("behind")
    expect(compareWithTest(average(700, 300), test).kind).toBe("in_line")
    expect(compareWithTest(average(701, 300), test).kind).toBe("ahead")
  })

  it("says nothing below the fewest trades or days, on either side", () => {
    const enough = average(200, 1)
    expect(
      compareWithTest(average(-900, 1, COMPARE_TRADES - 1), enough)
    ).toEqual({
      kind: "too_few",
      side: "live",
      trades: COMPARE_TRADES - 1,
      days: COMPARE_DAYS,
    })
    expect(
      compareWithTest(
        average(-900, 1, COMPARE_TRADES, COMPARE_DAYS - 1),
        enough
      )
    ).toMatchObject({ kind: "too_few", side: "live" })
    expect(
      compareWithTest(enough, average(200, 1, COMPARE_TRADES, 1))
    ).toMatchObject({ kind: "too_few", side: "test", days: 1 })
  })

  it("needs a test and a trade", () => {
    expect(compareWithTest(average(1, 1), null).kind).toBe("no_test")
    expect(compareWithTest(average(1, 1), average(0, 0, 0, 0)).kind).toBe(
      "no_test"
    )
    expect(compareWithTest(null, average(1, 1)).kind).toBe("no_trades")
    expect(compareWithTest(average(0, 0, 0, 0), average(1, 1)).kind).toBe(
      "no_trades"
    )
  })
})

describe("the average of a bot's trades", () => {
  it("counts each contract, and each New York day once", () => {
    const stats = liveStats([
      tally("ONE", "yes"),
      // Three contracts that lost.
      tally("TWO", "no", {
        ts: NOON + DAY,
        yesQty: 3 * CONTRACT,
        yesValue: 3 * 60 * CENT * CONTRACT,
        fees: (3 * DOLLAR) / 100,
      }),
      tally("THREE", null),
    ])
    // Won 39¢ once and lost 61¢ three times: 144¢ on four contracts.
    expect(stats).toMatchObject({
      trades: 2,
      days: 2,
      winRate: 0.5,
      net: -36 * CENT,
      avgPaid: 60 * CENT,
      pnl: -1.44 * DOLLAR,
    })
  })

  it("takes contracts of both sides as one trade that pays for one side", () => {
    // One YES at 60¢ and one NO at 30¢: a dollar comes back whatever happens.
    const stats = liveStats([
      tally("ONE", "no", {
        noQty: CONTRACT,
        noValue: 70 * CENT * CONTRACT,
        fees: 0,
      }),
    ])
    // The exchange set the two off against each other, so one contract was held, and it made 10¢.
    expect(stats).toMatchObject({ trades: 1, pnl: DOLLAR / 10, net: 10 * CENT })
  })

  it("counts contracts and money as a replay does, whatever the order of both sides", () => {
    const source = createRandom(220)
    const random = () => source.uniform()
    for (let round = 0; round < 300; round++) {
      const result = random() < 0.5 ? "yes" : "no"
      const booked = nothingBooked()
      const books = openBooks(
        { ticker: "ONE", closeTs: NOON, result },
        { kind: "quadratic", multiplier: 0 },
        booked,
        () => "reversal"
      )
      const sums = { yesQty: 0, yesValue: 0, noQty: 0, noValue: 0 }
      const closed = { ...sums }
      const fills: LedgerFill[] = []
      for (let n = 0; n < 1 + Math.floor(random() * 6); n++) {
        const isYes = random() < 0.5
        const held = books.position().qty
        const price = (40 + Math.floor(random() * 30)) * CENT
        const wanted = (1 + Math.floor(random() * 3)) * CONTRACT
        // Every third one that works against what is held is a sale and buys nothing beyond it.
        const isSale = (isYes ? held < 0 : held > 0) && random() < 1 / 3
        const qty = isSale ? Math.min(wanted, Math.abs(held)) : wanted
        const book = isYes ? "bid" : "ask"
        books.fill(
          newOrder(
            {
              ...{ ticker: "ONE", book, price, qty, tif: "ioc" },
              ...{ postOnly: false, reduceOnly: isSale },
              ...{ expiresTs: null, reason: "" },
            },
            `${round}-${n}`,
            qty,
            NOON
          ),
          price,
          qty,
          NOON
        )
        fills.push({
          ...{ runId: "r", clientId: `r-${n}`, ticker: "ONE", book, price },
          ...{ qty, isSale, fee: 0, ts: NOON + n },
        })
        for (const into of isSale ? [sums, closed] : [sums]) {
          into[isYes ? "yesQty" : "noQty"] += qty
          into[isYes ? "yesValue" : "noValue"] += price * qty
        }
      }
      books.settle()
      const live = liveStats([
        tally("ONE", result, { ...sums, closed, fees: 0 }),
      ])
      const replayed = summarize(booked.trades)
      const ledger = ledgerStats(
        runLedger({
          ...{ runId: "r", fills, plans: new Map(), signals: [] },
          results: new Map([["ONE", result]]),
        })
      )
      expect(ledger.pnl).toBe(replayed.pnl)
      expect(ledger.net).toBeCloseTo(replayed.net, 6)
      expect(live.pnl).toBe(replayed.pnl)
      expect(live.net).toBeCloseTo(replayed.net, 6)
    }
  })

  it("has every contract that was bought in the days that say what the contracts cost", () => {
    const both = tally("ONE", "yes", {
      ...{ noQty: CONTRACT, noValue: 50 * CENT * CONTRACT, fees: 0 },
    })
    // 60¢ for YES and 50¢ for NO.
    const cost = { qty: 2 * CONTRACT, paid: 110 * CENT * CONTRACT }
    expect(boughtDays([both])).toMatchObject([cost])
    expect(boughtDays([both])[0]?.paid).toBe(tradeOf(both).paid)
    expect(liveDays([both])).toMatchObject([{ qty: CONTRACT }])
  })

  it("promises a rule that gets out on the other side no more than its test does", () => {
    // Bought at 60¢, out at 64¢ with a normal order for NO at 36¢.
    const trades = Array.from({ length: 60 }, (_, n) =>
      tally(`T-${n}`, n % 2 === 0 ? "yes" : "no", {
        ts: NOON + (n % 6) * DAY,
        noQty: CONTRACT,
        noValue: 64 * CENT * CONTRACT,
        fees: 0,
      })
    )
    const { comparison, promised } = compareTogether([
      { days: liveDays(trades), test: average(4 * CENT, 100) },
    ])
    expect(comparison).toMatchObject({ kind: "in_line", difference: 0 })
    expect(promised).toBe(60 * 4 * CENT * CONTRACT)
  })

  it("counts the contracts that were bought, and not those of the sale before the result", () => {
    // Bought at 70¢ and sold at 74¢ without a fee: 4¢ a contract, as the test counts it.
    const sale = { noQty: CONTRACT, noValue: 74 * CENT * CONTRACT }
    const sold = (n: number): TradeTally =>
      tally(`T-${n}`, n % 2 === 0 ? "yes" : "no", {
        ts: NOON + (n % 6) * DAY,
        yesValue: 70 * CENT * CONTRACT,
        ...sale,
        fees: 0,
        closed: { yesQty: 0, yesValue: 0, ...sale },
      })
    const trades = Array.from({ length: 60 }, (_, n) => sold(n))
    expect(liveStats(trades)).toMatchObject({
      ...{ trades: 60, net: 4 * CENT, avgPaid: 70 * CENT, winRate: 1 },
      pnl: 60 * 4 * CENT * CONTRACT,
    })
    const { comparison, promised } = compareTogether([
      { days: liveDays(trades), test: average(4 * CENT, 100) },
    ])
    expect(comparison).toMatchObject({ kind: "in_line", difference: 0 })
    expect(promised).toBe(60 * 4 * CENT * CONTRACT)
    // Two runs of one market, and the later one only sold what the first one held.
    const [bought, later] = [
      tally("ONE", "yes", { fees: 0 }),
      tally("ONE", "yes", {
        ...sold(0),
        yesQty: 0,
        yesValue: 0,
        ticker: "ONE",
      }),
    ]
    expect(liveStats([bought, later])).toMatchObject({ net: 14 * CENT })
    // Without the purchase its money still counts.
    expect(liveStats([later]).trades).toBe(1)
  })

  it("counts what a market paid that was settled between yes and no", () => {
    // YES at 60¢ with a fee of 1¢ got 40¢.
    const stats = liveStats([tally("ONE", 40 * CENT)])
    expect(stats).toMatchObject({ trades: 1, net: -21 * CENT, winRate: 0 })
    // Both sides of it still bring a dollar together.
    const both = liveStats([
      tally("ONE", 40 * CENT, {
        noQty: CONTRACT,
        noValue: 70 * CENT * CONTRACT,
        fees: 0,
      }),
    ])
    expect(both).toMatchObject({ trades: 1, pnl: DOLLAR / 10 })
  })

  it("has no trades before the first result", () => {
    expect(liveStats([tally("ONE", null)]).trades).toBe(0)
    expect(liveStats([]).trades).toBe(0)
  })

  it("belongs to the strategy whatever the size, and joins the runs of one market", () => {
    const larger = {
      ...EVERY_MINUTE,
      size: { kind: "contracts", contracts: 100 },
    } as const
    const found = talliesByStrategy(
      [
        { id: "a", rule: EVERY_MINUTE },
        { id: "b", rule: larger },
        { id: "c", rule: LEARNED_ODDS },
        { id: "d", rule: { ...LEARNED_ODDS, maxEntries: -1 } },
      ],
      [
        { ...tally("ONE", "yes"), runId: "a" },
        { ...tally("ONE", "yes"), runId: "b" },
        { ...tally("TWO", "no"), runId: "b" },
        { ...tally("ONE", "yes"), runId: "d" },
        { ...tally("ONE", "yes"), runId: "unknown" },
      ]
    )
    expect([...found.keys()]).toEqual([bodyHash(EVERY_MINUTE)])
    expect(liveStats(found.get(bodyHash(EVERY_MINUTE)) ?? [])).toMatchObject({
      trades: 2,
      pnl: 0.17 * DOLLAR,
    })
  })

  it("sets YES off against NO within an account, and never between two", () => {
    const [yes, no] = [
      { yesQty: CONTRACT, yesValue: 40 * CENT * CONTRACT, fees: 0 },
      {
        ...{ yesQty: 0, yesValue: 0, fees: 0 },
        ...{ noQty: CONTRACT, noValue: 50 * CENT * CONTRACT },
      },
    ]
    const made = (accounts: [string, string]) => {
      const runs = accounts.map((account, n) => ({
        ...{ id: `r${n}`, rule: EVERY_MINUTE, account },
      }))
      const tallies = [
        { ...tally("BTC-1", "yes", yes), runId: "r0" },
        { ...tally("BTC-1", "yes", no), runId: "r1" },
      ]
      const part = liveByPart(runs, tallies, () => "BTC")
        .get(bodyHash(EVERY_MINUTE))
        ?.get("BTC")
      const [line] = tradedDays("paper", runs, tallies, () => "BTC")
      expect(line?.live).toEqual(part?.days[0])
      expect(part?.each).toMatchObject({
        trades: 1,
        pnl: 10 * CENT * CONTRACT,
      })
      return { net: part?.each.net, qty: part?.days[0]?.qty }
    }
    // Two contracts in two accounts made 10¢ together.
    expect(made(["paper a", "paper b"])).toEqual({
      ...{ net: 5 * CENT, qty: 2 * CONTRACT },
    })
    // Two runs of one bot: the exchange set the two off, and one contract made it all.
    expect(made(["paper a", "paper a"])).toEqual({
      ...{ net: 10 * CENT, qty: CONTRACT },
    })
  })

  it("is counted for each part of a strategy's markets by itself", () => {
    const coinOf = (ticker: string): string => ticker.slice(0, 3)
    const found = liveByPart(
      [
        { id: "a", rule: EVERY_MINUTE, account: "paper" },
        { id: "b", rule: EVERY_MINUTE, account: "paper" },
        { id: "c", rule: LEARNED_ODDS, account: "paper" },
        {
          id: "d",
          rule: { ...LEARNED_ODDS, maxEntries: -1 },
          account: "paper",
        },
      ],
      [
        { ...tally("BTC-1", "yes"), runId: "a" },
        // Two runs in one market are one trade.
        { ...tally("BTC-1", "yes"), runId: "b" },
        { ...tally("BTC-2", "no"), runId: "b" },
        // No result yet: a market that was traded, and no trade in the averages.
        { ...tally("BTC-3", null), runId: "b" },
        { ...tally("ETH-1", "no"), runId: "a" },
        { ...tally("SOL-1", "yes"), runId: "c" },
        { ...tally("ETH-9", "yes"), runId: "d" },
        { ...tally("ETH-9", "yes"), runId: "unknown" },
      ],
      coinOf
    )
    const every = found.get(bodyHash(EVERY_MINUTE))
    expect([...found.keys()]).toEqual([
      bodyHash(EVERY_MINUTE),
      bodyHash(LEARNED_ODDS),
    ])
    expect([...(every?.keys() ?? [])]).toEqual(["BTC", "ETH"])
    expect(every?.get("BTC")).toMatchObject({
      markets: 3,
      each: { trades: 2, pnl: 0.17 * DOLLAR },
      // Day by day, for the edge of the last days (`recent.ts`).
      days: [{ day: "2026-10-05", trades: 2, pnl: 0.17 * DOLLAR }],
    })
    // One contract lost: 60 cents and one cent of fees.
    expect(every?.get("ETH")).toMatchObject({
      markets: 1,
      each: { trades: 1, pnl: -0.61 * DOLLAR },
    })
    // The parts of a strategy add up to the whole of it.
    const whole = liveStats([tally("BTC-1", "yes"), tally("ETH-1", "no")])
    const parts = liveByPart(
      [{ id: "a", rule: EVERY_MINUTE, account: "paper" }],
      [
        { ...tally("BTC-1", "yes"), runId: "a" },
        { ...tally("ETH-1", "no"), runId: "a" },
      ],
      coinOf
    ).get(bodyHash(EVERY_MINUTE))
    expect(
      [...(parts?.values() ?? [])].reduce((sum, { each }) => sum + each.pnl, 0)
    ).toBe(whole.pnl)
    expect([...(found.get(bodyHash(LEARNED_ODDS))?.keys() ?? [])]).toEqual([
      "SOL",
    ])
  })
})

describe("a long record", () => {
  /** Processor time of `work`, in milliseconds. The declaration is here because core has no types of Node. */
  const processorMs = (work: () => void): number => {
    const { process } = globalThis as unknown as {
      process: { cpuUsage(): { user: number; system: number } }
    }
    const spent = (): number => {
      const { user, system } = process.cpuUsage()
      return (user + system) / 1_000
    }
    const before = spent()
    work()
    return spent() - before
  }

  it("is put under its rule and its parts in a time that grows with it, not with its square", () => {
    const runs = [{ id: "a", rule: EVERY_MINUTE, account: "paper" }]
    // Some months of a strategy on several coins.
    const tallies = Array.from({ length: 100_000 }, (_, n) => ({
      ...tally(`BTC-${n}`, "yes"),
      runId: "a",
    }))
    let grouped = 0
    let parted = 0
    const spent = processorMs(() => {
      grouped =
        talliesByStrategy(runs, tallies).get(bodyHash(EVERY_MINUTE))?.length ??
        0
      parted =
        liveByPart(runs, tallies, () => "BTC")
          .get(bodyHash(EVERY_MINUTE))
          ?.get("BTC")?.markets ?? 0
      // The job that stores the days groups the same record by series.
      tradedDays("paper", runs, tallies, () => "BTC")
    })
    expect([grouped, parted]).toEqual([100_000, 100_000])
    // About a second when it grows with the record, and minutes when with its square.
    expect(spent).toBeLessThan(15_000)
  }, 600_000)
})
