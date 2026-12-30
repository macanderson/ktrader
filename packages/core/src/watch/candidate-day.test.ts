/**
 * Tests of candidate-day.ts. In this order:
 *  1. "what the judge needs of an entry": `candidatePlanOf`.
 *  2. "what a replay of a rule reads": `needsOf` held against the replay itself,
 *     `isLeftOutFor`, `isLeftOutOn`.
 *  3. "the most orders of a round": `mostOrdersOf`.
 *  4. "the ideas of a list": `repeatsOf`.
 *  5. "a day that cannot be judged": `seriesDayProblem`, and what `judgeDay` throws for.
 *  6. "one day of the judge": `judgeDay`, each rule of the file's head by itself.
 *  7. "the sample rules on fair markets, day by day": nothing earns a place by luck.
 */
import { describe, expect, it } from "vitest"

import type { MarketBars } from "../backtest"
import { PARTS } from "../learning/trust"
import type { Trust } from "../learning/trust"
import type { Numbers } from "../pricing/nightly"
import type { Rule } from "../rule"
import { fairMarkets, OPEN, barsFrom, ruleWith } from "../sim/testing"
import { playWindow } from "../strategy/window"
import { SAMPLE_RULES } from "../testing/sample-rules"
import { CENT, CONTRACT } from "../units"
import type { Price } from "../units"
import {
  addToCandidateTest,
  candidateBar,
  candidateWealth,
  startCandidateTest,
} from "./candidate"
import {
  CANDIDATE_SIZE,
  candidatePlanOf,
  isLeftOutFor,
  isLeftOutOn,
  judgeDay,
  mostOrdersOf,
  needsOf,
  repeatsOf,
  seriesDayProblem,
} from "./candidate-day"
import type { CandidatePlan, LeftOutFor, SeriesDay } from "./candidate-day"
import { judgeMoment, startJudgedCandidate } from "./candidate-judge"
import type {
  CandidateRound,
  IsRepeat,
  JudgedCandidate,
} from "./candidate-judge"
import { addCandidate } from "./candidate-list"
import type { CandidateEntry } from "./candidate-list"
import { BET_PARTS } from "./evidence"

const MINUTE = 60_000
const WINDOW = 15 * MINUTE
/** A UTC midnight. */
const MIDNIGHT = Date.UTC(2027, 0, 4)
const ACCEPTED = 0.1

const opensAt = (window: number): number => MIDNIGHT + window * WINDOW
const closesAt = (window: number): number => opensAt(window) + WINDOW

/** The window with this number after midnight, in which YES costs `ask` cents all the time. */
const market = (
  window: number,
  result: "yes" | "no",
  ask = 50,
  changes: Partial<MarketBars> = {}
): MarketBars =>
  barsFrom(
    Array.from({ length: 15 }, () => [ask - 1, ask] as const),
    {
      ticker: `T-${window.toString()}-${ask.toString()}`,
      openTs: opensAt(window),
      result,
      expectedMove: 0.002,
      ...changes,
    }
  )

const noTrust = (): Trust => []
const FULL: Trust = PARTS.map(() => ({ share: 1, error: 0 }))

const day = (
  series: string,
  markets: readonly MarketBars[],
  more: Partial<Omit<SeriesDay, "series" | "markets">> = {}
): SeriesDay => ({
  series,
  lengthMs: WINDOW,
  markets,
  leftOut: [],
  trustIn: noTrust,
  isQuiet: () => false,
  ...more,
})

/** Buys one YES contract at once and holds it to the result. */
const ALWAYS = ruleWith()
/** The same, and stays out around scheduled news. */
const SKIPS_NEWS = ruleWith({ filters: { skipNews: true } })

const plan = (
  place: number,
  changes: Partial<CandidatePlan> = {}
): CandidatePlan => ({
  place,
  bodyHash: "always",
  rule: ALWAYS,
  series: ["ONE"],
  line: 0,
  ...changes,
})

const candidate = (place: number, ts = MIDNIGHT): JudgedCandidate =>
  startJudgedCandidate({ place, hash: `hash-${place.toString()}`, ts }, null)

/** `judgeDay` for a list that holds these plans and no others. */
const judgeList = (
  judged: readonly JudgedCandidate[],
  plans: readonly CandidatePlan[],
  days: readonly SeriesDay[],
  accepted: number
): JudgedCandidate[] =>
  judgeDay(judged, plans, days, accepted, repeatsOf(plans))

/** What a rule trades in these markets, replayed by hand. */
const tradesOf = (
  rule: Rule,
  markets: readonly MarketBars[],
  trust: Trust = [],
  isQuiet?: SeriesDay["isQuiet"]
): CandidateRound["trades"] =>
  markets.flatMap(
    (one) =>
      playWindow(
        one,
        [{ id: "by-hand", rule }],
        () => trust,
        isQuiet
      ).trades.get("by-hand") ?? []
  )

/** The same candidates after these rounds, one close after the other, by the judge itself. */
const byHand = (
  judged: readonly JudgedCandidate[],
  moments: readonly (readonly [close: number, rounds: CandidateRound[]])[],
  isRepeat: IsRepeat = () => false
): JudgedCandidate[] =>
  moments.reduce<JudgedCandidate[]>(
    (so, [close, rounds]) => judgeMoment(so, rounds, close, ACCEPTED, isRepeat),
    [...judged]
  )

const wealthOf = (one: JudgedCandidate | undefined): number =>
  one ? candidateWealth(one.test) : Number.NaN

/** The entry that the list writes down for this rule. Fails the test when it is refused. */
function entryOf(rule: unknown, series: string[] = ["ONE"]): CandidateEntry {
  const added = addCandidate(
    [],
    {
      rule,
      series,
      line: 2 * CENT,
      claim: "It makes more than two cents a contract.",
      by: { kind: "agent", id: "shepherd" },
    },
    MIDNIGHT
  )
  if (!added.ok) throw new Error(added.problem)
  return added.entry
}

describe("what the judge needs of an entry", () => {
  it("is its rule at one contract an order, whatever size it was written with", () => {
    const written = ruleWith({
      maxEntries: 2,
      size: { kind: "contracts", contracts: 7 },
    })
    const entry = entryOf(written, ["TWO", "ONE"])
    expect(candidatePlanOf(entry)).toEqual({
      place: 1,
      bodyHash: entry.bodyHash,
      rule: { ...written, size: CANDIDATE_SIZE },
      series: ["ONE", "TWO"],
      line: 2 * CENT,
    })
    expect(CANDIDATE_SIZE).toEqual({ kind: "contracts", contracts: 1 })
    // The size is no part of what was written down: a rule of another size is the same candidate.
    expect(entryOf(ruleWith({ maxEntries: 2 }), ["ONE", "TWO"]).bodyHash).toBe(
      entry.bodyHash
    )
  })

  it("is none for a rule that a newer ktrader wrote down", () => {
    const entry = entryOf(ALWAYS)
    const newer = {
      ...entry,
      body: { ...entry.body, schemaVersion: entry.body.schemaVersion + 1 },
    } as unknown as CandidateEntry
    expect(candidatePlanOf(newer)).toBeNull()
    expect(
      candidatePlanOf({
        ...entry,
        body: { ...entry.body, entry: { kind: "unknown" } },
      } as unknown as CandidateEntry)
    ).toBeNull()
  })

  it("replays as the rule that was written down", () => {
    const entry = entryOf(ALWAYS)
    const plan = candidatePlanOf(entry)
    if (!plan) throw new Error("No plan.")
    const [judged] = judgeList(
      [startJudgedCandidate(entry, null)],
      [plan],
      [day("ONE", [market(0, "yes")])],
      ACCEPTED
    )
    expect(judged?.test.seen).toBe(1)
    // The line of the entry is asked of the contract: two cents of the 48 or so it made.
    expect(wealthOf(judged)).toBeGreaterThan(1)
    expect(wealthOf(judged)).toBeLessThan(
      wealthOf(
        judgeList(
          [startJudgedCandidate(entry, null)],
          [{ ...plan, line: 0 }],
          [day("ONE", [market(0, "yes")])],
          ACCEPTED
        )[0]
      )
    )
  })
})

describe("what a replay of a rule reads", () => {
  const edge = (odds: "model" | "blended", numbers?: "nightly"): Rule =>
    ruleWith({
      entry: { kind: "edge", minEdge: 3, odds, ...(numbers && { numbers }) },
    })
  /** The sample rules for windows, and a rule that goes by our odds in each of the four ways. */
  const rules: readonly Rule[] = [
    ...SAMPLE_RULES.filter(({ rule }) => rule.market === "updown").map(
      ({ rule }) => rule
    ),
    edge("model"),
    edge("blended"),
    edge("model", "nightly"),
    edge("blended", "nightly"),
    SKIPS_NEWS,
  ]

  it("is the trust for a rule that goes by both odds, and the nightly numbers for one that asks for them", () => {
    const news = false
    expect(needsOf(edge("model"))).toEqual({
      numbers: undefined,
      trust: false,
      news,
    })
    expect(needsOf(edge("blended"))).toEqual({
      numbers: undefined,
      trust: true,
      news,
    })
    expect(needsOf(edge("model", "nightly"))).toEqual({
      numbers: "nightly",
      trust: false,
      news,
    })
    expect(needsOf(edge("blended", "nightly"))).toEqual({
      numbers: "nightly",
      trust: true,
      news,
    })
    const others = SAMPLE_RULES.filter(({ rule }) => rule.entry.kind !== "edge")
    expect(new Set(others.map(({ rule }) => rule.entry.kind)).size).toBe(6)
    for (const { rule } of others)
      expect(needsOf(rule)).toMatchObject({ numbers: undefined, trust: false })
  })

  it("is the calendar for a rule of any kind that stays out around news", () => {
    for (const { rule } of SAMPLE_RULES)
      for (const skipNews of [true, false])
        expect(
          needsOf({ ...rule, filters: { ...rule.filters, skipNews } })
        ).toEqual({ ...needsOf(rule), news: skipNews })
  })

  it("is what the replay reads: without it a rule trades the same, and with it another way", () => {
    // Fair markets in which our odds say eight cents more than the price, by either numbers.
    const markets = fairMarkets({
      seed: 20270106,
      count: 120,
      bars: 15,
      stepMs: MINUTE,
    }).map((one): MarketBars => {
      const odds = one.ask.map((ask) => (ask === 0 ? 0 : ask + 8 * CENT))
      return {
        ...one,
        odds,
        nightly: { odds, expectedMove: null, lastWindowSd: null },
      }
    })
    const withoutNightly = markets.map(({ nightly: _, ...one }) => one)
    for (const rule of rules) {
      const needs = needsOf(rule)
      const usual = tradesOf(rule, markets, FULL)
      expect(
        JSON.stringify(tradesOf(rule, markets)) === JSON.stringify(usual)
      ).toBe(!needs.trust)
      expect(
        JSON.stringify(tradesOf(rule, withoutNightly, FULL)) ===
          JSON.stringify(usual)
      ).toBe(needs.numbers !== "nightly")
      expect(
        JSON.stringify(tradesOf(rule, markets, FULL, () => true)) ===
          JSON.stringify(usual)
      ).toBe(!needs.news)
      expect(usual.length).toBeGreaterThan(0)
    }
    // Every need was asked for by some, and not by others.
    for (const key of ["numbers", "trust", "news"] as const)
      expect(new Set(rules.map((rule) => needsOf(rule)[key])).size).toBe(2)
  })

  it("leaves a rule out by what it reads", () => {
    const needs = {
      plain: needsOf(ALWAYS),
      fixed: needsOf(edge("blended")),
      model: needsOf(edge("model", "nightly")),
      nightly: needsOf(edge("blended", "nightly")),
      news: needsOf(SKIPS_NEWS),
    }
    const out = (leftOut: LeftOutFor[]): string[] =>
      Object.entries(needs).flatMap(([name, one]) =>
        isLeftOutFor(leftOut, one) ? [name] : []
      )
    expect(out([])).toEqual([])
    expect(out(["every"])).toEqual(Object.keys(needs))
    expect(out(["nightly"])).toEqual(["model", "nightly"])
    expect(out(["skips_news"])).toEqual(["news"])
    expect(out(["fixed_trust"])).toEqual(["fixed"])
    expect(out(["nightly_trust"])).toEqual(["nightly"])
  })

  it("leaves a candidate out for one of its own series only", () => {
    const both = { rule: ALWAYS, series: ["ONE", "TWO"] }
    expect(isLeftOutOn(both, [])).toBe(false)
    expect(isLeftOutOn(both, [{ series: "ONE", leftOut: [] }])).toBe(false)
    expect(isLeftOutOn(both, [{ series: "TWO", leftOut: ["every"] }])).toBe(
      true
    )
    expect(isLeftOutOn(both, [{ series: "THREE", leftOut: ["every"] }])).toBe(
      false
    )
    // Left out for other rules than this one.
    expect(
      isLeftOutOn(both, [
        {
          series: "ONE",
          leftOut: ["nightly", "skips_news", "fixed_trust", "nightly_trust"],
        },
      ])
    ).toBe(false)
  })
})

describe("the most orders of a round", () => {
  const WITHOUT_END = Number.MAX_SAFE_INTEGER
  /** Sells at a stop, so another entry can follow at the next look. */
  const often = (maxEntries: number): Rule =>
    ruleWith({ maxEntries, exit: { stop: 2 } })

  it("is the rule's most entries in one market of each of its series", () => {
    expect(mostOrdersOf({ rule: ALWAYS, series: ["ONE"] })).toBe(1)
    expect(mostOrdersOf({ rule: often(3), series: ["ONE", "TWO"] })).toBe(6)
  })

  it("is no more than the times of the rule leave room for", () => {
    const most = (changes: Parameters<typeof ruleWith>[0]): number =>
      mostOrdersOf({
        rule: ruleWith({ maxEntries: WITHOUT_END, ...changes }),
        series: ["ONE"],
      })
    // Held to the result, so nothing follows the first entry.
    expect(most({})).toBe(1)
    // Three minutes from one entry to the next, in the fourteen that it may buy in.
    expect(
      most({
        exit: { after: 120 },
        cooldown: 60,
        filters: { secondsLeft: { min: 60, max: 900 } },
      })
    ).toBe(5)
    // One turn each five minutes.
    expect(
      most({ every: 300, filters: { secondsLeft: { min: 60, max: 900 } } })
    ).toBe(3)
  })

  it("is never less than the contracts that the replay buys", () => {
    const markets = fairMarkets({
      seed: 20270108,
      count: 40,
      bars: 15,
      stepMs: MINUTE,
    })
    const quotes = {
      order: { kind: "wait", offset: 1, cancelAfter: 60, cancelOnMove: null },
    } as const
    const rules = [
      { exit: { stop: 2 } },
      { exit: { target: 2 }, cooldown: 60 },
      { exit: { after: 60 } },
      { exit: { after: 90 }, cooldown: 30 },
      { exit: { after: 120, stop: 3 } },
      { every: 60, filters: { secondsLeft: { min: 60, max: 840 } } },
      { every: 60, cooldown: 120 },
      { ...quotes, exit: { after: 60 } },
      {
        ...quotes,
        entry: { kind: "always", side: "both" } as const,
        exit: { after: 60 },
      },
    ].map((changes) =>
      ruleWith({
        maxEntries: WITHOUT_END,
        ...changes,
        filters: { price: { min: 1, max: 99 }, ...changes.filters },
      })
    )
    const counts = rules.map((rule) => {
      const most = mostOrdersOf({ rule, series: ["ONE"] })
      // A rule that buys in turns makes one trade of all its contracts.
      const bought = markets.map((one) =>
        tradesOf(rule, [one]).reduce((sum, { qty }) => sum + qty / CONTRACT, 0)
      )
      for (const contracts of bought)
        expect(contracts).toBeLessThanOrEqual(most)
      return Math.max(...bought)
    })
    // Each of them came to more than one contract in some market.
    expect(Math.min(...counts)).toBeGreaterThan(1)
  })

  it("lets a rule that could enter without end say next to nothing, and never ends its test", () => {
    const rule = often(WITHOUT_END)
    const most = mostOrdersOf({ rule, series: ["ONE", "TWO"] })
    expect(most).toBe(2 * WITHOUT_END)
    // A contract that wins 50 cents in each of the 96 markets of a day.
    const markets = Array.from({ length: 96 }, (_, at) => market(at, "yes"))
    const both = [day("ONE", markets), day("TWO", [])]
    const [judged] = judgeList(
      [candidate(1)],
      [plan(1, { rule, series: ["ONE", "TWO"] })],
      both,
      ACCEPTED
    )
    expect(judged?.test.seen).toBe(96)
    expect(judged?.stopped).toBeNull()
    expect(judged?.earned).toBeNull()
    expect(wealthOf(judged)).toBeCloseTo(1, 9)
    // The same rule that names one entry has its place by the evening.
    const [once] = judgeList(
      [candidate(1)],
      [plan(1, { rule: often(1), series: ["ONE", "TWO"] })],
      both,
      ACCEPTED
    )
    expect(once?.earned).not.toBeNull()
  })
})

describe("the ideas of a list", () => {
  it("go by the signal of a rule and by its series, and by no other number of the rule", () => {
    const edge = (minEdge: number): Rule =>
      ruleWith({ entry: { kind: "edge", minEdge, odds: "model" } })
    const isRepeat = repeatsOf([
      plan(1, { rule: edge(5) }),
      plan(2, { rule: edge(6), line: 100 }),
      plan(3),
      plan(4, { rule: edge(5), series: ["TWO"] }),
    ])
    expect([2, 3, 4].map((place) => isRepeat(place, 1))).toEqual([
      true,
      false,
      false,
    ])
  })
})

describe("a day that cannot be judged", () => {
  const problemOf = (
    markets: readonly MarketBars[],
    lengthMs = WINDOW
  ): string | null => seriesDayProblem({ lengthMs, markets })
  const whole = [market(0, "yes"), market(1, "no"), market(5, "yes")]

  it("is none whose markets trade one after the other for the same time, with or without a pause", () => {
    expect(problemOf(whole)).toBeNull()
    expect(problemOf([...whole].reverse())).toBeNull()
    expect(problemOf([])).toBeNull()
    // Settled at a value in between.
    expect(problemOf([market(0, "yes", 50, { result: 2_500 })])).toBeNull()
  })

  it("holds a market that trades for another time", () => {
    const minutes = (count: number): MarketBars =>
      barsFrom(
        Array.from({ length: count }, () => [49, 50] as const),
        { ticker: "T-odd", openTs: opensAt(2), result: "yes" }
      )
    for (const count of [14, 16, 30])
      expect(problemOf([...whole, minutes(count)])).toBe(
        "T-odd does not trade for 15 minutes."
      )
    expect(problemOf([minutes(5)], 5 * MINUTE)).toBeNull()
    expect(problemOf([market(0, "yes", 50, { closeTs: Number.NaN })])).toMatch(
      / does not trade for 15 minutes\.$/
    )
  })

  it("holds a market without one bar for each minute", () => {
    const bars = (count: number, stepMs: number): MarketBars =>
      barsFrom(
        Array.from({ length: count }, () => [49, 50] as const),
        {
          ticker: "T-odd",
          openTs: opensAt(2),
          closeTs: closesAt(2),
          result: "yes",
          stepMs,
        }
      )
    const words = "T-odd does not have one bar for each minute."
    // Cut short, too long, and whole with bars of another length.
    expect(problemOf([...whole, bars(14, MINUTE)])).toBe(words)
    expect(problemOf([...whole, bars(16, MINUTE)])).toBe(words)
    expect(problemOf([...whole, bars(90, 10_000)])).toBe(words)
    expect(problemOf([...whole, bars(15, 10_000)])).toBe(words)
    expect(problemOf([...whole, bars(15, MINUTE)])).toBeNull()
  })

  it("holds two markets that trade at the same time", () => {
    const twin = market(1, "yes", 50, { ticker: "T-twin" })
    const late = market(1, "yes", 50, {
      ticker: "T-late",
      openTs: opensAt(1) - MINUTE,
      closeTs: closesAt(1) - MINUTE,
    })
    expect(problemOf([...whole, twin])).toMatch(
      / opens before the market before it has closed\.$/
    )
    expect(problemOf([market(0, "yes"), late])).toBe(
      "T-late opens before the market before it has closed."
    )
    // The same market twice.
    expect(problemOf([market(0, "yes"), market(0, "yes")])).not.toBeNull()
  })

  it("holds a market of which nobody can say what it paid", () => {
    for (const result of [null, undefined, "", "void", -300, 0, 10_000, 0.5])
      expect(
        problemOf([
          market(0, "yes", 50, {
            ticker: "T-odd",
            // As a saved file could have it.
            result: result as unknown as MarketBars["result"],
          }),
        ])
      ).toBe("Nobody can say what T-odd paid.")
  })

  it("stops the judge, whoever takes a round on it", () => {
    const judged = (
      days: readonly SeriesDay[],
      plans: readonly CandidatePlan[] = [plan(1)]
    ) => judgeList([candidate(1)], plans, days, ACCEPTED)
    const twice = [market(0, "yes"), market(0, "yes")]
    expect(() => judged([day("ONE", twice)])).toThrow(
      /^The day of ONE is damaged\. T-0-50 opens before/
    )
    expect(() => judged([day("ONE", whole), day("TWO", twice)])).toThrow(
      /^The day of TWO is damaged\. /
    )
    expect(() => judged([day("ONE", whole), day("ONE", [])])).toThrow(
      "The judge was given two days of ONE at once."
    )
    // Nobody said that ONE has no market on this day.
    expect(() => judged([day("TWO", whole)])).toThrow(
      "The judge was given no day of ONE, which the candidate at place 1 names."
    )
  })

  it("stops the judge when a candidate would have rounds that share minutes", () => {
    const both = plan(1, { series: ["ONE", "SHORT"] })
    const judged = (leftOut: LeftOutFor[], plans = [both]) =>
      judgeList(
        [candidate(1)],
        plans,
        [
          day("ONE", whole),
          day("SHORT", [], { lengthMs: 5 * MINUTE, leftOut }),
        ],
        ACCEPTED
      )
    expect(() => judged([])).toThrow(
      "The markets of the series that the candidate at place 1 names do not trade for the same time."
    )
    // It takes no round: nothing is wrong with the day for the others.
    expect(judged(["every"])).toEqual([candidate(1)])
    expect(judged([], [plan(1)])[0]?.test.seen).toBe(3)
  })
})

describe("one day of the judge", () => {
  it("gives a candidate one round for each close, with every market of its series that closed then", () => {
    const one = [market(0, "yes"), market(1, "no")]
    const two = [market(0, "no", 30), market(1, "yes", 30)]
    const both = plan(1, { series: ["ONE", "TWO"] })
    const judged = judgeList(
      [candidate(1)],
      [both],
      [day("ONE", one), day("TWO", two)],
      ACCEPTED
    )
    const round = (window: number): CandidateRound => ({
      place: 1,
      line: 0,
      mostOrders: 2,
      trades: tradesOf(
        ALWAYS,
        [one[window], two[window]].flatMap((m) => (m ? [m] : []))
      ),
    })
    expect(round(0).trades).toHaveLength(2)
    expect(judged).toEqual(
      byHand(
        [candidate(1)],
        [
          [closesAt(0), [round(0)]],
          [closesAt(1), [round(1)]],
        ]
      )
    )
    expect(judged[0]?.test.seen).toBe(2)
    expect(judged[0]?.last).toBe(closesAt(1))
  })

  it("leaves the markets of a series that a candidate does not name to the others", () => {
    const [first, second] = judgeList(
      [candidate(1), candidate(2)],
      [plan(1), plan(2, { series: ["TWO"] })],
      [day("ONE", [market(0, "yes")]), day("TWO", [market(0, "no")])],
      ACCEPTED
    )
    expect(wealthOf(first)).toBeGreaterThan(1)
    expect(wealthOf(second)).toBeLessThan(1)
    expect([first?.test.seen, second?.test.seen]).toEqual([1, 1])
  })

  it("takes the closes in the order of time, whatever the order of the markets and the series", () => {
    // Forty wins in a row: the first candidate earns its place at one of these closes,
    // and that lowers the bar of the second one from then on.
    const wins = Array.from({ length: 40 }, (_, window) =>
      market(window, "yes", 30)
    )
    const plans = [plan(1), plan(2, { series: ["TWO"] })]
    const start = [candidate(1), candidate(2)]
    const inOrder = byHand(
      start,
      wins.map((one) => [
        one.closeTs,
        [1, 2].map((place) => ({
          place,
          line: 0,
          mostOrders: 1,
          trades: tradesOf(ALWAYS, [one]),
        })),
      ])
    )
    expect(inOrder[0]?.earned?.ts).toBeGreaterThan(closesAt(0))
    expect(inOrder[0]?.earned?.ts).toBeLessThan(closesAt(39))
    expect(inOrder[1]?.earned?.found).toBe(1)

    const backwards = [...wins].reverse()
    const mixed = wins.map((_, at) => wins[(at * 7) % wins.length] ?? wins[0])
    expect(
      judgeList(
        start,
        plans,
        [
          day(
            "TWO",
            mixed.flatMap((m) => (m ? [m] : []))
          ),
          day("ONE", backwards),
        ],
        ACCEPTED
      )
    ).toEqual(inOrder)
  })

  it("counts a market by its opening alone", () => {
    // Written down five minutes into the second window: that one opened before the entry.
    const entered = candidate(1, opensAt(1) + 5 * MINUTE)
    const [judged] = judgeList(
      [entered],
      [plan(1)],
      [day("ONE", [market(0, "yes"), market(1, "yes"), market(2, "yes")])],
      ACCEPTED
    )
    expect(judged?.test.seen).toBe(1)
    expect(judged?.last).toBe(closesAt(2))

    // A window that opens at the very moment of the entry counts.
    const [sharp] = judgeList(
      [candidate(1, opensAt(1))],
      [plan(1)],
      [day("ONE", [market(0, "yes"), market(1, "yes")])],
      ACCEPTED
    )
    expect(sharp?.test.seen).toBe(1)
    expect(sharp?.last).toBe(closesAt(1))
  })

  it("counts no market that opened before the round before it had closed, on one day as well", () => {
    // The markets of the second series open five minutes after those of the first, so
    // each was open while a round of the first was: its round is no bet of its own.
    const late = [0, 1].map((window) =>
      market(window, "yes", 50, {
        ticker: `T-late-${window.toString()}`,
        openTs: opensAt(window) + 5 * MINUTE,
        closeTs: closesAt(window) + 5 * MINUTE,
      })
    )
    const [judged] = judgeList(
      [candidate(1)],
      [plan(1, { series: ["ONE", "LATE"] })],
      [day("LATE", late), day("ONE", [market(0, "yes"), market(1, "yes")])],
      ACCEPTED
    )
    const round = (window: number): CandidateRound => ({
      place: 1,
      line: 0,
      mostOrders: 2,
      trades: tradesOf(ALWAYS, [market(window, "yes")]),
    })
    expect(judged?.test.seen).toBe(2)
    expect(judged?.last).toBe(closesAt(1))
    expect(judged).toEqual(
      byHand(
        [candidate(1)],
        [
          [closesAt(0), [round(0)]],
          [closesAt(1), [round(1)]],
        ]
      )[0]
    )
  })

  it.each([
    { long: 1, short: 2 },
    { long: 2, short: 1 },
  ])(
    "asks no candidate for its place while a market of it is open: place $long, when place $short is found meanwhile",
    (places) => {
      // LONG has one market of fifteen minutes, and SHORT one of five minutes that opens
      // with it and is won. The candidate on SHORT is found when that closes, which
      // lowers the bar of the one on LONG to below its wealth. The market of that one is
      // still open then: it is asked at its own close, with that round in its wealth.
      const short = barsFrom(
        Array.from({ length: 5 }, () => [29, 30] as const),
        {
          ticker: "T-short",
          openTs: opensAt(0),
          result: "yes",
          expectedMove: 0.002,
        }
      )
      expect(short.closeTs).toBe(opensAt(0) + 5 * MINUTE)
      const withWealth = (place: number, wealth: number): JudgedCandidate => ({
        ...candidate(place),
        test: addToCandidateTest(
          startCandidateTest(BET_PARTS),
          Array.from({ length: BET_PARTS }, () => wealth)
        ),
      })
      const barOnceOneIsFound = candidateBar(places.long, 1, ACCEPTED)
      const enoughOnceOneIsFound = barOnceOneIsFound * 1.001
      expect(enoughOnceOneIsFound).toBeLessThan(
        candidateBar(places.long, 0, ACCEPTED)
      )
      const start = [1, 2].map((place) =>
        withWealth(
          place,
          place === places.long
            ? enoughOnceOneIsFound
            : candidateBar(place, 0, ACCEPTED)
        )
      )
      const plans = [
        plan(places.long, { series: ["LONG"] }),
        plan(places.short, { series: ["SHORT"] }),
      ]
      const after = (
        long: MarketBars
      ): Record<"long" | "short", JudgedCandidate | undefined> => {
        const judged = judgeList(
          start,
          plans,
          [
            day("LONG", [long]),
            day("SHORT", [short], { lengthMs: 5 * MINUTE }),
          ],
          ACCEPTED
        )
        return {
          long: judged[places.long - 1],
          short: judged[places.short - 1],
        }
      }

      // Its market ends badly: it has no place, although its wealth was above its bar
      // from the close of SHORT until its own close.
      const lost = after(market(0, "no"))
      expect(lost.short?.earned).toMatchObject({ ts: short.closeTs, found: 0 })
      expect(lost.long?.last).toBe(closesAt(0))
      expect(wealthOf(lost.long)).toBeLessThan(barOnceOneIsFound)
      expect(lost.long?.earned).toBeNull()

      // Its market ends well: it has its place from its own close, and not from SHORT's.
      const won = after(market(0, "yes"))
      expect(won.long?.earned).toMatchObject({ ts: closesAt(0), found: 1 })
      expect(won.long?.earned?.wealth).toBeGreaterThan(enoughOnceOneIsFound)
    }
  )

  it("gives a candidate no round on a day on which one of its series is left out for its rule", () => {
    const odds = new Uint16Array(15).fill(70 * CENT)
    const nightly = { odds, expectedMove: null, lastWindowSd: null }
    const quiet = (window: number): MarketBars =>
      market(window, "yes", 50, { odds, nightly })
    const edge = { kind: "edge", minEdge: 5, odds: "blended" } as const
    const plans = [
      plan(1, { bodyHash: "always", series: ["ONE", "TWO"] }),
      plan(2, { bodyHash: "fixed", rule: ruleWith({ entry: edge }) }),
      plan(3, {
        bodyHash: "nightly",
        rule: ruleWith({ entry: { ...edge, numbers: "nightly" } }),
      }),
      plan(4, {
        bodyHash: "model",
        rule: ruleWith({
          entry: {
            kind: "edge",
            minEdge: 5,
            odds: "model",
            numbers: "nightly",
          },
        }),
      }),
      plan(5, { bodyHash: "always", series: ["TWO"] }),
      plan(6, { bodyHash: "news", rule: SKIPS_NEWS }),
    ]
    const start = plans.map(({ place }) => candidate(place))
    /** The places that took a round when ONE is left out for these rules. */
    const took = (leftOut: LeftOutFor[]): number[] => {
      const judged = judgeList(
        start,
        plans,
        [
          day("ONE", [quiet(0)], { leftOut, trustIn: () => FULL }),
          day("TWO", [quiet(0)]),
        ],
        ACCEPTED
      )
      // Whoever took no round is the same object as before: nothing of it was touched.
      judged.forEach((one, at) => {
        expect(one.test.seen === 0).toBe(one === start[at])
      })
      return judged.flatMap(({ place, test }) => (test.seen > 0 ? [place] : []))
    }
    expect(took([])).toEqual([1, 2, 3, 4, 5, 6])
    // The first one names TWO as well, and still takes no round there.
    expect(took(["every"])).toEqual([5])
    expect(took(["nightly"])).toEqual([1, 2, 5, 6])
    expect(took(["skips_news"])).toEqual([1, 2, 3, 4, 5])
    expect(took(["fixed_trust"])).toEqual([1, 3, 4, 5, 6])
    expect(took(["nightly_trust"])).toEqual([1, 2, 4, 5, 6])
    expect(took(["fixed_trust", "nightly_trust"])).toEqual([1, 4, 5, 6])
  })

  it("goes on with the next day as if the day that was left out had not been", () => {
    const first = [market(0, "yes"), market(1, "yes")]
    const second = [market(96, "yes"), market(97, "no")]
    const start = [candidate(1)]
    const skipped = judgeList(
      judgeList(
        start,
        [plan(1)],
        [day("ONE", first, { leftOut: ["every"] })],
        ACCEPTED
      ),
      [plan(1)],
      [day("ONE", second)],
      ACCEPTED
    )
    expect(skipped).toEqual(
      judgeList(start, [plan(1)], [day("ONE", second)], ACCEPTED)
    )
    expect(skipped[0]?.test.seen).toBe(2)
  })

  it("replays a rule with the trust that its numbers had when the market opened", () => {
    const odds = new Uint16Array(15).fill(70 * CENT)
    const markets = [
      market(0, "yes", 50, { odds }),
      market(1, "yes", 50, { odds }),
    ]
    const rule = ruleWith({
      entry: { kind: "edge", minEdge: 5, odds: "blended" },
    })
    const asked: [Numbers, number][] = []
    /** Trusted in the first window, and not at all in the second. */
    const trustIn: SeriesDay["trustIn"] = (numbers, openTs) => {
      asked.push([numbers, openTs])
      return openTs === opensAt(0) ? FULL : []
    }
    const start = [candidate(1)]
    const plans = [plan(1, { bodyHash: "edge", rule })]
    const [first] = judgeList(
      start,
      plans,
      [day("ONE", markets.slice(0, 1), { trustIn })],
      ACCEPTED
    )
    const [second] = judgeList(
      start,
      plans,
      [day("ONE", markets, { trustIn })],
      ACCEPTED
    )
    expect(tradesOf(rule, markets.slice(0, 1), FULL)).toHaveLength(1)
    expect(wealthOf(first)).toBeGreaterThan(1)
    // The second window is a round, and an even one: the rule sent no order in it.
    expect(second?.test.seen).toBe(2)
    expect(second?.test.parts).toEqual(first?.test.parts)
    expect(asked).toEqual([
      [undefined, opensAt(0)],
      [undefined, opensAt(0)],
      [undefined, opensAt(1)],
    ])
  })

  it("asks for the trust in the odds of the numbers that the rule goes by, and for none when it reads none", () => {
    const asked: Numbers[] = []
    const trustIn: SeriesDay["trustIn"] = (numbers) => {
      asked.push(numbers)
      return FULL
    }
    const byNightly = ruleWith({
      entry: { kind: "edge", minEdge: 5, odds: "blended", numbers: "nightly" },
    })
    // The second rule buys at any odds. The job reads no trust for it, so to ask for one
    // would stop the day (`readCandidateSeriesDay`).
    judgeList(
      [candidate(1), candidate(2)],
      [plan(1, { bodyHash: "nightly", rule: byNightly }), plan(2)],
      [day("ONE", [market(0, "yes")], { trustIn })],
      ACCEPTED
    )
    expect(asked).toEqual(["nightly"])
  })

  it("keeps a rule that skips news out of the market in the quiet time, and asks for no other", () => {
    const markets = [market(0, "yes"), market(1, "yes")]
    const asked: number[] = []
    /** News is due all through the first window. */
    const isQuiet = (ts: number): boolean => {
      asked.push(ts)
      return ts <= closesAt(0)
    }
    const days = [day("ONE", markets, { isQuiet })]
    const [always] = judgeList([candidate(1)], [plan(1)], days, ACCEPTED)
    expect(asked).toEqual([])
    const [skips] = judgeList(
      [candidate(1)],
      [plan(1, { bodyHash: "news", rule: SKIPS_NEWS })],
      days,
      ACCEPTED
    )
    expect(asked.length).toBeGreaterThan(0)
    // Two rounds each. The first of the second one is even: the rule bought nothing.
    expect([always?.test.seen, skips?.test.seen]).toEqual([2, 2])
    const [second] = judgeList(
      [candidate(1)],
      [plan(1)],
      [day("ONE", markets.slice(1))],
      ACCEPTED
    )
    expect(skips?.test.parts).toEqual(second?.test.parts)
    expect(wealthOf(always)).toBeGreaterThan(wealthOf(skips))
    expect(wealthOf(skips)).toBeGreaterThan(1)
  })

  it("replays a body once in each market, for every candidate that has it", () => {
    const one = market(0, "yes")
    const two = market(0, "no", 30)
    const judged = judgeList(
      [candidate(1), candidate(2)],
      [plan(1), plan(2, { series: ["ONE", "TWO"] })],
      [day("ONE", [one]), day("TWO", [two])],
      ACCEPTED
    )
    expect(judged).toEqual(
      byHand(
        [candidate(1), candidate(2)],
        [
          [
            closesAt(0),
            [
              {
                place: 1,
                line: 0,
                mostOrders: 1,
                trades: tradesOf(ALWAYS, [one]),
              },
              {
                place: 2,
                line: 0,
                mostOrders: 2,
                trades: tradesOf(ALWAYS, [one, two]),
              },
            ],
          ],
        ]
      )
    )
    expect(wealthOf(judged[0])).not.toBe(wealthOf(judged[1]))
  })

  it("counts the orders of every series of the entry, also when one has no market that day", () => {
    const one = market(0, "yes")
    const [judged] = judgeList(
      [candidate(1)],
      [plan(1, { series: ["ONE", "TWO"] })],
      [day("ONE", [one]), day("TWO", [])],
      ACCEPTED
    )
    const round = (mostOrders: number): CandidateRound => ({
      place: 1,
      line: 0,
      mostOrders,
      trades: tradesOf(ALWAYS, [one]),
    })
    expect([judged]).toEqual(
      byHand([candidate(1)], [[closesAt(0), [round(2)]]])
    )
    expect([judged]).not.toEqual(
      byHand([candidate(1)], [[closesAt(0), [round(1)]]])
    )
  })

  it("asks the line of the entry of every contract", () => {
    const wealthWith = (line: Price): number =>
      wealthOf(
        judgeList(
          [candidate(1)],
          [plan(1, { line })],
          [day("ONE", [market(0, "yes")])],
          ACCEPTED
        )[0]
      )
    // The contract cost 50¢ and paid a dollar: it made a little less than 50¢ after the fee.
    expect(wealthWith(0)).toBeGreaterThan(1)
    expect(wealthWith(40 * CENT)).toBeGreaterThan(1)
    expect(wealthWith(60 * CENT)).toBeLessThan(1)
    expect(wealthWith(0)).toBeGreaterThan(wealthWith(40 * CENT))
  })

  it("takes no round without a plan, in a market of another kind, or once a test has ended", () => {
    const ended: JudgedCandidate = {
      ...candidate(3),
      stopped: { ts: MIDNIGHT, why: "below_least" },
    }
    const start = [candidate(1), candidate(2), ended]
    const judged = judgeList(
      start,
      [plan(2), plan(3)],
      [
        day("ONE", [
          market(0, "yes", 50, { kind: "above" }),
          market(1, "yes", 50, { kind: "range" }),
        ]),
      ],
      ACCEPTED
    )
    expect(judged).toEqual(start)
    judged.forEach((one, at) => {
      expect(one).toBe(start[at])
    })
    // The same day with a market of its kind: only the one with a plan and a running test takes it.
    const taken = judgeList(
      start,
      [plan(2), plan(3)],
      [day("ONE", [market(0, "yes")])],
      ACCEPTED
    )
    expect(taken.map(({ test }) => test.seen)).toEqual([0, 1, 0])
  })

  it("ends the test of a plan whose rule sends more contracts than its orders allow", () => {
    const three = ruleWith({ size: { kind: "contracts", contracts: 3 } })
    const [judged] = judgeList(
      [candidate(1)],
      [plan(1, { bodyHash: "three", rule: three })],
      [day("ONE", [market(0, "yes"), market(1, "yes")])],
      ACCEPTED
    )
    expect(judged?.stopped).toEqual({ ts: closesAt(0), why: "more_contracts" })
    expect(judged?.test.seen).toBe(0)
    expect(judged?.last).toBe(closesAt(0))
  })

  it("comes to the same answer from the same day, and changes nothing it was given", () => {
    const start = [candidate(1), candidate(2)]
    const plans = [plan(1), plan(2, { series: ["ONE", "TWO"] })]
    const days = [
      day("ONE", [market(0, "yes"), market(1, "no")]),
      day("TWO", [market(1, "yes", 30)]),
    ]
    const frozen = JSON.stringify([start, plans])
    const once = judgeList(start, plans, days, ACCEPTED)
    expect(judgeList(start, plans, days, ACCEPTED)).toEqual(once)
    expect(JSON.stringify([start, plans])).toBe(frozen)
    expect(JSON.parse(JSON.stringify(once))).toEqual(once)
    expect(judgeList(start, [], [], ACCEPTED)).toEqual(start)
  })
})

describe("the sample rules on fair markets, day by day", () => {
  it("earn no place and break no limit", () => {
    const markets = fairMarkets({
      seed: 20270105,
      count: 960,
      bars: 15,
      stepMs: MINUTE,
    })
    const rules = SAMPLE_RULES.filter(({ rule }) => rule.market === "updown")
    const plans = rules.map(({ id, rule }, at): CandidatePlan => ({
      place: at + 1,
      bodyHash: id,
      rule: { ...rule, size: { kind: "contracts", contracts: 1 } },
      series: ["FAIR"],
      line: 0,
    }))
    let judged = plans.map(({ place }) =>
      startJudgedCandidate(
        { place, hash: `fair-${place.toString()}`, ts: OPEN },
        null
      )
    )
    // Ten days of 96 windows each.
    for (let from = 0; from < markets.length; from += 96)
      judged = judgeList(
        judged,
        plans,
        [day("FAIR", markets.slice(from, from + 96))],
        ACCEPTED
      )
    expect(rules.length).toBeGreaterThanOrEqual(5)
    expect(judged.filter(({ stopped }) => stopped !== null)).toEqual([])
    expect(judged.filter(({ earned }) => earned !== null)).toEqual([])
    expect(judged.filter(({ test }) => test.seen === 960)).toHaveLength(
      rules.length
    )
    // Some of them traded: a wealth that never moved would say nothing.
    expect(
      judged.filter((one) => wealthOf(one) !== 1).length
    ).toBeGreaterThanOrEqual(5)
  })
})
