import { describe, expect, it } from "vitest"

import type { Intent, MarketView } from "../engine"
import { BOT_REACTION } from "../rule"
import type { Rule } from "../rule"
import { replayRun } from "../sim/backtest"
import { NEW_RULE_STATE, stepRule } from "../sim/rule-engine"
import type { RuleState } from "../sim/rule-engine"
import { barsFrom, CLOSE, OPEN, viewWith } from "../sim/testing"
import type { Row } from "../sim/testing"
import { findVersion } from "../strategy/catalog"
import { CONTRACT } from "../units"
import { ABOVE_98, ABOVE_98_BID_FIRST, ABOVE_98_STOP_65 } from "./above-98"
import { describeRule, ruleInWords } from "./describe"
import { parseRule } from "./schema"

/** What the rule sees with so many seconds left: YES offered at `ask` cents, one step above the bid, and ktrader's own odds of YES in percent. */
const look = (
  left: number,
  ask: number,
  odds: number,
  changes: Partial<MarketView> = {}
): MarketView =>
  viewWith({
    ts: CLOSE - left * 1_000,
    bid: Math.round(ask * 100) - 10,
    ask: Math.round(ask * 100),
    model: odds / 100,
    ...changes,
  })

const orders = (intents: readonly Intent[]) =>
  intents.flatMap((intent) => (intent.kind === "place" ? [intent.request] : []))

const bought = (view: MarketView, state: RuleState = NEW_RULE_STATE) =>
  orders(stepRule(ABOVE_98, state, view).intents)

it("is a valid rule and the first version of its strategy", () => {
  expect(parseRule(ABOVE_98).ok).toBe(true)
  expect(findVersion("above-98@1")?.rule).toBe(ABOVE_98)
})

// What it does with its bid is in `sim/bid-below-offer.test.ts`.
it("has a second version that bids first and is the same in all else", () => {
  expect(parseRule(ABOVE_98_BID_FIRST).ok).toBe(true)
  expect(findVersion("above-98@2")?.rule).toBe(ABOVE_98_BID_FIRST)
  expect({ ...ABOVE_98_BID_FIRST, order: ABOVE_98.order }).toEqual(ABOVE_98)
})

describe("when it buys", () => {
  it.each<[ask: number, odds: number, buys: boolean]>([
    // Below the band, however sure the odds are.
    [98.0, 99.9, false],
    // 0.27¢ of edge after the fee, then 0.22¢.
    [98.1, 98.5, true],
    [98.1, 98.45, false],
    [99.7, 99.98, true],
    // 0.19¢ is left to win at most, less than the rule needs.
    [99.8, 100, false],
  ])("YES at %s¢ with odds of %s%%: %s", (ask, odds, buys) => {
    expect(bought(look(600, ask, odds))).toHaveLength(buys ? 1 : 0)
  })

  it("buys NO where NO is the side above 98¢", () => {
    const view = look(600, 1.6, 0.8, { bid: 150 })
    // NO is offered at 98.5¢ and may cost up to 98.8¢: on the YES scale a sale at 1.2¢ or better.
    expect(bought(view)).toMatchObject([{ book: "ask", price: 120 }])
  })

  it("does not go by the blended odds", () => {
    expect(bought(look(600, 98.6, 50, { blended: 0.999 }))).toEqual([])
  })
})

it("pays up to the highest price that still has the edge", () => {
  // At 99.1¢ 0.34¢ of edge is left, at 99.2¢ only 0.24¢.
  expect(bought(look(600, 98.6, 99.5))).toMatchObject([
    { book: "bid", price: 9_910, qty: CONTRACT, postOnly: false },
  ])
})

describe("when it looks", () => {
  it.each<[left: number, buys: boolean]>([
    [900, false],
    [840, true],
    [60, true],
    // The look at 60 seconds left, taken a little late.
    [57, true],
    [45, false],
  ])("with %s seconds left: %s", (left, buys) => {
    expect(bought(look(left, 98.6, 99.5))).toHaveLength(buys ? 1 : 0)
  })

  it("sends one order in a window, filled or not", () => {
    const first = stepRule(ABOVE_98, NEW_RULE_STATE, look(600, 98.6, 99.5))
    expect(orders(first.intents)).toHaveLength(1)
    // Nothing is held, as after an order that bought nothing.
    let state = first.state
    for (let left = 540; left >= 60; left -= 60) {
      const step = stepRule(ABOVE_98, state, look(left, 98.6, 99.5))
      expect(step.intents).toEqual([])
      state = step.state
    }
  })
})

describe("its words", () => {
  it("say the whole rule, without a spread limit that limits nothing", () => {
    expect(describeRule(ABOVE_98)).toBe(
      "Every 60 seconds, once at most, buys the side that ktrader's own odds put at least 0.25 cents above its price after the fee, worked out with the numbers that are learned again each night, when it costs 98.1 to 99.8 cents with 1 to 14 minutes left. Pays more when the price has moved, as long as that edge is left. Holds to the result."
    )
    expect(JSON.stringify(ruleInWords(ABOVE_98).parts)).not.toContain("spread")
  })

  it("say for version 3 that it sells at its line, and not that it holds to the result", () => {
    const words = describeRule(ABOVE_98_STOP_65)
    expect(words).toMatch(
      / Sells once the best bid for what it holds is at 65 cents or less, otherwise holds to the result\.$/
    )
    expect(words).not.toContain(" Holds to the result.")
  })
})

describe("its backtest", () => {
  /**
   * A window of one-minute bars in which up costs 50¢, except in the last bar
   * before the close, which shows the price at one minute left. Only the numbers
   * of the night know the odds.
   */
  const window = (number: number, result: "yes" | "no") =>
    barsFrom(
      Array.from({ length: 15 }, (_, bar): Row =>
        bar === 13 ? [98.5, 98.6] : [49, 50]
      ),
      {
        ticker: `TEST-${number}`,
        openTs: OPEN + number * 900_000,
        result,
        odds: new Uint16Array(15).fill(5_000),
        nightly: {
          odds: new Uint16Array(15).fill(9_950),
          expectedMove: null,
          lastWindowSd: null,
        },
      }
    )

  const run = (rule: Rule) =>
    replayRun({
      rule,
      markets: [window(0, "yes"), window(1, "no")],
      reaction: BOT_REACTION,
      dataset: {
        id: "test",
        version: "1",
        lockedFrom: Number.MAX_SAFE_INTEGER,
      },
      locked: false,
      tried: 1,
    })

  it("buys at one minute left, at a price in tenths of a cent", () => {
    const { trades } = run(ABOVE_98)
    // The price and the fee, 98.6967¢, are taken as 98.7¢ from the balance. The
    // order is on its way for a quarter of a second.
    expect(trades).toMatchObject([
      {
        ticker: "TEST-0",
        entryTs: OPEN + 840_250,
        entryPrice: 9_860,
        pnl: 13_000,
      },
      { ticker: "TEST-1", entryPrice: 9_860, pnl: -987_000 },
    ])
  })

  it("makes the same money with a bid first, because bars of a minute show no bid that fills", () => {
    const { trades, bids } = run(ABOVE_98_BID_FIRST)
    const money = (all: typeof trades) =>
      all.map(({ ticker, entryPrice, pnl }) => [ticker, entryPrice, pnl])
    expect(trades).toHaveLength(2)
    expect(money(trades)).toEqual(money(run(ABOVE_98).trades))
    expect(bids).toEqual({ sent: 2, filled: 0, unseen: 2 })
  })
})
