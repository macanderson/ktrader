import { describe, expect, it } from "vitest"

import { signalCosts } from "../bot"
import type { SignalCost, SignalLine } from "../bot"
import type { Ending, Side } from "../market"
import { feeOnFill, STANDARD_FEES } from "../risk/account"
import { ABOVE_98 } from "../rules/above-98"
import { FAVORITES } from "../rules/favorites"
import { IDEAS } from "../rules/ideas"
import { LADDER_ABOVE_98 } from "../rules/ladder-above-98"
import { PATIENT_FAVORITE } from "../rules/learned-odds"
import { createRandom } from "../testing/random"
import { PRICE_ONE } from "../units"
import { eDetectorLevel, runLengthFor } from "./e-detector"
import {
  BET_FRACTIONS,
  BET_PARTS,
  oddsEvidence,
  shortfallEvidence,
} from "./evidence"
import {
  addRound,
  hasSign,
  readRound,
  RESULT_SIGN_SAYS,
  resultSignPlan,
  soonest,
  startResultSign,
} from "./result-sign"
import type { ResultSign, ResultSignPlan, RoundSignal } from "./result-sign"

const QUARTER = 15 * 60_000
const CLOSE = Date.UTC(2027, 0, 4, 12)
const PLAN: ResultSignPlan = { orders: 2, odds: "blended" }

/** A signal at the prices 69¢ and 71¢ with 74% by the learned odds. */
const signal = (
  line: Partial<RoundSignal["line"]> = {},
  bought:
    | (Pick<SignalCost, "paid" | "paidWithFee"> & { rounding?: number })
    | null = { paid: 7_100, paidWithFee: 7_250 }
): RoundSignal => ({
  line: {
    kind: "signal",
    ts: CLOSE - 5 * 60_000,
    runId: "r1",
    ticker: "KXETH15M-A",
    closeTs: CLOSE,
    side: "yes",
    reason: "",
    quote: { ts: 0, bid: 6_900, bidQty: 1, ask: 7_100, askQty: 1 },
    book: null,
    model: 0.8,
    blended: 0.74,
    index: null,
    order: null,
    refused: null,
    ...line,
  },
  cost: bought && {
    seq: 1,
    ts: 0,
    ticker: "KXETH15M-A",
    side: line.side ?? "yes",
    quoted: 7_100,
    filledQty: 100,
    rounding: 0,
    after: { 60000: null, 180000: null, 300000: null },
    after3m: "not_seen",
    gain3m: null,
    ...bought,
  },
})
const ended = (ending: Ending, ticker = "KXETH15M-A") =>
  new Map<string, Ending>([[ticker, ending]])

const halves = (evidence: readonly number[] | null | undefined): number[] =>
  (evidence ?? []).map((one) => 1 + (one - 1) / 2)

describe("what the signs read of a rule", () => {
  it("is the learned odds that the rule trades on, never the model's own, and as many orders as it buys on a market", () => {
    expect(resultSignPlan(FAVORITES)).toEqual({ orders: 13, odds: "blended" })
    expect(resultSignPlan(ABOVE_98)).toEqual({ orders: 1, odds: null })
    expect(resultSignPlan(LADDER_ABOVE_98)).toEqual({
      orders: 1,
      odds: null,
    })
  })

  it("leaves out a sign that the rule cannot have", () => {
    // It buys whoever leads, by no odds of ours.
    const leader = resultSignPlan(PATIENT_FAVORITE)
    expect([hasSign(leader, "results"), hasSign(leader, "odds")]).toEqual([
      true,
      false,
    ])
    // It sells before the result.
    expect(hasSign(resultSignPlan(IDEAS["snap-back"]), "results")).toBe(false)
    const round = [signal()]
    expect(readRound("odds", leader, round, ended("yes"))).toBeNull()
    expect(
      readRound("results", { ...PLAN, orders: null }, round, ended("yes"))
    ).toBeNull()
  })
})

describe("what a round gives the sign on results", () => {
  const read = (signals: RoundSignal[], endings = ended("yes")) =>
    readRound("results", PLAN, signals, endings)

  it("is what each order made after its fee, with an empty place for an order that did not come", () => {
    expect(read([signal()])?.evidence).toEqual(
      halves(shortfallEvidence(0.275, 0.29))
    )
    expect(read([signal()], ended("no"))?.evidence).toEqual(
      halves(shortfallEvidence(-0.725, 0.29))
    )
    // NO at 31¢ of a market that paid 40¢ on YES brought 60¢.
    const no = signal({ side: "no" }, { paid: 3_100, paidWithFee: 3_200 })
    const [first] = read([no], ended(4_000))?.evidence ?? []
    expect(first).toBeCloseTo(
      halves(shortfallEvidence(0.28, 0.69))[0] ?? Number.NaN,
      12
    )
  })

  it("says of an alarm before it what all its orders made, also those without a place", () => {
    const other = signal({ ticker: "KXETH15M-B", side: "no" })
    const open = signal({ ticker: "KXETH15M-C" })
    const round = [signal(), other, signal(), open]
    const endings = new Map<string, Ending>([
      ["KXETH15M-A", "yes"],
      ["KXETH15M-B", "yes"],
    ])
    const judged = read(round, endings)?.judged
    expect(judged).toMatchObject({ count: 3, weight: 3 })
    expect(judged?.sum).toBeCloseTo(0.275 - 0.725 + 0.275, 12)
    const ten = { ...signal() }
    if (ten.cost) ten.cost = { ...ten.cost, filledQty: 1_000 }
    expect(read([ten])?.judged).toMatchObject({ count: 1, weight: 10 })
    expect(read([ten])?.judged?.sum).toBeCloseTo(2.75, 12)
    expect(read([signal()], new Map())?.judged).toBeNull()
  })

  it("leaves out what rounding took, in the evidence and in the cost", () => {
    const small = signal({}, { paid: 7_100, paidWithFee: 7_300, rounding: 50 })
    expect(read([small])).toEqual(read([signal()]))
  })

  it("never lies above the largest surplus that it names, whatever the fill and its rounding", () => {
    // Up to that limit a bet keeps at least one less its stake. The promise of the run length
    // rests on the limit being true (`shortfallEvidence`), so 1e-9 is room for doubles only.
    const leastKept = BET_FRACTIONS.map((fraction) => 1 - fraction - 1e-9)
    const outside: string[] = []
    let atTheLimit = 0
    for (const side of ["yes", "no"] as const)
      for (const maker of [true, false])
        for (const qty of [1, 37, 100, 1_234])
          for (let price = 100; price < PRICE_ONE; price += 100) {
            const book = side === "yes" ? "bid" : "ask"
            const usual = feeOnFill(
              book,
              price,
              qty,
              STANDARD_FEES,
              maker ? "maker" : "taker"
            )
            // Kalshi can round more away, and gives it back with a later fill.
            for (const fee of [usual - 101, usual, usual + 101]) {
              const { line } = signal({
                side,
                order: {
                  clientId: "a",
                  book,
                  price,
                  qty,
                  expiresTs: null,
                },
              })
              const fill: SignalLine = {
                kind: "fill",
                ts: 0,
                signal: 1,
                clientId: "a",
                price,
                qty,
                fee,
                maker,
                fillTs: 0,
              }
              const [cost = null] = signalCosts([
                { seq: 1, prev: "", hash: "", line },
                { seq: 2, prev: "", hash: "", line: fill },
              ])
              const evidence =
                readRound(
                  "results",
                  { orders: 1, odds: null },
                  [{ line, cost }],
                  ended(side)
                )?.evidence ?? []
              const [largest = Number.NaN] = evidence
              if (Math.abs(largest - 0.5) < 1e-9) atTheLimit++
              if (
                evidence.length !== BET_PARTS ||
                evidence.some((one, part) => one < (leastKept[part] ?? 1))
              )
                outside.push(`${side} ${price} x${qty} fee ${fee}: ${largest}`)
            }
          }
    expect(outside).toEqual([])
    // The limit is reached, so a smaller one would not do either.
    expect(atTheLimit).toBeGreaterThan(0)
  })

  it("takes the first orders that bought something when there are more than places", () => {
    const cheap = signal({}, { paid: 5_000, paidWithFee: 5_000 })
    const refused = signal({}, null)
    const empty = signal({}, { paid: null, paidWithFee: null })
    expect(read([refused, signal(), empty, signal(), cheap])?.evidence).toEqual(
      read([signal(), signal()])?.evidence
    )
  })

  it("is nothing where no order bought anything, and refused without a result", () => {
    expect(read([signal({}, null)])).toBeNull()
    expect(read([signal()], new Map())?.evidence).toBeNull()
  })

  it("measures how far the cost lay above the middle price, for the side that was bought", () => {
    const [drop, spread] = read([signal()])?.measure ?? []
    expect(drop).toBeCloseTo(0.025, 12)
    expect(spread).toBeCloseTo(Math.sqrt(0.7 * 0.3), 12)
    const no = signal({ side: "no" }, { paid: 3_100, paidWithFee: 3_200 })
    expect(read([no])?.measure?.[0]).toBeCloseTo(0.02, 12)
    // Without a price on one side there is no middle.
    const quote = { ts: 0, bid: null, bidQty: 0, ask: 7_100, askQty: 1 }
    expect(read([signal({ quote })])?.measure).toBeNull()
  })
})

describe("what a round gives the sign on our odds", () => {
  const read = (signals: RoundSignal[], endings = ended("yes")) =>
    readRound("odds", { ...PLAN, odds: "blended" }, signals, endings)

  it("is the odds that the rule trades on against the middle price, whether the order went out or not", () => {
    expect(read([signal({}, null)])).toEqual({
      evidence: oddsEvidence(0.74, 0.7, true),
      measure: [0.74, 0.7],
      judged: {
        count: 1,
        sum: (0.74 - 0.7) * (0.74 - 1),
        weight: (0.74 - 0.7) ** 2,
      },
    })
    expect(read([signal()], ended("no"))?.evidence).toEqual(
      oddsEvidence(0.74, 0.7, false)
    )
  })

  it("is the first signal that has both prices and odds, and no later one", () => {
    const bare = signal({ blended: null })
    const later = signal({ blended: 0.9 })
    expect(read([bare, signal(), later])).toEqual(read([signal()]))
  })

  it("is refused without odds, without a result, and when the market was settled in between", () => {
    expect(read([signal({ blended: null })])).toEqual({
      evidence: null,
      measure: null,
      judged: null,
    })
    for (const endings of [new Map<string, Ending>(), ended(4_000)])
      expect(read([signal()], endings)).toMatchObject({
        evidence: null,
        judged: null,
      })
  })
})

describe("one round after another", () => {
  const LOUD = oddsEvidence(0.99, 0.01, false)

  it("takes a round once, and none from before its last one", () => {
    const first = addRound(startResultSign(), CLOSE, LOUD, 1e9)?.sign
    if (!first) throw new Error("the round was not taken")
    expect(first).toMatchObject({ lastTs: CLOSE, counted: 1, refused: 0 })
    expect(addRound(first, CLOSE, LOUD, 1e9)).toBeNull()
    expect(addRound(first, CLOSE - QUARTER, LOUD, 1e9)).toBeNull()
  })

  it("counts a round that cannot be used and moves no level", () => {
    const first = addRound(startResultSign(), CLOSE, LOUD, 1e9)?.sign
    if (!first) throw new Error("the round was not taken")
    const next = addRound(first, CLOSE + QUARTER, null, 1e9)?.sign
    expect(next).toMatchObject({ counted: 1, refused: 1 })
    expect(next?.detector.levels).toEqual(first.detector.levels)
    // Also not when the owner has changed the number since, and the level is above the new line.
    expect(addRound(first, CLOSE + QUARTER, null, 1.01)?.alarm).toBe(false)
  })

  it("says once that it is in doubt, rings at its run length and starts again at zero", () => {
    let sign = startResultSign()
    const heard: string[] = []
    for (let round = 0; round < 40 && !heard.includes("faded"); round++) {
      const taken = addRound(
        sign,
        CLOSE + round * QUARTER,
        oddsEvidence(0.9, 0.5, false),
        1e6
      )
      if (!taken) throw new Error("the round was not taken")
      if (taken.doubt) heard.push("doubt")
      if (taken.alarm) {
        heard.push("faded")
        expect(taken.share).toBe(1)
      }
      sign = taken.sign
    }
    expect(heard).toEqual(["doubt", "faded"])
    expect(sign.alarms).toBe(1)
    expect(eDetectorLevel(sign.detector)).toBe(0)
  })
})

/** Rounds of a rule that pays 71¢ and 1.5¢ of fee where our odds say `ours`, while the truth is `truth`. */
const lived = (truth: number, rounds: number, seed: number, ours = 0.74) => {
  const random = createRandom(seed)
  const runLength = runLengthFor(QUARTER, 6)
  const signs: Record<"results" | "odds", ResultSign> = {
    results: startResultSign(),
    odds: startResultSign(),
  }
  for (let round = 0; round < rounds; round++) {
    const side: Side = "yes"
    const ending = ended(random.uniform() < truth ? "yes" : "no")
    for (const name of ["results", "odds"] as const) {
      const read = readRound(
        name,
        { orders: 1, odds: "blended" },
        [signal({ side, blended: ours })],
        ending
      )
      const taken = addRound(
        signs[name],
        CLOSE + round * QUARTER,
        read?.evidence ?? null,
        runLength
      )
      if (taken) signs[name] = taken.sign
    }
  }
  return signs
}

describe("a made-up strategy", () => {
  it("rings neither sign while it keeps its edge", () => {
    for (const seed of [1, 2, 3]) {
      const { results, odds } = lived(0.74, 20_000, seed)
      expect([results.alarms, odds.alarms]).toEqual([0, 0])
    }
  })

  it("rings both once something has broken", () => {
    for (const seed of [1, 2, 3]) {
      const { results, odds } = lived(0.55, 1_500, seed)
      expect(results.alarms).toBeGreaterThan(0)
      expect(odds.alarms).toBeGreaterThan(0)
    }
  })

  it("rings on its odds also while they are better than the price and its orders earn, and says so", () => {
    // The truth, 76%, is 4 points from our odds and 6 from the middle price. A contract costs 72.5¢.
    for (const seed of [1, 2, 3]) {
      const { results, odds } = lived(0.76, 20_000, seed, 0.8)
      expect(odds.alarms).toBeGreaterThan(0)
      expect(results.alarms).toBe(0)
    }
    expect(RESULT_SIGN_SAYS.odds).toMatch(
      /part of the way .*odds can still be the better ones.*orders can still earn/
    )
  })

  it("does not ring on the smallest orders, whose fee is nearly all rounding", () => {
    // A hundredth of a contract at 99¢ takes a cent for each contract from the balance, where the fee is 0.07¢.
    const { line } = signal({
      quote: { ts: 0, bid: 9_800, bidQty: 1, ask: 9_900, askQty: 1 },
      order: {
        clientId: "a",
        book: "bid",
        price: 9_900,
        qty: 1,
        expiresTs: null,
      },
    })
    const fill: SignalLine = {
      kind: "fill",
      ts: 0,
      signal: 1,
      clientId: "a",
      price: 9_900,
      qty: 1,
      fee: feeOnFill("bid", 9_900, 1, STANDARD_FEES, "taker"),
      maker: false,
      fillTs: 0,
    }
    const [cost = null] = signalCosts([
      { seq: 1, prev: "", hash: "", line },
      { seq: 2, prev: "", hash: "", line: fill },
    ])
    expect(cost?.paidWithFee).toBe(PRICE_ONE)
    const HOUR = 4 * QUARTER
    for (const seed of [1, 2, 3]) {
      const random = createRandom(seed)
      let sign = startResultSign()
      for (let round = 0; round < 20_000; round++) {
        const read = readRound(
          "results",
          { orders: 1, odds: null },
          [{ line, cost }],
          ended(random.uniform() < 0.995 ? "yes" : "no")
        )
        const taken = addRound(
          sign,
          CLOSE + round * HOUR,
          read?.evidence ?? null,
          runLengthFor(HOUR, 20)
        )
        if (taken) ({ sign } = taken)
      }
      expect([sign.counted, sign.alarms]).toEqual([20_000, 0])
    }
  })

  it("comes to the same signs from the same rounds", () => {
    expect(lived(0.7, 500, 7)).toEqual(lived(0.7, 500, 7))
  })
})

describe("how soon a sign can see that the edge is gone", () => {
  it("is known from the prices and the odds alone", () => {
    const runLength = runLengthFor(QUARTER, 6)
    const odds = soonest("odds", [[0.74, 0.7]], runLength)
    const results = soonest("results", [[0.025, 0.46]], runLength)
    // Ours 4 points from the price, and 2.5¢ of cost above it: thousands of rounds.
    expect(odds).toBeGreaterThan(2_000)
    expect(results).toBeGreaterThan(odds ?? 0)
    expect(soonest("odds", [[0.9, 0.7]], runLength)).toBeLessThan(150)
  })

  it("is unknown without a round, and where the orders cost no more than the middle price", () => {
    expect(soonest("odds", [], 1e5)).toBeNull()
    expect(soonest("odds", [[0.7, 0.7]], 1e5)).toBeNull()
    expect(soonest("results", [[-0.01, 0.46]], 1e5)).toBeNull()
  })
})
