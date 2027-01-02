import { describe, expect, it } from "vitest"

import type { MarketView } from "../engine"
import type { Rule } from "../rule"
import {
  ENTRIES_BY_CHANGE,
  ENTRIES_BY_TURN,
  EXITS_BY_CHANGE,
  EXITS_BY_TURN,
} from "../rules/pace-test"
import { createRandom } from "../testing/random"
import { CONTRACT } from "../units"
import { isTurnOpen, NEW_RULE_STATE, stepRule } from "./rule-engine"
import type { RuleState } from "./rule-engine"
import { CLOSE, OPEN, orderWith, ruleWith, viewWith } from "./testing"

const SECOND = 1_000
const MINUTE = 60 * SECOND
/** The end of a minute, seven before the close. */
const TURN = CLOSE - 7 * MINUTE

/** YES offered at `ask`, with odds that leave `edge` cents before the fee. */
const offer = (
  ts: number,
  ask: number,
  edge: number,
  changes: Partial<MarketView> = {}
): MarketView =>
  viewWith({
    ...{ ts, bid: ask - 100, ask },
    ...{
      model: (ask + edge * 100) / 10_000,
      blended: (ask + edge * 100) / 10_000,
    },
    ...changes,
  })
const holding = (qty = CONTRACT): MarketView["position"] => ({
  ...{ ticker: "TEST-1", qty, cost: 8_000 * Math.abs(qty) },
  ...{ realized: 0, fees: 0 },
})
const kinds = (rule: Rule, state: RuleState, view: MarketView): string[] =>
  stepRule(rule, state, view).intents.map((intent) =>
    intent.kind === "cancel"
      ? `cancel: ${intent.reason}`
      : intent.request.reduceOnly
        ? "sell"
        : "buy"
  )

describe("entries at every change", () => {
  const buys = (rule: Rule, ts: number, edge = 5): boolean =>
    kinds(rule, NEW_RULE_STATE, offer(ts, 8_000, edge)).includes("buy")

  it("buys between two turns, where the same rule in its turns does nothing", () => {
    expect(buys(ENTRIES_BY_TURN, TURN + 30 * SECOND)).toBe(false)
    expect(buys(ENTRIES_BY_CHANGE, TURN + 30 * SECOND)).toBe(true)
    expect(buys(ENTRIES_BY_TURN, TURN)).toBe(true)
    expect(buys(ENTRIES_BY_CHANGE, TURN)).toBe(true)
  })

  it("leaves the turn open while nothing is good enough, and the rule in turns does not", () => {
    const poor = offer(TURN, 8_000, 0)
    const slow = stepRule(ENTRIES_BY_TURN, NEW_RULE_STATE, poor).state
    const fast = stepRule(ENTRIES_BY_CHANGE, NEW_RULE_STATE, poor).state
    const good = offer(TURN + SECOND, 8_000, 5)
    expect(kinds(ENTRIES_BY_TURN, slow, good)).toEqual([])
    expect(kinds(ENTRIES_BY_CHANGE, fast, good)).toEqual(["buy"])
  })

  it("buys once in a turn and never more often in a window than the rule says", () => {
    const rule: Rule = { ...ENTRIES_BY_CHANGE, maxEntries: 2 }
    let state = NEW_RULE_STATE
    const bought: number[] = []
    for (let ts = OPEN; ts < CLOSE; ts += 100) {
      const step = stepRule(rule, state, offer(ts, 8_000, 5))
      if (step.intents.length > 0) bought.push(ts)
      state = step.state
    }
    expect(bought).toHaveLength(2)
    const [first = 0, second = 0] = bought
    expect(second - first).toBeGreaterThanOrEqual(MINUTE)
  })

  it("stops in time for its last order to be over when the next turn begins", () => {
    expect(isTurnOpen(ENTRIES_BY_CHANGE, 55 * SECOND)).toBe(true)
    expect(isTurnOpen(ENTRIES_BY_CHANGE, 55 * SECOND + 1)).toBe(false)
    expect(isTurnOpen(EXITS_BY_CHANGE, 5 * SECOND + 1)).toBe(false)
  })

  it("goes by the time itself between turns, so it does not buy after its window", () => {
    const late = CLOSE - ENTRIES_BY_CHANGE.filters.secondsLeft.min * SECOND
    expect(buys(ENTRIES_BY_CHANGE, late + 6 * SECOND)).toBe(false)
  })

  it("sends nothing while an order is on its way, whatever changes", () => {
    for (const status of ["pending", "unknown"] as const)
      expect(
        kinds(
          ENTRIES_BY_CHANGE,
          NEW_RULE_STATE,
          offer(TURN, 8_000, 5, { orders: [orderWith({ status })] })
        )
      ).toEqual([])
  })

  it("has bought by the time that the rule in turns buys, on any way of the price", () => {
    const first = (rule: Rule, seed: number): number => {
      const random = createRandom(seed)
      let state = NEW_RULE_STATE
      let price = 7_500
      let edge = 0
      for (let ts = OPEN; ts < CLOSE; ts += 250) {
        price += Math.round(random.normal() * 30)
        edge = edge * 0.98 + random.normal() * 0.3
        const ask = Math.min(9_700, Math.max(6_000, price))
        const step = stepRule(rule, state, offer(ts, ask, edge))
        if (step.intents.length > 0) return ts
        state = step.state
      }
      return Infinity
    }
    let slower = 0
    for (let seed = 1; seed <= 200; seed++) {
      const slow = first(ENTRIES_BY_TURN, seed)
      const fast = first(ENTRIES_BY_CHANGE, seed)
      expect(fast).toBeLessThanOrEqual(slow)
      if (fast < slow) slower++
    }
    expect(slower).toBeGreaterThan(50)
  })
})

describe("exits at every change", () => {
  const below = (ts: number): MarketView =>
    offer(ts, 4_900, 0, { position: holding() })

  it("sells at the line between two turns, and the slow rule at its next turn", () => {
    expect(
      kinds(EXITS_BY_CHANGE, NEW_RULE_STATE, below(TURN + 30 * SECOND))
    ).toEqual(["sell"])
    expect(
      kinds(EXITS_BY_TURN, NEW_RULE_STATE, below(TURN + 30 * SECOND))
    ).toEqual([])
    expect(kinds(EXITS_BY_TURN, NEW_RULE_STATE, below(TURN + MINUTE))).toEqual([
      "sell",
    ])
  })

  it("looks at the line once in a turn at the slow pace, also when the bid falls a second later", () => {
    const above = offer(TURN, 8_000, 0, { position: holding() })
    const { state } = stepRule(EXITS_BY_TURN, NEW_RULE_STATE, above)
    expect(kinds(EXITS_BY_TURN, state, below(TURN + SECOND))).toEqual([])
    expect(kinds(EXITS_BY_TURN, state, below(TURN + MINUTE))).toEqual(["sell"])
  })

  it("goes on selling between turns once it has begun", () => {
    const { state } = stepRule(EXITS_BY_TURN, NEW_RULE_STATE, below(TURN))
    expect(kinds(EXITS_BY_TURN, state, below(TURN + 2 * SECOND))).toEqual([
      "sell",
    ])
  })

  describe("the bid that goes first", () => {
    const [start] = [offer(TURN, 8_000, 5)]
    const bid = (rule: Rule) => {
      const step = stepRule(rule, NEW_RULE_STATE, start)
      const [intent] = step.intents
      if (intent?.kind !== "place") throw new Error("It did not bid.")
      const order = orderWith({
        ...intent.request,
        ...{ clientId: "bid", createdTs: TURN, updatedTs: TURN },
      })
      return { state: step.state, order }
    }

    it("is taken back once the odds no longer beat its price, and nothing is bought after it", () => {
      const { state, order } = bid(EXITS_BY_CHANGE)
      const gone = offer(TURN + SECOND, 8_000, -5, { orders: [order] })
      const step = stepRule(EXITS_BY_CHANGE, state, gone)
      expect(step.intents).toEqual([
        {
          ...{ kind: "cancel", clientId: "bid" },
          reason: "The signal turned around.",
        },
      ])
      const after = offer(TURN + 2 * SECOND, 8_000, 5)
      expect(kinds(EXITS_BY_CHANGE, step.state, after)).toEqual([])
    })

    it("waits for all of its time at the slow pace, and while the prices are hidden", () => {
      const slow = bid(EXITS_BY_TURN)
      const gone = offer(TURN + SECOND, 8_000, -5, { orders: [slow.order] })
      expect(kinds(EXITS_BY_TURN, slow.state, gone)).toEqual([])
      const fast = bid(EXITS_BY_CHANGE)
      const hidden = { ...gone, orders: [fast.order], bid: null, ask: null }
      expect(kinds(EXITS_BY_CHANGE, fast.state, hidden)).toEqual([])
    })
  })
})

describe("the cap of orders and cancels a minute", () => {
  const free = ruleWith({
    entry: { kind: "edge", minEdge: 1, odds: "model" },
    order: { kind: "wait", offset: 0, cancelAfter: 600, cancelOnMove: null },
    ...{ maxEntries: 50, cooldown: 0 },
    pace: { entries: "change", exits: "change", perMinute: 4, moveBy: 2 },
  })

  it("holds back what buys and says so, until the minute has room for it and its cancel", () => {
    const at = TURN + 10 * SECOND
    const busy = {
      ...NEW_RULE_STATE,
      recent: [at - 50_000, at - 9_000, at - 8_000],
    }
    const step = stepRule(free, busy, offer(at, 5_000, 8))
    expect(step).toEqual({ state: busy, intents: [], isCapped: true })
    const later = stepRule(free, busy, offer(at + 10 * SECOND + 1, 5_000, 8))
    expect(later.intents).toHaveLength(1)
    expect(later.state.recent).toEqual([
      at - 9_000,
      at - 8_000,
      at + 10 * SECOND + 1,
    ])
  })

  it("never holds back a sale or a cancel", () => {
    const at = TURN + 10 * SECOND
    const full = Array.from({ length: 30 }, (_, n) => at - n * 100)
    const sale = offer(at, 4_900, 0, { position: holding() })
    expect(
      kinds(EXITS_BY_CHANGE, { ...NEW_RULE_STATE, recent: full }, sale)
    ).toEqual(["sell"])
    const attempt = { side: "yes" as const, ts: at - 1_000, index: null }
    const gone = offer(at, 5_000, -9, {
      orders: [orderWith({ createdTs: at - 1_000, price: 4_900 })],
    })
    expect(
      kinds(free, { ...NEW_RULE_STATE, attempt, recent: full }, gone)
    ).toEqual(["cancel: The signal turned around."])
  })

  it("moves an order only for a bid that is far enough above it, and while there is room", () => {
    const at = TURN + 10 * SECOND
    const waiting = {
      ...NEW_RULE_STATE,
      attempt: { side: "yes" as const, ts: at - 5_000, index: null },
    }
    const look = (bid: number, recent: number[] = []): string[] =>
      kinds(
        free,
        { ...waiting, recent },
        offer(at, bid + 100, 30, {
          orders: [orderWith({ createdTs: at - 5_000, price: 4_800 })],
        })
      )
    expect(look(4_900)).toEqual([])
    expect(look(5_000)).toEqual(["cancel: Others bid more, so it moves up."])
    expect(look(5_000, [at - 2_000, at - 1_000])).toEqual([])
  })
})
