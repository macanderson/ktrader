import type { Position } from "@ktrader/core"
import { CONTRACT, DEFAULT_EDGE, DOLLAR, readEdge } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import type { UnboughtSignal } from "./edge"
import {
  edgeBooksOf,
  forgetEdge,
  forgetUnbought,
  leaveOut,
  NO_EDGE,
  noteBought,
  noteOpening,
  noteUnbought,
  settleEdge,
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
