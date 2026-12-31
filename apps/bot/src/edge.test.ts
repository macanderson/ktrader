import type { Fill, Position, Qty } from "@ktrader/core"
import { CONTRACT, DEFAULT_EDGE, DOLLAR, readEdge } from "@ktrader/core"
import {
  applyFill,
  feeOnFill,
  flatPosition,
  STANDARD_FEES,
} from "@ktrader/core/risk/account"
import { describe, expect, it } from "vitest"

import type { EdgeBooks, HeldByRun, UnboughtSignal } from "./edge"
import {
  edgeBooksOf,
  forgetEdge,
  forgetUnbought,
  leaveOut,
  NO_EDGE,
  noteBought,
  noteOpening,
  noteRounding,
  noteUnbought,
  settleEdge,
  takeOutRuns,
} from "./edge"

/** One cent, in micro-dollars. */
const CENT = DOLLAR / 100
const NOW = Date.UTC(2027, 0, 1)
const KEY = "paper:rule-a"
const fill = (clientId: string, contracts: number, runId = "r1") => ({
  ticker: "TEST-1",
  runId,
  clientId,
  qty: contracts * CONTRACT,
})
/** Bought YES for `cost` cents with `fees` cents of fees. */
const yes = (contracts: number, cost: number, fees: number): Position => ({
  ticker: "TEST-1",
  qty: contracts * CONTRACT,
  cost: cost * CENT,
  realized: 0,
  fees: fees * CENT,
})
const settle = (
  books = NO_EDGE,
  positions: Record<string, Position>,
  result: "yes" | "no" | null = "yes"
) =>
  settleEdge(books, "TEST-1", positions, result, NOW, DEFAULT_EDGE.halfLifeDays)
/** When the markets of the signals close. */
const CLOSES = NOW + 60_000

/**
 * A signal for YES at 50 cents with a fee of 1.75, of which the rule expected 3
 * cents. It came in a turn of its rule, unless the test says otherwise.
 */
const unbought = (
  id: string,
  changes: Partial<UnboughtSignal> = {}
): UnboughtSignal => ({
  key: KEY,
  id,
  inTurns: true,
  side: "yes" as const,
  closeTs: CLOSES,
  expected: 3 * CENT,
  cost: 51.75 * CENT,
  ...changes,
})

describe("the edge that a rule expected of an order", () => {
  it("adds up with its fills, and goes into the tally with the result", () => {
    // The rule expected 3 cents of a contract. Ten contracts filled in two trades.
    let books = noteOpening(NO_EDGE, "r1-a", KEY, 3 * CENT)
    books = noteBought(books, fill("r1-a", 4), false)
    books = noteBought(books, fill("r1-a", 6), true)
    expect(books.open["TEST-1"]).toEqual({
      r1: {
        key: KEY,
        ids: ["r1-a"],
        qty: 10 * CONTRACT,
        expected: 30 * CENT,
        rounding: 0,
        mixed: false,
      },
    })
    // They cost $5.10 with 20 cents of fees, and YES pays $10: $4.70.
    books = settle(books, { r1: yes(10, 510, 20) })
    expect(books.open).toEqual({})
    expect(readEdge(books.tallies[KEY], NOW, DEFAULT_EDGE)).toMatchObject({
      orders: 1,
      contracts: 10,
      expected: 30 * CENT,
      made: 470 * CENT,
    })
    // A loss is what it cost and the fees: -$5.30.
    const lost = settle(
      noteBought(
        noteOpening(NO_EDGE, "r1-a", KEY, 3 * CENT),
        fill("r1-a", 10),
        false
      ),
      { r1: yes(10, 510, 20) },
      "no"
    )
    expect(readEdge(lost.tallies[KEY], NOW, DEFAULT_EDGE).made).toBe(
      -530 * CENT
    )
  })

  it("counts every order that bought into a market, each at its own edge", () => {
    let books = noteOpening(NO_EDGE, "r1-a", KEY, 3 * CENT)
    books = noteOpening(books, "r1-b", KEY, 5 * CENT)
    books = noteBought(books, fill("r1-a", 10), false)
    books = noteBought(books, fill("r1-b", 20), true)
    books = settle(books, { r1: yes(30, 1_500, 60) })
    expect(readEdge(books.tallies[KEY], NOW, DEFAULT_EDGE)).toMatchObject({
      orders: 2,
      contracts: 30,
      // 10 x 3 and 20 x 5 cents.
      expected: 130 * CENT,
      made: (3_000 - 1_500 - 60) * CENT,
    })
  })

  it("keeps the runs of one market apart, each with its own strategy", () => {
    let books = noteOpening(NO_EDGE, "r1-a", KEY, 3 * CENT)
    books = noteOpening(books, "r2-a", "paper:rule-b", 4 * CENT)
    books = noteBought(books, fill("r1-a", 10), false)
    books = noteBought(books, fill("r2-a", 10, "r2"), false)
    books = settle(books, { r1: yes(10, 500, 20), r2: yes(10, 600, 20) })
    expect(readEdge(books.tallies[KEY], NOW, DEFAULT_EDGE).made).toBe(
      480 * CENT
    )
    expect(
      readEdge(books.tallies["paper:rule-b"], NOW, DEFAULT_EDGE).made
    ).toBe(380 * CENT)
  })

  it("leaves a market out when the rule had no odds for one of the run's buys there", () => {
    // Nothing says what the rule expected of the second order.
    let books = noteOpening(NO_EDGE, "r1-a", KEY, 3 * CENT)
    books = noteOpening(books, "r1-b", KEY, null)
    books = noteBought(books, fill("r1-a", 10), false)
    books = noteBought(books, fill("r1-b", 10), true)
    expect(books.open["TEST-1"]?.r1?.mixed).toBe(true)
    // A later order that is noted does not make it whole again.
    books = noteOpening(books, "r1-c", KEY, 3 * CENT)
    books = noteBought(books, fill("r1-c", 10), true)
    books = settle(books, { r1: yes(30, 1_500, 60) })
    expect(books.tallies).toEqual({})
    expect(books.open).toEqual({})
  })

  it("leaves a market out when the run had traded it before anything was noted", () => {
    let books = noteOpening(NO_EDGE, "r1-a", KEY, 3 * CENT)
    books = noteBought(books, fill("r1-a", 10), true)
    books = settle(books, { r1: yes(20, 1_000, 40) })
    expect(books.tallies).toEqual({})
  })

  it("takes a sale before the close as part of what the run made", () => {
    // Ten contracts bought for $5.00 with 20 cents of fees. Four were sold again for $2.40 with 8 cents of fees.
    let books = noteOpening(NO_EDGE, "r1-a", KEY, 3 * CENT)
    books = noteBought(books, fill("r1-a", 10), false)
    // The sale is no order that opens, so its fill changes nothing here.
    expect(noteBought(books, fill("r1x-b", 4), true)).toBe(books)
    // What is left: six contracts that cost $3.00. The sale made $2.40 - $2.00 = 40 cents, and the fees are 28 cents.
    const left: Position = {
      ticker: "TEST-1",
      qty: 6 * CONTRACT,
      cost: 300 * CENT,
      realized: 40 * CENT,
      fees: 28 * CENT,
    }
    books = settle(books, { r1: left })
    expect(readEdge(books.tallies[KEY], NOW, DEFAULT_EDGE)).toMatchObject({
      orders: 1,
      contracts: 10,
      expected: 30 * CENT,
      // Six contracts pay $6.00: 6.00 - 3.00 + 0.40 - 0.28.
      made: 312 * CENT,
    })
  })

  it("leaves a market out once the books took what the exchange holds there", () => {
    // Ten contracts were bought with a known edge. Then the exchange showed twelve, and the books took them.
    let books = noteOpening(NO_EDGE, "r1-a", KEY, 3 * CENT)
    books = noteBought(books, fill("r1-a", 10), false)
    books = noteOpening(books, "r2-a", KEY, 3 * CENT)
    const elsewhere = { ...fill("r2-a", 5, "r2"), ticker: "TEST-2" }
    books = noteBought(books, elsewhere, false)
    books = noteUnbought(books, "TEST-1", unbought("turn-1"))
    const left = leaveOut(books, "TEST-1")
    // The other market, the orders, and the signals without an order stay as they are.
    expect(left.open).toEqual({ "TEST-2": books.open["TEST-2"] })
    expect(left.signals).toBe(books.signals)
    expect(left.orders).toBe(books.orders)
    // Nothing is measured against the twelve contracts: nobody knows what two of them were expected to make.
    const settled = settle(left, { r1: yes(12, 600, 21) })
    // What counts there is the signal that no order went out for: one contract at 51.75 cents.
    expect(readEdge(settled.tallies[KEY], NOW, DEFAULT_EDGE)).toMatchObject({
      orders: 1,
      contracts: 1,
      expected: 3 * CENT,
      made: 48.25 * CENT,
    })
    // A market that the books hold nothing of stays untouched.
    expect(leaveOut(left, "TEST-1")).toBe(left)
  })

  it("measures a later run by its own orders on a market that was left out", () => {
    let books = noteOpening(NO_EDGE, "r1-a", KEY, 3 * CENT)
    books = noteBought(books, fill("r1-a", 10), false)
    books = leaveOut(books, "TEST-1")
    // The next run buys four contracts there. It had not traded the market before.
    books = noteOpening(books, "r2-a", KEY, 2 * CENT)
    books = noteBought(books, fill("r2-a", 4, "r2"), false)
    // A late fill of the first run does not make its market whole again: that run holds what the exchange showed.
    books = noteBought(books, fill("r1-a", 1), true)
    expect(books.open["TEST-1"]?.r1?.mixed).toBe(true)
    books = settle(books, { r1: yes(13, 650, 23), r2: yes(4, 200, 7) })
    // The four contracts cost $2.00 and 7 cents of fees, and YES pays $4.00.
    expect(readEdge(books.tallies[KEY], NOW, DEFAULT_EDGE)).toMatchObject({
      orders: 1,
      contracts: 4,
      expected: 8 * CENT,
      made: 193 * CENT,
    })
  })

  it("adds nothing for a market that it knows nothing about", () => {
    expect(settle(NO_EDGE, { r1: yes(10, 500, 20) })).toBe(NO_EDGE)
  })
})

describe("what rounding takes from a fill", () => {
  /** A trade at that price in cents, with the fee as the account books it: rounding is in it. */
  const trade = (
    book: Fill["book"],
    cents: number,
    qty: Qty,
    clientId = "r1-a"
  ): Fill => ({
    id: `${clientId}-${book}`,
    orderId: "o1",
    clientId,
    ticker: "TEST-1",
    book,
    price: cents * 100,
    qty,
    maker: false,
    fee: feeOnFill(book, cents * 100, qty, STANDARD_FEES, "taker"),
    ts: NOW,
  })
  /** The books and what the runs hold, after a run traded. */
  const after = (
    { books, held }: { books: EdgeBooks; held: HeldByRun },
    fill: Fill,
    runId = "r1"
  ) => {
    const from = held[runId]
    const now = {
      ...held,
      [runId]: applyFill(from ?? flatPosition("TEST-1"), fill),
    }
    const bought = noteBought(books, { ...fill, runId }, from !== undefined)
    return {
      books: noteRounding(bought, fill, STANDARD_FEES, held, now),
      held: now,
    }
  }
  /** One order of the run that opens, with half a cent expected of a contract. */
  const start = {
    books: noteOpening(NO_EDGE, "r1-a", KEY, 0.5 * CENT),
    held: {},
  }

  it("is left out of what a trade made, so a hundredth of a contract measures what a whole one does", () => {
    // The account pays a whole cent for a hundredth of a contract at 99 cents, so a win brings it nothing.
    expect(trade("bid", 99, 1).fee).toBe(100)
    // The contract itself costs 99 cents and a fee of 0.0693 cents.
    for (const qty of [1, 10, CONTRACT, 50 * CONTRACT])
      for (const [result, made] of [
        ["yes", 0.9307],
        ["no", -99.0693],
      ] as const) {
        const { books, held } = after(start, trade("bid", 99, qty))
        const tally = settle(books, held, result).tallies[KEY]
        expect(tally?.made).toBeCloseTo(made * CENT, 4)
        expect(tally?.expected).toBeCloseTo(0.5 * CENT, 4)
      }
  })

  it("is left out of a sale before the close too", () => {
    // Bought at 90 cents and sold at 95. The fees are 0.63 and 0.3325 cents, so a contract made 4.0375 cents.
    const bought = after(start, trade("bid", 90, 1))
    const { books, held } = after(bought, trade("ask", 95, 1, "r1x-b"))
    expect(settle(books, held).tallies[KEY]).toMatchObject({
      orders: 1,
      contracts: 0.01,
    })
    expect(settle(books, held).tallies[KEY]?.made).toBeCloseTo(4.0375 * CENT, 4)
    // The account itself paid 91 hundredths of a cent and got 94.
    expect(held.r1?.realized).toBe(500)
    expect(held.r1?.fees).toBe(200)
  })

  it("counts to each strategy that a sale of everything was shared out to", () => {
    // Two strategies bought a hundredth of a contract each at 90 cents. Then one order sold both at 95.
    let now: { books: EdgeBooks; held: HeldByRun } = start
    now = {
      ...now,
      books: noteOpening(now.books, "r1-b", "paper:rule-b", 0.5 * CENT),
    }
    now = after(now, trade("bid", 90, 1), "r1-first")
    now = after(now, trade("bid", 90, 1, "r1-b"), "r1-second")
    const sale = trade("ask", 95, 2, "r1x-c")
    // The fee of 0.665 cents a contract is 66.5 millionths of a dollar for both, and the balance gets 33.5 less than that leaves.
    expect(sale.fee).toBe(100)
    const half: Fill = { ...sale, qty: 1, fee: 50 }
    const sold = Object.fromEntries(
      Object.entries(now.held).map(([runId, position]) => [
        runId,
        applyFill(position, half),
      ])
    )
    const books = noteRounding(now.books, sale, STANDARD_FEES, now.held, sold)
    const { tallies } = settle(books, sold)
    for (const key of [KEY, "paper:rule-b"])
      expect(tallies[key]?.made).toBeCloseTo(4.0375 * CENT, 4)
  })

  it("changes nothing for a run that is not measured there, or that the fill did not touch", () => {
    const { books, held } = after(start, trade("bid", 90, 1))
    const other = trade("bid", 90, 1, "r2-a")
    // The order of the second run was never noted.
    expect(after({ books, held }, other, "r2").books).toEqual(books)
    const elsewhere = { ...other, ticker: "TEST-2" }
    expect(noteRounding(books, elsewhere, STANDARD_FEES, {}, {})).toBe(books)
  })
})

describe("a signal that no order went out for", () => {
  it("counts as one contract at the price the rule saw, held to the result", () => {
    const books = noteUnbought(NO_EDGE, "TEST-1", unbought("turn-1"))
    // YES wins: a dollar for 51.75 cents.
    const won = settle(books, {})
    expect(won.signals).toEqual({})
    expect(readEdge(won.tallies[KEY], NOW, DEFAULT_EDGE)).toMatchObject({
      orders: 1,
      contracts: 1,
      expected: 3 * CENT,
      made: 48.25 * CENT,
    })
    // NO wins: the 51.75 cents are gone.
    const lost = settle(books, {}, "no")
    expect(readEdge(lost.tallies[KEY], NOW, DEFAULT_EDGE)).toMatchObject({
      orders: 1,
      expected: 3 * CENT,
      made: -51.75 * CENT,
    })
  })

  it("counts once, however often the rule asks again, and once for each turn", () => {
    let books = noteUnbought(NO_EDGE, "TEST-1", unbought("turn-1"))
    expect(noteUnbought(books, "TEST-1", unbought("turn-1"))).toBe(books)
    books = noteUnbought(books, "TEST-1", unbought("turn-2"))
    books = noteUnbought(books, "TEST-1", unbought("turn-2", { key: "b" }))
    const settled = settle(books, {})
    expect(readEdge(settled.tallies[KEY], NOW, DEFAULT_EDGE).orders).toBe(2)
    expect(readEdge(settled.tallies.b, NOW, DEFAULT_EDGE).orders).toBe(1)
  })

  it("counts beside the orders that did go out in other turns", () => {
    let books = noteOpening(NO_EDGE, "r1-a", KEY, 3 * CENT)
    books = noteBought(books, fill("r1-a", 10), false)
    books = noteUnbought(books, "TEST-1", unbought("turn-2"))
    // The order: $4.70 on ten contracts, 47 cents a contract. The signal: 48.25 cents.
    const settled = settle(books, { r1: yes(10, 510, 20) })
    expect(settled.tallies[KEY]).toMatchObject({
      orders: 2,
      expected: 6 * CENT,
      made: 95.25 * CENT,
    })
  })

  it("gives way to the order, for a rule that asks until its order leaves", () => {
    // Without turns the signal is named by its side. The order that left later is the same signal.
    const asked = unbought("yes", { inTurns: false })
    let books = noteUnbought(NO_EDGE, "TEST-1", asked)
    books = noteOpening(books, "r1-a", KEY, 3 * CENT)
    books = noteBought(books, fill("r1-a", 10), false)
    const settled = settle(books, { r1: yes(10, 510, 20) })
    expect(settled.tallies[KEY]).toMatchObject({ orders: 1, made: 47 * CENT })
    // Another strategy's order on the same market changes nothing for it.
    let other = noteUnbought(NO_EDGE, "TEST-1", asked)
    other = noteOpening(other, "r1-a", "b", 3 * CENT)
    other = noteBought(other, fill("r1-a", 10), false)
    expect(settle(other, { r1: yes(10, 510, 20) }).tallies[KEY]).toMatchObject({
      orders: 1,
      made: 48.25 * CENT,
    })
  })

  it("gives way to the order where a bot trades several strategies, and the signal carries its strategy's name", () => {
    // The strategy "eth" of a set: its tally, its part of the run, and its name before the side.
    const key = "paper:rule-a:eth"
    const asked = unbought("eth yes", { key, inTurns: false })
    let books = noteUnbought(NO_EDGE, "TEST-1", asked)
    books = noteOpening(books, "r1-eth-a", key, 3 * CENT)
    books = noteBought(books, fill("r1-eth-a", 10, "r1-eth"), false)
    const settled = settle(books, { "r1-eth": yes(10, 510, 20) })
    // One order of ten contracts that made $4.70, and not a second trade of one contract beside it.
    expect(settled.tallies[key]).toMatchObject({
      orders: 1,
      contracts: 10,
      made: 47 * CENT,
    })
    expect(settled.signals).toEqual({})
    // A signal of the same strategy that came in a turn stays a trade of its own.
    let turns = noteUnbought(NO_EDGE, "TEST-1", unbought("eth 1", { key }))
    turns = noteOpening(turns, "r1-eth-a", key, 3 * CENT)
    turns = noteBought(turns, fill("r1-eth-a", 10, "r1-eth"), false)
    expect(
      settle(turns, { "r1-eth": yes(10, 510, 20) }).tallies[key]
    ).toMatchObject({ orders: 2, contracts: 11 })
  })

  it("is forgotten when its market goes without a result", () => {
    let books = noteUnbought(NO_EDGE, "TEST-1", unbought("turn-1"))
    expect(settle(books, {}, null)).toEqual(NO_EDGE)
    books = noteUnbought(books, "TEST-2", unbought("turn-1"))
    const kept = forgetUnbought(books, (ticker) => ticker === "TEST-2")
    expect(Object.keys(kept.signals)).toEqual(["TEST-2"])
    expect(forgetUnbought(kept, () => true)).toBe(kept)
  })

  it("says when its market closes, so that it can wait for the result by the clock alone", () => {
    const later = unbought("turn-2", { closeTs: CLOSES + 900_000 })
    let books = noteUnbought(NO_EDGE, "TEST-1", unbought("turn-1"))
    books = noteUnbought(books, "TEST-2", later)
    const asked: [string, number][] = []
    const hourAfter = (now: number) =>
      forgetUnbought(books, (ticker, closeTs) => {
        asked.push([ticker, closeTs])
        return now < closeTs + 3_600_000
      })
    expect(hourAfter(CLOSES + 3_599_999)).toBe(books)
    expect(asked).toEqual([
      ["TEST-1", CLOSES],
      ["TEST-2", CLOSES + 900_000],
    ])
    expect(Object.keys(hourAfter(CLOSES + 3_600_000).signals)).toEqual([
      "TEST-2",
    ])
    expect(hourAfter(CLOSES + 4_500_000).signals).toEqual({})
  })

  it("stays when the orders and the markets of the books go", () => {
    const books = noteUnbought(NO_EDGE, "TEST-1", unbought("turn-1"))
    expect(forgetEdge(books, new Set(), new Set())).toBe(books)
  })
})

describe("what is no longer needed", () => {
  it("goes: the orders that are over and the markets that nobody waits for", () => {
    let books = noteOpening(NO_EDGE, "r1-a", KEY, 3 * CENT)
    books = noteOpening(books, "r1-b", KEY, 3 * CENT)
    books = noteBought(books, fill("r1-a", 10), false)
    const kept = forgetEdge(books, new Set(["r1-b"]), new Set(["TEST-1"]))
    expect(Object.keys(kept.orders)).toEqual(["r1-b"])
    expect(Object.keys(kept.open)).toEqual(["TEST-1"])
    expect(
      forgetEdge(books, new Set(["r1-a", "r1-b"]), new Set())
    ).toMatchObject({ open: {} })
    // Nothing to forget leaves the books as they are.
    const all = new Set(["r1-a", "r1-b"])
    expect(forgetEdge(books, all, new Set(["TEST-1"]))).toBe(books)
  })
})

describe("a run on paper that was deleted", () => {
  const HALF_LIFE = DEFAULT_EDGE.halfLifeDays
  const LATER = NOW + 10 * 86_400_000
  /** The run buys ten contracts, of which the rule expected 3 cents each, and has its result. */
  const trade = (
    books: EdgeBooks,
    runId: string,
    result: "yes" | "no",
    ts: number,
    { key = KEY, buyer = runId } = {}
  ): EdgeBooks => {
    const clientId = `${buyer}-a`
    const noted = noteBought(
      noteOpening(books, clientId, key, 3 * CENT),
      fill(clientId, 10, buyer),
      false
    )
    const positions = { [buyer]: yes(10, 500, 18) }
    return settleEdge(noted, "TEST-1", positions, result, ts, HALF_LIFE)
  }
  const read = (books: EdgeBooks, key = KEY) =>
    readEdge(books.tallies[key], LATER, DEFAULT_EDGE)

  it("is taken out of its tally, which then reads as if it had never traded", () => {
    const both = trade(trade(NO_EDGE, "r1", "no", NOW), "r2", "yes", LATER)
    const alone = trade(NO_EDGE, "r2", "yes", LATER)
    const left = read(takeOutRuns(both, ["r1"]))
    expect(left.share).toBeCloseTo(read(alone).share, 9)
    expect(left.orders).toBeCloseTo(1, 9)
    expect(left.made).toBe(read(alone).made)
    expect(left.expected).toBe(read(alone).expected)
    expect(read(both).orders).toBeGreaterThan(1.5)
  })

  it("leaves no tally behind when no other run traded its strategy", () => {
    const books = trade(NO_EDGE, "r1", "no", NOW)
    const left = takeOutRuns(books, ["r1"])
    expect(left.tallies).toEqual({})
    expect(left.byRun).toEqual({})
    // Nothing more to take: the books are not written again.
    expect(takeOutRuns(left, ["r1"])).toBe(left)
    expect(takeOutRuns(books, ["r9"])).toBe(books)
  })

  it("is found under the strategies of a set, and among the signals without an order", () => {
    const set = { key: "paper:eth:rule-a", buyer: "r1-eth" }
    let books = trade(NO_EDGE, "r1", "no", NOW, set)
    books = noteUnbought(books, "TEST-1", unbought("yes", { runId: "r1" }))
    books = settle(books, {}, "no")
    expect(Object.keys(books.tallies)).toEqual([set.key, KEY])
    expect(takeOutRuns(books, ["r1"]).tallies).toEqual({})
  })

  it("is told apart on paper alone, as no other run can be deleted", () => {
    const books = trade(NO_EDGE, "m1", "no", NOW, { key: "live:rule-a" })
    expect(books.tallies["live:rule-a"]).toBeDefined()
    expect(books.byRun).toBeUndefined()
  })

  it("is still found after the books were saved and read again", () => {
    const books = trade(NO_EDGE, "r1", "no", NOW)
    const saved: unknown = JSON.parse(JSON.stringify(books))
    expect(edgeBooksOf(saved)).toEqual(books)
    expect(takeOutRuns(edgeBooksOf(saved), ["r1"]).tallies).toEqual({})
  })

  it("leaves what an older bot summed without its runs", () => {
    const { tallies } = trade(NO_EDGE, "r1", "no", NOW)
    const old = edgeBooksOf({ tallies, orders: {}, open: {}, signals: {} })
    const next = trade(old, "r2", "yes", NOW)
    expect(takeOutRuns(next, ["r1", "r2"]).tallies).toEqual(tallies)
  })
})

describe("the saved edge books", () => {
  it("are read back as they were saved", () => {
    let books = noteOpening(NO_EDGE, "r1-a", KEY, 3 * CENT)
    books = noteBought(books, fill("r1-a", 10), false)
    books = settle(books, { r1: yes(10, 500, 20) })
    books = noteOpening(books, "r1-b", KEY, 2 * CENT)
    books = noteBought(books, { ...fill("r1-b", 5), ticker: "TEST-2" }, false)
    books = noteUnbought(books, "TEST-3", unbought("turn-1"))
    expect(edgeBooksOf(JSON.parse(JSON.stringify(books)))).toEqual(books)
  })

  it("go on with what a bot from before rounding was told apart had measured", () => {
    // Its tally has the orders of that time in it, less what rounding took from them.
    const tally = {
      ts: NOW,
      orders: 10,
      expected: 30 * CENT,
      made: 25 * CENT,
      expectedMoney: 30 * CENT,
      madeMoney: 25 * CENT,
      contracts: 10,
    }
    // It had bought a hundredth of a contract at 99 cents too, which waits for its result.
    const old = {
      key: KEY,
      ids: ["r1-a"],
      qty: 1,
      expected: 50,
      mixed: false,
    }
    let books = edgeBooksOf({
      ...NO_EDGE,
      tallies: { [KEY]: tally },
      orders: { "r1-a": { key: KEY, edge: 0.5 * CENT } },
      open: { "TEST-1": { r1: old } },
    })
    expect(books.tallies).toEqual({ [KEY]: tally })
    expect(books.open["TEST-1"]?.r1).toEqual({ ...old, rounding: 0 })
    // The rest of that order fills under the new bot: another hundredth, for a cent as well.
    const first: Position = {
      ticker: "TEST-1",
      qty: 1,
      cost: 9_900,
      realized: 0,
      fees: 100,
    }
    const both = { ...first, qty: 2, cost: 19_800, fees: 200 }
    books = noteBought(books, fill("r1-a", 0.01), true)
    books = noteRounding(
      books,
      { ticker: "TEST-1", price: 9_900, maker: false },
      STANDARD_FEES,
      { r1: first },
      { r1: both }
    )
    // The two cost 2 cents and pay 2 cents. Of the second one 93.07 millionths of a dollar were rounding, which is 0.46535 cents for each contract of the two.
    const { [KEY]: settled } = settle(books, { r1: both }).tallies
    expect(settled?.orders).toBe(11)
    expect(settled?.expected).toBeCloseTo(30.5 * CENT, 4)
    expect(settled?.made).toBeCloseTo(25.46535 * CENT, 4)
    expect(settled?.madeMoney).toBeCloseTo(25 * CENT + 93.07, 4)
  })

  it("start empty for a bot that saved none, and drop what cannot be read", () => {
    expect(edgeBooksOf(undefined)).toEqual(NO_EDGE)
    expect(edgeBooksOf("edge")).toEqual(NO_EDGE)
    const tally = settle(
      noteBought(
        noteOpening(NO_EDGE, "r1-a", KEY, 3 * CENT),
        fill("r1-a", 10),
        false
      ),
      { r1: yes(10, 500, 20) }
    ).tallies[KEY]
    expect(
      edgeBooksOf({
        tallies: { [KEY]: tally, broken: { ...tally, made: "much" } },
        orders: {
          a: { key: KEY, edge: 1 },
          b: { key: KEY },
          c: { key: KEY, edge: null },
        },
        open: { "TEST-1": { r1: { key: KEY } }, "TEST-2": "open" },
        signals: {
          "TEST-1": [unbought("turn-1")],
          "TEST-2": [{ ...unbought("turn-1"), side: "up" }],
          // Saved before a signal said when its market closes.
          "TEST-3": [{ ...unbought("turn-1"), closeTs: undefined }],
        },
      })
    ).toEqual({
      tallies: { [KEY]: tally },
      orders: { a: { key: KEY, edge: 1 }, c: { key: KEY, edge: null } },
      open: {},
      signals: { "TEST-1": [unbought("turn-1")] },
    })
    // Books of a bot from before signals were counted have none.
    expect(edgeBooksOf({ tallies: {}, orders: {}, open: {} })).toEqual(NO_EDGE)
  })

  it("read a signal from before signals said whether their rule buys in turns by its name", () => {
    // Such a signal was named by its side where the rule does not buy in turns, and by the start of its turn where it does.
    const saved = (id: string): Partial<UnboughtSignal> => {
      const signal: Partial<UnboughtSignal> = unbought(id)
      delete signal.inTurns
      return signal
    }
    const names = ["yes", "no", "eth yes", "1798761600000", "eth 1798761600000"]
    const books = edgeBooksOf({
      ...NO_EDGE,
      signals: { "TEST-1": names.map(saved) },
    })
    expect(books.signals["TEST-1"]?.map(({ inTurns }) => inTurns)).toEqual([
      false,
      false,
      false,
      true,
      true,
    ])
    // What it says itself is kept as it is.
    const said = unbought("yes", { inTurns: true })
    expect(
      edgeBooksOf({ ...NO_EDGE, signals: { "TEST-1": [said] } }).signals
    ).toEqual({ "TEST-1": [said] })
  })
})
