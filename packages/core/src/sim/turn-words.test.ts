import { describe, expect, it } from "vitest"

import type { MarketView } from "../engine"
import { impliedOdds } from "../market"
import type { Undecided } from "../records/turn-counts"
import type { Rule } from "../rule"
import { findVersion } from "../strategy/catalog"
import { judgeTurn, NEW_RULE_STATE, stepRule } from "./rule-engine"
import { market, OPEN, orderWith, ruleWith, viewWith } from "./testing"
import { emptyTurn, turnReading } from "./turn-reading"
import {
  fillWords,
  heldOverWords,
  isRuledOut,
  missedWords,
  noTradeWords,
  refusedWords,
  ruledOutWords,
  sentWords,
  settledWords,
  sideName,
  turnWords,
  undecidedWords,
  whyUndecided,
} from "./turn-words"

/** With 14 minutes left. */
const TURN = OPEN + 60_000

const EDGE: Rule = ruleWith({
  every: 60,
  maxEntries: 13,
  entry: { kind: "edge", minEdge: 1, odds: "model" },
  filters: { secondsLeft: { min: 120, max: 840 } },
})

/** It leaves an edge of 1 cent or more to another rule. */
const SMALL: Rule = {
  ...EDGE,
  entry: { kind: "edge", minEdge: 0.5, maxEdge: 1, odds: "model" },
}

const told = (
  rule: Rule,
  changes: Partial<MarketView> = {},
  turn = TURN
): string => {
  const view = viewWith({ ts: turn, ask: 5_100, ...changes })
  return turnWords(rule, view, turn, judgeTurn(rule, view, turn))
}

it("writes a needed edge with a second decimal where the rule has one", () => {
  const edge = (minEdge: number, maxEdge?: number): Rule => ({
    ...EDGE,
    entry: {
      kind: "edge",
      minEdge,
      odds: "model",
      ...(maxEdge && { maxEdge }),
    },
  })
  const needs = (rule: Rule) => told(rule, { model: 0.9 }).split("needs ")[1]
  expect(needs(edge(0.25))).toBe("0.25¢.")
  expect(needs(edge(0.25, 1.75))).toBe("0.25¢ or more, and less than 1.75¢.")
  expect(needs(edge(0.3))).toBe("0.3¢.")
  expect(needs(edge(2))).toBe("2.0¢.")
})

describe("why a turn ended without an order", () => {
  const reading = (
    rule: Rule,
    changes: Partial<MarketView> = {},
    turn = TURN
  ): string | null => {
    const view = viewWith({ ts: turn, ask: 5_100, ...changes })
    return noTradeWords(
      turnReading(rule, view, turn, judgeTurn(rule, view, turn))
    )
  }

  it("is nothing when it wanted one", () => {
    expect(reading(EDGE, { model: 0.9 })).toBeNull()
  })

  it("tells a side that is too dear from odds that are not there", () => {
    expect(reading(EDGE, { model: 0.52 })).toBe("neither side is cheap enough")
    expect(reading(EDGE, { model: null })).toBe("there are no odds or no price")
    expect(reading(EDGE, { model: 0.9 }, OPEN)).toBe(
      "it is too early in the window"
    )
  })

  it("says that the edge is too large for a rule with a highest edge, on either side", () => {
    // UP costs 52.75 with its fee, DOWN 53.75.
    expect(reading(SMALL, { model: 0.55 })).toBe(
      "the edge is too large for this rule"
    )
    expect(reading(SMALL, { model: 0.4 })).toBe(
      "the edge is too large for this rule"
    )
    expect(reading(SMALL, { model: 0.535 })).toBeNull()
    expect(reading(SMALL, { model: 0.53 })).toBe("neither side is cheap enough")
  })

  it("names a turn in which nothing was judged", () => {
    const spec = market()
    expect(noTradeWords(emptyTurn(spec, TURN, TURN, "paused"))).toBe(
      "the rule pauses after its last order"
    )
    expect(noTradeWords(emptyTurn(spec, TURN, TURN, "missed"))).toBe(
      "the bot could not look at that moment"
    )
  })
})

describe("what the live log says about a turn", () => {
  it("names the order with the odds, the prices and the edge behind it", () => {
    expect(told(EDGE, { model: 0.9 })).toBe(
      "14 min left. Wants to buy 1 UP at 51.0¢. Odds of UP 90.0%. UP costs 51.0¢, edge 37.3¢. DOWN costs 52.0¢, edge -43.7¢. The rule needs 1.0¢."
    )
  })

  it("names the bid and the limit of the order after it for a rule that bids first", () => {
    const bidsFirst: Rule = {
      ...EDGE,
      order: { kind: "take", maxSlippage: 0, bidFirst: 5 },
    }
    expect(told(bidsFirst, { model: 0.9, bid: 7_800, ask: 8_000 })).toContain(
      "Wants to buy 1 UP at 78.0¢ first, then at 80.0¢ or better. Odds"
    )
    // DOWN costs what is left of a dollar: the bid of UP is its offer.
    expect(told(bidsFirst, { model: 0.1, bid: 7_800, ask: 8_000 })).toContain(
      "Wants to buy 1 DOWN at 20.0¢ first, then at 22.0¢ or better. Odds"
    )
  })

  it("says that neither side is cheap enough, and by how much", () => {
    expect(told(EDGE, { model: 0.52 })).toBe(
      "14 min left. No trade: neither side is cheap enough. Odds of UP 52.0%. UP costs 51.0¢, edge -0.7¢. DOWN costs 52.0¢, edge -5.7¢. The rule needs 1.0¢."
    )
  })

  it("says that the edge is too large, and which edge the rule buys", () => {
    expect(told(SMALL, { model: 0.55 })).toBe(
      "14 min left. No trade: the edge is too large for this rule. Odds of UP 55.0%. UP costs 51.0¢, edge 2.3¢. DOWN costs 52.0¢, edge -8.7¢. The rule needs 0.5¢ or more, and less than 1.0¢."
    )
    expect(told(SMALL, { model: 0.53 })).toContain(
      "neither side is cheap enough"
    )
  })

  it("names the filter that kept the rule out", () => {
    const model = 0.9
    const early = OPEN
    const late = OPEN + 14 * 60_000
    expect(told(EDGE, { model }, early)).toContain("too early in the window")
    expect(told(EDGE, { model }, late)).toContain("too late in the window")
    expect(told(EDGE, { model, bid: 3_000 })).toContain("too wide")
    const news = { ...EDGE, filters: { ...EDGE.filters, skipNews: true } }
    expect(told(news, { model, newsWindow: true })).toContain("news is due")
    const dear = { ...EDGE.filters, price: { min: 10, max: 40 } }
    expect(told({ ...EDGE, filters: dear }, { model })).toContain(
      "the price is outside the rule's range"
    )
  })

  it("tells the same as the rule does", () => {
    for (const model of [null, 0.05, 0.3, 0.5, 0.52, 0.6, 0.9])
      for (const bid of [null, 1_000, 4_000, 4_800])
        for (const ask of [null, 5_100, 9_500]) {
          const view = viewWith({ ts: TURN, model, bid, ask })
          const { intents } = stepRule(EDGE, NEW_RULE_STATE, view)
          // Without a price or odds the rule decides nothing yet.
          if (model === null || (bid === null && ask === null)) {
            expect(intents).toEqual([])
            continue
          }
          const { request } = judgeTurn(EDGE, view, TURN)
          expect(intents).toEqual(
            request === null ? [] : [{ kind: "place", request }]
          )
        }
  })
})

describe("a turn without a decision", () => {
  /** What every version with a cap on the gap has, and a rule that also keeps to hours. It is 10 AM. */
  const BLENDED: Rule = ruleWith({
    every: 60,
    maxEntries: 13,
    entry: { kind: "edge", minEdge: 1, odds: "blended" },
    filters: {
      secondsLeft: { min: 120, max: 840 },
      price: { min: 70, max: 98 },
      maxSpread: 3,
      skipNews: true,
    },
  })
  const AFTERNOON: Rule = {
    ...BLENDED,
    filters: { ...BLENDED.filters, hours: { from: 15, to: 17 } },
  }
  const WAITS = ["old_price", "exchange", "no_odds", "no_strike"] as const
  const UNKNOWN = { bid: null, ask: null, quoteAgeMs: Infinity }
  const LAST = OPEN + 14 * 60_000

  /** The reason of a look without odds, at a price that BLENDED buys, unless told otherwise. */
  const why = (
    changes: Partial<MarketView> = {},
    {
      rule = BLENDED,
      turn = TURN,
      waitsFor = null,
      entries = 0,
    }: {
      rule?: Rule
      turn?: number
      waitsFor?: Undecided | null
      entries?: number
    } = {}
  ) =>
    whyUndecided(
      rule,
      { ...NEW_RULE_STATE, entries },
      viewWith({ ts: turn, bid: 9_000, ask: 9_100, ...changes }),
      turn,
      waitsFor
    )

  it("says what was missing", () => {
    const words = (...of: Parameters<typeof why>) =>
      undecidedWords(why(...of) as Undecided)
    expect(words({ orders: [orderWith()] })).toContain("still open")
    expect(words({}, { entries: 13 })).toContain("as often as it may")
    expect(words(UNKNOWN)).toBe("There was no price.")
    expect(words()).toBe("There were no odds.")
    expect(words({ blended: 0.9 })).toContain("not looking")
    expect(words({}, { waitsFor: "no_strike" })).toBe(
      "The hourly levels around the strike of the 15-minute window are not known."
    )
    expect(missedWords(market(), TURN, "There was no price.")).toBe(
      "14 min left. Turn missed. There was no price."
    )
  })

  it("counts as lost exactly when some odds would have made the rule buy", () => {
    const odds = [
      ...Array.from({ length: 501 }, (_, n) => n / 500),
      ...Array.from({ length: 100 }, (_, n) => n / 10_000),
      ...Array.from({ length: 100 }, (_, n) => 1 - n / 10_000),
    ]
    const prices = [
      null,
      ...[10, 70, 150, 200, 250, 300, 1_900, 2_100, 2_900, 3_100, 5_000],
      ...[6_900, 7_000, 9_000, 9_700, 9_750, 9_800, 9_810, 9_940, 9_970],
      ...[9_980, 9_990],
    ]
    const versions = [
      ...[2, 5, 10, 11, 12, 13].map((n) => `learned-odds@${n}`),
      ...["above-98@2", "ladder-above-98@1"],
    ].map((id) => findVersion(id)!.rule)
    const looks = { lost: 0, ruledOut: 0 }
    for (const rule of [...versions, BLENDED, AFTERNOON, SMALL])
      for (const bid of prices)
        for (const ask of prices) {
          if (bid !== null && ask !== null && !(bid < ask && ask - bid < 1_500))
            continue
          const view = viewWith({ ts: TURN, bid, ask })
          // Without two prices close together there is no blend, in a backtest as in the bot.
          const hasOdds =
            rule.entry.kind === "edge" &&
            (rule.entry.odds === "model" || impliedOdds(view) !== null)
          const couldBuy =
            hasOdds &&
            odds.some(
              (one) =>
                judgeTurn(rule, { ...view, model: one, blended: one }, TURN)
                  .request !== null
            )
          for (const waitsFor of [null, "exchange"] as const) {
            const reason = whyUndecided(
              rule,
              NEW_RULE_STATE,
              view,
              TURN,
              waitsFor
            )
            const lost = waitsFor ?? "no_odds"
            const at = `${rule.entry.kind} ${rule.filters.price.min} at ${bid}/${ask}`
            if (couldBuy) expect(reason, at).toBe(lost)
            else expect(isRuledOut(reason), at).toBe(true)
          }
          looks[couldBuy ? "lost" : "ruledOut"] += 1
        }
    expect(looks.lost).toBeGreaterThan(50)
    expect(looks.ruledOut).toBeGreaterThan(50)
  })

  it("names the price where no side is one that the rule buys", () => {
    // Nobody offers UP, and DOWN costs 0.6 or 2.5 cents. The gap counts as small.
    expect(why({ bid: 9_940, ask: null })).toBe("price")
    expect(why({ bid: 9_750, ask: null })).toBe("price")
    expect(why({ bid: null, ask: 70 })).toBe("price")
    expect(why({ bid: 4_900, ask: 5_000 })).toBe("price")
    // Within its range, but the fee and the edge need more than the dollar that is paid.
    const above = findVersion("above-98@2")!.rule
    expect(why({ bid: 9_970, ask: 9_980 }, { rule: above })).toBe("price")
    expect(why({ bid: 9_960, ask: 9_970 }, { rule: above })).toBe("no_odds")
  })

  it("names the gap where it is wider than the rule or the blend takes", () => {
    expect(why({ bid: 8_000, ask: 9_100 })).toBe("spread")
    // A side that nobody offers counts as far away.
    expect(why({ bid: 9_600, ask: null })).toBe("spread")
    expect(why({ bid: null, ask: 400 })).toBe("spread")
    expect(why({ bid: null, ask: null })).toBe("spread")
    // Without a cap of the rule there is still no blend, in a backtest as in the bot.
    const anyGap = {
      ...BLENDED,
      filters: {
        ...BLENDED.filters,
        price: { min: 2, max: 98 },
        maxSpread: 100,
      },
    }
    expect(why({ bid: 9_700, ask: null }, { rule: anyGap })).toBe("spread")
    expect(why({ bid: 7_000, ask: 9_100 }, { rule: anyGap })).toBe("spread")
    expect(why({}, { rule: anyGap })).toBe("no_odds")
  })

  it("names the time, the news and the hours before whatever is missing", () => {
    for (const waitsFor of [null, ...WAITS])
      for (const changes of [{}, UNKNOWN]) {
        expect(why(changes, { turn: LAST, waitsFor })).toBe("late")
        expect(why(changes, { turn: OPEN, waitsFor })).toBe("early")
        expect(why({ ...changes, newsWindow: true }, { waitsFor })).toBe("news")
        expect(why(changes, { rule: AFTERNOON, waitsFor })).toBe("hours")
      }
  })

  it("says that the rule has bought as often as it may, whatever the bot waits for", () => {
    for (const waitsFor of [null, ...WAITS])
      for (const changes of [{}, UNKNOWN, { orders: [orderWith()] }])
        expect(why(changes, { waitsFor, entries: 13 })).toBe("most_buys")
  })

  it("names what the bot waits for where the rule could have bought", () => {
    for (const waitsFor of WAITS) {
      expect(why({}, { waitsFor })).toBe(waitsFor)
      expect(why(UNKNOWN, { waitsFor })).toBe(waitsFor)
      expect(why({ bid: 4_900, ask: 5_000 }, { waitsFor })).toBe("price")
    }
  })

  it("names an order that is open only where the rule could have bought", () => {
    const orders = [orderWith()]
    expect(why({ orders })).toBe("open_order")
    expect(why({ orders }, { waitsFor: "exchange" })).toBe("open_order")
    expect(why({ orders }, { turn: LAST })).toBe("late")
    expect(why({ orders, bid: 4_900, ask: 5_000 })).toBe("price")
  })

  it("is told as a turn without a trade and not as one that was missed, where the rule is why", () => {
    expect(ruledOutWords(market(), LAST, "late")).toBe(
      "1 min left. No trade: it is too late in the window."
    )
    expect(ruledOutWords(market(), TURN, "price")).toBe(
      "14 min left. No trade: the price is outside the rule's range."
    )
  })
})

describe("what the live log says about an order", () => {
  const BUY_YES = { ...orderWith(), book: "bid", price: 5_400 } as const
  const BUY_NO = { ...orderWith(), book: "ask", price: 5_400 } as const

  it("names the side that is bought or sold, at its own price", () => {
    const spec = market()
    expect(sentWords(spec, BUY_YES)).toBe(
      "Sent: buy 1 UP at 54.0¢ or better. A test."
    )
    expect(sentWords(spec, BUY_NO)).toContain("buy 1 DOWN at 46.0¢")
    expect(sentWords(spec, { ...BUY_NO, reduceOnly: true })).toContain(
      "sell 1 UP at 54.0¢"
    )
    expect(sentWords(spec, { ...BUY_YES, reduceOnly: true })).toContain(
      "sell 1 DOWN at 46.0¢"
    )
    expect(refusedWords(spec, BUY_YES, "The price is too old.")).toBe(
      "Not sent: buy 1 UP at 54.0¢. The price is too old."
    )
    const fill = { book: "ask", price: 5_400, qty: 200, fee: 40_000 } as const
    expect(fillWords(spec, fill, false)).toBe(
      "Filled: bought 2 DOWN at 46.0¢, fee $0.04."
    )
  })

  it("writes a part of a contract with two decimals, and thousands with a comma", () => {
    const spec = market()
    expect(sentWords(spec, { ...BUY_YES, qty: 16 })).toContain(
      "buy 0.16 UP at 54.0¢"
    )
    expect(refusedWords(spec, { ...BUY_NO, qty: 1_650 }, "Too old.")).toContain(
      "buy 16.50 DOWN at 46.0¢"
    )
    expect(heldOverWords(spec, 1_114_400)).toContain("starts with 11,144 UP")
    // Half a contract had cost 27 cents and pays 50.
    expect(settledWords(spec, "yes", { qty: 50, cost: 270_000 })).toBe(
      "Settled: UP. Held 0.50 UP, made $0.23 before fees."
    )
  })

  it("says of a sale that it was not sent", () => {
    expect(
      refusedWords(market(), { ...BUY_NO, reduceOnly: true }, "Too old.")
    ).toBe("Not sent: sell 1 UP at 54.0¢. Too old.")
  })

  it("says what a result brought to what was held", () => {
    const spec = market()
    const up = { qty: 200, cost: 1_080_000 }
    const down = { qty: -100, cost: 460_000 }
    expect(settledWords(spec, "yes", up)).toBe(
      "Settled: UP. Held 2 UP, made $0.92 before fees."
    )
    expect(settledWords(spec, "no", up)).toBe(
      "Settled: DOWN. Held 2 UP, lost $1.08 before fees."
    )
    expect(settledWords(spec, "no", down)).toBe(
      "Settled: DOWN. Held 1 DOWN, made $0.54 before fees."
    )
    expect(settledWords(spec, "yes", { qty: 0, cost: 0 })).toBe(
      "Settled: UP. Nothing was held."
    )
    expect(heldOverWords(spec, -100)).toContain("starts with 1 DOWN")
    // 2 UP had cost $1.08 and pay $0.80. 1 DOWN had cost $0.46 and pays $0.60.
    expect(settledWords(spec, 4_000, up)).toBe(
      "Settled between: UP pays 40.0¢, DOWN pays 60.0¢. Held 2 UP, lost $0.28 before fees."
    )
    expect(settledWords(spec, 4_000, down)).toBe(
      "Settled between: UP pays 40.0¢, DOWN pays 60.0¢. Held 1 DOWN, made $0.14 before fees."
    )
  })

  it("speaks of YES and NO where the contract is not about up or down", () => {
    expect(sideName({ kind: "above" }, "yes")).toBe("YES")
    expect(sideName({ kind: "range" }, "no")).toBe("NO")
  })
})
