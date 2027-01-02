import { describe, expect, it, vi } from "vitest"

import { bitcoinDays } from "../testing/bitcoin-days"
import { parseRule } from "../rules/schema"
import { confirmed, replayed } from "./confirm"
import { coverageTotals } from "./coverage"
import { looksOf } from "./looks"
import { cutsOf, neighboursOf, placesOf, planProblem, variantsOf } from "./plan"
import type { Axis, Lane, SearchPlan } from "./plan"
import { newRound, roundSteps } from "./round"
import type { Ledger, RoundInput, RoundState } from "./round"
import { HOLD, plainly } from "./rule"
import type { Condition, SearchRule } from "./rule"
import { scorerOf } from "./score"
import { checkProblem, isThick, MOST_CHECKS, MOST_REPLAYS } from "./tiers"
import { toRule } from "./translate"
import { trialOf } from "./trial"
import { summarize } from "../sim/stats"

const DAY = 86_400_000
// Whole rounds on weeks of bars: a second each, and more on a machine that is busy.
vi.setConfig({ testTimeout: 60_000 })
const FIRST = Date.UTC(2026, 3, 6)
const SEARCH_DAYS = 30
const DAYS = 52
const markets = bitcoinDays({ seed: 21, days: DAYS, firstDay: FIRST }).flatMap(
  ({ windows }) => windows
)

const axis = (variable: string, lookback = 0): Axis => ({
  variable,
  lookback,
  transform: { kind: "now" },
})
const lane: Lane = {
  id: "open",
  words: "Prices, time and moves.",
  base: [],
  axes: [axis("price@1"), axis("minutes-left@1"), axis("index-move@1", 3)],
  depth: 2,
  triples: 20,
  ways: [
    { order: { kind: "take" }, exit: { ...HOLD, stop: 20 }, most: 1 },
    { order: { kind: "wait" }, exit: HOLD, most: 1 },
  ],
  waysFor: 10,
  perRound: 200,
}
const plan: SearchPlan = {
  id: "test",
  version: 1,
  seed: 9,
  dataset: "btc-15m",
  search: { from: FIRST, to: FIRST + SEARCH_DAYS * DAY },
  check: { from: FIRST + SEARCH_DAYS * DAY, to: FIRST + DAYS * DAY },
  quantiles: [0.1, 0.25, 0.5, 0.75, 0.9],
  lanes: [lane],
  known: [],
}
const looks = looksOf(
  markets.filter(({ closeTs }) => closeTs <= plan.search.to)
)
const scorer = scorerOf(looks)
/** The same days, but whoever leads after the first minute wins: always when the price moved 3 cents in it, and two times in three otherwise. */
const gifted = looksOf(
  looks.markets.map((market, at) => {
    const isBig = (market.high[0] ?? 0) - (market.low[0] ?? 0) >= 300
    const isYes = (market.bid[0] ?? 0) > 5_000 === (isBig || at % 3 > 0)
    return { ...market, result: isYes ? ("yes" as const) : ("no" as const) }
  })
)
const cuts = cutsOf(looks, plan)
const variants = variantsOf(plan, lane, cuts)

describe("a plan", () => {
  it("gives the same rules in the same order, each once", () => {
    expect(variantsOf(plan, lane, cuts)).toEqual(variants)
    expect(new Set(variants.map(({ hash }) => hash)).size).toBe(variants.length)
  })

  it("tries every single condition and every pair, and triples as a sample", () => {
    const [a = 0, b = 0, c = 0] = Object.values(cuts).map(
      (places) => 2 * places.length
    )
    const by = (count: number): number =>
      variants.filter(({ rule }) => rule.when.length === count).length
    expect(by(1)).toBe(a + b + c)
    expect(by(2)).toBe(a * b + a * c + b * c)
    expect(by(3)).toBe(20)
  })

  it("puts the base of a lane into each of its rules", () => {
    const base = {
      ...axis("price@1"),
      comparison: "at_least" as const,
      threshold: 90,
    }
    const around = variantsOf(plan, { ...lane, base: [[[base]]] }, cuts)
    expect(
      around.every(({ rule }) =>
        rule.when.some(
          ({ variable, threshold }) => variable === "price@1" && threshold >= 90
        )
      )
    ).toBe(true)
    expect(around[0]?.rule).toEqual(plainly([base]))
  })

  it("knows the rules one step beside each other", () => {
    const one = variants.find(({ rule }) => rule.when.length === 2)
    if (!one) throw new Error("There is no pair.")
    const near = neighboursOf(one.rule, placesOf(lane, cuts))
    expect(near.length).toBeGreaterThanOrEqual(2)
    expect(near.length).toBeLessThanOrEqual(4)
    expect(near.some(({ hash }) => hash === one.hash)).toBe(false)
  })

  it("is refused when its days overlap, are locked, or are none", () => {
    const locked = plan.check.to
    expect(planProblem(plan, locked)).toBeNull()
    expect(planProblem(plan, locked - DAY)).toMatch(/locked/)
    expect(
      planProblem({ ...plan, check: { ...plan.check, from: FIRST } }, locked)
    ).toMatch(/behind/)
    expect(planProblem({ ...plan, lanes: [] }, locked)).toMatch(/lanes/)
  })
})

const later = looksOf(
  markets.filter(({ closeTs }) => closeTs > plan.check.from)
)
/** How often somebody asked for the days of the check. */
let opened = 0
const inputOf = (ledger: Ledger): RoundInput => ({
  ...{ plan, lane, cuts, variants, looks, scorer, ledger },
  triesBefore: 0,
  checkedBefore: [],
  openCheck: () => {
    opened++
    return Promise.resolve({ looks: later, scorer: scorerOf(later) })
  },
})
const empty = (): Ledger => ({ hashes: new Set(), prints: new Set() })
const first = newRound(1, plan, lane, 0, variants.length)

async function runFrom(
  state: RoundState,
  ledger: Ledger,
  steps = Infinity
): Promise<RoundState> {
  const round = roundSteps(inputOf(ledger), state)
  for (let at = 0; at < steps && (await round.step()); at++);
  return round.state()
}

describe("a round", () => {
  it("counts every rule that it scores, and opens the check once and only for a rule that got a place", async () => {
    const ledger = empty()
    opened = 0
    const state = await runFrom(first, ledger)
    expect(state.stage).toBe("done")
    expect(state.next).toBe(200)
    expect(state.scored).toBe(ledger.hashes.size)
    expect(state.scored).toBeGreaterThanOrEqual(200)
    expect(coverageTotals(state.coverage).tried).toBe(state.scored)
    expect(state.bar?.effective).toBeGreaterThan(1)
    expect(state.stands.length).toBeLessThanOrEqual(MOST_REPLAYS)
    expect(state.toCheck.length).toBeLessThanOrEqual(MOST_CHECKS)
    expect(state.checks.length).toBe(state.toCheck.length)
    expect(opened).toBe(state.toCheck.length > 0 ? 1 : 0)
  })

  it("counts a rule that is too thin to pass, and asks no more of the others for it", async () => {
    // On five days no rule has the days that the first bar needs.
    const short = looksOf(
      markets.filter(({ closeTs }) => closeTs <= FIRST + 5 * DAY)
    )
    const ledger = empty()
    const round = roundSteps(
      { ...inputOf(ledger), looks: short, scorer: scorerOf(short) },
      first
    )
    while (await round.step());
    const { bar, passed, scored } = round.state()
    expect(scored).toBeGreaterThanOrEqual(200)
    expect(passed).toBe(0)
    expect(bar?.effective).toBe(1)
  })

  it("tries every way only for rules that are thick enough to pass", async () => {
    const { best, kept } = await runFrom(first, empty())
    expect(best.length).toBeGreaterThan(0)
    for (const { rule } of [...best, ...kept])
      expect(isThick(scorer.score(rule))).toBe(true)
    // There are thin ones in this lane that earned, so the promise above says something.
    const thin = variants.slice(0, 200).filter(({ rule }) => {
      const score = scorer.score(rule)
      return score.pnl > 0 && !isThick(score)
    })
    expect(thin.length).toBeGreaterThan(0)
  })

  it("lets a rule that a bot can trade speak for its near-copies", async () => {
    // Both make nearly the same trades. Only the base alone has a form for a bot.
    const base: Condition[] = [
      { ...axis("middle@1"), comparison: "above", threshold: 50 },
      { ...axis("price@1"), comparison: "at_most", threshold: 85 },
      { ...axis("minutes-left@1"), comparison: "at_least", threshold: 14 },
    ]
    const odd: Lane = {
      ...lane,
      ...{ base: [[base]], axes: [{ ...axis("bar-range@1"), cuts: [3] }] },
      ...{ depth: 1, triples: 0, waysFor: 0 },
    }
    const given = {
      ...inputOf(empty()),
      // So much is paid to the leader here that both pass any bar.
      looks: gifted,
      scorer: scorerOf(gifted),
      ...{ lane: odd, cuts: cutsOf(gifted, { ...plan, lanes: [odd] }) },
    }
    const all = variantsOf(plan, odd, given.cuts)
    const round = roundSteps(
      { ...given, variants: all },
      newRound(1, plan, odd, 0, all.length)
    )
    while (round.state().stage !== "replay") await round.step()
    const { kept, passed, stands } = round.state()
    expect(passed).toBeGreaterThan(1)
    expect(stands[0]?.group).toBeGreaterThan(1)
    // The odd one looks better, and the one that can be traded stands for it.
    expect(kept[0] && typeof toRule(kept[0].rule)).toBe("string")
    expect(typeof toRule(stands[0]?.rule ?? plainly([]))).toBe("object")
  })

  it("ends the same when it was stopped and stored in between", async () => {
    const whole = await runFrom(first, empty())
    const ledger = empty()
    let state: RoundState = first
    for (let part = 0; part < 50 && state.stage !== "done"; part++)
      state = JSON.parse(
        JSON.stringify(await runFrom(state, ledger, 3))
      ) as RoundState
    expect(state).toEqual(JSON.parse(JSON.stringify(whole)))
  })

  it("scores nothing twice", async () => {
    const ledger = empty()
    await runFrom(first, ledger)
    const again = await runFrom(first, ledger)
    expect(again.scored).toBe(0)
    expect(again.known).toBe(200)
  })
})

describe("a rule in the replay", () => {
  const whole = { from: 0, to: looks.days.length }
  const tenDays = { from: 5, to: 15 }
  const rules: SearchRule[] = variants
    .slice(30, 36)
    .flatMap(({ rule }) => [
      rule,
      { ...rule, exit: { ...HOLD, stop: 15, target: 10 } },
      { ...rule, exit: { ...HOLD, after: 180 } },
      { ...rule, exit: { ...HOLD, beforeClose: 120 } },
      { ...rule, exit: { ...HOLD, stopLine: 40 } },
    ])

  it("makes the trades that the search counted, whatever the exit", () => {
    for (const rule of rules) {
      const counted = scorer.score(rule, tenDays)
      const plain = summarize(replayed(looks, scorer, rule, tenDays, false))
      expect(plain.trades).toBe(counted.trades)
      expect(plain.pnl).toBe(counted.pnl)
    }
  })

  it("fills no more orders late, and every fill worse costs", () => {
    const [rule] = rules
    if (!rule) throw new Error("There is no rule.")
    const { plain, late, stepWorse, centWorse } = confirmed(
      looks,
      scorer,
      rule,
      whole
    )
    expect(late.trades).toBeLessThanOrEqual(plain.trades)
    expect(stepWorse.net).toBeLessThan(plain.net)
    expect(centWorse.net).toBeLessThanOrEqual(stepWorse.net)
  })

  it("refuses an order that waits", () => {
    const rule: SearchRule = {
      ...plainly([]),
      when: variants[0]?.rule.when ?? [],
      order: { kind: "wait" },
    }
    expect(() => confirmed(looks, scorer, rule, whole)).toThrow(/wait/)
  })
})

describe("the whole search on made-up days", () => {
  it.each(["worthless", "free"] as const)(
    "lets nothing through where nothing can be earned: %s",
    async (kind) => {
      for (const seed of [1, 2]) {
        const trial = await trialOf(plan, "open", markets, { kind }, seed)
        expect(trial.scored).toBeGreaterThan(100)
        expect(trial.survived).toBe(0)
      }
    }
  )

  it("finds an edge that was planted", async () => {
    const parsed = parseRule({
      version: 1,
      market: "updown",
      entry: { kind: "leader", pick: "leader" },
      filters: {
        secondsLeft: { min: 60, max: 600 },
        price: { min: 60, max: 85 },
        maxSpread: 100,
        hours: null,
        skipNews: false,
      },
      order: { kind: "take", maxSlippage: 0 },
      exit: {
        target: null,
        stop: null,
        after: null,
        beforeClose: null,
        onReversal: false,
        targetStyle: "take",
      },
      size: { kind: "contracts", contracts: 1 },
      maxEntries: 1,
      cooldown: 0,
    })
    if (!parsed.ok) throw new Error("The planted rule is none.")
    const all = { ...lane, perRound: variants.length }
    const trial = await trialOf(
      { ...plan, lanes: [all] },
      "open",
      markets,
      { kind: "planted", rule: parsed.rule, edge: 1_200 },
      3
    )
    expect(trial).toMatchObject({ foundByScore: true, found: true })
  })
})

describe("the check", () => {
  /** Which of 120 trades won: no day is like the next. */
  const won = (at: number): boolean => (at * at + 3 * at) % 11 < 5
  const made = (cents: number) =>
    summarize(
      Array.from({ length: 120 }, (_, at) => ({
        ticker: `T-${at}`,
        side: "yes" as const,
        entryTs: FIRST + at * (DAY / 2),
        entryPrice: 5_000,
        exitTs: FIRST + at * (DAY / 2) + 60_000,
        exitPrice: won(at) ? 10_000 : 0,
        exit: "result" as const,
        qty: 100,
        waited: false,
        fees: 0,
        pnl: ((won(at) ? 5_000 : -5_000) + 100 * cents) * 100,
      }))
    )

  it("asks for more when a round checks more rules", () => {
    const some = Array.from({ length: 30 }, (_, cents) => made(cents))
      .filter(({ t }) => t < 2.6)
      .find(({ t }) => t > 1.8)
    if (!some) throw new Error("None of them earns enough.")
    expect(checkProblem(some, some, 1)).toBeNull()
    expect(checkProblem(some, some, 10)).toMatch(/Luck/)
  })

  it("says nothing on a few trades", () => {
    expect(checkProblem(summarize([]), summarize([]), 1)).toMatch(/too few/)
  })
})
