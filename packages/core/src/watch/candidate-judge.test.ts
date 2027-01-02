/**
 * Tests of candidate-judge.ts. In this order:
 *  1. "the name of this judge": `JUDGE_FORM`.
 *  2. "the room for the fees of one contract": `FEE_ROOM` against the fees of a replay.
 *  3. "a candidate as the judge first meets it": `startJudgedCandidate`.
 *  4. "what counts for a candidate": `countsInRound`.
 *  5. "the evidence of one round": `leastOfRound`, `evidenceOfRound`, each way a test ends.
 *  6. "one moment of the judge": `findsAmong`, `judgeMoment`.
 *  7. "one idea in other words": `isSameIdea`, `repeatsAmong`, `ideasFoundBefore`, and
 *     what a rule that is entered many times does to the bars.
 *  8. "how far a candidate is on its way to its place": `wayToItsPlace`.
 *  9. "the day on which a candidate is dropped": `candidateDropsAt`, `dropOverdue`.
 * 10. "the tests as the second witness of the list": `judgedListProblem`.
 * 11. "a search among rules that share every result, judged moment by moment": who
 *     earns a place when most rules of a search have no edge.
 */
import { describe, expect, it } from "vitest"

import { STANDARD_FEES, feeOnFill } from "../risk/account"
import { fairMarkets } from "../sim/testing"
import { playWindow } from "../strategy/window"
import { createRandom } from "../testing/random"
import { SAMPLE_RULES } from "../testing/sample-rules"
import { CENT, CONTRACT, DOLLAR, PRICE_ONE } from "../units"
import type { Micros, Price, Qty } from "../units"
import {
  addToCandidateTest,
  candidateBar,
  candidateShare,
  candidateWealth,
  startCandidateTest,
} from "./candidate"
import {
  CANDIDATE_DAYS,
  candidateDropsAt,
  countsInRound,
  dropOverdue,
  evidenceOfRound,
  FEE_ROOM,
  findsAmong,
  ideasFoundBefore,
  isSameIdea,
  JUDGE_FORM,
  judgedListProblem,
  judgeMoment,
  leastOfRound,
  repeatsAmong,
  startJudgedCandidate,
  wayToItsPlace,
} from "./candidate-judge"
import type {
  CandidateIdea,
  CandidateRound,
  IsRepeat,
  JudgedCandidate,
} from "./candidate-judge"
import { roundEvidence } from "./e-detector"
import { BET_FRACTIONS, BET_PARTS, earnEvidence } from "./evidence"

const MINUTE = 60_000
const ENTRY = Date.UTC(2027, 0, 4, 12)
/** The close of the first round after it. */
const CLOSE = ENTRY + 15 * MINUTE
const ACCEPTED = 0.1

/** Every candidate is an idea of its own. */
const NO_REPEATS: IsRepeat = () => false

const entryAt = (place: number, ts = ENTRY) => ({
  place,
  hash: `hash-${place.toString()}`,
  ts,
})

const candidate = (
  place: number,
  changes: Partial<JudgedCandidate> = {}
): JudgedCandidate => ({
  ...startJudgedCandidate(entryAt(place), null),
  ...changes,
})

/** One trade of whole contracts that made this many cents a contract after fees. */
const trade = (cents: number, contracts = 1): { pnl: Micros; qty: Qty } => ({
  pnl: cents * CENT * contracts * CONTRACT,
  qty: contracts * CONTRACT,
})

const round = (
  place: number,
  trades: CandidateRound["trades"],
  changes: Partial<CandidateRound> = {}
): CandidateRound => ({ place, line: 0, mostOrders: 1, trades, ...changes })

/**
 * A round in which nothing was traded, for each of these places. It leaves the wealth
 * as it is, and its candidate is asked for its place: only one whose round closed is.
 */
const even = (...places: number[]): CandidateRound[] =>
  places.map((place) => round(place, []))

/** A test whose wealth is this number in every part. */
const testWith = (wealth: number) =>
  addToCandidateTest(
    startCandidateTest(BET_PARTS),
    Array.from({ length: BET_PARTS }, () => wealth)
  )

/** A test whose wealth is this very number: an average of several parts loses its last digit. */
const testAt = (wealth: number) => ({ parts: [wealth], seen: 1, refused: 0 })

describe("the name of this judge", () => {
  it("is j3, for a judge that drops a candidate after 365 days", () => {
    expect([JUDGE_FORM, CANDIDATE_DAYS]).toEqual(["j3", 365])
  })
})

describe("the room for the fees of one contract", () => {
  it("covers buying and selling a contract at any two prices, as the replay charges it", () => {
    let most: Micros = 0
    for (let price: Price = 1; price < PRICE_ONE; price++)
      for (const book of ["bid", "ask"] as const)
        most = Math.max(
          most,
          feeOnFill(book, price, CONTRACT, STANDARD_FEES, "taker")
        )
    // 1.75¢ at even odds, and what rounding adds.
    expect(most).toBeGreaterThanOrEqual(17_500)
    expect(2 * most).toBeLessThanOrEqual(FEE_ROOM * CONTRACT)
  })

  it("is never used up by a trade that the sample rules make on fair markets", () => {
    const markets = fairMarkets({
      seed: 20270104,
      count: 400,
      bars: 15,
      stepMs: MINUTE,
    })
    let trades = 0
    let traded = 0
    for (const { id, rule } of SAMPLE_RULES) {
      if (rule.market !== "updown") continue
      const one = {
        ...rule,
        size: { kind: "contracts", contracts: 1 } as const,
      }
      let own = 0
      for (const market of markets) {
        const made = playWindow(market, [{ id, rule: one }], () => []).trades
        const inMarket = made.get(id) ?? []
        let contracts = 0
        for (const { pnl, qty } of inMarket) {
          expect(pnl).toBeGreaterThanOrEqual(-(PRICE_ONE + FEE_ROOM) * qty)
          contracts += qty
        }
        // What `mostOrders` rests on: an order is one contract, and a market takes `maxEntries` of them.
        expect(contracts).toBeLessThanOrEqual(one.maxEntries * CONTRACT)
        own += inMarket.length
      }
      trades += own
      if (own > 0) traded++
    }
    expect(traded).toBeGreaterThanOrEqual(5)
    expect(trades).toBeGreaterThan(1_000)
  })

  it("leaves a round twice the room that the largest bet needs", () => {
    // `evidenceOfRound` says the test is fair while no round falls further than twice `leastOfRound`.
    expect(Math.max(...BET_FRACTIONS)).toBe(1 / 2)
  })
})

describe("a candidate as the judge first meets it", () => {
  it("counts from its entry, with a wealth of 1 and nothing decided", () => {
    const met = startJudgedCandidate(entryAt(3), null)
    expect(met).toEqual({
      place: 3,
      entry: "hash-3",
      from: ENTRY,
      last: null,
      test: startCandidateTest(BET_PARTS),
      stopped: null,
      earned: null,
    })
    expect(candidateWealth(met.test)).toBe(1)
  })

  it("counts from where the judge stands when that is later than the entry", () => {
    expect(startJudgedCandidate(entryAt(1), ENTRY - 1).from).toBe(ENTRY)
    expect(startJudgedCandidate(entryAt(1), ENTRY + 5).from).toBe(ENTRY + 5)
  })
})

describe("what counts for a candidate", () => {
  it("is a market that opened at its entry or later, and none from before", () => {
    const one = candidate(1)
    expect(countsInRound(one, ENTRY)).toBe(true)
    expect(countsInRound(one, ENTRY + 15 * MINUTE)).toBe(true)
    expect(countsInRound(one, ENTRY - 1)).toBe(false)
  })

  it("is, after a round, only a market that opened at its close or later", () => {
    const one = candidate(1, { last: ENTRY + 15 * MINUTE })
    expect(countsInRound(one, ENTRY + 15 * MINUTE)).toBe(true)
    expect(countsInRound(one, ENTRY + 15 * MINUTE - 1)).toBe(false)
    expect(countsInRound(one, ENTRY)).toBe(false)
  })

  it("is no market from before its entry, whatever its last round says", () => {
    // The judge gives no round that closed before the entry. Stored tests can be
    // changed by hand, and the entry still decides.
    const one = candidate(1, { last: ENTRY - 30 * MINUTE })
    expect(countsInRound(one, ENTRY - 15 * MINUTE)).toBe(false)
    expect(countsInRound(one, ENTRY)).toBe(true)
  })

  it("is nothing once its test has ended", () => {
    const one = candidate(1, { stopped: { ts: ENTRY, why: "below_least" } })
    expect(countsInRound(one, ENTRY + 15 * MINUTE)).toBe(false)
  })
})

describe("the evidence of one round", () => {
  const LINE: Price = 2 * CENT

  it("is even when nothing was traded", () => {
    expect(evidenceOfRound(round(1, []))).toEqual(
      Array.from({ length: BET_PARTS }, () => 1)
    )
  })

  it("is one bet on what the trades made above their line together", () => {
    const trades = [trade(31), trade(-47), trade(12)]
    const made = (31 - 47 + 12 - 3 * 2) * CENT * CONTRACT
    expect(evidenceOfRound({ line: LINE, mostOrders: 5, trades })).toEqual(
      earnEvidence(made, leastOfRound(LINE, 5))
    )
  })

  it("is the average of one bet for each order, with a fixed divisor", () => {
    const trades = [trade(31), trade(-47), trade(12)]
    const forOne = leastOfRound(LINE, 1)
    const each = trades.map(({ pnl, qty }) =>
      earnEvidence(pnl - LINE * qty, forOne)
    )
    const joined = roundEvidence(each, 5, BET_PARTS) ?? []
    const evidence = evidenceOfRound({ line: LINE, mostOrders: 5, trades })
    expect(evidence).toHaveLength(BET_PARTS)
    if (typeof evidence === "string" || evidence === null) return
    evidence.forEach((part, at) =>
      expect(part).toBeCloseTo(joined[at] ?? 0, 14)
    )
  })

  it("rises above 1 only when the trades made more than their line", () => {
    const parts = (cents: number) =>
      evidenceOfRound(round(1, [trade(cents)], { line: LINE }))
    expect(parts(2)).toEqual(Array.from({ length: BET_PARTS }, () => 1))
    for (const part of parts(3) as number[]) expect(part).toBeGreaterThan(1)
    for (const part of parts(1) as number[]) expect(part).toBeLessThan(1)
  })

  it("asks the line of every contract of a trade", () => {
    const two = evidenceOfRound({
      line: LINE,
      mostOrders: 2,
      trades: [trade(2, 2)],
    })
    expect(two).toEqual(Array.from({ length: BET_PARTS }, () => 1))
  })

  it("says how far a round can fall: every order a dollar, its line and the fees", () => {
    expect(leastOfRound(0, 1)).toBe(1.05 * DOLLAR)
    expect(leastOfRound(LINE, 3)).toBe(3 * 1.07 * DOLLAR)
  })

  it("takes a round that fell as far as it can, and stakes half on it at most", () => {
    const least = leastOfRound(LINE, 1)
    const worst = evidenceOfRound({
      line: LINE,
      mostOrders: 1,
      trades: [{ pnl: LINE * CONTRACT - least, qty: CONTRACT }],
    })
    expect(worst).toEqual(BET_FRACTIONS.map((fraction) => 1 - fraction))
  })

  it("ends the test for a round that fell further than it can", () => {
    const least = leastOfRound(LINE, 1)
    expect(
      evidenceOfRound({
        line: LINE,
        mostOrders: 1,
        trades: [{ pnl: LINE * CONTRACT - least - 1, qty: CONTRACT }],
      })
    ).toBe("below_least")
  })

  it("ends the test for a round with more contracts than its orders allow", () => {
    const three = [trade(40), trade(40), trade(40)]
    expect(evidenceOfRound({ line: 0, mostOrders: 2, trades: three })).toBe(
      "more_contracts"
    )
    expect(
      evidenceOfRound({ line: 0, mostOrders: 2, trades: [trade(40, 3)] })
    ).toBe("more_contracts")
    expect(
      evidenceOfRound({ line: 0, mostOrders: 3, trades: three })
    ).toHaveLength(BET_PARTS)
  })

  it.each([
    ["no number for what it made", { pnl: Number.NaN, qty: CONTRACT }],
    ["an endless loss", { pnl: Number.NEGATIVE_INFINITY, qty: CONTRACT }],
    ["no contract", { pnl: 0, qty: 0 }],
    ["no number of contracts", { pnl: 0, qty: Number.NaN }],
  ])("ends the test for a trade with %s", (_, broken) => {
    expect(
      evidenceOfRound({ line: 0, mostOrders: 4, trades: [trade(10), broken] })
    ).toBe("no_number")
  })

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "says nothing for a round that could hold %s orders",
    (mostOrders) => {
      expect(
        evidenceOfRound({ line: 0, mostOrders, trades: [trade(10)] })
      ).toBeNull()
    }
  )
})

describe("one moment of the judge", () => {
  it("gives each candidate its own round and leaves the others as they were", () => {
    const judged = [candidate(1), candidate(2), candidate(3)]
    const next = judgeMoment(
      judged,
      [round(2, [trade(30)])],
      CLOSE,
      ACCEPTED,
      NO_REPEATS
    )

    expect(next[0]).toBe(judged[0])
    expect(next[2]).toBe(judged[2])
    expect(next[1]?.last).toBe(CLOSE)
    expect(next[1]?.test.seen).toBe(1)
    expect(next[1]?.test.parts).toEqual(
      earnEvidence(30 * CENT * CONTRACT, leastOfRound(0, 1))
    )
    expect(judged[1]?.test.seen).toBe(0)
  })

  it("multiplies the rounds of a candidate up, one moment after the other", () => {
    let judged = [candidate(1)]
    for (let at = 1; at <= 3; at++)
      judged = judgeMoment(
        judged,
        [round(1, [trade(30)])],
        ENTRY + at * 15 * MINUTE,
        ACCEPTED,
        NO_REPEATS
      )
    const once = 1 + (30 * CENT * CONTRACT) / leastOfRound(0, 1) / 2
    expect(judged[0]?.test.seen).toBe(3)
    expect(judged[0]?.test.parts[0]).toBeCloseTo(once ** 3, 12)
    expect(judged[0]?.last).toBe(ENTRY + 45 * MINUTE)
  })

  it("ends a test with the round that broke a limit, and keeps what it had", () => {
    const before = candidate(1, { test: testWith(3), last: ENTRY })
    const [stopped] = judgeMoment(
      [before],
      [round(1, [trade(40), trade(40)])],
      CLOSE,
      ACCEPTED,
      NO_REPEATS
    )
    expect(stopped?.stopped).toEqual({ ts: CLOSE, why: "more_contracts" })
    expect(stopped?.test).toBe(before.test)
    expect(stopped?.last).toBe(CLOSE)

    const [later] = judgeMoment(
      stopped ? [stopped] : [],
      [round(1, [trade(99)])],
      CLOSE + 15 * MINUTE,
      ACCEPTED,
      NO_REPEATS
    )
    expect(later).toBe(stopped)
  })

  it("never lets a candidate earn its place once its test has ended", () => {
    const rich = candidate(1, { test: testAt(1e9) })
    expect(
      judgeMoment([rich], even(1), CLOSE, ACCEPTED, NO_REPEATS)[0]?.earned
    ).not.toBeNull()

    const stopped = { ts: ENTRY, why: "below_least" as const }
    const [after] = judgeMoment(
      [{ ...rich, stopped }],
      even(1),
      CLOSE,
      ACCEPTED,
      NO_REPEATS
    )
    expect(after?.earned).toBeNull()

    // Nor at the moment of the round that ends it.
    const [ending] = judgeMoment(
      [rich],
      [round(1, [trade(40), trade(40)])],
      CLOSE,
      ACCEPTED,
      NO_REPEATS
    )
    expect(ending?.stopped).toEqual({ ts: CLOSE, why: "more_contracts" })
    expect(ending?.earned).toBeNull()
  })

  it("asks a candidate for its place only when a round of its own closed at this moment", () => {
    const bar = candidateBar(1, 0, ACCEPTED)
    const rich = candidate(1, { test: testAt(bar) })
    // No round of its own: a market of it may be open, and its wealth lacks that round.
    expect(judgeMoment([rich], [], CLOSE, ACCEPTED, NO_REPEATS)[0]).toBe(rich)
    expect(
      judgeMoment([rich, candidate(2)], even(2), CLOSE, ACCEPTED, NO_REPEATS)[0]
    ).toBe(rich)
    // Nor with a round that could hold no order: it is no round.
    expect(
      judgeMoment(
        [rich],
        [round(1, [], { mostOrders: 0 })],
        CLOSE,
        ACCEPTED,
        NO_REPEATS
      )[0]
    ).toBe(rich)

    expect(
      judgeMoment([rich], even(1), CLOSE, ACCEPTED, NO_REPEATS)[0]?.earned
    ).toEqual({
      ts: CLOSE,
      found: 0,
      isNew: true,
      wealth: bar,
      bar,
    })
  })

  it("lets a bar that fell between two rounds of a candidate be met at the close of its next round, or not", () => {
    // Enough once one other is found. The second is found at a moment at which the
    // first has no round: a market of the first may be open then, going well or badly.
    const first = candidate(1, {
      test: testWith(candidateBar(1, 1, ACCEPTED) * 1.001),
    })
    const second = candidate(2, { test: testAt(candidateBar(2, 0, ACCEPTED)) })
    const between = judgeMoment(
      [first, second],
      even(2),
      CLOSE,
      ACCEPTED,
      NO_REPEATS
    )
    expect(between[1]?.earned).toMatchObject({ ts: CLOSE, found: 0 })
    expect(between[0]).toBe(first)

    const LATER = CLOSE + 10 * MINUTE
    const kept = judgeMoment(between, even(1), LATER, ACCEPTED, NO_REPEATS)
    expect(kept[0]?.earned).toMatchObject({
      ts: LATER,
      found: 1,
      bar: candidateBar(1, 1, ACCEPTED),
    })

    // The round that was open lost: its wealth is below that bar, and it has no place.
    const lost = judgeMoment(
      between,
      [round(1, [trade(-80)])],
      LATER,
      ACCEPTED,
      NO_REPEATS
    )
    expect(lost[0]?.test.seen).toBe(2)
    expect(lost[0]?.earned).toBeNull()
  })

  it("leaves a candidate alone whose round could hold no order", () => {
    const judged = [candidate(1)]
    const next = judgeMoment(
      judged,
      [round(1, [trade(30)], { mostOrders: 0 })],
      CLOSE,
      ACCEPTED,
      NO_REPEATS
    )
    expect(next[0]).toBe(judged[0])
  })

  it("gives no place to a candidate without evidence, however many others were found", () => {
    // Thirty found: without a floor the bar of the first place would be below 1,
    // and a candidate that never took a round would have its place.
    const others = Array.from({ length: 30 }, (_, at) =>
      candidate(at + 2, {
        earned: { ts: ENTRY, found: at, isNew: true, wealth: 1e6, bar: 1e6 },
      })
    )
    expect(1 / (ACCEPTED * candidateShare(1) * 31)).toBeLessThan(1)
    for (const test of [
      startCandidateTest(BET_PARTS),
      testAt(0.4),
      testAt(1 / ACCEPTED - 0.01),
    ])
      expect(
        judgeMoment(
          [candidate(1, { test }), ...others],
          even(1),
          CLOSE,
          ACCEPTED,
          NO_REPEATS
        )[0]?.earned
      ).toBeNull()
    // What one test alone needs at the accepted share is enough then.
    expect(
      judgeMoment(
        [candidate(1, { test: testAt(1 / ACCEPTED) }), ...others],
        even(1),
        CLOSE,
        ACCEPTED,
        NO_REPEATS
      )[0]?.earned
    ).toEqual({ ts: CLOSE, found: 30, isNew: true, wealth: 10, bar: 10 })
  })

  it("says that a candidate has earned its place at the moment its wealth reaches its bar", () => {
    const bar = candidateBar(1, 0, ACCEPTED)
    const below = candidate(1, { test: testAt(bar * (1 - 1e-12)) })
    expect(
      judgeMoment([below], even(1), CLOSE, ACCEPTED, NO_REPEATS)[0]?.earned
    ).toBeNull()

    const at = candidate(1, { test: testAt(bar) })
    const [earned] = judgeMoment([at], even(1), CLOSE, ACCEPTED, NO_REPEATS)
    expect(earned?.earned).toEqual({
      ts: CLOSE,
      found: 0,
      isNew: true,
      wealth: bar,
      bar,
    })
  })

  it("lowers the bar of a higher place at the moment a lower one is found", () => {
    const first = candidate(1, { test: testAt(candidateBar(1, 0, ACCEPTED)) })
    // Not enough alone, enough once one other is found.
    const second = candidate(2, {
      test: testAt(candidateBar(2, 1, ACCEPTED)),
    })
    expect(
      judgeMoment(
        [candidate(1), second],
        even(1, 2),
        CLOSE,
        ACCEPTED,
        NO_REPEATS
      )[1]?.earned
    ).toBeNull()

    const next = judgeMoment(
      [first, second],
      even(1, 2),
      CLOSE,
      ACCEPTED,
      NO_REPEATS
    )
    expect(next[0]?.earned?.found).toBe(0)
    expect(next[1]?.earned).toMatchObject({ ts: CLOSE, found: 1 })
    expect(next[1]?.earned?.bar).toBe(candidateBar(2, 1, ACCEPTED))
  })

  it("lowers the bar of a lower place too, when a higher one is found after it was asked", () => {
    const first = candidate(1, {
      test: testAt(candidateBar(1, 1, ACCEPTED)),
    })
    const second = candidate(2, {
      test: testAt(candidateBar(2, 0, ACCEPTED)),
    })
    expect(
      judgeMoment(
        [first, candidate(2)],
        even(1, 2),
        CLOSE,
        ACCEPTED,
        NO_REPEATS
      )[0]?.earned
    ).toBeNull()
    const next = judgeMoment(
      [first, second],
      even(1, 2),
      CLOSE,
      ACCEPTED,
      NO_REPEATS
    )
    expect(next[1]?.earned?.found).toBe(0)
    expect(next[0]?.earned).toMatchObject({ ts: CLOSE, found: 1 })
  })

  it("counts those that were found before, whenever that was", () => {
    const earlier = candidate(1, {
      earned: { ts: ENTRY, found: 0, isNew: true, wealth: 30, bar: 27 },
    })
    const now = candidate(2, {
      test: testAt(candidateBar(2, 1, ACCEPTED)),
    })
    expect(
      judgeMoment([candidate(1), now], even(2), CLOSE, ACCEPTED, NO_REPEATS)[1]
        ?.earned
    ).toBeNull()
    const next = judgeMoment(
      [earlier, now],
      even(2),
      CLOSE,
      ACCEPTED,
      NO_REPEATS
    )
    expect(next[1]?.earned?.found).toBe(1)
    expect(findsAmong(next)).toEqual([
      { place: 1, isNew: true },
      { place: 2, isNew: true },
    ])
  })

  it("never takes an earned place back, and goes on with the test", () => {
    const earned = { ts: ENTRY, found: 0, isNew: true, wealth: 30, bar: 27 }
    let judged = [candidate(1, { test: testWith(30), earned })]
    for (let at = 1; at <= 20; at++)
      judged = judgeMoment(
        judged,
        [round(1, [trade(-80)])],
        ENTRY + at * 15 * MINUTE,
        ACCEPTED,
        NO_REPEATS
      )
    expect(judged[0]?.earned).toBe(earned)
    expect(judged[0]?.test.seen).toBe(21)
    // Far below the bar of 27 that it once reached.
    expect(candidateWealth(judged[0]?.test ?? testWith(30))).toBeLessThan(15)
  })

  it("keeps the place of a candidate whose test a later round ends, because the bars of the others went by it", () => {
    const earned = { ts: ENTRY, found: 0, isNew: true, wealth: 30, bar: 27 }
    const first = candidate(1, { test: testWith(30), earned })
    const second = candidate(2, { test: testAt(candidateBar(2, 1, ACCEPTED)) })
    const next = judgeMoment(
      [first, second],
      [round(1, [trade(40), trade(40)]), round(2, [])],
      CLOSE,
      ACCEPTED,
      NO_REPEATS
    )
    expect(next[0]).toEqual({
      ...first,
      last: CLOSE,
      stopped: { ts: CLOSE, why: "more_contracts" },
    })
    expect(next[1]?.earned).toMatchObject({ ts: CLOSE, found: 1 })
  })

  it("finds nobody with an owner's number that is none", () => {
    const rich = candidate(1, { test: testAt(1e12) })
    expect(
      judgeMoment([rich], even(1), CLOSE, ACCEPTED, NO_REPEATS)[0]?.earned
    ).not.toBeNull()
    for (const accepted of [0, 1, -0.1, Number.NaN])
      expect(
        judgeMoment([rich], even(1), CLOSE, accepted, NO_REPEATS)[0]?.earned
      ).toBeNull()
  })

  it("comes to the same answer from the same rounds, and changes nothing it was given", () => {
    const judged = Object.freeze([
      Object.freeze(candidate(1, { test: testWith(26) })),
      Object.freeze(candidate(2)),
    ])
    const rounds = [round(1, [trade(60)]), round(2, [trade(-20)])]
    const once = judgeMoment(judged, rounds, CLOSE, ACCEPTED, NO_REPEATS)
    const twice = judgeMoment(judged, rounds, CLOSE, ACCEPTED, NO_REPEATS)
    expect(twice).toEqual(once)
    expect(JSON.parse(JSON.stringify(once))).toEqual(once)
  })
})

describe("one idea in other words", () => {
  const idea = (
    signal: CandidateIdea["signal"],
    ...series: string[]
  ): CandidateIdea => ({ signal, series })

  it("is the same kind of signal on a series that both name", () => {
    const one = idea("edge", "ETH", "SOL")
    expect(isSameIdea(one, one)).toBe(true)
    expect(isSameIdea(one, idea("edge", "SOL", "XRP"))).toBe(true)
    expect(isSameIdea(idea("edge", "SOL", "XRP"), one)).toBe(true)
    // The same signal somewhere else, and another signal on the same series.
    expect(isSameIdea(one, idea("edge", "XRP"))).toBe(false)
    expect(isSameIdea(one, idea("leader", "ETH", "SOL"))).toBe(false)
  })

  it("is told by place, and a place that nobody knows is no new idea", () => {
    const isRepeat = repeatsAmong([
      { place: 1, ...idea("edge", "ETH") },
      { place: 2, ...idea("edge", "ETH", "SOL") },
      { place: 3, ...idea("leader", "ETH") },
    ])
    expect(isRepeat(1, 2)).toBe(true)
    expect(isRepeat(2, 1)).toBe(true)
    expect(isRepeat(1, 3)).toBe(false)
    expect(isRepeat(1, 4)).toBe(true)
    expect(isRepeat(4, 1)).toBe(true)
  })

  it("counts the ideas before a candidate, without the one that it repeats", () => {
    const isRepeat = repeatsAmong([
      { place: 1, ...idea("edge", "ETH") },
      { place: 2, ...idea("leader", "ETH") },
      { place: 3, ...idea("edge", "ETH", "SOL") },
      { place: 4, ...idea("edge", "SOL") },
      { place: 5, ...idea("always", "ETH") },
    ])
    const before = (
      place: number,
      ...finds: [place: number, isNew: boolean][]
    ) =>
      ideasFoundBefore(
        place,
        finds.map(([at, isNew]) => ({ place: at, isNew })),
        isRepeat
      )
    expect(before(5)).toEqual({ found: 0, isNew: true })
    expect(before(5, [1, true], [2, true])).toEqual({ found: 2, isNew: true })
    // A find that was a repeat itself counts for nobody.
    expect(before(5, [1, true], [3, false])).toEqual({ found: 1, isNew: true })
    // Its own idea has a place: that one leaves it no room.
    expect(before(3, [1, true])).toEqual({ found: 0, isNew: false })
    expect(before(3, [1, true], [2, true])).toEqual({ found: 1, isNew: false })
    // Also when the only one that it repeats was a repeat of another.
    expect(before(4, [1, true], [3, false])).toEqual({
      found: 0,
      isNew: false,
    })
  })

  it("lets a rule that is entered nine times lower the bar of the others once", () => {
    const copies = Array.from({ length: 9 }, (_, at) =>
      candidate(at + 1, { test: testAt(1e6) })
    )
    const isRepeat: IsRepeat = (place, other) => place < 10 && other < 10
    // Enough if each copy counted: a tenth of what it needs alone.
    const other = candidate(10, { test: testAt(candidateBar(10, 9, ACCEPTED)) })
    const judged = [...copies, other]
    const all = judged.map(({ place }) => place)
    const next = judgeMoment(judged, even(...all), CLOSE, ACCEPTED, isRepeat)
    expect(next[9]?.earned).toBeNull()
    expect(
      judgeMoment(judged, even(...all), CLOSE, ACCEPTED, NO_REPEATS)[9]?.earned
    ).toMatchObject({ found: 9, isNew: true })

    // Each copy had to reach the bar of its place by itself.
    expect(next.slice(0, 9).map(({ earned }) => earned)).toEqual(
      copies.map(({ place }) => ({
        ts: CLOSE,
        found: 0,
        isNew: place === 1,
        wealth: 1e6,
        bar: candidateBar(place, 0, ACCEPTED),
      }))
    )
    // The other one needs what it needs after one idea, and then it is the second.
    const enough = candidate(10, {
      test: testAt(candidateBar(10, 1, ACCEPTED)),
    })
    const later = judgeMoment(
      [...next.slice(0, 9), enough],
      even(10),
      CLOSE + 15 * MINUTE,
      ACCEPTED,
      isRepeat
    )
    expect(later[9]?.earned).toMatchObject({ found: 1, isNew: true })
  })

  it("lets a copy that is found first be the new one", () => {
    const isRepeat: IsRepeat = () => true
    const [first, second] = [
      candidate(1),
      candidate(2, { test: testAt(candidateBar(2, 0, ACCEPTED)) }),
    ]
    const next = judgeMoment(
      [first, second],
      even(1, 2),
      CLOSE,
      ACCEPTED,
      isRepeat
    )
    expect(next[0]?.earned).toBeNull()
    expect(next[1]?.earned).toMatchObject({ found: 0, isNew: true })
    // The first one, once it has its own bar, is the repeat.
    const later = judgeMoment(
      [
        candidate(1, { test: testAt(candidateBar(1, 0, ACCEPTED)) }),
        next[1] ?? second,
      ],
      even(1),
      CLOSE + 15 * MINUTE,
      ACCEPTED,
      isRepeat
    )
    expect(later[0]?.earned).toMatchObject({ found: 0, isNew: false })
    expect(findsAmong(later)).toEqual([
      { place: 1, isNew: false },
      { place: 2, isNew: true },
    ])
  })
})

describe("how far a candidate is on its way to its place", () => {
  it("is counted in doublings of its wealth, up to the bar that it has now", () => {
    const one = candidate(2, { test: testWith(5) })
    expect(wayToItsPlace(one, 0, ACCEPTED)).toBe(
      Math.log(5) / Math.log(candidateBar(2, 0, ACCEPTED))
    )
    // Another candidate was found: the bar is lower, so it is further on its way.
    expect(wayToItsPlace(one, 3, ACCEPTED)).toBe(
      Math.log(5) / Math.log(candidateBar(2, 3, ACCEPTED))
    )
    expect(wayToItsPlace(one, 3, ACCEPTED)).toBeGreaterThan(
      wayToItsPlace(one, 0, ACCEPTED) ?? Infinity
    )
    // Halfway: the wealth has to double as often again.
    const bar = candidateBar(1, 0, ACCEPTED)
    expect(
      wayToItsPlace(
        candidate(1, { test: testWith(Math.sqrt(bar)) }),
        0,
        ACCEPTED
      )
    ).toBeCloseTo(0.5, 12)
  })

  it("is no way at all without evidence for the rule, and the whole way at its bar", () => {
    expect(wayToItsPlace(candidate(1), 0, ACCEPTED)).toBe(0)
    expect(
      wayToItsPlace(candidate(1, { test: testWith(0.2) }), 0, ACCEPTED)
    ).toBe(0)
    expect(
      wayToItsPlace(candidate(1, { test: testWith(0) }), 0, ACCEPTED)
    ).toBe(0)
    const bar = candidateBar(3, 1, ACCEPTED)
    expect(
      wayToItsPlace(candidate(3, { test: testAt(bar) }), 1, ACCEPTED)
    ).toBe(1)
    expect(
      wayToItsPlace(candidate(3, { test: testAt(bar * 40) }), 1, ACCEPTED)
    ).toBe(1)
    const short = wayToItsPlace(
      candidate(3, { test: testAt(bar * 0.99) }),
      1,
      ACCEPTED
    )
    expect(short).toBeLessThan(1)
    expect(short).toBeGreaterThan(0.99)
  })

  it("is the whole way for a candidate that has earned its place, whatever it made since", () => {
    const one = candidate(1, {
      test: testWith(0.5),
      earned: { ts: ENTRY, found: 2, isNew: true, wealth: 30, bar: 9 },
    })
    expect(wayToItsPlace(one, 7, ACCEPTED)).toBe(1)
    const stopped = { ts: ENTRY, why: "below_least" } as const
    expect(wayToItsPlace({ ...one, stopped }, 7, ACCEPTED)).toBe(1)
  })

  it("is no number for a test that ended before it had earned its place, however low its bar falls", () => {
    const one = candidate(1, {
      test: testWith(20),
      stopped: { ts: ENTRY, why: "below_least" },
    })
    for (const found of [0, 1, 40])
      expect(wayToItsPlace(one, found, ACCEPTED)).toBeNull()
  })

  it("is no way for a place or an accepted share that is none, and never something that is no number", () => {
    const rich = {
      test: testWith(Number.MAX_VALUE),
      earned: null,
      stopped: null,
    }
    expect(wayToItsPlace({ ...rich, place: 0 }, 0, ACCEPTED)).toBe(0)
    expect(wayToItsPlace({ ...rich, place: 1 }, 0, 0)).toBe(0)
    expect(wayToItsPlace({ ...rich, place: 1 }, 0, Number.NaN)).toBe(0)
    expect(wayToItsPlace({ ...rich, place: 1 }, -1, ACCEPTED)).toBe(0)
  })
})

describe("the day on which a candidate is dropped", () => {
  const DROPS = candidateDropsAt(ENTRY)

  it("is the first midnight UTC that leaves it its whole time", () => {
    // Its markets count from noon on 4 January 2027.
    expect(DROPS).toBe(Date.UTC(2028, 0, 5))
    const midnight = Date.UTC(2027, 0, 18)
    expect(candidateDropsAt(midnight)).toBe(Date.UTC(2028, 0, 18))
    expect(candidateDropsAt(midnight + 1)).toBe(Date.UTC(2028, 0, 19))
  })

  it("ends the test of one without a place on that day and not before, and keeps its numbers", () => {
    const one = candidate(1, { last: CLOSE, test: testWith(6) })
    expect(dropOverdue([one], DROPS - 1, () => DROPS)).toEqual([one])
    expect(dropOverdue([one], DROPS, () => DROPS)).toEqual([
      { ...one, stopped: { ts: DROPS, why: "time_over" } },
    ])
  })

  it("leaves alone who has earned a place, who was ended before and who still has time", () => {
    const earned = candidate(1, {
      earned: { ts: CLOSE, found: 0, isNew: true, wealth: 31, bar: 27 },
    })
    const ended = candidate(2, { stopped: { ts: CLOSE, why: "below_least" } })
    const all = [earned, ended, candidate(3)]
    const dropsAt = (place: number): number => (place === 3 ? DROPS + 1 : DROPS)
    expect(dropOverdue(all, DROPS, dropsAt)).toEqual(all)
  })

  it("lets the dropped one take no round and earn no place, and moves no other's bar", () => {
    const others = [candidate(2), candidate(3)]
    const [dropped, ...rest] = dropOverdue(
      [candidate(1, { test: testWith(1e6) }), ...others],
      DROPS,
      (place) => (place === 1 ? DROPS : Infinity)
    )
    if (!dropped) throw new Error("The candidate is gone.")
    expect(rest).toEqual(others)
    expect(countsInRound(dropped, DROPS)).toBe(false)
    const after = judgeMoment(
      [dropped, ...rest],
      even(1, 2, 3),
      DROPS + 15 * MINUTE,
      ACCEPTED,
      NO_REPEATS
    )
    expect(after[0]).toEqual(dropped)
    expect(findsAmong(after)).toEqual([])
  })
})

describe("the tests as the second witness of the list", () => {
  const entries = [entryAt(1), entryAt(2), entryAt(3)]
  const judged = entries.map((entry) => startJudgedCandidate(entry, null))

  it("fit the list they were kept for, also when the list has grown since", () => {
    expect(judgedListProblem(entries, judged)).toBeNull()
    expect(judgedListProblem(entries, judged.slice(0, 1))).toBeNull()
    expect(judgedListProblem(entries, [])).toBeNull()
    expect(judgedListProblem([], [])).toBeNull()
  })

  it("name the place when the list was cut short", () => {
    expect(judgedListProblem(entries.slice(0, 2), judged)).toMatch(/place 3\b/)
  })

  it("name the place when an entry was exchanged", () => {
    const other = [entries[0], { ...entryAt(2), hash: "another" }, entries[2]]
    expect(
      judgedListProblem(
        other.flatMap((entry) => (entry ? [entry] : [])),
        judged
      )
    ).toMatch(/place 2\b/)
  })

  it("name the place when a test counts from before its entry was written down", () => {
    const from = (ts: number) =>
      judged.map((one) => (one.place === 2 ? { ...one, from: ts } : one))
    expect(judgedListProblem(entries, from(ENTRY))).toBeNull()
    expect(judgedListProblem(entries, from(ENTRY - 1))).toMatch(
      /place 2 counts markets that opened before its entry/
    )
  })

  it("name the place when the tests are out of order", () => {
    const swapped = [judged[1], judged[0]].flatMap((one) => (one ? [one] : []))
    expect(judgedListProblem(entries, swapped)).toMatch(/place 1\b/)
  })
})

describe("a search among rules that share every result, judged moment by moment", () => {
  // Every candidate buys the same contract for 81 cents with the fee, in every round,
  // and one draw decides them all. 25 win 81 times in 100: they earn nothing. Five win
  // 86 times in 100: five cents a contract.
  const WITH_AN_EDGE = [3, 9, 15, 21, 27]
  const MANY = 30
  const ROUNDS = 3_000
  const RUNS = 20
  const PAID = 81

  it("finds those with an edge and almost none of the others", () => {
    const random = createRandom(20270104)
    let falseShare = 0
    let trueFound = 0
    for (let run = 0; run < RUNS; run++) {
      let judged = Array.from({ length: MANY }, (_, at) => candidate(at + 1))
      for (let at = 1; at <= ROUNDS; at++) {
        const draw = random.uniform()
        judged = judgeMoment(
          judged,
          judged.map(({ place }) =>
            round(place, [
              trade(
                (draw < (WITH_AN_EDGE.includes(place) ? 0.86 : 0.81)
                  ? 100
                  : 0) - PAID
              ),
            ])
          ),
          ENTRY + at * 15 * MINUTE,
          ACCEPTED,
          NO_REPEATS
        )
      }
      const found = judged.filter(({ earned }) => earned !== null)
      const wrong = found.filter(({ place }) => !WITH_AN_EDGE.includes(place))
      falseShare += wrong.length / Math.max(found.length, 1)
      trueFound += found.length - wrong.length
      // Each one was found with the count of those before it, in the order of time.
      const inOrder = [...found].sort(
        (a, b) => (a.earned?.found ?? 0) - (b.earned?.found ?? 0)
      )
      inOrder.forEach(({ earned }, before) => {
        expect(earned?.found).toBe(before)
      })
      for (let at = 1; at < inOrder.length; at++)
        expect(inOrder[at]?.earned?.ts ?? 0).toBeGreaterThanOrEqual(
          inOrder[at - 1]?.earned?.ts ?? 0
        )
    }
    expect(falseShare / RUNS).toBeLessThanOrEqual(ACCEPTED)
    expect(trueFound / (RUNS * WITH_AN_EDGE.length)).toBeGreaterThan(0.9)
  })
})
