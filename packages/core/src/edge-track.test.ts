import { describe, expect, it } from "vitest"

import {
  addTrade,
  DEFAULT_EDGE,
  edgeSentence,
  type EdgeTally,
  expectedEdge,
  fadeTally,
  NO_TALLY,
  readEdge,
  type SettledTrade,
  tallyKey,
  unboughtContract,
  unboughtMade,
} from "./edge-track"
import { kellyShare } from "./rules/signal"
import { ruleWith, viewWith } from "./sim/testing"
import { CONTRACT, DOLLAR } from "./units"

/** One cent, in micro-dollars. */
const CENT = DOLLAR / 100

const DAY = 24 * 3_600_000
const T0 = Date.UTC(2027, 0, 1)

/**
 * The trade of these tests: one contract at 50 cents with a fee of 2 cents, which
 * the rule puts at 55%. So the rule expects 55 - 52 = 3 cents of it. A win pays a
 * dollar and makes 48 cents, a loss makes -52. One result swings by about 50
 * cents, seventeen times the edge.
 */
const EXPECTED = 3 * CENT
const WIN = 48 * CENT
const LOSS = -52 * CENT

const trade = (
  made: number,
  { ts = T0, contracts = 1, orders = 1 } = {}
): SettledTrade => ({
  ts,
  orders,
  qty: contracts * CONTRACT,
  expected: EXPECTED * contracts,
  made: made * contracts,
})

/** So many wins and losses, all at one moment, in an order that does not matter. */
const tallyOf = (wins: number, losses: number, ts = T0): EdgeTally => {
  let tally = NO_TALLY
  for (let i = 0; i < wins; i++)
    tally = addTrade(tally, trade(WIN, { ts }), DEFAULT_EDGE.halfLifeDays)
  for (let i = 0; i < losses; i++)
    tally = addTrade(tally, trade(LOSS, { ts }), DEFAULT_EDGE.halfLifeDays)
  return tally
}

const shareOf = (tally: EdgeTally, now = T0, settings = DEFAULT_EDGE): number =>
  readEdge(tally, now, settings).share

describe("the edge a rule expects of a contract", () => {
  const view = viewWith({ blended: 0.6, model: 0.7 })

  it("is what the contract is worth by the rule's odds, minus the price and the fee", () => {
    // YES is offered at 50 cents and its fee is 1.75: 60 - 51.75 = 8.25 cents.
    expect(expectedEdge(ruleWith(), "yes", view)).toBe(82_500)
    // NO is offered at 52 cents, the other side of the bid of 48, and is worth 40: 40 - 52 - 1.7472.
    expect(expectedEdge(ruleWith(), "no", view)).toBe(-137_472)
  })

  it("goes by the odds that the rule's stake goes by", () => {
    const byModel = ruleWith({
      entry: { kind: "edge", odds: "model", minEdge: 3 },
    })
    // 70 - 51.75 cents.
    expect(expectedEdge(byModel, "yes", view)).toBe(182_500)
    // The Kelly share is this edge over what can be won: 18.25 / 48.25.
    expect(kellyShare(byModel, "yes", 5_000, view)).toBeCloseTo(
      182_500 / (DOLLAR - 517_500),
      12
    )
  })

  it("is not known without odds or without a price", () => {
    expect(expectedEdge(ruleWith(), "yes", viewWith())).toBeNull()
    expect(expectedEdge(ruleWith(), "yes", { ...view, ask: null })).toBeNull()
  })
})

describe("one contract of a signal that no order went out for", () => {
  const view = viewWith({ blended: 0.6 })

  it("counts at the price the rule saw, with its fee, and is held to the result", () => {
    // YES at 50 cents with a fee of 1.75: the rule expected 8.25 cents of it.
    const contract = unboughtContract(ruleWith(), "yes", view)
    expect(contract).toEqual({ expected: 82_500, cost: 517_500 })
    if (contract === null) throw new Error("There is no contract.")
    // It pays a dollar when YES wins, and nothing when NO does.
    expect(unboughtMade(contract, "yes", "yes")).toBe(482_500)
    expect(unboughtMade(contract, "yes", "no")).toBe(-517_500)
    // Settled at $0.40: that much back for the $0.5175 it would have cost.
    expect(unboughtMade(contract, "yes", 4_000)).toBe(-117_500)
    // NO at 52 cents with a fee of 1.7472.
    const no = unboughtContract(ruleWith(), "no", view)
    expect(no).toEqual({ expected: -137_472, cost: 537_472 })
    if (no === null) throw new Error("There is no contract.")
    expect(unboughtMade(no, "no", "no")).toBe(462_528)
    expect(unboughtMade(no, "no", "yes")).toBe(-537_472)
    expect(unboughtMade(no, "no", 4_000)).toBe(62_528)
  })

  it("is not counted where nobody can say what an order would have made", () => {
    // Without odds the rule expected nothing that could be measured.
    expect(unboughtContract(ruleWith(), "yes", viewWith())).toBeNull()
    expect(
      unboughtContract(ruleWith(), "yes", { ...view, ask: null })
    ).toBeNull()
    // An order that waits in the book may never fill.
    const waits = ruleWith({
      order: { kind: "wait", offset: 1, cancelAfter: 60, cancelOnMove: null },
    })
    expect(unboughtContract(waits, "yes", view)).toBeNull()
    const bidsFirst = ruleWith({
      order: { kind: "take", maxSlippage: 0, bidFirst: 20 },
      every: 60,
    })
    expect(unboughtContract(bidsFirst, "yes", view)).toBeNull()
    // A rule that sells before the result gets a price that nobody knows now.
    for (const exit of [
      { target: 5 },
      { stop: 5 },
      { after: 60 },
      { beforeClose: 30 },
      { onReversal: true },
    ])
      expect(unboughtContract(ruleWith({ exit }), "yes", view)).toBeNull()
  })
})

describe("the tally that a rule's trades count in", () => {
  const rule = ruleWith()

  it("stays the same when only the size in the rule changes", () => {
    const larger = ruleWith({ size: { kind: "dollars", dollars: 500 } })
    expect(tallyKey("paper", larger)).toBe(tallyKey("paper", rule))
  })

  it("is another one for a rule that trades differently", () => {
    const pickier = ruleWith({
      entry: { kind: "edge", odds: "blended", minEdge: 9 },
    })
    expect(tallyKey("paper", pickier)).not.toBe(tallyKey("paper", rule))
  })

  it("keeps paper and real money apart", () => {
    expect(tallyKey("live", rule)).not.toBe(tallyKey("paper", rule))
    expect(tallyKey("live", rule).startsWith("live:")).toBe(true)
  })

  it("is one for each strategy where a bot trades several at once", () => {
    const first = tallyKey("paper", rule, "leg-a")
    expect(first).not.toBe(tallyKey("paper", rule, "leg-b"))
    expect(first).not.toBe(tallyKey("paper", rule))
    // The same strategy keeps its tally from one look to the next.
    expect(tallyKey("paper", ruleWith(), "leg-a")).toBe(first)
  })
})

describe("the share of the expected edge that arrived", () => {
  it("is all of it before the first trade has settled", () => {
    expect(readEdge(undefined, T0, DEFAULT_EDGE)).toEqual({
      share: 1,
      measured: 1,
      orders: 0,
      contracts: 0,
      expected: 0,
      made: 0,
    })
    expect(shareOf(NO_TALLY)).toBe(1)
  })

  it("is the prior and what was made, over the prior and what was expected", () => {
    // 1,000 orders that the rule expected 3 cents of each: $30. They made half: 520 wins
    // and 480 losses are 520 x 48 - 480 x 52 = 0 cents, and 15 more wins are 15 x 100 more.
    const half = tallyOf(535, 465)
    const reading = readEdge(half, T0, DEFAULT_EDGE)
    expect(reading.orders).toBe(1_000)
    expect(reading.contracts).toBe(1_000)
    expect(reading.expected).toBe(3_000 * CENT)
    expect(reading.made).toBe(1_500 * CENT)
    // The prior is 1,000 orders at 3 cents: (3,000 + 1,500) / (3,000 + 3,000).
    expect(reading.measured).toBeCloseTo(0.75, 12)
    expect(reading.share).toBeCloseTo(0.75, 12)
  })

  it("stays at 1 when the trades bring in what the rule expected, or more", () => {
    // 550 wins of 1,000 are the rule's 55%: 550 x 48 - 450 x 52 = 3,000 cents.
    const asExpected = readEdge(tallyOf(550, 450), T0, DEFAULT_EDGE)
    expect(asExpected.measured).toBeCloseTo(1, 12)
    expect(asExpected.share).toBe(1)
    // 600 wins make 8,000 cents: (3,000 + 8,000) / 6,000 is 183%, and the stake stays the rule's.
    const better = readEdge(tallyOf(600, 400), T0, DEFAULT_EDGE)
    expect(better.measured).toBeCloseTo(11 / 6, 12)
    expect(better.share).toBe(1)
  })

  it("falls slowly when the edge is gone, and reaches 0 only when trades lose", () => {
    // A coin that pays nothing: 52 wins in a hundred, which makes 0 cents.
    // After 250 such trades the share is 3,000 / (3,000 + 750) cents: 80%.
    expect(shareOf(tallyOf(130, 120))).toBeCloseTo(0.8, 12)
    // After 1,000 it is 50%, after 3,000 it is 25%, and after 9,000 it is 10%.
    expect(shareOf(tallyOf(520, 480))).toBeCloseTo(0.5, 12)
    expect(shareOf(tallyOf(1_560, 1_440))).toBeCloseTo(0.25, 12)
    expect(shareOf(tallyOf(4_680, 4_320))).toBeCloseTo(0.1, 12)
    // Trades that lose as much as the rule expected to win: 490 wins make -3,000 cents.
    expect(shareOf(tallyOf(490, 510))).toBeCloseTo(0, 12)
    expect(shareOf(tallyOf(480, 520))).toBe(0)
    expect(readEdge(tallyOf(480, 520), T0, DEFAULT_EDGE).measured).toBeLessThan(
      0
    )
  })

  it("moves by luck alone, which is why the prior is a thousand orders and not a hundred", () => {
    // Wins of 1,000 trades at 55% scatter by the root of 1,000 x 0.55 x 0.45: 15.7.
    // One such step of bad luck is 534 wins: 534 x 48 - 466 x 52 = 1,400 cents.
    expect(shareOf(tallyOf(534, 466))).toBeCloseTo(4_400 / 6_000, 12)
    // Two steps are 519 wins, which make -100 cents: the same as an edge that is gone.
    expect(shareOf(tallyOf(519, 481))).toBeCloseTo(2_900 / 6_000, 12)
    // With a prior of 100 orders the same two steps of luck would cut the stakes to nothing:
    // (300 - 100) / (300 + 3,000) is 6%, and one step would leave 52%.
    const light = { ...DEFAULT_EDGE, priorOrders: 100 }
    expect(shareOf(tallyOf(519, 481), T0, light)).toBeCloseTo(200 / 3_300, 12)
    expect(shareOf(tallyOf(534, 466), T0, light)).toBeCloseTo(1_700 / 3_300, 12)
    // And with ten thousand they hardly move it: (30,000 - 100) / 33,000 is 91%.
    const heavy = { ...DEFAULT_EDGE, priorOrders: 10_000 }
    expect(shareOf(tallyOf(519, 481), T0, heavy)).toBeCloseTo(
      29_900 / 33_000,
      12
    )
  })

  it("moves by two points with one loss, and by 18 with ten losses in a row", () => {
    // One loss: (3,000 - 52) / (3,000 + 3) cents is 98.2%.
    expect(shareOf(tallyOf(0, 1))).toBeCloseTo(2_948 / 3_003, 12)
    expect(1 - shareOf(tallyOf(0, 1))).toBeCloseTo(0.0183, 4)
    // Ten in a row: (3,000 - 520) / 3,030 is 81.8%.
    expect(shareOf(tallyOf(0, 10))).toBeCloseTo(2_480 / 3_030, 12)
    // Fifty-eight in a row leave nothing: 58 x 52 is more than the prior's 3,000 cents.
    expect(shareOf(tallyOf(0, 57))).toBeGreaterThan(0)
    expect(shareOf(tallyOf(0, 58))).toBe(0)
    // One win leaves it at 1: there is nothing above the rule's stake.
    expect(shareOf(tallyOf(1, 0))).toBe(1)
  })

  it("counts an order once, whatever its size", () => {
    const small = addTrade(NO_TALLY, trade(LOSS), 30)
    const large = addTrade(NO_TALLY, trade(LOSS, { contracts: 600 }), 30)
    expect(shareOf(large)).toBeCloseTo(shareOf(small), 12)
    // A hundred small wins after one large loss weigh a hundred times as much as it,
    // so an account that has grown does not let its last trades outweigh the rest.
    let grown = tallyOf(55, 45)
    grown = addTrade(grown, trade(LOSS, { contracts: 10_000 }), 30)
    expect(shareOf(grown)).toBeCloseTo(shareOf(tallyOf(55, 46)), 12)
    // The page still gets the money as it was: 100 contracts expected $3, and 10,000 more $300.
    const reading = readEdge(grown, T0, DEFAULT_EDGE)
    expect(reading.contracts).toBe(10_100)
    expect(reading.expected).toBe(30_300 * CENT)
    expect(reading.made).toBe((55 * 48 - 45 * 52 - 10_000 * 52) * CENT)
  })

  it("counts a market that several orders bought into once for each of them", () => {
    const three = addTrade(
      NO_TALLY,
      trade(LOSS, { contracts: 30, orders: 3 }),
      30
    )
    expect(three.orders).toBe(3)
    expect(shareOf(three)).toBeCloseTo(shareOf(tallyOf(0, 3)), 12)
  })

  it("adds nothing for a trade without an order, without a contract or without a number", () => {
    const before = tallyOf(3, 2)
    for (const broken of [
      trade(LOSS, { orders: 0 }),
      trade(LOSS, { contracts: 0 }),
      { ...trade(LOSS), made: Number.NaN },
      { ...trade(LOSS), expected: Number.POSITIVE_INFINITY },
    ])
      expect(addTrade(before, broken, 30)).toEqual(before)
  })

  it("is 1 for a rule that expects nothing of its trades: there is nothing to measure against", () => {
    const none = addTrade(NO_TALLY, { ...trade(LOSS), expected: 0 }, 30)
    expect(readEdge(none, T0, DEFAULT_EDGE)).toMatchObject({
      share: 1,
      measured: 1,
      orders: 1,
    })
  })
})

describe("older trades", () => {
  it("count half after one half-life, and a quarter after two", () => {
    const tally = tallyOf(520, 480)
    const later = fadeTally(tally, T0 + 30 * DAY, 30)
    expect(later.orders).toBeCloseTo(500, 9)
    expect(later.expected).toBeCloseTo(1_500 * CENT, 3)
    expect(fadeTally(tally, T0 + 60 * DAY, 30).orders).toBeCloseTo(250, 9)
    expect(fadeTally(tally, T0 + 15 * DAY, 15).orders).toBeCloseTo(500, 9)
  })

  it("let a share that fell come back by itself", () => {
    // A thousand trades that made nothing put the stakes at 50%.
    const dead = tallyOf(520, 480)
    expect(shareOf(dead)).toBeCloseTo(0.5, 12)
    // Thirty days without a trade: 500 orders are left, 3,000 / (3,000 + 1,500) is 67%.
    expect(shareOf(dead, T0 + 30 * DAY)).toBeCloseTo(3_000 / 4_500, 9)
    // Sixty days: 250 are left, which is 80%. A year: all but nothing, which is 100%.
    expect(shareOf(dead, T0 + 60 * DAY)).toBeCloseTo(3_000 / 3_750, 9)
    expect(shareOf(dead, T0 + 365 * DAY)).toBeGreaterThan(0.999)
  })

  it("weigh less than new ones, so trades that pay again bring the share back faster", () => {
    // After thirty days a thousand new trades come in as the rule expects: 550 wins.
    let tally = tallyOf(520, 480)
    for (let i = 0; i < 1_000; i++)
      tally = addTrade(
        tally,
        trade(i < 550 ? WIN : LOSS, { ts: T0 + 30 * DAY }),
        30
      )
    // 500 old orders that made nothing and 1,000 new ones that made 3,000 cents:
    // (3,000 + 3,000) / (3,000 + 4,500) is 80%.
    expect(tally.orders).toBeCloseTo(1_500, 9)
    expect(shareOf(tally, T0 + 30 * DAY)).toBeCloseTo(6_000 / 7_500, 9)
  })

  it("do not fade when the clock goes back, and a late trade is counted in full", () => {
    const tally = tallyOf(5, 5, T0)
    expect(fadeTally(tally, T0 - DAY, 30)).toBe(tally)
    const late = addTrade(tally, trade(WIN, { ts: T0 - DAY }), 30)
    expect(late.orders).toBe(11)
    expect(late.ts).toBe(T0)
    // A half-life of nothing is no half-life.
    expect(fadeTally(tally, T0 + DAY, 0)).toBe(tally)
  })
})

describe("the sentence about it", () => {
  const read = (wins: number, losses: number) =>
    readEdge(tallyOf(wins, losses), T0, DEFAULT_EDGE)

  it("says what the stakes are at, in plain words", () => {
    expect(edgeSentence(read(0, 0), true)).toBe(
      "No trade of this strategy has settled yet, so stakes are at 100%."
    )
    // 529 wins make 900 cents of the 3,000 that the rule expected. With the rule's own estimate, (3,000 + 900) / 6,000 is 65%.
    expect(edgeSentence(read(529, 471), true)).toBe(
      "The trades and the rule's own estimate together come to 65% of the edge the rule expected, so stakes are at 65%."
    )
    expect(edgeSentence(read(550, 450), true)).toBe(
      "Trades brought in all of the edge the rule expected, so stakes are at 100%."
    )
    expect(edgeSentence(read(480, 520), true)).toBe(
      "Trades brought in none of the edge the rule expected, so the bot buys one contract on a signal until they do."
    )
  })

  it("does not round a share to all or nothing", () => {
    // A thousand trades as expected and one that made 2 cents for 3: 6,002 / 6,003.
    const most = readEdge(
      addTrade(tallyOf(550, 450), { ...trade(WIN), made: 2 * CENT }, 30),
      T0,
      DEFAULT_EDGE
    )
    expect(most.share).toBeLessThan(1)
    expect(edgeSentence(most, true)).toBe(
      "The trades and the rule's own estimate together come to more than 99% of the edge the rule expected, so stakes are at more than 99%."
    )
    // (3,000 - 2,996) / 6,000: 4 cents are left of 6,000.
    const least = readEdge(
      addTrade(tallyOf(490, 509), { ...trade(LOSS), made: -48 * CENT }, 30),
      T0,
      DEFAULT_EDGE
    )
    expect(least.share).toBeGreaterThan(0)
    expect(edgeSentence(least, true)).toBe(
      "The trades and the rule's own estimate together come to less than 1% of the edge the rule expected, so stakes are at less than 1%."
    )
  })

  it("says so when the stakes do not follow", () => {
    expect(edgeSentence(read(0, 0), false)).toBe(
      "No trade of this strategy has settled yet."
    )
    expect(edgeSentence(read(529, 471), false)).toBe(
      "The trades and the rule's own estimate together come to 65% of the edge the rule expected. Stakes do not follow it."
    )
    expect(edgeSentence(read(600, 400), false)).toBe(
      "Trades brought in all of the edge the rule expected. Stakes do not follow it."
    )
  })
})
