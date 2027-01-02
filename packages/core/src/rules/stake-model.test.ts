/**
 * A rule whose Kelly stake goes by a model over variables (`Rule.stakeModelVersion`):
 * the entry decides what is bought, the model alone how much.
 */
import { describe, expect, it } from "vitest"

import { planProblem } from "../bot"
import type { MarketView } from "../engine"
import { ruleProgram } from "../factory/rule-program"
import { DEFAULT_MONEY, moneySizer } from "../money"
import type { BotMoney } from "../money"
import type { Rule } from "../rule"
import { fromRule } from "../search/translate"
import { backtestProblem, savedDaysProblem } from "../sim/backtest"
import { judgeTurn, NEW_RULE_STATE, stepRule } from "../sim/rule-engine"
import { barsFrom, NO_EXIT, ruleWith, viewWith } from "../sim/testing"
import { turnWords, whyUndecided } from "../sim/turn-words"
import { toBody } from "../strategy/body"
import { contentHash } from "../strategy/canonical"
import { readBody } from "../strategy/upgrade"
import { ENGINE_VERSION, engineGap, engineNeeded } from "../strategy/version"
import { playWindow } from "../strategy/window"
import { CONTRACT, DOLLAR } from "../units"
import { ruleInWords } from "./describe"
import { parseRule } from "./schema"
import { entrySize, kellyShare } from "./signal"
import { tradeHash } from "./trade-hash"

const HASH = "3f2a9c1b".repeat(8)
const KELLY = {
  kind: "kelly",
  fraction: 0.5,
  bankroll: 100,
  cap: null,
} as const

/** No signal of odds at all: it buys the side that is ahead. */
const leader = ruleWith({
  entry: { kind: "leader", pick: "leader" },
  size: KELLY,
  stakeModelVersion: HASH,
})
const edge = ruleWith({
  entry: { kind: "edge", minEdge: 1, odds: "model" },
  size: KELLY,
  stakeModelVersion: HASH,
})

type Changes = Omit<Partial<MarketView>, "stakeOdds"> & {
  stakeOdds?: number | null
}

/** YES at 60 to 62 cents, and the engine sure of it, which no stake by the model looks at. */
const seen = ({ stakeOdds, ...changes }: Changes = {}): MarketView =>
  viewWith({
    ...{ bid: 6_000, ask: 6_200, model: 0.99, blended: 0.99, ...changes },
    // By the model that `leader` and `edge` name.
    ...(stakeOdds != null && {
      stakeOdds: { modelVersion: HASH, odds: stakeOdds },
    }),
  })

const orders = (rule: Rule, view: MarketView, sizeOf = entrySize) =>
  stepRule(rule, NEW_RULE_STATE, view, sizeOf).intents.flatMap((intent) =>
    intent.kind === "place" ? [intent.request] : []
  )

const money = (sizing: BotMoney["sizing"]): BotMoney => ({
  ...DEFAULT_MONEY,
  sizing,
  minTrade: 5 * DOLLAR,
})
const sizer = (sizing: BotMoney["sizing"]) =>
  moneySizer(money(sizing), 100 * DOLLAR)
const byKelly = sizer({ kind: "kelly", fraction: 0.5 })

describe("a rule whose stake goes by a model", () => {
  it("can have any kind of entry, and names the model by its hash", () => {
    for (const rule of [leader, edge]) {
      expect(parseRule(rule)).toEqual({ ok: true, rule })
      expect(parseRule({ ...rule, stakeModelVersion: "sample-1" })).toEqual({
        ok: false,
        problems: [
          {
            field: "stakeModelVersion",
            message: expect.stringContaining(
              "A fixed stake does not look"
            ) as string,
          },
        ],
      })
      expect(parseRule({ ...rule, market: "above" })).toMatchObject({
        ok: false,
        problems: [{ field: "stakeModelVersion" }],
      })
    }
  })

  it("is another strategy with it, and with another model, and keeps it in its body", () => {
    const others = [
      leader,
      { ...leader, stakeModelVersion: undefined },
      { ...leader, stakeModelVersion: "0".repeat(64) },
    ]
    for (const hashOf of [
      tradeHash,
      (one: Rule) => contentHash(toBody(one, "sample-btc-15m")),
    ])
      expect(new Set(others.map(hashOf)).size).toBe(others.length)
    const body = toBody(leader, "sample-btc-15m")
    expect(body.stakeModelVersion).toBe(HASH)
    expect(readBody(JSON.parse(JSON.stringify(body)))).toEqual({
      ok: true,
      body,
    })
  })

  it("needs engine 12, which this code does not have: nothing here scores a model", () => {
    expect(engineNeeded(leader)).toBe(12)
    expect(engineGap({ engine: ENGINE_VERSION }, leader)).toEqual({
      needed: 12,
      has: 11,
    })
    expect(
      planProblem({
        kind: "rule",
        rule: leader,
        counted: false,
        checksum: null,
      })
    ).toContain("needs engine 12, and this version has engine 11")
  })

  it("says in words whose odds the stake goes by", () => {
    const size = (rule: Rule) =>
      ruleInWords(rule).parts.find(({ label }) => label === "Size")?.text
    expect(size(leader)).toContain("by the odds of model 3f2a9c1b alone")
    expect(size({ ...leader, size: { kind: "contracts", contracts: 2 } })).toBe(
      "2 contracts. A Kelly stake of the bot goes by the odds of model 3f2a9c1b"
    )
    expect(ruleInWords(leader).sentence).toContain(
      "A Kelly stake goes by the odds of model 3f2a9c1b alone"
    )
  })
})

describe("the stake", () => {
  it("is the Kelly share by the odds of the model, and of nothing else", () => {
    const share = (side: "yes" | "no", stakeOdds?: number | null) =>
      kellyShare(leader, side, 5_000, seen({ stakeOdds }))
    const plain = { ...leader, stakeModelVersion: undefined }
    const engineAt = (model: number) =>
      kellyShare(plain, "yes", 5_000, seen({ model, blended: model }))
    expect(share("yes", 0.8)).toBeCloseTo(engineAt(0.8), 12)
    expect(share("no", 0.2)).toBeCloseTo(engineAt(0.8), 12)
    for (const none of [undefined, null, Number.NaN, 1.5, 0.5])
      expect(share("yes", none), String(none)).toBe(0)
  })

  it("is all that the model changes: what is bought and at which price stay", () => {
    for (const rule of [leader, edge]) {
      const [plain] = orders(
        { ...rule, stakeModelVersion: undefined },
        seen({ model: 0.8, blended: 0.8 })
      )
      const [byModel] = orders(
        rule,
        seen({ stakeOdds: 0.8, model: 0.8, blended: 0.8 })
      )
      expect(byModel).toEqual(plain)
      const [smaller] = orders(
        rule,
        seen({ stakeOdds: 0.7, model: 0.8, blended: 0.8 })
      )
      expect(smaller?.price).toBe(plain?.price)
      expect(smaller?.qty).toBeLessThan(plain?.qty ?? 0)
    }
  })

  it("is nothing without odds or an edge, also under a smallest trade", () => {
    for (const stakeOdds of [null, 0.4])
      for (const sizeOf of [entrySize, byKelly])
        expect(orders(leader, seen({ stakeOdds }), sizeOf)).toEqual([])
    expect(orders(leader, seen({ stakeOdds: 0.9 }), byKelly)).toHaveLength(1)
  })

  it("does not look at the model when it is a fixed one", () => {
    const own = {
      ...leader,
      size: { kind: "contracts", contracts: 2 },
    } as const
    expect(orders(own, seen())).toMatchObject([{ qty: 2 * CONTRACT }])
    const dollars = sizer({ kind: "dollars", dollars: 10 })
    expect(orders(leader, seen(), dollars)).toHaveLength(1)
  })

  it("that is nothing is told with its reason, and with no other one", () => {
    const words = (changes: Changes, sizeOf = byKelly) =>
      turnWords(
        leader,
        seen(changes),
        seen().ts,
        judgeTurn(leader, seen(changes), seen().ts, sizeOf)
      )
    expect(words({})).toContain(
      "No trade: the model that sets the stake has no odds."
    )
    expect(words({ stakeOdds: 0.4 })).toContain("sees no edge at this price.")
    // Nothing would go out with a sure model either, so the model is not why.
    expect(words({}, () => 0)).toContain("the order would be too small")
  })

  /** Buys in turns, and the account's Kelly stake sizes it, as with a bot. */
  const turns = {
    ...leader,
    size: { kind: "contracts", contracts: 1 },
    every: 60,
    maxEntries: 5,
  } as const
  const step = (rule: Rule, changes: Changes, sizeOf = byKelly) =>
    stepRule(rule, NEW_RULE_STATE, seen(changes), sizeOf)

  it("leaves its turn open while its model has no odds", () => {
    for (const stakeOdds of [undefined, null, Number.NaN, -0.1, 1.5]) {
      const missed = step(turns, { stakeOdds })
      expect(missed.intents, String(stakeOdds)).toEqual([])
      expect(missed.state, String(stakeOdds)).toEqual(NEW_RULE_STATE)
      // The odds come a moment later, and the turn buys.
      const later = stepRule(
        turns,
        missed.state,
        seen({ stakeOdds: 0.9 }),
        byKelly
      )
      expect(later.intents, String(stakeOdds)).toHaveLength(1)
    }
  })

  it("uses its turn up when the model sees no edge, and for a fixed stake", () => {
    const noEdge = step(turns, { stakeOdds: 0.4 })
    expect(noEdge.state.pausedUntil).toBeGreaterThan(0)
    // A fixed stake buys whatever the model says: there is nothing to wait for.
    const dollars = sizer({ kind: "dollars", dollars: 10 })
    expect(step(turns, {}, dollars).intents).toHaveLength(1)
    // Without the field nothing waits: a size of nothing is decided, as it was.
    const plain = { ...turns, stakeModelVersion: undefined }
    expect(step(plain, {}, () => 0).state.pausedUntil).toBeGreaterThan(0)
    expect(step(turns, {}, () => 0).state.pausedUntil).toBeGreaterThan(0)
  })

  it("uses nothing up without turns, and looks again at the next change", () => {
    const missed = step(leader, {})
    expect(missed.state).toEqual(NEW_RULE_STATE)
    expect(
      stepRule(leader, missed.state, seen({ stakeOdds: 0.9 }), byKelly).intents
    ).toHaveLength(1)
  })

  it("counts a turn that goes by without its odds as one without odds", () => {
    const why = (rule: Rule, changes: Changes = {}, sizeOf = byKelly) =>
      whyUndecided(rule, NEW_RULE_STATE, seen(changes), seen().ts, null, sizeOf)
    expect(why(turns)).toBe("no_odds")
    expect(why(turns, { stakeOdds: 0.4 })).toBe("not_seen")
    expect(why(turns, {}, sizer({ kind: "dollars", dollars: 10 }))).toBe(
      "not_seen"
    )
    expect(why({ ...turns, stakeModelVersion: undefined })).toBe("not_seen")
  })

  it("has no say in selling", () => {
    const selling = {
      ...leader,
      exit: { ...NO_EXIT, target: 5, targetStyle: "take" },
    } as const
    const position = {
      ...viewWith().position,
      qty: CONTRACT,
      avgEntry: 4_000,
    }
    expect(orders(selling, seen({ position }))).toMatchObject([
      { book: "ask", reduceOnly: true },
    ])
  })
})

describe("no saved day has the odds of the model", () => {
  const bars = barsFrom(Array.from({ length: 15 }, () => [60, 62] as const))

  it("so no test, no replay and no search answers the rule", () => {
    const own = {
      ...leader,
      size: { kind: "contracts", contracts: 1 },
    } as const
    for (const rule of [leader, own]) {
      for (const problem of [
        savedDaysProblem(rule),
        backtestProblem(rule, [bars]),
      ])
        expect(problem).toContain("odds from a model over variables")
      const { trades } = playWindow(bars, [{ id: "a", rule }], () => [])
      expect(trades.get("a")).toEqual([])
    }
    expect(fromRule(own)).toBe("Its stake goes by a model over variables.")
    // Nor does the judge of the factory, which would take the odds of the bars for the model's.
    expect(() => ruleProgram(leader, { delayMs: 500 })).toThrow(
      "odds from a model over variables"
    )
  })
})
